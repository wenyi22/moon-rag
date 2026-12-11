// 在瀏覽器端把上傳的 PDF／Word（.docx）／純文字轉成文字。網站是靜態頁面，沒有後端，所以檔案不會離開這台電腦。
// pdf.js 與 fflate 都用動態 import：只有真的上傳檔案時才下載，不拖慢其他頁面。
export type DocKind = "pdf" | "docx" | "text";

export interface Extracted {
  kind: DocKind;
  text: string;
  /** PDF 的頁數；其他格式為 0 */
  pages: number;
  /** 每一頁在 text 中的起始位置（只有 PDF 有），用來回推段落所在頁碼 */
  pageStarts: number[];
}

/** 使用者看得懂、也知道下一步怎麼做的錯誤。 */
export class ExtractError extends Error {}

export const ACCEPT = ".pdf,.docx,.txt,.md";
export const MAX_BYTES = 150 * 1024 * 1024;

const CJK = "\\u3400-\\u9fff\\u3000-\\u303f\\uff00-\\uffef";

/** PDF 每一行結尾都是換行：中文行直接接起來，英文行補一個空白，並把行尾連字號接回去。 */
function joinLines(s: string): string {
  return s
    .replace(/([a-z])-\n(?=[a-z])/g, "$1")
    .replace(new RegExp(`([${CJK}])\\n+(?=[${CJK}])`, "g"), "$1")
    .replace(/\n+/g, " ")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

async function extractPdf(buf: ArrayBuffer, onProgress?: (done: number, total: number) => void): Promise<Extracted> {
  const [pdfjs, worker] = await Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;

  let pdf;
  try {
    pdf = await pdfjs.getDocument({
      data: buf,
      // 絕對網址：CMap 可能由 worker 下載，相對路徑會以 worker 檔案的位置為準
      cMapUrl: new URL(`${import.meta.env.BASE_URL}pdfjs/cmaps/`, document.baseURI).href,
      cMapPacked: true,
    }).promise;
  } catch (e) {
    const name = (e as Error).name;
    if (name === "PasswordException") throw new ExtractError("這份 PDF 有密碼保護，請先解除密碼再上傳。");
    throw new ExtractError("這個檔案不是有效的 PDF，或檔案已損壞。");
  }

  try {
    const parts: string[] = [];
    const pageStarts: number[] = [];
    let offset = 0;
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const content = await page.getTextContent();
      let raw = "";
      for (const item of content.items) {
        if (!("str" in item)) continue;
        raw += item.str;
        if (item.hasEOL) raw += "\n";
      }
      page.cleanup();
      const text = joinLines(raw);
      pageStarts.push(offset);
      parts.push(text);
      offset += text.length + 1;
      onProgress?.(p, pdf.numPages);
    }
    const text = parts.join("\n");
    if (text.replace(/\s/g, "").length < 20) {
      throw new ExtractError("這份 PDF 沒有文字層（可能是掃描檔或純圖片簡報），請先用 OCR 轉成可選取文字的 PDF。");
    }
    return { kind: "pdf", text, pages: pdf.numPages, pageStarts };
  } finally {
    void pdf.loadingTask.destroy();
  }
}

/** .docx 是 zip：解出 word/document.xml，每個段落（w:p）一行。表格儲存格與文字方塊也是段落，會一起取出。 */
async function extractDocx(buf: ArrayBuffer): Promise<Extracted> {
  const { unzipSync, strFromU8 } = await import("fflate");
  let xml: string;
  try {
    const files = unzipSync(new Uint8Array(buf), { filter: (f) => f.name === "word/document.xml" });
    const entry = files["word/document.xml"];
    if (!entry) throw new Error("no document.xml");
    xml = strFromU8(entry);
  } catch {
    throw new ExtractError("這個檔案不是有效的 Word 文件（.docx）。如果是 .pptx 或 .xlsx，請先另存成 PDF。");
  }

  const dom = new DOMParser().parseFromString(xml, "application/xml");
  const paragraphs: string[] = [];
  const walk = (node: Element, into: string[] | null) => {
    for (const el of Array.from(node.children)) {
      const tag = el.localName;
      if (tag === "Fallback") continue; // mc:Fallback 是文字方塊的舊版重複內容
      if (tag === "p") {
        const buf: string[] = [];
        walk(el, buf);
        const line = buf.join("").replace(/[ \t]+/g, " ").trim();
        if (line) paragraphs.push(line);
      } else if (tag === "t") {
        into?.push(el.textContent ?? "");
      } else if (tag === "tab") {
        into?.push(" ");
      } else if (tag === "br" || tag === "cr") {
        into?.push(" ");
      } else {
        walk(el, into);
      }
    }
  };
  walk(dom.documentElement, null);

  const text = paragraphs.join("\n");
  if (!text.trim()) throw new ExtractError("這份 Word 文件裡沒有文字內容。");
  return { kind: "docx", text, pages: 0, pageStarts: [] };
}

const startsWith = (bytes: Uint8Array, sig: number[]) => sig.every((b, i) => bytes[i] === b);

export async function extractFile(file: File, onProgress?: (done: number, total: number) => void): Promise<Extracted> {
  if (file.size === 0) throw new ExtractError("這個檔案是空的。");
  if (file.size > MAX_BYTES) throw new ExtractError(`檔案超過 ${MAX_BYTES / 1024 / 1024} MB，請先拆成較小的檔案。`);

  const buf = await file.arrayBuffer();
  const head = new Uint8Array(buf, 0, Math.min(8, buf.byteLength));
  const ext = file.name.toLowerCase().split(".").pop() ?? "";

  // 以檔案開頭的位元組判斷格式，副檔名打錯也能處理
  if (startsWith(head, [0x25, 0x50, 0x44, 0x46])) return extractPdf(buf, onProgress); // %PDF
  if (startsWith(head, [0x50, 0x4b])) return extractDocx(buf); // PK（zip）
  if (startsWith(head, [0xd0, 0xcf, 0x11, 0xe0])) {
    throw new ExtractError("這是舊版 Word 格式（.doc）或有密碼保護的文件。請用 Word 另存成 .docx 後再上傳。");
  }
  if (ext === "txt" || ext === "md") {
    const text = new TextDecoder("utf-8").decode(buf).replace(/\r\n/g, "\n").trim();
    if (!text) throw new ExtractError("這個檔案裡沒有文字內容。");
    return { kind: "text", text, pages: 0, pageStarts: [] };
  }
  throw new ExtractError("不支援這種檔案。請上傳 PDF、Word（.docx）、.txt 或 .md。");
}
