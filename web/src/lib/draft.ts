// 把上傳的文件整理成一篇筆記草稿（Markdown）。草稿只是起點：使用者下載後放進 content/，
// 仍然要經過 pipeline/build_atlas.py 的驗證才會出現在星圖上（content/ 是唯一的資料來源）。
import paperTpl from "../../../templates/paper.md?raw";
import experimentTpl from "../../../templates/experiment.md?raw";
import ideaTpl from "../../../templates/idea.md?raw";
import type { Note, NoteType } from "./atlas";

const TEMPLATES: Record<NoteType, string> = { paper: paperTpl, experiment: experimentTpl, idea: ideaTpl };
export const FOLDER: Record<NoteType, string> = { paper: "papers", experiment: "experiments", idea: "ideas" };

/** 送給模型的文件長度上限（字元）。超過時只取開頭，並在畫面上告知使用者。 */
export const DRAFT_CHARS = 24000;

export const DRAFT_SYSTEM = `你是 Moon RAG 研究星圖的筆記撰寫助理，把使用者上傳的文件整理成一篇筆記，使用繁體中文。
只輸出 Markdown 檔案的內容：第一行是 ---，不要加程式碼圍欄，也不要加任何說明。

規則：
- 完全依照模板的 frontmatter 欄位與段落結構，內文只用 ## 作為段落標題，3 到 5 個段落，每段最多 6 個條列或 4 句話。
- id：全小寫 kebab-case。論文是 <簡稱>-<年份>，實驗是 exp-<主題>，想法是 idea-<主題>，不可與既有筆記的 id 重複。
- summary 是一句話的結論，不是主題描述。
- tags：英文小寫 kebab-case，優先沿用「既有標籤」，最多 5 個。
- links：只填「既有筆記」中真正相關的 id，說不出關係就留空。
- status：論文固定 reference；實驗與想法依文件內容選 planned、running、validated 或 failed。applied_in 留空，由使用者自己填。
- 誠實規則：只寫文件裡確認得到的內容。文件沒有的數字、作者、年份、網址不要編造，寫不出來的欄位留空字串或刪掉該行。`;

export function draftPrompt(name: string, text: string, type: NoteType, notes: Note[], related: Note[]): string {
  const tags = [...new Set(notes.flatMap((n) => n.tags))].sort().join(", ");
  const existing = related.map((n) => `- ${n.id}：${n.title}｜${n.summary}`).join("\n");
  const ids = notes.map((n) => n.id).join(", ");
  return `今天的日期：${new Date().toISOString().slice(0, 10)}
筆記類型：${type}

模板：
${TEMPLATES[type]}

既有標籤：${tags}

既有筆記的 id（新 id 不可重複）：${ids}

和這份文件最相關的既有筆記（links 只能從這裡挑）：
${existing || "（沒有）"}

文件檔名：${name}
文件內容${text.length > DRAFT_CHARS ? `（只取前 ${DRAFT_CHARS} 字）` : ""}：
${text.slice(0, DRAFT_CHARS)}`;
}

/** 模型偶爾還是會包一層 \`\`\`：拿掉圍欄，並從第一個 --- 開始。 */
export function cleanDraft(raw: string): string {
  let s = raw.trim().replace(/^```[a-z]*\n/i, "").replace(/\n```$/, "").trim();
  const at = s.indexOf("---");
  if (at > 0) s = s.slice(at);
  return s + "\n";
}

export interface DraftMeta {
  id: string;
  type: string;
  problems: string[];
}

/** 下載前的初步檢查，只抓最常見的錯誤；完整規則以 python pipeline/build_atlas.py --check 為準。 */
export function checkDraft(md: string, notes: Note[]): DraftMeta {
  const problems: string[] = [];
  const m = md.replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) return { id: "", type: "", problems: ["缺少 --- frontmatter --- 區塊"] };

  const field = (k: string) => m[1].match(new RegExp(`^${k}:[ \\t]*(.*)$`, "m"))?.[1].trim().replace(/^["']|["']$/g, "") ?? "";
  const id = field("id");
  const type = field("type");
  const status = field("status");
  const ids = new Set(notes.map((n) => n.id));

  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id)) problems.push("id 必須是全小寫 kebab-case");
  else if (ids.has(id)) problems.push(`id「${id}」已經存在，請換一個`);
  if (!(type in FOLDER)) problems.push("type 必須是 paper、experiment 或 idea");
  if ((type === "paper") !== (status === "reference")) problems.push("論文用 status: reference，其他類型不可用");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(field("date"))) problems.push("date 格式必須是 YYYY-MM-DD");
  for (const k of ["title", "summary"]) if (!field(k)) problems.push(`缺少 ${k}`);
  if (!/^\[.*\S.*\]$/.test(field("tags"))) problems.push("tags 必須是非空清單，例如 [rag, embedding]");
  const links = field("links").replace(/^\[|\]$/g, "").split(",").map((s) => s.trim()).filter(Boolean);
  const bad = links.filter((l) => !ids.has(l));
  if (bad.length) problems.push(`links 指向不存在的 id：${bad.join("、")}`);
  if (!/^## /m.test(m[2])) problems.push("內文至少要有一個 ## 段落");

  return { id, type, problems };
}
