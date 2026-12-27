import { captureVoice } from "./voice";
import { Options } from "@utils";
import {
  CAPTION_CHANNEL,
  CAPTION_VERSION,
  isCaptionOrigin,
  parseCaptionMessage,
} from "./contracts";
import { observeCaptionText } from "./observer";
import { createCaptionOverlay, type CaptionOverlay } from "./overlay";
import { installTranslationButton, previewPlayButton, TWITCH_PLAYER, type TranslateMode } from "./player";
import { localTranslator } from "./local-translator";
import { BuiltInTranslator, detectSource } from "./translator";
import type { VoiceChoice } from "./voice";

const VOICE_MODELS = new Set(["sensevoice", "whisper-small", "whisper-turbo"]);
const TRANSLATION_MODELS = new Set(["browser", "hy-mt3"]);

function allowed(value: unknown, choices: Set<string>, fallback: string) {
  return typeof value === "string" && choices.has(value) ? value : fallback;
}

const NEXT: Record<TranslateMode, TranslateMode> = {
  off: "translate", translate: "live", live: "speakers", speakers: "off",
};
const STAGE: Record<TranslateMode, string> = {
  off: "", translate: "翻譯", live: "即時字幕", speakers: "多人聲辨識翻譯",
};

const SPEAKER_MARKS = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧"];

function shortSpeaker(speaker: string) {
  return speaker.split("、").map((part) => {
    const index = Number(part) - 1;
    return SPEAKER_MARKS[index] ?? part;
  }).join("");
}

function labelLines(text: string, speakers?: string[]) {
  if (!speakers?.some(Boolean)) return text;
  return text.split("\n").map((line, index) => {
    const speaker = speakers[index];
    return speaker ? `${shortSpeaker(speaker)} ${line}` : line;
  }).join("\n");
}

function localTranslateNote(error: string) {
  if (error === "timeout") return "模型仍在載入，請稍後重試。";
  if (error === "local-timeout") return "本機翻譯模型載入逾時，目前僅顯示原文。";
  if (/[\u4e00-\u9fff]/.test(error)) return error;
  return "本機翻譯模型無法使用，目前僅顯示原文。";
}

