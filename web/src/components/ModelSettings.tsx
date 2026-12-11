// OpenRouter 的 key 與模型欄位。問答頁與上傳頁共用，設定來自 useModelSettings()。
import { KeyRound } from "lucide-react";
import type { ModelSettings as Settings } from "../lib/openrouter";

export default function ModelSettings({ settings: s }: { settings: Settings }) {
  return (
    <fieldset className="key-row">
      <legend className="sr-only">模型設定</legend>
      <label className="field">
        <span><KeyRound size={14} aria-hidden /> OpenRouter API key</span>
        <input type="password" value={s.key} onChange={(e) => s.setKey(e.target.value)} placeholder="sk-or-v1-…" autoComplete="off" spellCheck={false} />
      </label>
      <label className="field">
        <span>模型</span>
        <input value={s.model} onChange={(e) => s.setModel(e.target.value)} spellCheck={false} />
      </label>
      <label className="check">
        <input type="checkbox" checked={s.remember} onChange={(e) => s.setRemember(e.target.checked)} />
        記住在這台瀏覽器
      </label>
    </fieldset>
  );
}
