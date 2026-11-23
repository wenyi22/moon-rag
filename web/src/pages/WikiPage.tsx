// Wiki 目錄：每個標籤是一個主題條目。可以搜尋主題名稱，並依筆記數或字母排序。
// 只有一篇筆記的標籤不佔表格列，收在下方的「其他主題」，避免目錄被長尾淹沒。
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, Search, X } from "lucide-react";
import { useAtlas } from "../lib/atlas";
import { TYPE_META, TYPE_ORDER } from "../lib/meta";
import { buildTopics, matchTopic, type Topic } from "../lib/wiki";

type Sort = "count" | "alpha";

export default function WikiPage() {
  const { notes } = useAtlas();
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<Sort>("count");

  const topics = useMemo(() => buildTopics(notes), [notes]);
  const shown = useMemo(() => {
    const hits = q.trim() ? topics.filter((t) => matchTopic(t.tag, q.trim())) : topics;
    return sort === "alpha" ? [...hits].sort((a, b) => a.tag.localeCompare(b.tag)) : hits;
  }, [topics, q, sort]);

  const major = shown.filter((t) => t.notes.length > 1);
  const minor = shown.filter((t) => t.notes.length === 1);

  return (
    <div className="page wiki-page">
      <header className="page-head">
        <h1>Wiki</h1>
        <p className="muted">
          每個標籤是一個主題條目，收錄帶有該標籤的論文、實驗與想法。共 <span className="num">{topics.length}</span> 個主題、
          <span className="num">{notes.length}</span> 篇筆記；新增筆記並重建星圖後會自動更新。
        </p>
      </header>

      <div className="wiki-tools">
        <label className="search">
          <Search size={16} className="search-icon" aria-hidden />
          <span className="sr-only">搜尋主題</span>
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜尋主題，例如 retrieval"
            autoComplete="off"
            spellCheck={false}
          />
          {q && (
            <button type="button" className="icon-btn" onClick={() => setQ("")} aria-label="清除搜尋">
              <X size={16} />
            </button>
          )}
        </label>
        <div className="seg" role="group" aria-label="排序方式">
          <button type="button" className={sort === "count" ? "on" : ""} aria-pressed={sort === "count"} onClick={() => setSort("count")}>
            筆記數
          </button>
          <button type="button" className={sort === "alpha" ? "on" : ""} aria-pressed={sort === "alpha"} onClick={() => setSort("alpha")}>
            字母
          </button>
        </div>
      </div>

      {shown.length === 0 ? (
        <div className="empty">
          <p>沒有符合「{q}」的主題。</p>
          <p className="small muted">主題來自筆記的 tags，用英文小寫 kebab-case，試試英文關鍵字。</p>
        </div>
      ) : (
        <>
          {major.length > 0 && (
            <div className="table-wrap">
              <table className="notes-table wiki-table">
                <thead>
                  <tr>
                    <th scope="col">主題</th>
                    <th scope="col" className="r">筆記</th>
                    <th scope="col">類型組成</th>
                    <th scope="col" className="r">最近更新</th>
                  </tr>
                </thead>
                <tbody>
                  {major.map((t) => <TopicRow key={t.tag} topic={t} />)}
                </tbody>
              </table>
            </div>
          )}

          {minor.length > 0 && (
            <section className="wiki-minor" aria-labelledby="wiki-minor-h">
              <h2 id="wiki-minor-h">
                其他主題 <span className="muted small">只有一篇筆記，共 <span className="num">{minor.length}</span> 個</span>
              </h2>
              <ul className="wiki-cloud">
                {minor.map((t) => (
                  <li key={t.tag}>
                    <Link to={`/wiki/${encodeURIComponent(t.tag)}`} title={t.notes[0].title}>
                      {t.tag}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}

function TopicRow({ topic: t }: { topic: Topic }) {
  return (
    <tr>
      <td>
        <div className="wiki-topic">
          <Link to={`/wiki/${encodeURIComponent(t.tag)}`} className="row-title">{t.tag}</Link>
          {t.forgotten > 0 && (
            <span className="tag forgotten-tag" title="這個主題裡有結論成立、但還沒套用的筆記">
              <AlertTriangle size={13} strokeWidth={2} aria-hidden />
              <span className="num">{t.forgotten}</span> 未應用
            </span>
          )}
        </div>
        <div className="row-sum">{t.notes.slice(0, 3).map((n) => n.title).join("、")}{t.notes.length > 3 ? "⋯" : ""}</div>
      </td>
      <td className="r num">{t.notes.length}</td>
      <td>
        <TypeMix topic={t} />
      </td>
      <td className="r num">{t.last}</td>
    </tr>
  );
}

/** 類型組成：比例條（視覺）加上文字數量（不只靠顏色）。 */
export function TypeMix({ topic: t }: { topic: Topic }) {
  const total = t.notes.length;
  const present = TYPE_ORDER.filter((ty) => t.byType[ty].length > 0);
  return (
    <div className="type-mix">
      <div className="mix-bar" aria-hidden>
        {present.map((ty) => (
          <span key={ty} style={{ flexGrow: t.byType[ty].length / total, background: TYPE_META[ty].color }} />
        ))}
      </div>
      <div className="mix-legend">
        {present.map((ty) => (
          <span key={ty} className="mix-item">
            <span className="dot" style={{ background: TYPE_META[ty].color }} aria-hidden />
            {TYPE_META[ty].label} <span className="num">{t.byType[ty].length}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
