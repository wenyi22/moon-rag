// Wiki 主題條目：收錄帶有這個標籤的筆記（依類型分組），側欄是相關主題與延伸閱讀。
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, Network } from "lucide-react";
import { ForgottenTag, StatusTag, TypeTag } from "../components/Tags";
import { useAtlas, type Note } from "../lib/atlas";
import { TYPE_META, TYPE_ORDER } from "../lib/meta";
import { topicDetail } from "../lib/wiki";
import { TypeMix } from "./WikiPage";
import NotFound from "./NotFound";

export default function WikiTopicPage() {
  const { tag = "" } = useParams();
  const { notes } = useAtlas();
  const topic = topicDetail(tag, notes);
  if (!topic) return <NotFound what={`主題「${tag}」`} />;

  const span = topic.first === topic.last ? topic.last : `${topic.first} – ${topic.last}`;

  return (
    <div className="page wiki-topic-page">
      <Link to="/wiki" className="back"><ArrowLeft size={15} /> Wiki 目錄</Link>
      <div className="note-grid">
        <article className="note-body">
          <h1 className="wiki-h1">{topic.tag}</h1>
          <p className="lede">
            <span className="num">{topic.notes.length}</span> 篇筆記帶有這個標籤，日期 <span className="num">{span}</span>。
            {topic.forgotten > 0 && (
              <> 其中 <strong className="warn-text"><span className="num">{topic.forgotten}</span> 篇結論成立卻還沒套用</strong>。</>
            )}
          </p>
          <TypeMix topic={topic} />
          <div className="btn-row">
            <Link className="btn primary" to={`/?q=${encodeURIComponent(topic.tag)}`}>
              <Network size={15} /> 在星圖中查看
            </Link>
          </div>

          {TYPE_ORDER.filter((ty) => topic.byType[ty].length > 0).map((ty) => (
            <section key={ty} className="wiki-sec" aria-labelledby={`sec-${ty}`}>
              <h2 id={`sec-${ty}`}>
                <span className="dot" style={{ background: TYPE_META[ty].color }} aria-hidden />
                {TYPE_META[ty].label}
                <span className="num muted">{topic.byType[ty].length}</span>
              </h2>
              <ul className="wiki-entries">
                {topic.byType[ty].map((n) => <Entry key={n.id} note={n} />)}
              </ul>
            </section>
          ))}
        </article>

        <aside className="note-side">
          {topic.related.length > 0 && (
            <section className="side-block">
              <h2>相關主題</h2>
              <p className="muted small">在同一篇筆記裡一起出現的標籤，數字是共同出現的篇數。</p>
              <ol className="plain near">
                {topic.related.slice(0, 12).map((r) => (
                  <li key={r.tag}>
                    <Link to={`/wiki/${encodeURIComponent(r.tag)}`}>{r.tag}</Link>
                    <span className="num muted">{r.count}</span>
                  </li>
                ))}
              </ol>
            </section>
          )}

          <section className="side-block">
            <h2>延伸閱讀</h2>
            {topic.seeAlso.length > 0 ? (
              <>
                <p className="muted small">和本主題的筆記有人工連結，但沒有這個標籤。</p>
                <ul className="plain">
                  {topic.seeAlso.map((n) => (
                    <li key={n.id} className="see-also">
                      <TypeTag type={n.type} />
                      <Link to={`/note/${n.id}`}>{n.title}</Link>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="muted small">本主題的筆記沒有連到主題以外的筆記。</p>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}

function Entry({ note: n }: { note: Note }) {
  return (
    <li className="wiki-entry">
      <div className="wiki-entry-head">
        <Link to={`/note/${n.id}`} className="row-title">{n.title}</Link>
        <span className="num muted small">{n.date}</span>
      </div>
      <div className="tag-stack">
        <StatusTag status={n.status} />
        <ForgottenTag note={n} />
      </div>
      <p className="row-sum">{n.summary}</p>
    </li>
  );
}
