# 即時翻譯優化報告

基線 `a54f4fd0cbf8821482bcf6e72e57434ff652f06f`。比較版本：VocaLume `ff2c6313e4add77a4a206c2e1d2bfa38400bb408`、Handy `da0efb5e43273ce8bd5901362079726b9843d62d`、LiveCaption 釘選版 `ab3dc63c4b907fcba44aef6a12e28c5230d54ae0`。

## 結論

- **LiveCaption 替換：no-go。** 後端解碼一段約 110 ms 以內，換模型不會讓字幕明顯變快。主要等待來自「整句說完才送出」，每段從開口到出字通常約 6–8 秒。
- **前端 6 項修正已實作。** 效果最大的是 P1：翻譯比說話慢時，原本整段說話期間都沒有譯文，現在會持續顯示。
- 尚未在真實 Chrome 或直播上測試。以下前端數字都來自模擬測試。

## 1. 兩個參考專案比較

| 項目 | VocaLume | Handy |
| --- | --- | --- |
| 用途 | 直播雙語字幕，桌面程式加擴充功能 | 按鍵說話後貼上文字，不是影片字幕工具 |
| 辨識管線 | `extension/offscreen.js`：Silero VAD 與工作佇列，預覽和正式結果分開 | `transcribe-cpp` 執行 GGUF 模型（`src-tauri/Cargo.toml`） |
| 模型分流 | 桌面端可選 Haas-ja、SenseVoice 等。純瀏覽器用 WebGPU Whisper tiny／base／small（`extension/speech-worker.js`） | `managers/transcription/policy.rs` 的 `live_decode` 依模型能力選串流、分段，或停止後整段解碼 |
| 翻譯 | 本機 PLaMo 3、HY-MT，或自選雲端服務 | 主要輸出原文，可選 LLM 後處理。沒有持續字幕翻譯流程 |
| 延遲作法 | 說話中先出預覽，`extension/preview-budget.mjs` 限制預覽用量。`extension/background.js` 的 `translateItem` 讓進行中的工作做完，只留最新的等待項 | 串流模型邊說邊出字。長音訊分段時以準確度優先 |
| 品質作法 | `desktop-app/src/pipeline/CaptionBoundary.ts` 依日文語尾、停頓和長度斷句。`SpeechLanguageStabilizer.ts` 穩定短句語言 | `audio_toolkit/vad/mod.rs` 在語音前後各保留 450 ms。`language_detection/policy.rs` 只在允許的語言中偵測 |
| 自身瓶頸 | 作者測試的語音結束到定稿延遲：中位數 835 ms、p95 1157 ms（`docs/archive/COMPARISON-LIVETRANSLATE.md`，20 句，不含擷取、VAD 和畫面）。架構大，耗電與記憶體需求較高 | 沒有給瀏覽器用的音訊串流介面。非串流模型要等分段或停止錄音 |
| 授權 | 原創部分限非商業使用，衍生版須在 README 與介面標示。`desktop-app` 保留上游 MIT。模型另計 | 程式為 MIT，模型授權各自不同 |
| 隱私 | 桌面本機模式不外送。純瀏覽器翻譯與雲端引擎會外送語音或文字（README「Privacy」） | 本機辨識。啟用雲端 LLM 後處理時會外送文字 |

借用的概念：

- VocaLume「做完進行中的翻譯，只留最新等待項」→ P1。
- VocaLume `extension/audio-worklet.js` 在沒有聲道時補靜音 → P4。
- Handy 的允許語言清單 → P3。

程式碼都是自行撰寫，沒有複製 VocaLume 的原始碼，避免把非商業條款帶進本專案。

## 2. 現況瓶頸證據

流程：影片音軌 → `public/live-caption-pcm.js`（16 kHz，每 64 ms 一包）→ `src/pages/background/voice.ts` → LiveCaption（VAD 斷句、SenseVoice 解碼）→ `src/pages/content/captions/index.ts` → Chrome Translator → 字幕框。內嵌播放器由最上層頁面代為翻譯。

下表的程式位置以基線為準。

