# 後端連接埠（Backend API v1）

Moon RAG 的網站本身是靜態頁面。上傳的文件預設由**瀏覽器內建模式**處理（在瀏覽器解析、存在 IndexedDB、字面檢索），不需要任何伺服器。

想要向量檢索、OCR、跨裝置保存，或讓上傳的文件以向量位置出現在星圖上時，可以接上自己的後端：**實作下面 6 個 API，在上傳頁的「後端」填入網址，網站就會改用它**。上傳、文件清單、問答頁的文件檢索都會走後端；筆記、星圖與模型呼叫（OpenRouter）不受影響。

- 前端的實作：`web/src/lib/backend.ts`（改規格時要和這份文件、`backend/server.py` 一起改）
- 範例後端：`backend/server.py`（只用 Python 標準函式庫，可以直接啟動）

## 快速試用

```bash
pip install pypdf                  # 只有讀 PDF 需要
python backend/server.py           # http://localhost:8790
```

打開網站的「上傳」→ 展開「後端」→ 填 `http://localhost:8790` → 連接。

部署者也可以在建置時預先接好：`VITE_BACKEND_URL=https://api.example.com npm run build`。使用者仍然可以在上傳頁中斷或換成別的後端。

## 共通規則

| 項目 | 規則 |
|---|---|
| 格式 | 回應一律是 JSON（UTF-8） |
| 錯誤 | 非 2xx 狀態碼，內容是 `{"error": "給使用者看的訊息"}`。訊息會原樣顯示在畫面上，請寫出原因與下一步 |
| 權杖 | 選用。使用者有填權杖時，每個請求都帶 `Authorization: Bearer <token>`；權杖錯誤回 `401` 或 `403` |
| CORS | 必須允許網站的來源，並允許 `Authorization`、`Content-Type` 標頭與 `GET, POST, DELETE, OPTIONS` 方法（瀏覽器會先送 `OPTIONS` 預檢） |
| HTTPS | 網站用 HTTPS 部署時，瀏覽器只允許連 HTTPS 的後端；`http://localhost` 是例外 |

## API

### `GET /health`

確認連線，並回報後端是什麼。不需要權杖。

```json
{ "name": "我的後端", "version": "1.0", "capabilities": ["semantic", "ocr"], "embedding_model": "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2" }
```

- `capabilities` 是自由填寫的字串清單，只會顯示在上傳頁，前端不依賴它。
- `embedding_model` 選填：後端用來產生文件向量的模型。只有和星圖的模型相同時（比對最後一段名稱，不分大小寫），網站才會使用文件的 `embedding`，見下方「讓文件出現在星圖上」。

### `GET /documents`

文件清單，**不含全文**。

```json
[
  { "id": "ab12", "name": "paper.pdf", "kind": "pdf", "size": 424964, "pages": 11, "chars": 41167, "added_at": "2026-12-11T15:54:20+00:00" }
]
```

| 欄位 | 型別 | 說明 |
|---|---|---|
| `id` | string | 後端自己決定，之後用在網址裡 |
| `name` | string | 檔名，會顯示在畫面與問答的出處 |
| `kind` | `"pdf"` ｜ `"docx"` ｜ `"text"` | 其他值會被當成 `text` |
| `size` | number | 原始檔案的位元組數 |
| `pages` | number | 頁數；沒有頁的格式給 0 |
| `chars` | number | 全文的字元數 |
| `added_at` | string | ISO 8601 時間，用來排序（新的在前） |
| `embedding` | number[] ｜ null | 選填。整份文件的向量，見「讓文件出現在星圖上」。清單也要帶這個欄位，星圖才不必逐一載入全文 |

### `POST /documents?name=<檔名>`

上傳一個檔案。**檔案內容原封不動放在 request body**（`Content-Type: application/octet-stream`，不是 multipart），檔名放在 query string（已做 URL 編碼）。

回應是這份文件加上 `text`（解析出來的全文）：

```json
{ "id": "ab12", "name": "paper.pdf", "kind": "pdf", "size": 424964, "pages": 11, "chars": 41167, "added_at": "…", "text": "Precise Zero-Shot Dense Retrieval…" }
```

不支援的格式回 `415`，解析不出文字回 `422`。支援哪些格式由後端決定，接上後端時網站不會先過濾副檔名。

### `GET /documents/{id}`

