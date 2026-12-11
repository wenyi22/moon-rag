import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// base: "./" + HashRouter → 建置結果可以放在任何子路徑（GitHub Pages 的 /moon-rag/）
export default defineConfig({
  base: "./",
  plugins: [react()],
  // lib/draft.ts 以 ?raw 讀取 repo 根目錄的 templates/，dev server 需要允許讀取上一層
  server: { fs: { allow: [".."] } },
});
