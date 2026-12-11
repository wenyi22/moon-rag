// 把上傳的文件放上星圖。文件不是筆記、不在 atlas.json 裡，所以位置是在瀏覽器即時算出來的：
//   向量：後端回傳了和星圖同一個嵌入模型的向量 → 以餘弦相似度排序所有筆記。
//   估計：沒有向量（瀏覽器內建模式）→ 沿用文字查詢的做法，字面比對找起點再用筆記向量擴展。
// 兩種都把文件擺在「最相關的幾篇筆記」的加權中心。和筆記一樣，座標只負責擺放，相關度看排行。
import type { Atlas, Note } from "./atlas";
import type { BackendInfo } from "./backend";
import { cosine, rankByQuery, type Ranked } from "./rank";
import type { UploadedDoc } from "./uploads";

export interface DocStar {
  id: string;
  name: string;
  /** 0..1 的座標，與筆記的 x、y、z 同一個空間 */
  x: number;
  y: number;
  z: number;
  /** 文件對所有筆記的相關度排行 */
  ranked: Ranked[];
  /** true = 用後端提供的向量算的；false = 用字面比對估計的 */
  exact: boolean;
}

/** 位置取前幾名筆記的加權中心；權重用分數的 4 次方，讓最相關的那一篇拉力最大 */
const ANCHORS = 4;
const ESTIMATE_CHARS = 60000;

const modelName = (m: string) => m.split("/").pop()!.toLowerCase();

/** 後端的向量能不能和星圖直接比較：必須宣告同一個嵌入模型。維度相同但模型不同的向量比出來沒有意義。 */
export function sameModel(info: BackendInfo | null, atlas: Atlas): boolean {
  return !!info?.embeddingModel && modelName(info.embeddingModel) === modelName(atlas.model);
}

function rankByVector(vec: number[], notes: Note[]): Ranked[] {
  return notes
    .map((n) => {
      const s = cosine(vec, n.embedding);
      return { note: n, score: s, semantic: s };
    })
    .sort((a, b) => b.score - a.score);
}

/** id 決定的微小偏移：兩份內容相近的文件（或文件與筆記）才不會完全疊在一起 */
function jitter(id: string, axis: number): number {
  let h = 2166136261 ^ axis;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return (((h >>> 0) % 1000) / 1000 - 0.5) * 0.03;
}

const cache = new WeakMap<UploadedDoc, { notes: Note[]; exact: boolean; star: DocStar | null }>();

function toStar(doc: UploadedDoc, atlas: Atlas, usable: boolean): DocStar | null {
  const exact = usable && doc.embedding?.length === atlas.dim;
  const hit = cache.get(doc);
  if (hit && hit.notes === atlas.notes && hit.exact === exact) return hit.star;

  let ranked: Ranked[] = [];
  if (exact) ranked = rankByVector(doc.embedding!, atlas.notes);
  else if (doc.text) ranked = rankByQuery(doc.text.slice(0, ESTIMATE_CHARS), atlas.notes);

  let star: DocStar | null = null;
  if (ranked.length) {
    const top = ranked.slice(0, ANCHORS).map((r) => ({ n: r.note, w: Math.max(r.score, 0) ** 4 }));
    const sw = top.reduce((s, t) => s + t.w, 0) || 1;
    const at = (k: "x" | "y" | "z", i: number) => top.reduce((s, t) => s + t.n[k] * t.w, 0) / sw + jitter(doc.id, i);
    star = { id: doc.id, name: doc.name, x: at("x", 0), y: at("y", 1), z: at("z", 2), ranked, exact };
  }
  cache.set(doc, { notes: atlas.notes, exact, star });
  return star;
}

/** 可以放上星圖的文件。後端模式下還沒載入全文、也沒有向量的文件算不出位置，不會出現。 */
export function docStars(docs: UploadedDoc[], atlas: Atlas, info: BackendInfo | null): DocStar[] {
  const usable = sameModel(info, atlas);
  return docs.map((d) => toStar(d, atlas, usable)).filter((s): s is DocStar => s !== null);
}
