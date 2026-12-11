"""
doc_embedding_check.py — 上傳文件的向量，能不能找回它自己的筆記？

做法：
  1. 找出 content/papers/ 裡有 arXiv 連結的論文筆記，下載原文 PDF（存在暫存資料夾，不進 repo）
  2. 用範例後端（backend/server.py）的解析與切塊，每個切塊算一個向量
  3. 比較兩種把切塊向量合成文件向量的方法，看「自己的筆記」在全部筆記中排第幾（依餘弦相似度）
       mean  ：所有切塊取平均（和 build_atlas.py 對筆記的做法相同）
       lead  ：開頭 20 個切塊的平均與全部切塊的平均各佔一半（backend/server.py 的 doc_vector）

用法：
  python pipeline/experiments/doc_embedding_check.py
需要 pipeline/requirements.txt 與 pypdf。樣本只有十幾篇英文論文，屬於方向性證據。
"""
from __future__ import annotations

import importlib.util
import json
import re
import sys
import tempfile
import urllib.request
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent.parent
CACHE = Path(tempfile.gettempdir()) / "moonrag-doc-embedding-check"


def load_backend():
    spec = importlib.util.spec_from_file_location("moonrag_backend", ROOT / "backend" / "server.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def main() -> int:
    backend = load_backend()
    atlas = json.loads((ROOT / "web" / "public" / "data" / "atlas.json").read_text(encoding="utf-8"))
    ids = [n["id"] for n in atlas["notes"]]
    notes = np.array([n["embedding"] for n in atlas["notes"]])
    notes /= np.linalg.norm(notes, axis=1, keepdims=True)

    papers = [(n["id"], m.group(1)) for n in atlas["notes"] if (m := re.search(r"arxiv\.org/abs/([\d.]+)", n["url"]))]
    CACHE.mkdir(exist_ok=True)
    model = backend.load_model()

    def rank(vec: np.ndarray, own: str) -> int:
        order = np.argsort(-(notes @ (vec / np.linalg.norm(vec))))
        return int(np.where(order == ids.index(own))[0][0]) + 1

    rows = []
    for note_id, arxiv_id in papers:
        pdf = CACHE / f"{note_id}.pdf"
        if not pdf.exists():
            urllib.request.urlretrieve(f"https://arxiv.org/pdf/{arxiv_id}", pdf)
        _, pages = backend.extract_text(pdf.name, pdf.read_bytes())
        chunks = backend.split_chunks(pages, paged=True)
        emb = model.encode([c["text"] for c in chunks], normalize_embeddings=True)
        rows.append((note_id, len(chunks), rank(emb.mean(axis=0), note_id), rank(backend.doc_vector(emb), note_id)))

    print(f"{'筆記':24s} {'切塊數':>6s} {'mean 名次':>9s} {'lead 名次':>9s}")
    for note_id, n, a, b in rows:
        print(f"{note_id:24s} {n:6d} {a:9d} {b:9d}")
    for label, col in (("mean", 2), ("lead", 3)):
        r = np.array([row[col] for row in rows])
        print(f"{label}: 第 1 名 {int((r == 1).sum())}/{len(r)}，前 3 名 {int((r <= 3).sum())}/{len(r)}，MRR {np.mean(1 / r):.3f}（共 {len(ids)} 篇筆記）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
