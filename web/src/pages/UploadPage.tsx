// 上傳：在瀏覽器端解析 PDF／Word，找出相關的既有筆記，並可請模型整理成筆記草稿。
// 文件只存在這台瀏覽器（lib/uploads.ts）；草稿下載後放進 content/ 才會成為正式筆記。
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Check, Copy, Download, FilePlus2, FileText, Loader2, MapPin, MessageSquare, Server, Trash2, Upload, X } from "lucide-react";
import { REPO_URL } from "../components/Layout";
import ModelSettings from "../components/ModelSettings";
import { TypeTag } from "../components/Tags";
import { useAtlas, type NoteType } from "../lib/atlas";
import { checkDraft, cleanDraft, DRAFT_CHARS, DRAFT_SYSTEM, draftPrompt, FOLDER } from "../lib/draft";
import { BackendError } from "../lib/backend";
import { ACCEPT, ExtractError } from "../lib/extract";
import { TYPE_META, TYPE_ORDER } from "../lib/meta";
import { chat, useModelSettings } from "../lib/openrouter";
import { rankByQuery } from "../lib/rank";
import { sameModel } from "../lib/stars";
import { addFile, connectBackend, KIND_LABEL, loadText, removeDoc, useUploads, type UploadedDoc } from "../lib/uploads";

const RELATED_K = 8;
const PREVIEW_CHARS = 3000;
// 相關筆記只用文件開頭計算：摘要與前言最能代表主題，也讓大檔案不卡畫面
const RELATED_CHARS = 60000;

interface Job {
  id: number;
  name: string;
  /** 解析進度文字；有 error 時代表失敗 */
  progress: string;
  error?: string;
}

const fmtSize = (b: number) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const docMeta = (d: UploadedDoc) =>
  [KIND_LABEL[d.kind], d.pages ? `${d.pages} 頁` : "", `${d.chars.toLocaleString()} 字`, fmtSize(d.size)].filter(Boolean).join(" · ");

