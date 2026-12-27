## Holodex Plus 播放器翻譯

在桌面版 Chrome 載入 `dist_chrome`，更新後重新整理 YouTube、Twitch 或 Holodex。按播放器 CC 旁的翻譯圖示依序切換：開啟翻譯、即時字幕、多人聲辨識翻譯、關閉翻譯。按鈕提示會寫出目前階段。新版 Holodex 嵌入播放器的翻譯鍵在右上角，YouTube 一般播放頁則在右下角。Twitch 播放頁與 Holodex 的 Twitch 播放器，翻譯鍵都在右下控制群組的最左側，一律使用本機 LiveCaption。每支影片預設關閉，沒有啟用時不顯示翻譯或下載提示。按鈕可在擴充功能選項中隱藏。

- 直播和沒有 CC 的影片會擷取所選播放器的音軌。按翻譯鍵會先連接本機 `127.0.0.1:8000` 的 LiveCaption，若服務尚未啟動，macOS 版 Chrome 會透過本機啟動程式啟動後端。受保護或禁止擷取的影片無法使用此模式。
- 有 CC 的一般影片使用 YouTube 字幕，不需要 LiveCaption。同一按鈕可再切到即時字幕，有 CC 也改用語音，需要 LiveCaption。若按下按鈕時正在播放片頭廣告，會等廣告結束再開始。
- 預設翻成繁體中文。原文自動偵測，短句會參考文字特徵與同一播放器的前一句語言。無法判定或與目標語言相同時只顯示原文。目標語言可在擴充功能選項更改，重新整理後生效。
- 首次使用時，若 Chrome 仍允許由播放器的點擊啟動下載，會自動下載所需語言包。否則請按字幕框的「下載語言包」。下載時會顯示進度並持續更新原文，完成後直接翻譯最新一句。連續 30 秒沒有進度時，請確認網路連線後按「重試」。
- 新譯文出現前會保留前一句譯文並變淡。翻譯跟不上說話速度時，可能略過中間的句子，優先翻譯最新一句。

Holodex 多視窗可在各播放器獨立開關。在縮圖右上角按翻譯鍵，會開始播放該格並在影片就緒後翻譯。再按一次進入即時字幕，第三次進入多人聲辨識翻譯，第四次關閉翻譯，影片繼續播放。小視窗有譯文時，原文最多顯示兩行。

語音只送往本機 LiveCaption，擴充功能要求後端停用逐字稿儲存和雲端翻譯。翻譯預設使用 Chrome 內建語言包。

選項中的「本機辨識引擎」可改選 Whisper small（約 190 MB，MIT）或 Whisper large-v3-turbo（約 574 MB，MIT）。Apple Silicon 優先使用 Metal，無法使用時退回 CPU 並在設定頁標示。Intel Mac 會標示 Whisper 不可用，SenseVoice 仍可使用。「翻譯模型」可改選 Hy-MT3 1.8B（約 1.35 GB，Apache-2.0）。llama.cpp b13680（約 18 MB，MIT）由終端機安裝程式放好，安裝時在終端機試跑一次並記下結果。選擇引擎時再檢查一次，不由瀏覽器啟動的後端下載執行檔。翻譯或辨識進行中只讀這份結果，不會第一次載入尚未檢查的元件。檔案若帶隔離標記，不會啟動，並提示重跑安裝指令。CC 與語音原文都走同一套翻譯選擇；選了本機模型卻無法使用時，只顯示原文與原因，不會改回瀏覽器翻譯。多人聲辨識翻譯使用 sherpa-onnx 的 pyannote segmentation 3.0（MIT）與 3D-Speaker CAM++（Apache-2.0），只分析該格自己的音軌。畫面上以 ① 這類短編號標示推測的說話者，編號不是身分確認。未選擇新引擎、也未切到多人聲時，行為與先前相同。已安裝 LiveCaption 的使用者需重跑安裝指令，並重新整理播放頁和設定頁。模型檔不會在安裝時下載，請在設定頁展開「本機模型」後再下載。

### 首次設定 LiveCaption

