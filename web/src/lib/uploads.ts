// 上傳文件的保存與檢索，有兩種模式（頁面只透過這個檔案存取，不需要知道是哪一種）：
//   內建模式：瀏覽器解析（lib/extract.ts），存在這台瀏覽器的 IndexedDB，字面檢索。
//   後端模式：使用者在上傳頁接上自己的後端（lib/backend.ts），解析、保存、檢索都交給後端。
// 兩種模式的文件都不進 repo、不進 atlas.json。
// 內建模式的切塊沿用 pipeline 的 Sentence-Window（視窗 3、重疊 1）：用小視窗比對，命中後連同前後各一句交給模型。
import { useSyncExternalStore } from "react";
import { backend, readBackend, saveBackend, type BackendConfig, type BackendInfo, type RemoteDoc } from "./backend";
import { extractFile, type DocKind, type Extracted } from "./extract";
import { buildLexIndex, lexScores, type LexIndex } from "./rank";

export interface Sentence {
  text: string;
  /** PDF 的頁碼（從 1 開始）；其他格式為 0 */
  page: number;
}

export interface UploadedDoc {
  id: string;
  name: string;
  kind: DocKind;
  size: number;
  pages: number;
  chars: number;
  addedAt: string;
  /** 後端模式的清單不含全文：null 代表還沒載入，用 loadText() 取得 */
  text: string | null;
  /** 只有內建模式有；後端自己決定怎麼切塊 */
  sentences: Sentence[];
  remote: boolean;
  /** 後端提供的文件向量；內建模式沒有嵌入模型，一律是 null（星圖位置改用估計，見 lib/stars.ts） */
  embedding: number[] | null;
}

export const KIND_LABEL: Record<DocKind, string> = { pdf: "PDF", docx: "Word", text: "純文字" };

// ---- 切塊 ----
const WINDOW_SIZE = 3; // 與 pipeline/build_atlas.py 相同
const WINDOW_STEP = 2; // 視窗 3 − 重疊 1
const MAX_SENTENCE = 400;
// 中文標點、英文句點（後面接空白與大寫或數字）、換行
const SENTENCE_SPLIT = /(?<=[。！？!?；;])|(?<=[.])\s+(?=[A-Z0-9"“(\[])|\n+/;

function splitSentences({ text, pageStarts }: Extracted): Sentence[] {
  const out: Sentence[] = [];
  let pos = 0;
  let page = 0;
  for (const raw of text.split(SENTENCE_SPLIT)) {
    const s = raw?.trim();
    if (!s) continue;
    const at = text.indexOf(s, pos);
    if (at >= 0) pos = at + s.length;
    while (page < pageStarts.length && pageStarts[page] <= (at >= 0 ? at : pos)) page++;
    // 沒有標點的長段落（表格、程式碼）切成固定長度，避免單一「句子」塞滿整個 context
    for (let i = 0; i < s.length; i += MAX_SENTENCE) out.push({ text: s.slice(i, i + MAX_SENTENCE), page });
  }
  return out;
}

function makeDoc(file: File, ex: Extracted): UploadedDoc {
  return {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: file.name,
    kind: ex.kind,
    size: file.size,
    pages: ex.pages,
    chars: ex.text.length,
    addedAt: new Date().toISOString(),
    text: ex.text,
    sentences: splitSentences(ex),
    remote: false,
    embedding: null,
  };
}

// ---- 狀態 ----
interface State {
  docs: UploadedDoc[];
  ready: boolean;
  /** 內建模式：false = 瀏覽器不允許 IndexedDB（例如隱私模式），文件只保留到關閉分頁 */
  persistent: boolean;
  /** 有值 = 後端模式 */
  backend: BackendConfig | null;
  /** 後端 /health 的回應；連線失敗時為 null */
  info: BackendInfo | null;
  /** 後端連線或讀取清單失敗的訊息 */
  error: string;
}

let state: State = { docs: [], ready: false, persistent: true, backend: readBackend(), info: null, error: "" };
const listeners = new Set<() => void>();
const set = (next: Partial<State>) => {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
};

const byNewest = (a: UploadedDoc, b: UploadedDoc) => b.addedAt.localeCompare(a.addedAt);

const fromRemote = (d: RemoteDoc): UploadedDoc => ({
  id: d.id,
  name: d.name,
  kind: d.kind in KIND_LABEL ? d.kind : "text",
  size: Number(d.size) || 0,
  pages: Number(d.pages) || 0,
  chars: Number(d.chars) || d.text?.length || 0,
  addedAt: typeof d.added_at === "string" ? d.added_at : "",
  text: typeof d.text === "string" ? d.text : null,
  sentences: [],
  remote: true,
  embedding: Array.isArray(d.embedding) && d.embedding.every((x) => typeof x === "number") ? d.embedding : null,
});

// ---- 內建模式的保存：IndexedDB（無法使用時退回只存在記憶體，重新整理後消失） ----
const DB_NAME = "moonrag";
const STORE = "docs";

let dbPromise: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return db().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const t = d.transaction(STORE, mode);
        const req = run(t.objectStore(STORE));
        t.oncomplete = () => resolve(req.result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      }),
  );
}

// ---- 載入與切換模式 ----
let loading: Promise<void> | null = null;
let generation = 0; // 切換模式時，丟掉上一個模式還沒回來的結果