export async function startBilingualCaptions(win: Window = window): Promise<() => void> {
  const showControl = await Options.get("bilingualCaptions");
  const isTop = win.top === win;
  if (!showControl || win.location.pathname.startsWith("/live_chat")) return () => {};

  const doc = win.document;
  const target = (await Options.get("captionTargetLanguage")) || "zh-Hant";
  const voiceModel = allowed(await Options.get("voiceModel"), VOICE_MODELS, "sensevoice");
  const translationModel = allowed(await Options.get("translationModel"), TRANSLATION_MODELS, "browser");
  const adapter = new BuiltInTranslator(target, translationModel === "hy-mt3" ? localTranslator(target) : undefined);
  const header = { channel: CAPTION_CHANNEL, version: CAPTION_VERSION };
  let overlay: CaptionOverlay | undefined;
  let stopCaptions: (() => void) | undefined;
  let autoCC: HTMLButtonElement | undefined;
  let stopVoice: (() => void) | undefined;
  let voiceVideo: HTMLVideoElement | undefined;
  let stopWatching: (() => void) | undefined;
  let lastOriginal = "";
  let lastPlain = "";
  let lastSpeakers: string[] | undefined;
  let lastLanguage = "";
  let canDownload = false;
  let revision = 0;
  // Newest revision whose outcome is on screen. Older results must not replace it.
  let appliedRevision = 0;
  let timer: number | undefined;
  let waitTimer: number | undefined;
  let mode: TranslateMode = "off";
  let waiting = false;
  let activePlayer: HTMLElement | undefined;

  const control = installTranslationButton(doc, toggle);

  function labeledTranslation(text: string) {
    if (!text || !lastSpeakers?.some(Boolean)) return text;
    if (text.split("\n").length !== lastPlain.split("\n").length) return text;
    return labelLines(text, lastSpeakers);
  }

  function display(text: string, note: string | null = null) {
    win.clearTimeout(timer);
    revision++;
    lastOriginal = text;
    if (!text) appliedRevision = revision;
    overlay?.update(text, text ? undefined : null);
    overlay?.setNote(note);
  }

  function reset() {
    stopSession();
    activePlayer = undefined;
    mode = "off";
    control.setMode("off");
  }

  function stopSession() {
    lastLanguage = "";
    canDownload = false;
    stopWatching?.();
    stopWatching = undefined;
    voiceVideo = undefined;
    stopCaptions?.();
    stopCaptions = undefined;
    if (autoCC?.getAttribute("aria-pressed") === "true") autoCC.click();
    autoCC = undefined;
    stopVoice?.();
    stopVoice = undefined;
    waiting = false;
    win.clearTimeout(waitTimer);
    waitTimer = undefined;
    display("");
    overlay?.dispose();
    overlay = undefined;
  }

  function finishVoice(error?: string, setup = false) {
    if (!error) return reset();
    stopVoice?.();
    stopVoice = undefined;
    waiting = false;
    mode = "off";
    control.setMode("off");
    display("", error);
    if (setup) {
      const models = /多人聲|重跑|設定頁/.test(error);
      overlay?.setNote(error, {
        label: models ? "開啟設定" : "設定 LiveCaption",
        click: (event) => {
          if (!event.isTrusted) return;
          void chrome.runtime.sendMessage({ type: models ? "local-models-setup" : "voice-setup" });
        },
      });
    }
    timer = win.setTimeout(reset, setup ? 20000 : 8000);
  }

  // Twitch has no navigation event, and its mini player keeps the video without our button.
  function watchTwitch(player: HTMLElement) {
    const path = win.location.pathname;
    const check = () => {
      if (win.location.pathname !== path || !player.isConnected || voiceVideo?.isConnected === false) reset();
    };
    const observer = new MutationObserver(check);
    observer.observe(doc, { childList: true, subtree: true });
    win.addEventListener("popstate", check);
    return () => {
      observer.disconnect();
      win.removeEventListener("popstate", check);
    };
  }

  function toggle(player: HTMLElement, trusted: boolean) {
    const next = NEXT[mode];
    if (next === "off") return reset();
    // Translate and live use the same plain capture, so keep its connection.
    const keepVoice = next === "live" && !!stopVoice && activePlayer === player;
    mode = next;
    if (!waiting && !keepVoice) return begin(player, trusted);
    control.setMode(mode);
    if (waiting) overlay?.setNote(`開始後會使用${STAGE[mode]}…`);
    else {
      stopCaptions?.();
      stopCaptions = undefined;
      display("", "即時字幕已開啟，等待語音…");
    }
  }

  function begin(player: HTMLElement, trusted: boolean) {
    if (overlay) stopSession();
    canDownload = trusted;
    overlay = createCaptionOverlay(player);
    control.setMode(mode);
    activePlayer = player;
    const twitch = player.matches(TWITCH_PLAYER);
    if (twitch) stopWatching = watchTwitch(player);
    const play = twitch
      ? player.querySelector<HTMLButtonElement>('[data-a-target="player-overlay-play-button"]')
      : previewPlayButton(doc);
    const video = player.querySelector("video");
    if (play && video?.paused && !video.readyState) {
      if (!trusted) return reset();
      waiting = true;
      display("", mode === "translate" ? "等待影片開始播放…" : `等待影片開始播放後使用${STAGE[mode]}…`);
      // The embed creates its CC and live controls separately from the playing event.
      const ready = () => {
        if (video.paused || video.readyState < 2) return;
        if (!twitch && !doc.querySelector("#player-controls .player-controls-top-right")) return;
        cancel();
        stopCaptions = undefined;
        waiting = false;
        afterAds(player, trusted);
      };
      const observer = new MutationObserver(ready);
      const cancel = () => {
        observer.disconnect();
        video.removeEventListener("playing", ready);
        win.clearTimeout(waitTimer);
        waitTimer = undefined;
      };
      stopCaptions = cancel;
      if (!twitch) observer.observe(doc.getElementById("player-controls")!, { childList: true, subtree: true });
      video.addEventListener("playing", ready);
      waitTimer = win.setTimeout(() => {
        cancel();
        stopCaptions = undefined;
        finishVoice("影片尚未開始播放，請在開播後重試。");
      }, 20000);
      play.click();
      return;
    }
    afterAds(player, trusted);
  }

  function inAd(player: HTMLElement) {
    return player.matches(".ad-showing, .ad-interrupting")
      || !!player.querySelector('[data-a-target="video-ad-label"], [data-a-target="video-ad-countdown"]');
  }

  function afterAds(player: HTMLElement, trusted: boolean) {
    if (inAd(player)) {
      waiting = true;
      display("", `廣告結束後會自動開啟${STAGE[mode]}…`);
      const observer = new MutationObserver(() => {
        if (inAd(player)) return;
        observer.disconnect();
        stopCaptions = undefined;
        waiting = false;
        start(player, trusted);
      });
      observer.observe(player, player.matches(TWITCH_PLAYER)
        ? { childList: true, subtree: true }
        : { attributes: true, attributeFilter: ["class"] });
      stopCaptions = () => observer.disconnect();
      return;
    }
    start(player, trusted);
  }

  function start(player: HTMLElement, trusted: boolean) {
    waiting = false;
    const embedded = doc.getElementById("player-controls");
    const cc = embedded?.querySelector<HTMLButtonElement>("yt-closed-captions-toggle-button button")
      ?? player.querySelector<HTMLButtonElement>(".ytp-subtitles-button");
    const video = player.querySelector<HTMLVideoElement>("video.html5-main-video") ?? player.querySelector("video");
    const live = player.classList.contains("ytp-live") || video?.duration === Infinity
      || !!embedded?.querySelector(".ytwPlayerTimeDisplayLiveDot")
      || !!player.querySelector(".ytp-live-badge")?.getClientRects().length;
    const noCC = !cc || cc.disabled || cc.getAttribute("aria-disabled") === "true"
      || win.getComputedStyle(cc).display === "none";
    if (mode !== "translate" || live || noCC) {
      if (!trusted) return reset();
      if (!video) return finishVoice("請先播放影片再開啟語音翻譯。");
      display("", mode === "speakers" ? "正在啟動多人聲辨識…" : mode === "live" ? "正在啟動即時字幕…" : "正在啟動 LiveCaption…");
      voiceVideo = video;
      const voiceChoice: VoiceChoice = { model: voiceModel, speakers: mode === "speakers" };
      try {
        stopVoice = captureVoice(video, (text, extra) => {
          void translate(text, false, extra);
        }, finishVoice, () => display("", "正在聆聽播放器聲音…"), voiceChoice);
      } catch {
        finishVoice("無法擷取此影片的聲音，請確認影片正在播放且允許擷取。");
      }
      return;
    }

    if (cc.getAttribute("aria-pressed") === "false") {
      autoCC = cc;
      cc.click();
    }
    display("", "等待 YouTube 字幕…");
    stopCaptions = observeCaptionText(player, (text) => translate(text));
  }

  function result(id: number, text: string, error?: string, progress?: number) {
    if (id !== revision) {
      // A line that finishes behind the speaker is still useful, but stays dimmed.
      if (!text || id > revision || id <= appliedRevision) return;
      appliedRevision = id;
      overlay?.update(lastOriginal, labeledTranslation(text), true);
      return;
    }
    win.clearTimeout(timer);
    // A download is not this line's outcome yet, but it still outranks older lines.
    appliedRevision = progress === undefined ? id : id - 1;
    overlay?.update(lastOriginal, labeledTranslation(text));
    if (progress !== undefined) {
      overlay?.setNote(progress === 100 ? "正在載入語言包…" :
        `正在下載語言包（${lastLanguage} → ${target}）${progress}%`);
    } else if (error === "unavailable") {
      overlay?.setNote("瀏覽器不支援此語言組合，目前僅顯示原文。");
    } else if (error) {
      const note = error === "downloadable" ? `首次翻譯需下載語言包（${lastLanguage} → ${target}）。`
        : error === "timeout" ? (translationModel === "hy-mt3"
          ? "模型仍在載入，請稍後重試。"
          : "語言包載入已 30 秒沒有進度，請檢查網路後重試。")
        : translationModel === "hy-mt3"
          ? localTranslateNote(error)
        : "Chrome 翻譯失敗，請重試。";
      const openSettings = translationModel === "hy-mt3" && /下載|重跑|不可用|支援/.test(error + note);
      overlay?.setNote(note, {
        label: error === "downloadable" ? "下載語言包" : openSettings ? "開啟設定" : "重試",
        click: (event) => {
          if (openSettings) {
            if (event.isTrusted) void chrome.runtime.sendMessage({ type: "local-models-setup" });
            return;
          }
          void translate(lastPlain, true);
        },
      });
    } else {
      overlay?.setNote(null);
    }
    if (stopVoice && !error && progress === undefined) timer = win.setTimeout(() => display(""), 8000);
  }

  async function translate(text: string, retry = false, extra?: { language?: string; speakers?: string[] }) {
    const plain = retry ? lastPlain : text;
    const speakers = mode !== "speakers" ? undefined : retry ? lastSpeakers : extra?.speakers;
    lastPlain = plain;
    lastSpeakers = speakers;
    display(labelLines(plain, speakers));
    if (!plain) return;
    const id = revision;
    timer = win.setTimeout(() => overlay?.setNote("正在翻譯…"), 1500);
    try {
      const sourceLanguage = retry ? lastLanguage
        : extra?.language || await detectSource(plain, lastLanguage, !!stopVoice, voiceModel === "sensevoice");
      if (id !== revision) return;
      if (!sourceLanguage) return result(id, "");
      lastLanguage = sourceLanguage;
      const activate = retry || (canDownload && win.navigator.userActivation?.isActive === true);
      canDownload = false;
      const parentOrigin = win.location.ancestorOrigins?.[0];
      if (!isTop && parentOrigin && isCaptionOrigin(parentOrigin)) {
        win.parent.postMessage({ ...header, type: "caption", text: plain, id, activate, sourceLanguage }, parentOrigin);
        return;
      }
      const out = await adapter.translate(plain, sourceLanguage, activate, win,
        (percent) => result(id, "", undefined, percent));
      result(id, out);
    } catch (error) {
      result(id, "", (error as Error).message || "failed");
    }
  }

  // Cross-origin embeds use the top frame's models, but render only in their own player.
  const onMessage = async (event: MessageEvent) => {
    if (!isCaptionOrigin(event.origin)) return;
    const msg = parseCaptionMessage(event.data);
    if (!msg) return;
    if (isTop && msg.type === "caption" && msg.sourceLanguage && event.source && event.source !== win) {
      const frame = event.source as Window;
      const reply = (text: string, error?: string, progress?: number) => frame.postMessage(
        { ...header, type: "translation", text, id: msg.id, error, progress },
        event.origin,
      );
      try {
        const activate = msg.activate === true && win.navigator.userActivation?.isActive === true;
        reply(await adapter.translate(msg.text, msg.sourceLanguage, activate, frame,
          (percent) => reply("", undefined, percent)));
      } catch (error) {
        reply("", (error as Error).message || "failed");
      }
    } else if (!isTop && (stopCaptions || stopVoice) && msg.type === "translation" && event.source === win.parent) {
      result(msg.id, msg.text, msg.error, msg.progress);
    }
  };
  win.addEventListener("message", onMessage);
  win.addEventListener("pagehide", reset);
  doc.addEventListener("yt-navigate-start", reset);
  return () => {
    doc.removeEventListener("yt-navigate-start", reset);
    win.removeEventListener("pagehide", reset);
    win.removeEventListener("message", onMessage);
    control.dispose();
    reset();
  };
}
