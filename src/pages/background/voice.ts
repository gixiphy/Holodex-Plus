import { runtime } from "webextension-polyfill";
import { acquireBackend, voiceOwnsBackend } from "./backend";

const CJK = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}ー";
// SenseVoice separates Japanese tokens with spaces. Numbers keep the spaces between them.
const cjkSpaces = new RegExp(`(?<=[${CJK}])\\s+(?=[${CJK}\\p{N}])|(?<=\\p{N})\\s+(?=[${CJK}])`, "gu");
const VOICE_MODELS = new Set(["sensevoice", "whisper-small", "whisper-turbo"]);

function isPlayer(url?: string) {
  return !!url && /^https:\/\/(([\w-]+\.)*youtube\.com|(www|player)\.twitch\.tv)\//.test(url);
}

function parsePort(name: string) {
  if (name === "live-caption") return { model: "sensevoice", speakers: false, custom: false };
  const match = /^live-caption:(sensevoice|whisper-small|whisper-turbo):(0|1)$/.exec(name);
  if (!match || !VOICE_MODELS.has(match[1])) return null;
  const custom = match[1] !== "sensevoice" || match[2] === "1";
  return { model: match[1], speakers: match[2] === "1", custom };
}

function cleanLine(text: string) {
  return text.trim().replace(cjkSpaces, "");
}

runtime.onMessage.addListener((message, sender) => {
  if (message.type === "voice-setup" && isPlayer(sender.url)) {
    void chrome.tabs.create({ url: runtime.getURL("src/pages/options/index.html#livecaption") });
  }
  if (message.type === "local-models-setup" && (isPlayer(sender.url) || allowedCaption(sender.url))) {
    void chrome.tabs.create({ url: runtime.getURL("src/pages/options/index.html#local-models") });
  }
});

function allowedCaption(url?: string) {
  try {
    return !!url && /^https:\/\/((www\.)?holodex\.net)\//.test(url);
  } catch {
    return false;
  }
}

runtime.onConnect.addListener((port) => {
  const choice = parsePort(port.name);
  if (!choice || !port.sender?.tab || !isPlayer(port.sender.url)) return;
  let session: ReturnType<typeof acquireBackend> | undefined;
  let socket: WebSocket | undefined;
  let stopped = false;
  const failed = (message = "LiveCaption 無法連線，請安裝或重新設定本機後端。") => port.postMessage({ error: message });
  const timeout = setTimeout(() => failed(), 30000);

  port.onDisconnect.addListener(() => {
    stopped = true;
    clearTimeout(timeout);
    if (socket) {
      socket.onclose = null;
      socket.onmessage = null;
      socket.onopen = null;
      socket.close();
    }
    session?.release();
  });

  async function launch() {
    session = acquireBackend(choice!.custom ? false : true);
    const number = await session.ready;
    if (stopped) return;
    if (!number) return failed(choice!.custom
      ? "本機後端沒有新模型路徑，請重跑 LiveCaption 安裝指令。"
      : undefined);
    connect(number);
  }

  function connect(number: number) {
    const path = choice!.custom
      ? `/holodex/voice?model=${choice!.model}&speakers=${choice!.speakers ? "1" : "0"}`
      : "/stream";
    const ws = new WebSocket(`ws://127.0.0.1:${number}${path}`);
    socket = ws;
    // Reuse a standalone server when available. Only launch if the handshake fails.
    ws.onclose = choice!.custom || session ? () => failed() : () => { void launch(); };
    ws.onopen = () => {
      clearTimeout(timeout);
      ws.onclose = () => failed();
      if (!choice!.custom) {
        ws.send(JSON.stringify({
          event: "config",
          source_lang: "auto",
          target_lang: "none",
          strict_offline: true,
          save_transcript: false,
        }));
      }
      port.postMessage({ ready: true });
    };
    ws.onmessage = ({ data }) => {
      try {
        const message = JSON.parse(data);
        if (message.event === "error") {
          const detail = typeof message.message === "string" ? message.message : "";
          port.postMessage({
            error: detail.includes("重跑") || detail.includes("下載") || detail.includes("不可用") || detail.includes("支援")
              ? detail
              : "LiveCaption 辨識失敗，請檢查後端模型。",
          });
        } else if (message.event === "subtitle" && typeof message.text_raw === "string") {
          const lines = choice!.custom
            ? message.text_raw.split("\n").map(cleanLine).filter(Boolean)
            : [cleanLine(message.text_raw)].filter(Boolean);
          const text = lines.join("\n");
          if (!text) return;
          const payload: { text: string; language?: string; speakers?: string[] } = { text };
          if (choice!.custom && typeof message.language === "string") payload.language = message.language;
          if (choice!.custom && Array.isArray(message.speakers)) payload.speakers = message.speakers.map(String);
          port.postMessage(payload);
        }
      } catch {
        ws.close();
      }
    };
  }

  port.onMessage.addListener((samples) => {
    if (socket?.readyState !== WebSocket.OPEN || socket.bufferedAmount >= 64000) return;
    if (Array.isArray(samples) && samples.length === 1024) socket.send(new Int16Array(samples));
  });
  if (choice.custom) void launch();
  else if (voiceOwnsBackend()) void launch();
  else connect(8000);
});