function load(): Promise<void> {
  loading ??= (async () => {
    const gen = generation;
    const cfg = state.backend;
    try {
      if (cfg) {
        const [info, list] = await Promise.all([backend.health(cfg), backend.list(cfg)]);
        if (gen === generation) set({ docs: list.map(fromRemote).sort(byNewest), info, error: "", ready: true });
      } else {
        const docs = await tx<UploadedDoc[]>("readonly", (s) => s.getAll());
        if (gen === generation) set({ docs: docs.map((d) => ({ ...d, remote: false, embedding: null })).sort(byNewest), ready: true });
      }
    } catch (e) {
      if (gen !== generation) return;
      if (cfg) set({ docs: [], info: null, error: (e as Error).message, ready: true });
      else set({ ready: true, persistent: false });
    }
  })();
  return loading;
}

/** 接上後端（cfg）或回到內建模式（null）。內建模式的文件留在 IndexedDB，切回來還在。 */
export function connectBackend(cfg: BackendConfig | null): Promise<void> {
  saveBackend(cfg);
  generation++;
  loading = null;
  const next = cfg ? { url: cfg.url.trim().replace(/\/+$/, ""), token: cfg.token.trim() } : null;
  set({ docs: [], ready: false, backend: next, info: null, error: "", persistent: true });
  return load();
}

/** 上傳一個檔案，回傳新文件的 id。內建模式在瀏覽器解析（onProgress 回報頁數），後端模式直接把檔案交給後端。 */
export async function addFile(file: File, onProgress?: (done: number, total: number) => void): Promise<string> {
  await load();
  const cfg = state.backend;
  let doc: UploadedDoc;
  if (cfg) {
    doc = fromRemote(await backend.upload(cfg, file));
  } else {
    doc = makeDoc(file, await extractFile(file, onProgress));
    if (state.persistent) {
      try {
        await tx("readwrite", (s) => s.put(doc));
      } catch {
        set({ persistent: false }); // 例如空間不足：這份文件仍可在本次使用
      }
    }
  }
  set({ docs: [doc, ...state.docs.filter((d) => d.id !== doc.id)] });
  return doc.id;
}

export async function removeDoc(id: string): Promise<void> {
  if (state.backend) await backend.remove(state.backend, id);
  else if (state.persistent) await tx("readwrite", (s) => s.delete(id)).catch(() => undefined);
  set({ docs: state.docs.filter((d) => d.id !== id) });
}

/** 後端模式：載入一份文件的全文（清單不含全文）。已經載入就不做事。 */
export async function loadText(id: string): Promise<void> {
  const cfg = state.backend;
  const doc = state.docs.find((d) => d.id === id);
  if (!cfg || !doc || doc.text !== null) return;
  const full = fromRemote(await backend.get(cfg, id));
  // 清單已經給過向量：單一文件的回應沒帶的話，不要把它弄丟
  set({ docs: state.docs.map((d) => (d.id === id ? { ...full, embedding: full.embedding ?? d.embedding } : d)) });
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  void load();
  return () => void listeners.delete(l);
};

/** 上傳的文件清單（新的在前）與目前的模式。ready 為 false 時還在讀取。 */
export function useUploads(): State {
  return useSyncExternalStore(subscribe, () => state);
}

// ---- 檢索 ----
export interface Passage {
  /** 文件檔名 */
  name: string;
  text: string;
  page: number;
  score: number;
}

interface PassageIndex {
  lex: LexIndex;
  /** 每個視窗對應的文件與起始句 */
  refs: { doc: UploadedDoc; start: number }[];
}
const indexCache = new WeakMap<UploadedDoc[], PassageIndex>();

function passageIndex(docs: UploadedDoc[]): PassageIndex {
  const hit = indexCache.get(docs);
  if (hit) return hit;
  const refs: PassageIndex["refs"] = [];
  const texts: string[] = [];
  for (const doc of docs) {
    for (let start = 0; start < Math.max(1, doc.sentences.length); start += WINDOW_STEP) {
      refs.push({ doc, start });
      texts.push(doc.sentences.slice(start, start + WINDOW_SIZE).map((s) => s.text).join(" "));
    }
  }
  const built = { lex: buildLexIndex(texts), refs };
  indexCache.set(docs, built);
  return built;
}

/** 內建模式：字元 bigram TF-IDF（與筆記的文字查詢相同），命中視窗加上前後各一句。 */
function searchLocal(query: string, docs: UploadedDoc[], k: number): Passage[] {
  const { lex, refs } = passageIndex(docs);
  const scores = lexScores(query, lex);
  if (!scores) return [];

  const order = scores.map((s, i) => [s, i] as const).filter(([s]) => s > 0).sort((a, b) => b[0] - a[0]);
  const out: Passage[] = [];
  const taken: { doc: UploadedDoc; start: number }[] = [];
  for (const [score, i] of order) {
    const { doc, start } = refs[i];
    // 相鄰視窗展開後內容幾乎相同，只留分數最高的那個
    if (taken.some((t) => t.doc === doc && Math.abs(t.start - start) <= WINDOW_STEP)) continue;
    taken.push({ doc, start });
    const from = Math.max(0, start - 1);
    const span = doc.sentences.slice(from, start + WINDOW_SIZE + 1);
    out.push({ name: doc.name, text: span.map((s) => s.text).join(" "), page: doc.sentences[start]?.page ?? 0, score });
    if (out.length >= k) break;
  }
  return out;
}

/** 從上傳的文件中找出和問題最相符的 k 個段落。後端模式由後端決定怎麼找（可以是向量檢索）。 */
export async function searchPassages(query: string, k: number): Promise<Passage[]> {
  await load();
  if (!state.docs.length) return [];
  if (!state.backend) return searchLocal(query, state.docs, k);
  const found = await backend.search(state.backend, query, k);
  return found.slice(0, k).map((p) => ({ name: String(p.name ?? ""), text: p.text, page: Number(p.page) || 0, score: Number(p.score) || 0 }));
}
