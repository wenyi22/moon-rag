"""
server.py — Moon RAG 後端連接埠的「範例實作」

這不是正式的後端，而是一個照著 docs/backend-api.md 寫的最小骨架：
  - 只用 Python 標準函式庫就能啟動（PDF 需要另外 pip install pypdf）
  - 文件存成 backend/data/<id>.json
  - 檢索是字元 bigram 的 TF-IDF，和網站的瀏覽器內建模式一樣

要做成真正的後端，只需要換掉標了「★ 換成你的實作」的函式：
  extract_text()  → 換成 OCR 或更好的解析器
  split_chunks()  → 換成你的切塊方式
  search()        → 換成向量檢索（例如 sentence-transformers + 向量資料庫）
  embed_doc()     → 文件向量，讓上傳的文件以向量位置出現在星圖上

文件向量（選用）：
  有安裝 sentence-transformers 時（pip install -r pipeline/requirements.txt），每份文件會附上一個向量，
  用的是和 pipeline/build_atlas.py 相同的模型（各切塊算一個向量，再由 doc_vector() 合成），所以可以和星圖上的筆記直接比較。
  沒有安裝也能啟動，只是不提供向量，網站會改用估計的位置。
HTTP 的部分（路由、CORS、權杖、錯誤格式）可以原封不動沿用，或搬到 FastAPI、Cloudflare Workers。

用法：
  python backend/server.py                      # http://localhost:8790
  PORT=9000 MOONRAG_TOKEN=secret python backend/server.py
環境變數：
  PORT             連接埠，預設 8790
  MOONRAG_TOKEN    有設定時，所有請求都要帶 Authorization: Bearer <token>（/health 除外）
  MOONRAG_ORIGIN   允許的網站來源（CORS），預設 *；正式使用請改成網站的網址
  MOONRAG_EMBED    設成 0 可以關閉文件向量（即使有安裝 sentence-transformers）
"""
from __future__ import annotations

import io
import json
import math
import os
import re
import sys
import threading
import uuid
import zipfile
from collections import Counter
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse
from xml.etree import ElementTree

DATA_DIR = Path(__file__).resolve().parent / "data"
PORT = int(os.environ.get("PORT", "8790"))
TOKEN = os.environ.get("MOONRAG_TOKEN", "")
ORIGIN = os.environ.get("MOONRAG_ORIGIN", "*")
MAX_BYTES = 150 * 1024 * 1024
CAPABILITIES = ["lexical"]  # 換成向量檢索後改成 ["semantic"]，網站會顯示在上傳頁
# 必須和 pipeline/build_atlas.py 的 EMBEDDING_MODEL 相同：網站只接受和星圖同一個模型的向量
EMBEDDING_MODEL = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"
LEAD_CHUNKS = 20  # 文件向量裡，開頭這幾個切塊（標題、摘要、前言）佔一半的權重，見 doc_vector()

WINDOW_SIZE, WINDOW_STEP = 3, 2  # Sentence-Window：視窗 3、重疊 1，與 pipeline/build_atlas.py 相同
SENTENCE_SPLIT = re.compile(r"(?<=[。！？!?；;])|(?<=\.)\s+(?=[A-Z0-9])|\n+")


class ApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


# ---------------------------------------------------------------- 解析
CJK = "\u3400-\u9fff\u3000-\u303f\uff00-\uffef"


def join_lines(text: str) -> str:
    """PDF 每一行結尾都是換行，不接起來的話每一行都會被當成一個句子。

    規則與網站的瀏覽器內建模式相同（web/src/lib/extract.ts）：行尾連字號接回去，中文行直接相連，其他補一個空白。
    """
    text = re.sub(r"([a-z])-\n(?=[a-z])", r"\1", text)
    text = re.sub(rf"([{CJK}])\n+(?=[{CJK}])", r"\1", text)
    return re.sub(r"[ \t]{2,}", " ", re.sub(r"\n+", " ", text)).strip()


def extract_text(name: str, data: bytes) -> tuple[str, list[str]]:
    """★ 換成你的實作。回傳 (kind, 每一頁的文字)；沒有頁的格式就回傳只有一個元素的清單。"""
    if data[:4] == b"%PDF":
        try:
            from pypdf import PdfReader
        except ImportError:
            raise ApiError(415, "這個範例後端需要 pypdf 才能讀 PDF：pip install pypdf")
        pages = [join_lines(p.extract_text() or "") for p in PdfReader(io.BytesIO(data)).pages]
        if not any(pages):
            raise ApiError(422, "這份 PDF 沒有文字層。範例後端沒有 OCR，可以在 extract_text() 接上。")
        return "pdf", pages
    if data[:2] == b"PK":
        try:
            xml = zipfile.ZipFile(io.BytesIO(data)).read("word/document.xml")
        except (KeyError, zipfile.BadZipFile):
            raise ApiError(415, "這個檔案不是有效的 Word 文件（.docx）。")
        w = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
        paras = ["".join(t.text or "" for t in p.iter(f"{w}t")).strip() for p in ElementTree.fromstring(xml).iter(f"{w}p")]
        return "docx", ["\n".join(p for p in paras if p)]
    if name.lower().endswith((".txt", ".md")):
        return "text", [data.decode("utf-8", errors="replace").replace("\r\n", "\n").strip()]
    raise ApiError(415, "範例後端只支援 PDF、Word（.docx）、.txt、.md。")