export default function UploadPage() {
  const { notes } = useAtlas();
  const { docs, ready, persistent, backend, error } = useUploads();
  const [removeError, setRemoveError] = useState("");
  const [jobs, setJobs] = useState<Job[]>([]);
  const [over, setOver] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  const current = docs.find((d) => d.id === selected) ?? docs[0];
  const patch = (id: number, next: Partial<Job>) => setJobs((js) => js.map((j) => (j.id === id ? { ...j, ...next } : j)));

  async function handle(files: FileList | File[]) {
    // 一次處理一個檔案：大型 PDF 很吃記憶體
    for (const file of Array.from(files)) {
      const id = ++seq.current;
      setJobs((js) => [...js, { id, name: file.name, progress: backend ? "上傳到後端中" : "讀取中" }]);
      try {
        setSelected(await addFile(file, (done, total) => patch(id, { progress: `解析中 ${done} / ${total} 頁` })));
        setJobs((js) => js.filter((j) => j.id !== id));
      } catch (e) {
        const known = e instanceof ExtractError || e instanceof BackendError;
        patch(id, { error: known ? e.message : `解析失敗：${(e as Error).message}` });
      }
    }
  }

  return (
    <div className="page upload-page">
      <header className="page-head">
        <h1>上傳文件</h1>
        <p className="muted">
          把 PDF 或 Word 丟進來，看它和現有 {notes.length} 篇筆記的關係、對它提問，或整理成筆記草稿。
          {backend
            ? `目前接上了後端：文件會上傳到 ${backend.url}，由它解析、保存與檢索。提問或產生草稿時，還會把文字送給 OpenRouter 上的模型。`
            : "文件只在這台瀏覽器解析與保存；提問或產生草稿時，才會把文字送給 OpenRouter 上的模型。"}
        </p>
      </header>

      <label
        className={`dropzone${over ? " over" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); void handle(e.dataTransfer.files); }}
      >
        <input
          ref={input}
          className="sr-only"
          type="file"
          accept={backend ? undefined : ACCEPT}
          multiple
          onChange={(e) => { if (e.target.files) void handle(e.target.files); e.target.value = ""; }}
        />
        <Upload size={22} aria-hidden />
        <span className="dropzone-main">把檔案拖到這裡，或點一下選擇檔案</span>
        <span className="muted small">
          {backend ? "支援哪些格式由後端決定，可以一次選多個" : "PDF、Word（.docx）、.txt、.md，可以一次選多個"}
        </span>
      </label>

      <BackendPanel />

      {jobs.length > 0 && (
        <ul className="jobs" aria-live="polite">
          {jobs.map((j) => (
            <li key={j.id} className={j.error ? "job failed" : "job"} role={j.error ? "alert" : undefined}>
              {j.error ? <X size={16} aria-hidden /> : <Loader2 size={16} className="spin" aria-hidden />}
              <span className="job-name">{j.name}</span>
              <span className="job-msg">{j.error ?? j.progress}</span>
              {j.error && (
                <button className="icon-btn" onClick={() => setJobs((js) => js.filter((x) => x.id !== j.id))} aria-label={`關閉「${j.name}」的錯誤訊息`}>
                  <X size={16} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {(error || removeError) && <p className="error" role="alert">{error || removeError}</p>}

      {!backend && !persistent && (
        <p className="notice" role="status">這個瀏覽器不允許保存資料（例如隱私模式），上傳的文件會在關閉分頁後消失。</p>
      )}

      {ready && !error && docs.length === 0 && jobs.length === 0 && (
        <p className="upload-empty muted">
          還沒有上傳任何文件。上傳後可以到<Link to="/ask">問答</Link>直接對文件提問，回答會標示出自哪一份文件的第幾頁。
        </p>
      )}

      {docs.length > 0 && (
        <>
          <section className="doc-section" aria-label="已上傳的文件">
            <h2 className="doc-section-h">已上傳 <span className="num muted">{docs.length}</span></h2>
            <ul className="doc-list">
              {docs.map((d) => (
                <li key={d.id} className={d.id === current?.id ? "doc-row on" : "doc-row"}>
                  <button className="doc-pick" onClick={() => setSelected(d.id)} aria-current={d.id === current?.id}>
                    <FileText size={16} aria-hidden />
                    <span className="doc-name">{d.name}</span>
                    <span className="doc-meta num">{docMeta(d)}</span>
                  </button>
                  <button
                    className="icon-btn"
                    onClick={() => { setRemoveError(""); removeDoc(d.id).catch((e: Error) => setRemoveError(`「${d.name}」沒有刪除：${e.message}`)); }}
                    aria-label={`刪除「${d.name}」`}
                    title={backend ? "從後端刪除" : "從這台瀏覽器刪除"}
                  >
                    <Trash2 size={16} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
          {current && <DocLoader key={current.id} doc={current} />}
        </>
      )}
    </div>
  );
}

/** 連接後端（選用）。沒接時網站用瀏覽器內建模式；接上後，上傳、清單、檢索都改走後端（規格見 docs/backend-api.md）。 */
function BackendPanel() {
  const atlas = useAtlas();
  const { backend, info, error, ready } = useUploads();
  const [url, setUrl] = useState(backend?.url ?? "");
  const [token, setToken] = useState(backend?.token ?? "");
  const busy = !!backend && !ready;

  function connect(e: React.FormEvent) {
    e.preventDefault();
    void connectBackend({ url, token });
  }

  return (
    <details className="backend" open={!!backend || undefined}>
      <summary>
        <Server size={15} aria-hidden />
        <span>後端</span>
        <span className={`backend-state${backend && info ? " on" : ""}${backend && error ? " bad" : ""}`}>
          {!backend ? "未連接，使用瀏覽器內建模式" : busy ? "連線中" : info ? `已連接 ${info.name}${info.version ? ` ${info.version}` : ""}` : "連線失敗"}
        </span>
      </summary>
      <form className="backend-form" onSubmit={connect}>
        <p className="muted small">
          想要向量檢索、OCR 或跨裝置保存，可以接上自己的後端：只要實作{" "}
          <a href={`${REPO_URL}/blob/main/docs/backend-api.md`} target="_blank" rel="noreferrer">6 個 API</a>
          ，填入網址就能用。範例實作在 <code>backend/server.py</code>。
        </p>
        <div className="backend-row">
          <label className="field">
            <span>後端網址</span>
            <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://localhost:8790" required spellCheck={false} />
          </label>
          <label className="field">
            <span>存取權杖（選填）</span>
            <input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" spellCheck={false} />
          </label>
        </div>
        {info && info.capabilities.length > 0 && (
          <p className="small backend-caps">
            <span className="muted">後端宣告的能力</span>
            {info.capabilities.map((c) => <code key={c}>{c}</code>)}
          </p>
        )}
        {info && (
          <p className="small muted">
            {sameModel(info, atlas)
              ? "後端的文件向量和星圖用同一個嵌入模型，上傳的文件會以精確位置出現在星圖上。"
              : info.embeddingModel
                ? `後端的嵌入模型是 ${info.embeddingModel}，和星圖的 ${atlas.model.split("/").pop()} 不同，向量無法直接比較，星圖改用估計位置。`
                : "後端沒有提供文件向量，星圖上的位置改用字面比對估計。"}
          </p>
        )}
        <div className="btn-row">
          <button className="btn" disabled={busy}>
            {busy && <Loader2 size={16} className="spin" />} {backend ? "重新連線" : "連接"}
          </button>
          {backend && (
            <button type="button" className="btn" onClick={() => void connectBackend(null)}>中斷，改回內建模式</button>
          )}
        </div>
      </form>
    </details>
  );
}

/** 後端模式的清單不含全文：選到文件時才載入。 */
function DocLoader({ doc }: { doc: UploadedDoc }) {
  const [error, setError] = useState("");
  useEffect(() => {
    if (doc.text === null) loadText(doc.id).catch((e: Error) => setError(e.message));
  }, [doc.id, doc.text]);

  if (doc.text !== null) return <DocDetail doc={doc} text={doc.text} />;
  return (
    <div className="doc-detail">
      <h2 className="doc-title">{doc.name}</h2>
      {error ? <p className="error" role="alert">文字沒有載入：{error}</p> : <p className="muted" aria-busy="true">從後端載入文字…</p>}
    </div>
  );
}

function DocDetail({ doc, text }: { doc: UploadedDoc; text: string }) {
  const atlas = useAtlas();
  const { notes } = atlas;
  const { info } = useUploads();
  // 有後端向量、而且模型和星圖相同時，星圖用精確位置；否則用估計位置（lib/stars.ts）
  const onMap = sameModel(info, atlas) && doc.embedding?.length === atlas.dim;
  const settings = useModelSettings();
  const [type, setType] = useState<NoteType>("paper");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [full, setFull] = useState(false);

  const related = useMemo(() => rankByQuery(text.slice(0, RELATED_CHARS), notes).slice(0, RELATED_K), [text, notes]);
  const meta = useMemo(() => (draft ? checkDraft(draft, notes) : null), [draft, notes]);

  async function generate(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (!settings.key.trim()) return setError("請先填入 OpenRouter API key。");
    settings.persist();
    setBusy(true);
    try {
      const reply = await chat({
        key: settings.key,
        model: settings.model,
        system: DRAFT_SYSTEM,
        user: draftPrompt(doc.name, text, type, notes, related.map((r) => r.note)),
        maxTokens: 1600,
      });
      if (!reply.trim()) throw new Error("模型沒有回傳內容，換一個模型試試");
      setDraft(cleanDraft(reply));
    } catch (err) {
      setError(`草稿沒有產生：${(err as Error).message}。`);
    } finally {
      setBusy(false);
    }
  }

  const fileName = `${meta?.id || "draft"}.md`;
  const folder = FOLDER[meta && meta.type in FOLDER ? (meta.type as NoteType) : type];

  function download() {
    const url = URL.createObjectURL(new Blob([draft], { type: "text/markdown;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(draft);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setError("瀏覽器不允許寫入剪貼簿，請直接在文字框裡全選複製。");
    }
  }

  return (
    <div className="note-grid doc-detail">
      <div className="note-body">
        <h2 className="doc-title">{doc.name}</h2>
        <p className="muted small num">{[docMeta(doc), doc.remote ? "" : `${doc.sentences.length.toLocaleString()} 句`, doc.addedAt && `${doc.addedAt.slice(0, 10)} 上傳`].filter(Boolean).join(" · ")}</p>

        <form className="draft-form" onSubmit={generate}>
          <h3>整理成筆記草稿</h3>
          <p className="muted small">
            模型會依 templates/ 的模板撰寫，並從右側的相關筆記裡挑 links。
            {text.length > DRAFT_CHARS && `這份文件有 ${text.length.toLocaleString()} 字，只會送出前 ${DRAFT_CHARS.toLocaleString()} 字。`}
          </p>
          <div className="seg draft-type" role="group" aria-label="筆記類型">
            {TYPE_ORDER.map((t) => (
              <button key={t} type="button" className={t === type ? "on" : ""} aria-pressed={t === type} onClick={() => setType(t)}>
                {TYPE_META[t].label}
              </button>
            ))}
          </div>
          <ModelSettings settings={settings} />
          <button className="btn primary" disabled={busy}>
            {busy ? <Loader2 size={16} className="spin" /> : <FilePlus2 size={16} />} {busy ? "撰寫中" : draft ? "重新產生草稿" : "產生草稿"}
          </button>
        </form>

        {error && <p className="error" role="alert">{error}</p>}

        {draft && meta && (
          <section className="draft-out" aria-live="polite">
            <label className="field">
              <span>草稿（可以直接修改）</span>
              <textarea className="draft-text" value={draft} onChange={(e) => setDraft(e.target.value)} rows={18} spellCheck={false} />
            </label>
            {meta.problems.length > 0 ? (
              <div className="problems" role="status">
                <p>存檔前需要修正 {meta.problems.length} 個地方：</p>
                <ul>{meta.problems.map((p) => <li key={p}>{p}</li>)}</ul>
              </div>
            ) : (
              <p className="draft-ok small"><Check size={14} aria-hidden /> 格式通過初步檢查。內容是模型整理的，請對照原文核對後再存檔。</p>
            )}
            <div className="btn-row">
              <button className="btn" onClick={download}><Download size={16} /> 下載 {fileName}</button>
              <button className="btn" onClick={() => void copy()}>
                {copied ? <Check size={16} /> : <Copy size={16} />} {copied ? "已複製" : "複製"}
              </button>
            </div>
            <p className="muted small">
              存到 <code>content/{folder}/{fileName}</code>，再執行 <code>python pipeline/build_atlas.py</code>，筆記才會出現在星圖上。
            </p>
          </section>
        )}

        <section className="doc-preview">
          <h3>擷取到的文字</h3>
          <pre className="doc-text" tabIndex={0}>{full ? text : text.slice(0, PREVIEW_CHARS)}{!full && text.length > PREVIEW_CHARS && "…"}</pre>
          {text.length > PREVIEW_CHARS && (
            <button className="btn" onClick={() => setFull(!full)}>{full ? "只顯示開頭" : `顯示全部 ${text.length.toLocaleString()} 字`}</button>
          )}
        </section>
      </div>

      <aside className="note-side">
        <section className="side-block">
          <h2>最相關的筆記</h2>
          {related.length ? (
            <ol className="plain related">
              {related.map((r) => (
                <li key={r.note.id}>
                  <Link to={`/note/${r.note.id}`}>{r.note.title}</Link>
                  <span className="related-meta">
                    <TypeTag type={r.note.type} />
                    <span className="num muted" title="0.5 × 字面 + 0.5 × 語意">{r.score.toFixed(2)}</span>
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="muted small">這份文件和現有筆記沒有共同的字詞。</p>
          )}
        </section>
        <section className="side-block">
          <h2>在星圖上的位置</h2>
          <p className="muted small">
            {related.length === 0
              ? "和現有筆記沒有共同的字詞，算不出位置，所以不會出現在星圖上。"
              : onMap
                ? "後端提供了和星圖相同模型的向量，這份文件會以實心方形出現在精確位置。"
                : "這份文件會以虛線方形出現在估計的位置：靠近字面最相符的幾篇筆記。"}
          </p>
          {related.length > 0 && <Link className="btn" to={`/?doc=${encodeURIComponent(doc.id)}`}><MapPin size={16} /> 在星圖上看</Link>}
        </section>
        <section className="side-block">
          <h2>對這份文件提問</h2>
          <p className="muted small">問答頁會同時檢索筆記與上傳的文件，回答會標示文件與頁碼。</p>
          <Link className="btn" to="/ask"><MessageSquare size={16} /> 前往問答</Link>
        </section>
      </aside>
    </div>
  );
}
