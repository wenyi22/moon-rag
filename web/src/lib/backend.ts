// 後端連接埠：讓使用者把上傳文件的「解析、保存、檢索」換成自己的後端。
// 沒有設定後端時，網站用瀏覽器內建模式（lib/extract.ts + IndexedDB），不需要任何伺服器。
// API 規格寫在 docs/backend-api.md，範例實作在 backend/server.py；改這個檔案時三者要一起改。
import type { DocKind } from "./extract";

export interface BackendConfig {
  /** 後端的根網址，不含結尾斜線，例如 http://localhost:8790 */
  url: string;
  /** 選填。有填就以 Authorization: Bearer <token> 送出 */
  token: string;
}

export interface BackendInfo {
  name: string;
  version: string;
  /** 後端自己宣告的能力，例如 semantic（向量檢索）、ocr。只用來顯示，前端不依賴它 */
  capabilities: string[];
  /** 後端用來產生文件向量的嵌入模型。和星圖的模型相同時，文件才會以向量位置出現在星圖上 */
  embeddingModel: string;
}

/** 後端回傳的文件。清單（GET /documents）不含 text，單一文件與上傳的回應才有。 */
export interface RemoteDoc {
  id: string;
  name: string;
  kind: DocKind;
  size: number;
  pages: number;
  chars: number;
  added_at: string;
  text?: string;
  /** 選填：整份文件的向量。必須和星圖用同一個嵌入模型（見 /health 的 embedding_model） */
  embedding?: number[] | null;
}

export interface RemotePassage {
  doc_id: string;
  name: string;
  /** 頁碼（從 1 開始）；不知道就給 0 */
  page: number;
  text: string;
  score: number;
}

/** 使用者看得懂的後端錯誤（連不上、權杖錯誤、回應格式不符規格）。 */
export class BackendError extends Error {}

const STORE = "moonrag.backend";

const clean = (url: string) => url.trim().replace(/\/+$/, "");

/** 目前的設定：使用者在上傳頁填的優先；否則用建置時的 VITE_BACKEND_URL（部署者預先接好後端的情況）。 */
export function readBackend(): BackendConfig | null {
  try {
    const saved = localStorage.getItem(STORE);
    if (saved === "off") return null; // 使用者主動中斷了預設後端
    if (saved) {
      const cfg = JSON.parse(saved) as BackendConfig;
      if (cfg.url) return { url: clean(cfg.url), token: cfg.token ?? "" };
    }
  } catch { /* 隱私模式或資料損壞：當作沒有設定 */ }
  const preset = import.meta.env.VITE_BACKEND_URL as string | undefined;
  return preset ? { url: clean(preset), token: "" } : null;
}

export function saveBackend(cfg: BackendConfig | null) {
  try {
    localStorage.setItem(STORE, cfg ? JSON.stringify({ url: clean(cfg.url), token: cfg.token.trim() }) : "off");
  } catch { /* 隱私模式下不保存，這次連線仍然有效 */ }
}

async function call<T>(cfg: BackendConfig, path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (cfg.token) headers.set("Authorization", `Bearer ${cfg.token}`);
  let res: Response;
  try {
    res = await fetch(`${clean(cfg.url)}${path}`, { ...init, headers });
  } catch {
    // fetch 失敗時瀏覽器不會說原因：沒開機、網址錯誤、CORS 被擋都長得一樣
    throw new BackendError(`連不上 ${clean(cfg.url)}。請確認後端已啟動、網址正確，而且允許這個網站的跨來源請求（CORS）。`);
  }
  const data = await res.json().catch(() => null);
  if (res.status === 401 || res.status === 403) throw new BackendError("後端拒絕了這個請求，請確認存取權杖。");
  if (!res.ok) throw new BackendError(data?.error ?? `後端回應 HTTP ${res.status}`);
  if (data === null) throw new BackendError(`後端的 ${path} 沒有回傳 JSON，請對照 docs/backend-api.md。`);
  return data as T;
}

const shape = <T>(ok: boolean, value: T, path: string): T => {
  if (!ok) throw new BackendError(`後端的 ${path} 回應格式不符規格，請對照 docs/backend-api.md。`);
  return value;
};
const isDoc = (d: RemoteDoc) => !!d && typeof d.id === "string" && typeof d.name === "string";

export const backend = {
  async health(cfg: BackendConfig): Promise<BackendInfo> {
    const d = await call<Partial<BackendInfo> & { embedding_model?: unknown }>(cfg, "/health");
    return {
      name: typeof d.name === "string" ? d.name : "未命名的後端",
      version: typeof d.version === "string" ? d.version : "",
      capabilities: Array.isArray(d.capabilities) ? d.capabilities.map(String) : [],
      embeddingModel: typeof d.embedding_model === "string" ? d.embedding_model : "",
    };
  },
  async list(cfg: BackendConfig): Promise<RemoteDoc[]> {
    const d = await call<RemoteDoc[]>(cfg, "/documents");
    return shape(Array.isArray(d) && d.every(isDoc), d, "GET /documents");
  },
  async get(cfg: BackendConfig, id: string): Promise<RemoteDoc> {
    const d = await call<RemoteDoc>(cfg, `/documents/${encodeURIComponent(id)}`);
    return shape(isDoc(d) && typeof d.text === "string", d, "GET /documents/{id}");
  },
  /** 檔案原封不動放在 request body，檔名放在 query string（不用 multipart，後端比較好寫） */
  async upload(cfg: BackendConfig, file: File): Promise<RemoteDoc> {
    const d = await call<RemoteDoc>(cfg, `/documents?name=${encodeURIComponent(file.name)}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: file,
    });
    return shape(isDoc(d) && typeof d.text === "string", d, "POST /documents");
  },
  async remove(cfg: BackendConfig, id: string): Promise<void> {
    await call<unknown>(cfg, `/documents/${encodeURIComponent(id)}`, { method: "DELETE" });
  },
  async search(cfg: BackendConfig, query: string, k: number): Promise<RemotePassage[]> {
    const d = await call<RemotePassage[]>(cfg, "/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, k }),
    });
    return shape(Array.isArray(d) && d.every((p) => p && typeof p.text === "string"), d, "POST /search");
  },
};