def split_chunks(pages: list[str], paged: bool) -> list[dict]:
    """★ 換成你的實作。回傳 [{"text": 段落, "page": 頁碼或 0}]。"""
    sentences = [(s.strip(), i + 1 if paged else 0) for i, page in enumerate(pages) for s in SENTENCE_SPLIT.split(page) if s and s.strip()]
    chunks = []
    for start in range(0, max(1, len(sentences)), WINDOW_STEP):
        window = sentences[start:start + WINDOW_SIZE]
        if window:
            chunks.append({"text": " ".join(s for s, _ in window), "page": window[0][1]})
    return chunks


# ---------------------------------------------------------------- 文件向量
_model = None
_model_lock = threading.Lock()  # 同時上傳多個檔案時，模型只載入一次、一次只算一份


def embedding_available() -> bool:
    if os.environ.get("MOONRAG_EMBED") == "0":
        return False
    try:
        import sentence_transformers  # noqa: F401
        return True
    except ImportError:
        return False


def load_model():
    """載入嵌入模型（第一次會下載約 470 MB）。啟動時就先載入，第一個上傳的人才不用等。"""
    global _model
    with _model_lock:
        if _model is None:
            from sentence_transformers import SentenceTransformer
            _model = SentenceTransformer(EMBEDDING_MODEL)
        return _model


def doc_vector(emb):
    """切塊向量 → 文件向量：開頭 LEAD_CHUNKS 個切塊的平均，與全部切塊的平均，各佔一半。

    筆記很短，而且第一個切塊就是標題加摘要，所以 build_atlas.py 直接取平均就夠了。
    上傳的文件可能有幾百個切塊，參考文獻、表格、附錄會把主題稀釋掉；標題、摘要、前言都在開頭，
    所以讓開頭佔一半。不超過 LEAD_CHUNKS 個切塊的短文件，結果和直接取平均相同。
    量測見 pipeline/experiments/doc_embedding_check.py。
    """
    import numpy as np

    unit = lambda v: v / np.linalg.norm(v)
    return unit(unit(emb[:LEAD_CHUNKS].mean(axis=0)) + unit(emb.mean(axis=0)))


def embed_doc(chunks: list[dict]) -> list[float] | None:
    """★ 換成你的實作。回傳整份文件的向量，或 None（不提供）。

    每個切塊各算一個正規化向量（和 pipeline/build_atlas.py 相同的模型），再用 doc_vector() 合成一個。
    只用文件內容，不把檔名算進去（scan_001.pdf 這種檔名只會帶來雜訊）。
    """
    if not embedding_available() or not chunks:
        return None
    model = load_model()
    with _model_lock:
        emb = model.encode([c["text"] for c in chunks], normalize_embeddings=True)
    return [round(float(x), 4) for x in doc_vector(emb)]


# ---------------------------------------------------------------- 檢索
def tokens(text: str) -> list[str]:
    t = text.lower()
    out = re.findall(r"[a-z0-9][a-z0-9.\-]*", t)
    for run in re.findall(r"[一-鿿]+", t):
        out += [run] if len(run) == 1 else [run[i:i + 2] for i in range(len(run) - 1)]
    return out


def search(query: str, k: int) -> list[dict]:
    """★ 換成你的實作（例如把 query 與每個 chunk 變成向量後算餘弦相似度）。"""
    chunks = [(d, c) for d in load_all() for c in d["chunks"]]
    if not chunks:
        return []
    bags = [Counter(tokens(c["text"])) for _, c in chunks]
    df = Counter(t for bag in bags for t in bag)
    idf = {t: math.log((len(bags) + 1) / (n + 0.5)) for t, n in df.items()}

    def vec(bag: Counter) -> dict[str, float]:
        v = {t: (1 + math.log(n)) * idf[t] for t, n in bag.items() if t in idf}
        norm = math.sqrt(sum(x * x for x in v.values())) or 1.0
        return {t: x / norm for t, x in v.items()}

    q = vec(Counter(tokens(query)))
    scored = [(sum(w * v.get(t, 0.0) for t, w in q.items()), i) for i, v in enumerate(map(vec, bags))]
    top = sorted((s for s in scored if s[0] > 0), reverse=True)[:k]
    return [
        {"doc_id": chunks[i][0]["id"], "name": chunks[i][0]["name"], "page": chunks[i][1]["page"],
         "text": chunks[i][1]["text"], "score": round(score, 4)}
        for score, i in top
    ]


# ---------------------------------------------------------------- 保存
def load_all() -> list[dict]:
    return [json.loads(f.read_text(encoding="utf-8")) for f in DATA_DIR.glob("*.json")]


