// OpenRouter 的呼叫與設定。網站是公開的靜態頁面，所以 API key 由使用者自己填，
// 只存在這台瀏覽器（localStorage），不會進 repo。問答頁與上傳頁共用同一組設定。
import { useState } from "react";

const KEY_STORE = "moonrag.openrouter.key";
const MODEL_STORE = "moonrag.openrouter.model";
export const DEFAULT_MODEL = "openai/gpt-4o-mini";

const read = (k: string) => {
  try { return localStorage.getItem(k) ?? ""; } catch { return ""; }
};
const write = (k: string, v: string) => {
  try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch { /* 隱私模式下不保存 */ }
};

export interface ModelSettings {
  key: string;
  model: string;
  remember: boolean;
  setKey: (v: string) => void;
  setModel: (v: string) => void;
  setRemember: (v: boolean) => void;
  /** 送出請求前呼叫：依「記住」的勾選保存或清除 key */
  persist: () => void;
}

export function useModelSettings(): ModelSettings {
  const [key, setKey] = useState(() => read(KEY_STORE));
  const [remember, setRemember] = useState(() => read(KEY_STORE) !== "");
  const [model, setModel] = useState(() => read(MODEL_STORE) || DEFAULT_MODEL);
  const persist = () => {
    write(KEY_STORE, remember ? key.trim() : "");
    write(MODEL_STORE, model.trim());
  };
  return { key, model, remember, setKey, setModel, setRemember, persist };
}

interface ChatInput {
  key: string;
  model: string;
  system: string;
  user: string;
  maxTokens: number;
}

export async function chat({ key, model, system, user, maxTokens }: ChatInput): Promise<string> {
  let res: Response;
  try {
    res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key.trim()}`, "Content-Type": "application/json", "X-Title": "Moon RAG" },
      body: JSON.stringify({
        model: model.trim() || DEFAULT_MODEL,
        max_tokens: maxTokens,
        temperature: 0.2,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
    });
  } catch {
    throw new Error("連不上 OpenRouter，請檢查網路連線");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${data?.error?.message ?? `HTTP ${res.status}`}。請確認 key 與模型名稱`);
  return data?.choices?.[0]?.message?.content ?? "";
}