若尚未安裝，按字幕框的「設定 LiveCaption」或展開擴充功能選項的「設定 LiveCaption 語音翻譯」。在 macOS 上先安裝 [uv](https://docs.astral.sh/uv/getting-started/installation/)，再依設定頁指示下載安裝程式，執行含有當前擴充功能 ID 的指令。變更擴充功能 ID 後需重新執行。其他平台可按 [LiveCaption 文件](https://github.com/begin0808/LiveCaption#readme) 自行安裝並啟動預設連接埠的後端。

安裝程式將 Python 環境、LiveCaption 與辨識模型放在 `~/Library/Application Support/Holodex-Plus/LiveCaption`，並向 Google Chrome 註冊 `net.holodex_plus.livecaption`。Chrome 只在使用語音翻譯時啟動它，並在最後一個播放器停止翻譯時關閉。已自行啟動的服務不受影響。解除安裝時，先停止翻譯，再移除上述目錄與 `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/net.holodex_plus.livecaption.json`。

---

<div align="center">
<img src="public/icon-128.png" alt="logo"/>
<h1> Minimalist Chrome/Firefox Extension Boilerplate with<br/>React + Vite + TypeScript + TailwindCSS</h1>

<h5>
This template repository is a side product of my Chrome Extension <a target="_blank" rel="noopener noreferrer" href="https://chrome.google.com/webstore/detail/supatabs/icbcnjlaegndjabnjbaeihnnmidbfigk">Supatabs</a>.
<br />
If you tend to have tons of tabs open, or are a OneTab user, make sure to check it out <a target="_blank" rel="noopener noreferrer" href="https://chrome.google.com/webstore/detail/supatabs/icbcnjlaegndjabnjbaeihnnmidbfigk">here</a>!
</h5>

<h5>Supatabs is an example and showcase of what you can develop with this template. (anything you want, really 🚀)</h5>

</div>

## Table of Contents

- [Intro](#intro)
- [Features](#features)
- [Usage](#usage)
  - [Getting Started](#gettingStarted) 
  - [Customization](#customization)
  - [Publish](#publish)
- [Tech Docs](#tech)
- [Credit](#credit)
- [Contributing](#contributing)


## Intro <a name="intro"></a>
This boilerplate is meant to be a minimal quick start for creating chrome/firefox extensions using React, Typescript and Tailwind CSS.

It includes all possible pages such as **new tab**, **dev panel**, **pop up**, etc., as well as corresponding manifest settings by default.
You will likely have to customize/delete some of the pages (see docs below).

You can build dist files for both Chrome and Firefox with manifest v3.

If you are looking for a React focused way to access the local storage, I also implemented a chrome local/sync storage hook. The hook works
well with this template. [Check it out here](https://gist.github.com/JohnBra/c81451ea7bc9e77f8021beb4f198ab96).

## Features <a name="features"></a>
- [React 18](https://reactjs.org/)
- [TypeScript](https://www.typescriptlang.org/)
- [Tailwind CSS](https://tailwindcss.com/)
- [i18n (optional)](https://developer.chrome.com/docs/extensions/reference/api/i18n)
- [ESLint](https://eslint.org/)
- [Chrome Extension Manifest Version 3](https://developer.chrome.com/docs/extensions/mv3/intro/)
- [Github Action](https://github.com/JohnBra/vite-web-extension/actions/workflows/ci.yml) to build and zip your extension (manual trigger)

## Usage <a name="usage"></a>

### Getting Started <a name="gettingStarted"></a>

#### Developing and building
This template comes with build configs for both Chrome and Firefox. Running
`dev` or `build` commands without specifying the browser target will build
for Chrome by default.

1. Clone this repository or click "Use this template"
2. Change `name` and `description` in `manifest.json`
3. Run `yarn` or `npm i` (check your node version >= 16)
4. Run `yarn dev[:chrome|:firefox]`, or `npm run dev[:chrome|:firefox]`

Running a `dev` command will build your extension and watch for changes in the 
source files. Changing the source files will refresh the corresponding 
`dist_<chrome|firefox>` folder.

To create an optimized production build, run `yarn build[:chrome|:firefox]`, or
`npm run build[:chrome|:firefox]`.

#### Load your extension
For Chrome
1. Open - Chrome browser
2. Access - [chrome://extensions](chrome://extensions)
3. Tick - Developer mode
4. Find - Load unpacked extension
5. Select - `dist_chrome` folder in this project (after dev or build)

For Firefox
1. Open - Firefox browser
2. Access - [about:debugging#/runtime/this-firefox](about:debugging#/runtime/this-firefox)
3. Click - Load temporary Add-on
4. Select - any file in `dist_firefox` folder (i.e. `manifest.json`) in this project (after dev or build)

### Customization <a name="customization"></a>

#### Adding / removing pages
The template includes **all** of the extension pages (i.e. New Tab, Dev Panel, Popup, etc.).
You will likely have to customize it to fit your needs.

E.g. you don't want the newtab page to activate whenever you open a new tab:
1. remove the directory `newtab` and its contents in `src/pages`
2. remove `chrome_url_overrides: { newtab: 'src/pages/newtab/index.html' },` in `manifest.json`

If you need to declare pages in addition to the manifest pages, e.g. a custom `app` page, create a 
new folder in the `pages` directory and add the corresponding `.html`, `.tsx` and `.css` 
files (see `options/*` for an example to copy). Then include the root html in the `vite.config.base.ts` 
file under `build.rollupOptions.input` like so:

```typescript
// ...
build: {
   rollupOptions: {
      input: {
         app: resolve(pagesDir, "app", "index.html"),
      },
      output: {
         entryFileNames: (chunk) => `src/pages/${chunk.name}/index.js`,
      },
   },
}
// ...
```

#### Styling
CSS files in the `src/pages/*` directories are not necessary. They are left in there in case you want 
to use it in combination with Tailwind CSS. **Feel free to delete them**.

Tailwind can be configured as usual in the `tailwind.config.cjs` file. See doc link below.

#### Internationalization (i18n)
To enable internationalization set the `localize` flag in the `vite.config.base.ts` to `true`.

The template includes a directory `locales` with a basic setup for english i18n. Enabling i18n
will pull the name and description for your extension from the english translation files instead
of the manifest.

Follow the instructions in the [official docs](https://developer.chrome.com/docs/extensions/reference/api/i18n#description) 
to add other translations and retrieve them in the extension.

If you don't need i18n you can ignore the `locales` directory until you need it, as it won't
be copied into the build folder unless the `localize` flag is set to `true`.

### Publish your extension to the CWS<a name="publish"></a>
To upload an extension to the Chrome store you have to pack (zip) it and then upload it to your item 
in the Chrome Web Store.

This repo includes a Github Action Workflow to create a 
[optimized prod build and the zip file](https://github.com/JohnBra/vite-web-extension/actions/workflows/ci.yml).

To run the workflow do the following:
1. Go to the **"Actions"** tab in your forked repository from this template
2. In the left sidebar click on **"Build and Zip Chrome Extension"**
3. Click on **"Run Workflow"** and select the main branch, then **"Run Workflow"**
4. Refresh the page and click the most recent run
5. In the summary page **"Artifacts"** section click on the generated **"vite-web-extension-chrome"**
6. Upload this file to the Chrome Web Store as described [here](https://developer.chrome.com/docs/webstore/publish/)

# Tech Docs <a name="tech"></a>
- [Vite](https://vitejs.dev/)
- [Vite Plugin](https://vitejs.dev/guide/api-plugin.html)
- [Chrome Extension with manifest 3](https://developer.chrome.com/docs/extensions/mv3/)
- [Chrome Extension i18n](https://developer.chrome.com/docs/extensions/reference/api/i18n#description)
- [Rollup](https://rollupjs.org/guide/en/)
- [@crxjs/vite-plugin](https://crxjs.dev/vite-plugin)
- [Tailwind CSS](https://tailwindcss.com/docs/configuration)

# Credit <a name="credit"></a>
Heavily inspired by [Jonghakseo's vite chrome extension boilerplate](https://github.com/Jonghakseo/chrome-extension-boilerplate-react-vite). 
It uses SASS instead of TailwindCSS and is ~~slightly~~ _a lot_ less minimalist in case you want to check it out.

# Contributing <a name="contributing"></a>
Feel free to open PRs or raise issues!
