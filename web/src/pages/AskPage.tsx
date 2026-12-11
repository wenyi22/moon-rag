// 問答：先在瀏覽器端從筆記檢索前 5 篇（加上上傳文件中最相符的段落），再交給 OpenRouter 上的模型回答，
// 答案必須引用 [筆記id] 或文件段落代號 [D1]。API key 的處理見 lib/openrouter.ts。
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Loader2, Send } from "lucide-react";
import ModelSettings from "../components/ModelSettings";
import { isForgotten, useAtlas, type Note } from "../lib/atlas";
import { renderMarkdown } from "../lib/markdown";
import { chat, useModelSettings } from "../lib/openrouter";
import { rankByQuery, type Ranked } from "../lib/rank";
import { searchPassages, useUploads, type Passage } from "../lib/uploads";

const CONTEXT_K = 5;
// 上傳文件的段落數：每段約 5 句，4 段大約等於一篇筆記的長度
const PASSAGE_K = 4;

function contextBlock(n: Note) {
  const flag = isForgotten(n) ? "（注意：這是已成立但尚未應用的成果）" : "";
  return `[${n.id}] ${n.title}${flag}\n類型：${n.type}，狀態：${n.status}\n摘要：${n.summary}\n${n.body.slice(0, 1800)}`;
}

const SYSTEM = `你是研究筆記助理。只能根據提供的筆記回答，使用繁體中文。
每個論點後面用 [筆記id] 標示出處，例如 [hyde-2022]。筆記裡沒有的資訊，直接說筆記中沒有，不要自行補充。
如果相關筆記中有「已成立但尚未應用的成果」，在回答最後提醒使用者。`;

// 有上傳文件的段落時才加上這段：段落用 [D1]、[D2] 這種代號引用，和筆記 id 區分開來
const SYSTEM_DOCS = `
除了筆記，還會提供使用者上傳文件的段落，代號是 [D1]、[D2]……。引用這些段落時用同樣的代號標示出處。
筆記與文件段落都沒有的資訊，直接說資料中沒有。`;

const passageRef = (p: Passage) => `${p.name}${p.page ? ` · 第 ${p.page} 頁` : ""}`;

export default function AskPage() {
  const { notes } = useAtlas();
  const { docs } = useUploads();
  const settings = useModelSettings();
  const [useDocs, setUseDocs] = useState(true);
  const [question, setQuestion] = useState("");
  const [sources, setSources] = useState<Ranked[]>([]);
  const [passages, setPassages] = useState<Passage[]>([]);
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const ids = useMemo(() => new Set(notes.map((n) => n.id)), [notes]);

  async function ask(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setAnswer("");
    if (!settings.key.trim()) return setError("請先填入 OpenRouter API key。");
    const top = rankByQuery(question, notes).slice(0, CONTEXT_K);
    setSources(top);
    setPassages([]);
    let found: Passage[] = [];
    if (useDocs && docs.length) {
      try {
        found = await searchPassages(question, PASSAGE_K);
      } catch (err) {
        // 後端模式才會失敗：不要悄悄只用筆記回答，讓使用者知道文件沒被檢索到
        return setError(`文件檢索失敗：${(err as Error).message}`);
      }
    }
    setPassages(found);
    if (!top.length && !found.length) {
      return setError(`筆記${useDocs && docs.length ? "和上傳的文件" : ""}中找不到和這個問題相關的字詞，換個說法試試。`);
    }

    settings.persist();
    setBusy(true);
    try {
      const blocks = [
        top.length ? `筆記：\n\n${top.map((r) => contextBlock(r.note)).join("\n\n---\n\n")}` : "",
        found.length ? `上傳文件的段落：\n\n${found.map((p, i) => `[D${i + 1}] ${passageRef(p)}\n${p.text}`).join("\n\n---\n\n")}` : "",
      ].filter(Boolean);
      const text = await chat({
        key: settings.key,
        model: settings.model,
        system: found.length ? SYSTEM + SYSTEM_DOCS : SYSTEM,
        user: `${blocks.join("\n\n======\n\n")}\n\n問題：${question}`,
        maxTokens: 700,
      });
      // [id] → 筆記連結；不存在的 id 保持原樣，方便看出模型亂引用
      setAnswer(text.replace(/\[([a-z0-9-]+)\]/g, (m, id) => (ids.has(id) ? `[${id}](#/note/${id})` : m)));
    } catch (err) {
      setError(`OpenRouter 回應錯誤：${(err as Error).message}。`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page ask-page">
      <header className="page-head">
        <h1>向筆記提問</h1>
        <p className="muted">先從 {notes.length} 篇筆記{docs.length > 0 && `與 ${docs.length} 份上傳的文件`}中檢索最相關的內容，再交給模型回答，答案會附上出處。</p>
      </header>

      <form className="ask-form" onSubmit={ask}>
        <ModelSettings settings={settings} />
        <label className="field grow">
          <span>問題</span>
          <textarea value={question} onChange={(e) => setQuestion(e.target.value)} rows={3} placeholder="例如：HyDE 和 Query2doc 差在哪？我有哪些實驗還沒套用？" required />
        </label>
        {docs.length > 0 ? (
          <label className="check">
            <input type="checkbox" checked={useDocs} onChange={(e) => setUseDocs(e.target.checked)} />
            同時檢索上傳的 {docs.length} 份文件
          </label>
        ) : (
          <p className="muted small">想問自己的 PDF 或 Word？先到<Link to="/upload">上傳</Link>把文件加進來。</p>
        )}
        <button className="btn primary" disabled={busy || !question.trim()}>
          {busy ? <Loader2 size={16} className="spin" /> : <Send size={16} />} {busy ? "回答中" : "送出問題"}
        </button>
      </form>

      {error && <p className="error" role="alert">{error}</p>}

      {(answer || sources.length > 0 || passages.length > 0) && (
        <div className="ask-result">
          <section className="answer" aria-live="polite">
            <h2>回答</h2>
            {answer ? <div className="prose" dangerouslySetInnerHTML={{ __html: renderMarkdown(answer) }} /> : <p className="muted">{busy ? "等待模型回應…" : "—"}</p>}
          </section>
          <section className="sources">
            <h2>檢索到的筆記</h2>
            {sources.length ? (
              <ol className="plain near">
                {sources.map((r) => (
                  <li key={r.note.id}>
                    <Link to={`/note/${r.note.id}`}>{r.note.title}</Link>
                    <span className="num muted">{r.score.toFixed(2)}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="muted small">沒有相關的筆記。</p>
            )}
            {passages.length > 0 && (
              <>
                <h2 className="passages-h">檢索到的文件段落</h2>
                <ol className="plain passages">
                  {passages.map((p, i) => (
                    <li key={i}>
                      <details>
                        <summary>
                          <span className="num passage-id">D{i + 1}</span>
                          <span className="passage-ref">{passageRef(p)}</span>
                          <span className="num muted">{p.score.toFixed(2)}</span>
                        </summary>
                        <p className="passage-text">{p.text}</p>
                      </details>
                    </li>
                  ))}
                </ol>
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
