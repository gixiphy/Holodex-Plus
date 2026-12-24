import { runtime } from "webextension-polyfill";
import { isCaptionOrigin } from "../content/captions/contracts";
import { acquireBackend, nativeHostAvailable } from "./backend";

function isPlayer(url?: string) {
  return !!url && /^https:\/\/(([\w-]+\.)*youtube\.com|(www|player)\.twitch\.tv)\//.test(url);
}

function allowed(url?: string) {
  if (isPlayer(url)) return true;
  try {
    return !!url && isCaptionOrigin(new URL(url).origin);
  } catch {
    return false;
  }
}

type Hold = ReturnType<typeof acquireBackend>;

let hold: Hold | undefined;
let socket: WebSocket | undefined;
let opening: Promise<WebSocket> | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
let loading = false;
const pages = new Map<ReturnType<typeof runtime.connect>, Map<string, (reply: { text?: string; error?: string }) => void>>();

function touch() {
  clearTimeout(idle);
  if (loading) return;
  idle = setTimeout(release, 120000);
}

function release() {
  if (loading || pages.size) {
    touch();
    return;
  }
  socket?.close();
  socket = undefined;
  opening = undefined;
  hold?.release();
  hold = undefined;
}

async function connect(): Promise<WebSocket> {
  if (socket && socket.readyState === WebSocket.OPEN) return socket;
  if (opening) return opening;
  opening = (async () => {
    if (!nativeHostAvailable()) throw new Error("local-unavailable");
    hold ??= acquireBackend();
    const port = await hold.ready;
    if (!port) throw new Error("local-unavailable");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/holodex/translate`);
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error("local-unavailable"));
      ws.onclose = () => reject(new Error("local-unavailable"));
    });
    ws.onclose = () => {
      if (socket === ws) socket = undefined;
    };
    ws.onmessage = ({ data }) => {
      try {
        const message = JSON.parse(String(data));
        if (message.event === "loading") {
          loading = true;
          clearTimeout(idle);
          return;
        }
        if (message.event === "ready") {
          loading = false;
          touch();
          return;
        }
        const id = String(message.id ?? "");
        for (const pending of pages.values()) {
          const waiter = pending.get(id);
          if (!waiter) continue;
          pending.delete(id);
          waiter(message.error ? { error: String(message.error) } : { text: String(message.text ?? "") });
        }
        loading = false;
        touch();
      } catch {
        ws.close();
      }
    };
    socket = ws;
    touch();
    return ws;
  })();
  try {
    return await opening;
  } finally {
    opening = undefined;
  }
}

runtime.onConnect.addListener((port) => {
  if (port.name === "local-models") {
    if (!allowed(port.sender?.url) && port.sender?.url && !port.sender.url.startsWith(runtime.getURL(""))) return;
    void serveModels(port);
    return;
  }
  if (port.name !== "local-translate" || !allowed(port.sender?.url)) return;
  const pending = new Map<string, (reply: { text?: string; error?: string }) => void>();
  pages.set(port, pending);
  port.onDisconnect.addListener(() => {
    for (const id of pending.keys()) socket?.send(JSON.stringify({ cancel: id }));
    pages.delete(port);
    touch();
  });
  port.onMessage.addListener((message) => {
    if (!message || typeof message !== "object") return;
    if (message.prepare) {
      void connect().then((ws) => {
        const onReady = ({ data }: MessageEvent) => {
          try {
            const payload = JSON.parse(String(data));
            if (payload.event === "ready") {
              ws.removeEventListener("message", onReady);
              port.postMessage({ prepared: true });
            } else if (payload.event === "error") {
              ws.removeEventListener("message", onReady);
              port.postMessage({ prepared: false, error: String(payload.error || "local-unavailable") });
            }
          } catch { /* ignore */ }
        };
        ws.addEventListener("message", onReady);
        ws.send(JSON.stringify({ prepare: true }));
      }).catch((error: Error) => port.postMessage({ prepared: false, error: error.message || "local-unavailable" }));
      return;
    }
    if (message.cancel) {
      const id = String(message.cancel);
      pending.delete(id);
      socket?.send(JSON.stringify({ cancel: id }));
      return;
    }
    const id = String(message.id ?? "");
    if (!id || typeof message.text !== "string") return;
    void (async () => {
      try {
        const ws = await connect();
        const reply = await new Promise<{ text?: string; error?: string }>((resolve) => {
          pending.set(id, resolve);
          ws.send(JSON.stringify({
            id, text: message.text, source: message.source, target: message.target,
          }));
        });
        port.postMessage({ id, ...reply });
      } catch (error) {
        port.postMessage({ id, error: (error as Error).message || "local-failed" });
      }
    })();
  });
});

export function releaseLocalTranslate() {
  clearTimeout(idle);
  loading = false;
  for (const pending of pages.values()) {
    for (const id of pending.keys()) socket?.send(JSON.stringify({ cancel: id }));
  }
  pages.clear();
  socket?.close();
  socket = undefined;
  opening = undefined;
  hold?.release();
  hold = undefined;
}

async function serveModels(port: ReturnType<typeof runtime.connect>) {
  if (!nativeHostAvailable()) {
    port.postMessage({ event: "models", items: [], reason: "這個瀏覽器無法啟動本機後端。" });
    return;
  }
  const session = acquireBackend();
  const number = await session.ready;
  if (!number) {
    session.release();
    port.postMessage({ event: "models", items: [], reason: "請重跑 LiveCaption 安裝指令。" });
    return;
  }
  const ws = new WebSocket(`ws://127.0.0.1:${number}/holodex/models`);
  const close = () => {
    ws.close();
    session.release();
  };
  port.onDisconnect.addListener(close);
  ws.onmessage = ({ data }) => {
    try { port.postMessage(JSON.parse(String(data))); } catch { /* ignore malformed status */ }
  };
  ws.onclose = () => session.release();
  port.onMessage.addListener((message) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  });
}