def doc_path(doc_id: str) -> Path:
    if not re.fullmatch(r"[a-f0-9]{32}", doc_id):  # id 會變成檔名：只接受自己產生的格式
        raise ApiError(404, "找不到這份文件。")
    return DATA_DIR / f"{doc_id}.json"


def load_doc(doc_id: str) -> dict:
    path = doc_path(doc_id)
    if not path.exists():
        raise ApiError(404, "找不到這份文件。")
    return json.loads(path.read_text(encoding="utf-8"))


def public(doc: dict, with_text: bool) -> dict:
    keys = ["id", "name", "kind", "size", "pages", "chars", "added_at", "embedding"] + (["text"] if with_text else [])
    return {k: doc.get(k) for k in keys}


def create_doc(name: str, data: bytes) -> dict:
    kind, pages = extract_text(name, data)
    text = "\n".join(pages)
    if not text.strip():
        raise ApiError(422, "這個檔案裡沒有文字內容。")
    chunks = split_chunks(pages, paged=kind == "pdf")
    doc = {
        "id": uuid.uuid4().hex,
        "name": name,
        "kind": kind,
        "size": len(data),
        "pages": len(pages) if kind == "pdf" else 0,
        "chars": len(text),
        "added_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "text": text,
        "chunks": chunks,
        "embedding": embed_doc(chunks),
    }
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    doc_path(doc["id"]).write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    return doc


# ---------------------------------------------------------------- HTTP
class Handler(BaseHTTPRequestHandler):
    server_version = "MoonRagExample/1.0"

    def reply(self, status: int, body) -> None:
        raw = b"" if status == 204 else json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Access-Control-Allow-Origin", ORIGIN)
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
        self.send_header("Access-Control-Max-Age", "600")
        self.end_headers()
        self.wfile.write(raw)

    def body(self) -> bytes:
        size = int(self.headers.get("Content-Length") or 0)
        if size > MAX_BYTES:
            raise ApiError(413, f"檔案超過 {MAX_BYTES // 1024 // 1024} MB。")
        return self.rfile.read(size)

    def route(self, method: str) -> None:
        url = urlparse(self.path)
        parts = [unquote(p) for p in url.path.strip("/").split("/") if p]
        try:
            if method == "GET" and parts == ["health"]:
                on = embedding_available()
                return self.reply(200, {
                    "name": "Moon RAG 範例後端",
                    "version": "1.1",
                    "capabilities": CAPABILITIES + (["embedding"] if on else []),
                    "embedding_model": EMBEDDING_MODEL if on else "",
                })
            if TOKEN and self.headers.get("Authorization") != f"Bearer {TOKEN}":
                raise ApiError(401, "存取權杖不正確。")
            if method == "GET" and parts == ["documents"]:
                return self.reply(200, [public(d, with_text=False) for d in load_all()])
            if method == "POST" and parts == ["documents"]:
                name = (parse_qs(url.query).get("name") or ["未命名"])[0]
                return self.reply(201, public(create_doc(name, self.body()), with_text=True))
            if method == "GET" and len(parts) == 2 and parts[0] == "documents":
                return self.reply(200, public(load_doc(parts[1]), with_text=True))
            if method == "DELETE" and len(parts) == 2 and parts[0] == "documents":
                load_doc(parts[1])
                doc_path(parts[1]).unlink()
                return self.reply(200, {"ok": True})
            if method == "POST" and parts == ["search"]:
                req = json.loads(self.body() or b"{}")
                k = max(1, min(int(req.get("k", 4)), 20))
                return self.reply(200, search(str(req.get("query", "")), k))
            raise ApiError(404, f"沒有這個 API：{method} {url.path}")
        except ApiError as e:
            self.reply(e.status, {"error": str(e)})
        except Exception as e:  # 不讓單一請求的錯誤中斷伺服器；訊息回給前端顯示
            self.reply(500, {"error": f"後端發生錯誤：{e}"})

    def do_GET(self): self.route("GET")
    def do_POST(self): self.route("POST")
    def do_DELETE(self): self.route("DELETE")
    def do_OPTIONS(self): self.reply(204, None)  # CORS 預檢

    def log_message(self, fmt, *args):
        sys.stderr.write(f"{self.command} {self.path.split('?')[0]} → {args[1] if len(args) > 1 else ''}\n")


if __name__ == "__main__":
    if embedding_available():
        print(f"載入嵌入模型 {EMBEDDING_MODEL}（第一次會下載約 470 MB）…", flush=True)
        load_model()
        print("文件向量：已啟用，上傳的文件會以向量位置出現在星圖上", flush=True)
    else:
        print("文件向量：未啟用（沒有安裝 sentence-transformers，或 MOONRAG_EMBED=0），星圖改用估計位置", flush=True)
    print(f"Moon RAG 範例後端：http://localhost:{PORT}（權杖：{'已設定' if TOKEN else '未設定'}，允許來源：{ORIGIN}）", flush=True)
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
