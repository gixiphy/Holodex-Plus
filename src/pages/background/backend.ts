import { runtime } from "webextension-polyfill";

function launchBackend() {
  // Chrome keeps the native process alive for the lifetime of this port.
  const host = chrome.runtime.connectNative("net.holodex_plus.livecaption");
  const session = { host, users: 0, voices: 0, ready: Promise.resolve<number | null>(null) };
  session.ready = new Promise((resolve) => {
    host.onMessage.addListener(({ port }) => {
      if (Number.isInteger(port) && port > 0 && port <= 65535) resolve(port);
    });
    host.onDisconnect.addListener(() => {
      void runtime.lastError;
      // The next user must start a new process instead of joining a dead one.
      if (backend === session) backend = undefined;
      resolve(null);
    });
  });
  return session;
}

let backend: ReturnType<typeof launchBackend> | undefined;

/** Default voice skips port 8000 only while it runs on a backend it already fell back to. */
export const voiceOwnsBackend = () => !!backend?.voices;

export function nativeHostAvailable() {
  return typeof chrome.runtime?.connectNative === "function";
}

export function acquireBackend(voice = false) {
  if (!nativeHostAvailable()) {
    return { ready: Promise.resolve<number | null>(null), release() {} };
  }
  const session = backend ??= launchBackend();
  session.users++;
  if (voice) session.voices++;
  let held = true;
  return {
    ready: session.ready,
    release() {
      if (!held) return;
      held = false;
      if (voice) session.voices--;
      if (--session.users) return;
      session.host.disconnect();
      if (backend === session) backend = undefined;
    },
  };
}
