// copy-pdf-assets.mjs — 把 pdf.js 的 CMap 複製到 public/pdfjs/cmaps/（dev 與 build 前自動執行）
// 中日韓字型的 PDF 需要這些 CMap 才能取出文字；檔案來自 node_modules，不進 repo（見 .gitignore）。
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const from = join(web, "node_modules", "pdfjs-dist", "cmaps");
const to = join(web, "public", "pdfjs", "cmaps");

if (!existsSync(from)) {
  console.error("✗ 找不到 node_modules/pdfjs-dist/cmaps，請先執行 npm install");
  process.exit(1);
}
mkdirSync(to, { recursive: true });
cpSync(from, to, { recursive: true });
console.log("✓ 已複製 pdf.js CMap 到 public/pdfjs/cmaps/");
