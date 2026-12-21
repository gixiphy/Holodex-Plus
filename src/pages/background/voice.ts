import { runtime } from "webextension-polyfill";

function launchBackend() {
  // Chrome keeps the native process alive for the lifetime of this port.
  const host = chrome.runtime.connectNative("net.holodex_plus.livecaption");
  const ready = new Promise<number | null>((resolve) => {
    host.onMessage.addListener(({ port }) => {
      if (Number.isInteger(port) && port > 0 && port <= 65535) resolve(port);
    });
    host.onDisconnect.addListener(() => {
      void runtime.lastError;
      resolve(null);
    });
  });
  return { host, ready, users: 0 };
}

let backend: ReturnType<typeof launchBackend> | undefined;

const CJK = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}ー";
// SenseVoice separates Japanese tokens with spaces. Numbers keep the spaces between them.
const cjkSpaces = new RegExp(`(?<=[${CJK}])\\s+(?=[${CJK}\\p{N}])|(?<=\\p{N})\\s+(?=[${CJK}])`, "gu");

function isPlayer(url?: string) {
  return !!url && /^https:\/\/(([\w-]+\.)*youtube\.com|(www|player)\.twitch\.tv)\//.test(url);
}

runtime.onMessage.addListener((message, sender) => {
  if (message.type === "voice-setup" && isPlayer(sender.url)) {
    void chrome.tabs.create({ url: runtime.getURL("src/pages/options/index.html#livecaption") });
  }
});

runtime.onConnect.addListener((port) => {
  if (port.name !== "live-caption" || !port.sender?.tab || !isPlayer(port.sender.url)) return;
  let session: typeof backend;
  let socket: WebSocket | undefined;
  let stopped = false;
  const failed = () => port.postMessage({ error: "LiveCaption 無法連線，請安裝或重新設定本機後端。" });
  const timeout = setTimeout(failed, 30000);

  port.onDisconnect.addListener(() => {
    stopped = true;
    clearTimeout(timeout);
    if (socket) {
      socket.onclose = null;
      socket.onmessage = null;
      socket.onopen = null;
      socket.close();
    }
    if (session && --session.users === 0) {
      session.host.disconnect();
      backend = undefined;
    }
  });

  async function launch() {
    if (typeof chrome.runtime.connectNative !== "function") return failed();
    session = backend ??= launchBackend();
    session.users++;
    const number = await session.ready;
    if (stopped) return;
    if (!number) return failed();
    connect(number);
  }

  function connect(number: number) {
    const ws = new WebSocket(`ws://127.0.0.1:${number}/stream`);
    socket = ws;
    // Reuse a standalone server when available. Only launch if the handshake fails.
    ws.onclose = session ? failed : launch;
    ws.onopen = () => {
      clearTimeout(timeout);
      ws.onclose = failed;
      ws.send(JSON.stringify({
        event: "config",
        source_lang: "auto",
        target_lang: "none",
        strict_offline: true,
        save_transcript: false,
      }));
      port.postMessage({ ready: true });
    };
    ws.onmessage = ({ data }) => {
      try {
        const message = JSON.parse(data);
        if (message.event === "error") {
          port.postMessage({ error: "LiveCaption 辨識失敗，請檢查後端模型。" });
        } else if (message.event === "subtitle" && typeof message.text_raw === "string") {
          const text = message.text_raw.trim().replace(cjkSpaces, "");
          if (text) port.postMessage({ text });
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
  if (backend) void launch();
  else connect(8000);
});
