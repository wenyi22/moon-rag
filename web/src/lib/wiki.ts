// Wiki：把筆記依 tags 整理成「主題條目」。資料全部從 atlas 推導，不另外存檔，
// 所以新增筆記、重建 atlas 後，Wiki 會自動跟著更新（AGENTS.md「新增頁面」第 4 點）。
//
// 一個標籤 = 一個主題。條目內容由三種關係組成：
//   1. 收錄：帶有這個標籤的筆記（依類型分組）
//   2. 相關主題：在同一篇筆記裡一起出現的其他標籤（共現次數）
//   3. 延伸閱讀：收錄筆記的 links 指到、但本身沒有這個標籤的筆記
import { isForgotten, type Note, type NoteType } from "./atlas";
import { TYPE_ORDER } from "./meta";

export interface Topic {
  tag: string;
  notes: Note[]; // 依日期新到舊
  byType: Record<NoteType, Note[]>;
  forgotten: number;
  first: string; // 最早日期
  last: string; // 最新日期
}

export interface TopicDetail extends Topic {
  related: { tag: string; count: number }[]; // 共現次數高到低
  seeAlso: Note[]; // 被收錄筆記連到、但不在此主題裡的筆記
}

const byDateDesc = (a: Note, b: Note) => b.date.localeCompare(a.date);

function emptyByType(): Record<NoteType, Note[]> {
  return Object.fromEntries(TYPE_ORDER.map((t) => [t, [] as Note[]])) as Record<NoteType, Note[]>;
}

function makeTopic(tag: string, notes: Note[]): Topic {
  const sorted = [...notes].sort(byDateDesc);
  const byType = emptyByType();
  for (const n of sorted) byType[n.type].push(n);
  return {
    tag,
    notes: sorted,
    byType,
    forgotten: sorted.filter(isForgotten).length,
    first: sorted[sorted.length - 1].date,
    last: sorted[0].date,
  };
}

/** 全部主題，筆記數多到少；同數量依標籤字母排序，讓順序穩定。 */
export function buildTopics(notes: Note[]): Topic[] {
  const groups = new Map<string, Note[]>();
  for (const n of notes) {
    for (const t of n.tags) {
      const g = groups.get(t);
      if (g) g.push(n);
      else groups.set(t, [n]);
    }
  }
  return [...groups.entries()]
    .map(([tag, ns]) => makeTopic(tag, ns))
    .sort((a, b) => b.notes.length - a.notes.length || a.tag.localeCompare(b.tag));
}

/** 單一主題的完整條目；標籤不存在時回傳 undefined。 */
export function topicDetail(tag: string, notes: Note[]): TopicDetail | undefined {
  const members = notes.filter((n) => n.tags.includes(tag));
  if (members.length === 0) return undefined;

  const co = new Map<string, number>();
  for (const n of members) {
    for (const t of n.tags) if (t !== tag) co.set(t, (co.get(t) ?? 0) + 1);
  }
  const related = [...co.entries()]
    .map(([t, count]) => ({ tag: t, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));

  // links 是單向寫的，所以兩個方向都要看：成員連出去的，和連進成員的。
  const memberIds = new Set(members.map((n) => n.id));
  const seeAlso = notes
    .filter((n) => !memberIds.has(n.id))
    .filter((n) => n.links.some((id) => memberIds.has(id)) || members.some((m) => m.links.includes(n.id)))
    .sort(byDateDesc);

  return { ...makeTopic(tag, members), related, seeAlso };
}

/** 主題名稱比對：不分大小寫，連字號與空白視為相同（輸入「query expansion」也找得到）。 */
export function matchTopic(tag: string, q: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, "");
  return norm(tag).includes(norm(q));
}