| # | 瓶頸 | 證據 | 影響 |
| --- | --- | --- | --- |
| B1 | 翻譯慢於說話時，譯文不顯示，請求還會堆積 | `index.ts:161` 只接受最新一句。`translator.ts:86-90` 只在模型載入後檢查一次是否過期 | 每 500 ms 一句、每次翻譯 800 ms、共 10 句：說話期間顯示 0 句，10 句全送翻譯，停止後再等約 3 秒 |
| B2 | 新句一到，舊譯文就消失 | `index.ts:39` 以 `null` 清掉譯文 | 上述模擬的譯文空白時間為 100% |
| B3 | 語音的語言判斷超出模型支援範圍 | `translator.ts:24` 只在偵測不可靠時才看文字特徵 | 偵測器回報可靠的 `fr` 時，英文短句與「ナイス」都判成法文，可能要求下載不需要的語言包 |
| B4 | 沒有聲道時不送靜音 | `live-caption-pcm.js:8-9` 直接返回 | VAD 等不到靜音，最後一句不會送出 |
| B5 | 日文原文夾雜空白 | LiveCaption `clean_sense_voice_text` 只修頭尾 | 出現「昨日 の 配信 で 話し た」 |
| B6 | 無關的畫面變動會延後讀取 CC | `observer.ts:23-26` 每次變動都重新計時 | 旁邊元素每 50 ms 變動一次時，約 950 ms 才讀到字幕 |
| B7（後端） | 說完一段才有字幕 | LiveCaption `main.py` 的 `create_vad`：靜音 0.5 秒或滿 6 秒才斷句，沒有中途結果 | 見下表 |
| B8（後端） | 已辨識的語言沒有回傳 | `main.py` 算出 `recognized_lang`，但 `subtitle` 事件沒有這個欄位 | 前端只能從文字猜語言 |

`README.md` 記載直播走 LiveCaption、一般影片走 YouTube CC，且後端被要求停用逐字稿和雲端翻譯。B1–B3 影響兩條路徑（B3 只影響語音），B4、B5、B7、B8 只影響語音，B6 只影響 CC。

離線斷句量測，使用已安裝的模型、MacBook Pro M5、27.34 秒的合成日文語音，每組只跑一次：

| 靜音／最長（秒） | 段數 | 各段開頭到送出（秒） | 解碼（ms） |
| --- | ---: | --- | ---: |
| 0.5／6（現況） | 4 | 6.17、8.34、6.23、6.10 | 54–72 |
| 0.35／6 | 4 | 與現況相同 | 53–83 |
| 0.8／8 | 4 | 9.17、8.09、8.21、2.52 | 23–108 |
| 0.5／4 | 6 | 6.10、5.27、4.37、4.89、4.05、2.26 | 23–55 |
| 0.5／3 | 6 | 6.10、5.27、3.99、3.99、3.99、2.77 | 27–53 |

這是單一合成樣本，只能指出時間花在哪裡，不能代表真實直播。

## 3. 優先序優化建議（P1–P6 已實作）

| 順序 | 改了什麼 | 為何有效 | 風險 | 驗證 |
| --- | --- | --- | --- | --- |
| P1 翻譯排隊 | `translator.ts`：每個播放器同時只翻一句，另留最新一句等待。單句上限 10 秒，逾時就丟棄該模型實例。等待句輪到時重新取得實例。`index.ts`：以 `appliedRevision` 擋下較舊的結果 | 說話期間持續有譯文，請求不堆積，模型卡住後能自行恢復 | 會略過中間句。模型卡住時最多等 10 秒 | `live.test.ts`：慢翻譯、卡住、亂序、停止再開、多播放器 |
| P2 保留舊譯文 | `overlay.ts`：新譯文到達前保留舊譯文，0.4 秒後變淡 | 消除句子之間的空白 | 短暫看到舊譯文配新原文，以變淡區分 | `live.test.ts`：變淡標記、計時器與清除條件 |
| P3 限制語音語言 | `translator.ts`：語音模式先看文字，假名為日文、韓文字母為韓文、沒有漢字為英文 | 避免要求下載錯誤的語言包 | 純漢字或漢字夾英文仍交給 Chrome 判斷，可能誤判。更換辨識模型時要調整 | `live.test.ts`：可靠的 `fr` 偵測，CC 模式維持不變 |
| P4 補靜音 | `live-caption-pcm.js`：沒有聲道時寫入零樣本 | 讓 VAD 能送出最後一句 | 暫停期間仍約每 64 ms 送一包。若 Chrome 本來就送零值聲道，則沒有差別 | `pcm.test.ts` |
| P5 清除空白 | `background/voice.ts`：移除中日文字之間，以及它們與數字之間的空白 | 原文較好讀，翻譯輸入也較正常 | 有意義的空白也會消失。只用於語音 | `backend.test.ts`：日文、英文、韓文與數字 |
| P6 限制 CC 等待 | `observer.ts`：保留 120 ms 防抖，但最多等 300 ms | 避免畫面變動拖延字幕 | CC 翻譯次數可能增加，由 P1 限制 | `observer.test.ts` |

P1 另外處理了一個會顯示錯誤譯文的情況：最新一句不需翻譯、翻譯失敗或正在下載語言包時，也會更新 `appliedRevision`。否則較舊的句子晚一步完成，舊譯文會重新出現在新原文下方。

用同一組探針比較修改前後：

| 項目 | 修改前 | 修改後 |
| --- | ---: | ---: |
| 說話期間顯示的譯文（共 10 句） | 0 句 | 6 句 |
| 譯文空白時間 | 100% | 15% |
| 實際送出的翻譯 | 10 次 | 7 次 |
| 停止說話後到顯示最後一句 | 約 3000 ms | 測試確認在 1600 ms 內 |
| 沒有聲道時 1 秒送出的音訊包 | 0 包 | 15 包 |
| 畫面持續變動時讀到 CC | 約 950 ms | 250 ms |

