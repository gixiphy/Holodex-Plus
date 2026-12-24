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
type Page = ReturnType<typeof runtime.connect>;
type Reply = { text?: string; error?: string };
type Route = { port: Page; localId: string; pending: Map<string, (reply: Reply) => void> };

let hold: Hold | undefined;
let socket: WebSocket | undefined;
let opening: Promise<WebSocket> | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
let loading = false;
let nextId = 0;
const pages = new Map<Page, Map<string, (reply: Reply) => void>>();
const routes = new Map<string, Route>();
const localToGlobal = new Map<Page, Map<string, string>>();

function pendingCount() {
  let count = 0;
  for (const pending of pages.values()) count += pending.size;
  return count;
}

function touch() {
  clearTimeout(idle);
  if (loading) return;
  idle = setTimeout(release, 120000);
}

function reply(port: Page, message: unknown) {
  if (!pages.has(port)) return;
  try {
    port.postMessage(message);
  } catch {
    // A page that already left must not close the shared translation socket.
  }
}

function failPending(error: string) {
  for (const [id, route] of [...routes]) {
    routes.delete(id);
    route.pending.delete(id);
    pages.get(route.port)?.delete(id);
    localToGlobal.get(route.port)?.delete(route.localId);
    reply(route.port, { id: route.localId, error });
  }
  loading = false;
}

function dropBackend() {
  socket = undefined;
  opening = undefined;
  hold?.release();
  hold = undefined;
}

function release() {
  if (loading || pendingCount() || opening) {
    touch();
    return;
  }
  const current = socket;
  socket = undefined;
  current?.close();
  dropBackend();
}

async function connect(): Promise<WebSocket> {
  if (socket && socket.readyState === WebSocket.OPEN) return socket;
  if (opening) return opening;
  opening = (async () => {
    try {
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
        if (socket === ws) {
          failPending("local-unavailable");
          dropBackend();
        }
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
          const route = routes.get(id);
          if (route) {
            routes.delete(id);
            route.pending.delete(id);
            localToGlobal.get(route.port)?.delete(route.localId);
            pages.get(route.port)?.delete(id);
            reply(route.port, message.error
              ? { id: route.localId, error: String(message.error) }
              : { id: route.localId, text: String(message.text ?? "") });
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
    } catch (error) {
      dropBackend();
      throw error;
    }
  })();
  try {
    return await opening;
  } finally {
    opening = undefined;
  }
}

function cancelGlobal(port: Page, localId: string) {
  const globalId = localToGlobal.get(port)?.get(localId);
  if (!globalId) return;
  localToGlobal.get(port)?.delete(localId);
  const route = routes.get(globalId);
  routes.delete(globalId);
  route?.pending.delete(globalId);
  pages.get(port)?.delete(globalId);
  socket?.send(JSON.stringify({ cancel: globalId }));
}

runtime.onConnect.addListener((port) => {
  if (port.name === "local-models") {
    if (!allowed(port.sender?.url) && port.sender?.url && !port.sender.url.startsWith(runtime.getURL(""))) return;
    void serveModels(port);
    return;
  }
  if (port.name !== "local-translate" || !allowed(port.sender?.url)) return;
  const pending = new Map<string, (reply: Reply) => void>();
  pages.set(port, pending);
  localToGlobal.set(port, new Map());
  port.onDisconnect.addListener(() => {
    for (const globalId of [...pending.keys()]) {
      const route = routes.get(globalId);
      if (route) cancelGlobal(port, route.localId);
    }
    pages.delete(port);
    localToGlobal.delete(port);
    touch();
  });
  port.onMessage.addListener((message) => {
    if (!message || typeof message !== "object") return;
    if (message.prepare) {
      void connect().then((ws) => {
        if (!pages.has(port)) return;
        const onReady = ({ data }: MessageEvent) => {
          try {
            const payload = JSON.parse(String(data));
            if (payload.event === "ready") {
              ws.removeEventListener("message", onReady);
              reply(port, { prepared: true });
            } else if (payload.event === "error") {
              ws.removeEventListener("message", onReady);
              reply(port, { prepared: false, error: String(payload.error || "local-unavailable") });
            }
          } catch { /* ignore */ }
        };
        ws.addEventListener("message", onReady);
        ws.send(JSON.stringify({ prepare: true }));
      }).catch((error: Error) => reply(port, { prepared: false, error: error.message || "local-unavailable" }));
      return;
    }
    if (message.cancel) {
      cancelGlobal(port, String(message.cancel));
      return;
    }
    const localId = String(message.id ?? "");
    if (!localId || typeof message.text !== "string") return;
    void (async () => {
      try {
        const ws = await connect();
        if (!pages.has(port)) return;
        const globalId = `g${++nextId}`;
        localToGlobal.get(port)?.set(localId, globalId);
        routes.set(globalId, { port, localId, pending });
        pending.set(globalId, () => {});
        ws.send(JSON.stringify({
          id: globalId, text: message.text, source: message.source, target: message.target,
        }));
      } catch (error) {
        reply(port, { id: localId, error: (error as Error).message || "local-failed" });
      }
    })();
  });
});

export function releaseLocalTranslate() {
  clearTimeout(idle);
  loading = false;
  for (const [port, pending] of pages) {
    for (const globalId of [...pending.keys()]) {
      const route = routes.get(globalId);
      if (route) cancelGlobal(port, route.localId);
    }
  }
  pages.clear();
  routes.clear();
  localToGlobal.clear();
  socket?.close();
  dropBackend();
}

async function serveModels(port: Page) {
  if (!nativeHostAvailable()) {
    port.postMessage({ event: "models", items: [], reason: "這個瀏覽器無法啟動本機後端。" });
    return;
  }
  const session = acquireBackend();
  let ws: WebSocket | undefined;
  let left = false;
  // The page can leave during startup, so listen before waiting.
  port.onDisconnect.addListener(() => {
    left = true;
    ws?.close();
    session.release();
  });
  const number = await session.ready;
  if (left) return;
  if (!number) {
    session.release();
    port.postMessage({ event: "models", items: [], reason: "請重跑 LiveCaption 安裝指令。" });
    return;
  }
  const socket = new WebSocket(`ws://127.0.0.1:${number}/holodex/models`);
  ws = socket;
  socket.onmessage = ({ data }) => {
    try { port.postMessage(JSON.parse(String(data))); } catch { /* ignore malformed status */ }
  };
  socket.onclose = () => session.release();
  port.onMessage.addListener((message) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  });
}