單一文件，含 `text`。格式與上傳的回應相同；找不到回 `404`。

網站用 `text` 做三件事：預覽、計算最相關的既有筆記、產生筆記草稿。

### `DELETE /documents/{id}`

刪除文件。成功回任意 JSON（例如 `{"ok": true}`）。

### `POST /search`

問答頁用來找出和問題最相符的段落。

請求：

```json
{ "query": "混合檢索的結果如何", "k": 4 }
```

回應（依相關度由高到低，最多 `k` 筆）：

```json
[
  { "doc_id": "ab12", "name": "paper.pdf", "page": 3, "text": "段落的文字…", "score": 0.82 }
]
```

| 欄位 | 說明 |
|---|---|
| `text` | 直接交給模型當作 context 的段落，長度由後端決定（建議 200 到 800 字） |
| `page` | 頁碼，從 1 開始；不知道就給 0 |
| `score` | 任意尺度的分數，只會顯示在畫面上，網站不會用它重新排序 |

怎麼切塊、用不用向量、要不要重排序，完全由後端決定。沒有相符的段落就回空陣列 `[]`。

## 讓文件出現在星圖上

上傳的文件會以**方形**出現在星圖上（只在使用者自己的瀏覽器，不會寫進 `atlas.json`）。位置有兩種算法：

| | 條件 | 怎麼算 | 外觀 |
|---|---|---|---|
| 向量位置 | 文件有 `embedding`，而且 `/health` 的 `embedding_model` 和星圖相同 | 文件向量對每篇筆記算餘弦相似度 | 實心方形 |
| 估計位置 | 其他情況（包含沒有後端的內建模式） | 字面比對找出最相符的筆記，再用它們的向量擴展 | 虛線空心方形 |

兩種都把文件擺在最相關的 4 篇筆記的加權中心（`web/src/lib/stars.ts`）。星圖的座標是 MDS 一次算好的，沒辦法直接加入新的點，所以這個位置是近似值；**相關度排行才是準的**，這和筆記的規則一樣。

要提供向量位置，後端需要做三件事：

1. 用**和星圖相同的嵌入模型**（目前是 `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2`，384 維；以 `atlas.json` 的 `model` 與 `dim` 為準）。
2. 文件切塊後各算一個正規化向量，再合成一個文件向量。範例後端的做法是「開頭 20 個切塊的平均」與「全部切塊的平均」各佔一半（`backend/server.py` 的 `doc_vector()`）。
3. 在 `/health` 回報 `embedding_model`，並在每份文件帶上 `embedding`。

模型不同時不要硬塞：維度剛好相同的向量比出來也沒有意義，網站會忽略它並改用估計位置。

### 向量位置有多準

`python pipeline/experiments/doc_embedding_check.py` 會下載筆記庫裡 12 篇有 arXiv 連結的論文原文，看每篇 PDF 的文件向量能不能在 32 篇筆記中找回自己的筆記：

| 合成方法 | 自己的筆記排第 1 名 | 排前 3 名 | MRR |
|---|---|---|---|
| 所有切塊取平均 | 7 / 12 | 10 / 12 | 0.709 |
| 開頭與全部各半（範例後端採用） | 9 / 12 | 10 / 12 | 0.807 |

長論文的參考文獻、表格、附錄會稀釋主題，而標題、摘要、前言都在開頭，所以讓開頭多佔一些比重。樣本只有 12 篇英文論文、筆記是中文摘要，屬於方向性證據；仍有 2 篇（ColBERT、Query2doc）排在第 10 名之後，所以向量位置比估計位置可靠，但不是保證正確。

範例後端在裝了 `sentence-transformers` 時會自動提供向量（啟動時就載入模型）：

```bash
pip install -r pipeline/requirements.txt   # 第一次執行會下載約 470 MB 的模型
python backend/server.py
```

## 還沒納入規格的事

這些目前仍由網站自己做，想搬到後端需要先擴充這份規格與 `lib/backend.ts`：

- 呼叫語言模型（問答、筆記草稿）：現在由瀏覽器直接呼叫 OpenRouter，key 由使用者自己填。
- 把文件變成正式筆記：星圖上的方形只是疊加顯示。要進 `atlas.json`、Wiki、簡報，仍然要走「草稿 → `content/` → `pipeline/build_atlas.py`」。
- 使用者帳號：規格只有一個共用權杖，沒有「每個人看到自己的文件」。