本輪不做：

- **最長語段由 6 秒改為 4 秒**：合成樣本的等待較短，但段數由 4 增為 6，可能傷害翻譯。需先用真實直播比較。
- **縮短靜音門檻**：0.35 秒在樣本中沒有差別。
- **翻譯快取、串流翻譯、CC 滾動字幕重組**：目前沒有證據顯示它們是瓶頸。
- **改音訊傳輸格式**：每包編解碼約 0.01 ms，不值得改。

## 4. LiveCaption 替換評估

**建議：no-go，保留目前後端。** 本次沒有修改後端、本機服務或安裝腳本。

- 現有解碼已經很快。換成另一個非串流模型，仍要等整段說完。
- 目前安裝約 309 MB，且已能隨 Chrome 啟停。替換會增加安裝與維護成本。
- 沒有真實直播資料能證明其他方案較好。

| 方案 | 可能好處 | 成本與風險 | 授權 | 隱私 | 判定 |
| --- | --- | --- | --- | --- | --- |
| A. 保留 LiveCaption，只改前端 | 改善 B1–B6 | 每段開頭仍約等 6 秒 | README 標示 MIT，但釘選版沒有 LICENSE 檔，宜向作者確認。SenseVoice 權重另有授權 | 語音只送本機 | **go** |
| B. 自建 sherpa-onnx 小型後端，沿用現有啟動方式 | 可回傳語言、說話中先出預覽、可換模型 | 需改安裝腳本與後端，並自行維護預覽和斷句 | sherpa-onnx 為 Apache-2.0，模型逐一確認 | 留在本機 | 下一案首選原型 |
| C. 改接 VocaLume | 已有預覽與日文斷句 | 需安裝大型桌面程式，並串接非公開協定 | 限非商業，有標示義務 | 本機模式不外送 | no-go |
| D. 改接 Handy | 模型選擇多 | 沒有音訊串流服務介面，須改寫程式 | 程式 MIT，模型各異 | 本機辨識 | no-go，可參考引擎 |
| E. Chrome 裝置端語音辨識 | 可能免裝後端，草案支援中途結果與音軌輸入 | 日文品質、多格並行和長時間穩定性未知 | 使用瀏覽器內建服務 | 必須設定 `processLocally: true`，否則可能遠端處理 | 核准瀏覽器測試後再做原型 |
| F. 擴充功能內建 WebGPU Whisper | 免本機後端 | 首次下載大，會與影片搶 GPU | Whisper small 在 Handy 目錄標為 Apache-2.0 | 可留在本機 | no-go |

模型初選可參考 Handy `src-tauri/src/catalog/catalog.json` 的 FLEURS 日文錯誤率（Q8，越低越好）：

| 模型 | 錯誤率 | 目錄標示的授權 |
| --- | ---: | --- |
| Fun-ASR-MLT-Nano | 2.10 | other |
| Cohere Transcribe 2 nano | 4.57 | Apache-2.0 |
| Whisper large-v3-turbo | 4.82 | MIT |
| SenseVoice Small（現用系列） | 7.63 | other |
| Whisper small | 12.81 | Apache-2.0 |
| Nemotron 3.5 串流 | 13.52 | other |

這是朗讀資料，不能代表遊戲音效、歌唱或快語速直播。標為 `other` 的模型須另查條款。

重新評估為 go 的門檻（方案 B 或 E，三項同時成立，數值為本報告的建議）：

1. 使用至少 30 分鐘、已取得授權的真實直播音訊，包含日、英、韓、背景音樂和多人說話。
2. 首次原文的 p95 在 3 秒以內，且正式原文的字元錯誤率不高於現況。
3. 四格同時執行 60 分鐘，沒有中斷或持續積壓，並確認語音沒有外送。

後端變更須另案核准。

## 5. 驗證與限制

```sh
npx vitest run --config vitest.audio-lock.config.ts
npx tsc --noEmit && npx tsc --noEmit -p tsconfig.audio-lock.tests.json
npx vite build --config vite.config.chrome.ts
```

尚未驗證：真實 Chrome 的翻譯延遲與品質、變淡效果的實際觀感、影片暫停時的真實音訊輸入、四格同時翻譯。核准瀏覽器測試後，建議用 YouTube 直播一格與 Holodex 四格各跑 10 分鐘，記錄語段到原文、語段到譯文的 p50／p95，以及略過的句數。

外部資料：[Chrome Translator API](https://developer.chrome.com/docs/ai/translator-api)、[MDN Translator.translate](https://developer.mozilla.org/en-US/docs/Web/API/Translator/translate)、[Web Speech API 草案](https://webaudio.github.io/web-speech-api/)。
