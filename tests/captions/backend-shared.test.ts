import { afterEach, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  onConnect: { addListener: vi.fn() },
  onMessage: { addListener: vi.fn() },
}));
vi.mock("webextension-polyfill", () => ({ runtime }));
import { acquireBackend } from "../../src/pages/background/backend";
import "../../src/pages/background/voice";

function port(name = "live-caption") {
  return {
    name,
    sender: { tab: { id: 1 }, url: "https://www.youtube.com/embed/test" },
    onDisconnect: { addListener: vi.fn() },
    onMessage: { addListener: vi.fn() },
    disconnect: vi.fn(),
    postMessage: vi.fn(),
  };
}

const connect = runtime.onConnect.addListener.mock.calls[0][0];

function setup() {
  const host = port();
  const connectNative = vi.fn(() => host);
  vi.stubGlobal("chrome", { runtime: { connectNative } });
  const sockets: { url: string; onclose(): void; onopen(): void }[] = [];
  vi.stubGlobal("WebSocket", class {
    onclose = vi.fn();
    onopen = vi.fn();
    onmessage = vi.fn();
    close = vi.fn();
    send = vi.fn();
    readyState = 1;
    bufferedAmount = 0;
    constructor(public url: string) { sockets.push(this); }
  });
  return { host, connectNative, sockets };
}

afterEach(() => vi.unstubAllGlobals());

it.each(["settings", "translate"] as const)("tries port 8000 before sharing a backend held by %s", async () => {
  const { host, connectNative, sockets } = setup();
  const held = acquireBackend();
  host.onMessage.addListener.mock.calls[0][0]({ port: 14444 });
  await held.ready;
  const player = port();
  connect(player);
  expect(sockets[0].url).toBe("ws://127.0.0.1:8000/stream");
  sockets[0].onclose();
  await vi.waitFor(() => expect(sockets[1]?.url).toBe("ws://127.0.0.1:14444/stream"));
  expect(connectNative).toHaveBeenCalledOnce();
  player.onDisconnect.addListener.mock.calls[0][0]();
  held.release();
});

it.each(["settings", "translate"] as const)("relaunches after a %s backend failed to start", async () => {
  const { host, connectNative, sockets } = setup();
  const held = acquireBackend();
  host.onDisconnect.addListener.mock.calls[0][0]();
  await held.ready;
  held.release();
  const player = port();
  connect(player);
  expect(sockets[0].url).toBe("ws://127.0.0.1:8000/stream");
  sockets[0].onclose();
  await vi.waitFor(() => expect(connectNative).toHaveBeenCalledTimes(2));
  player.onDisconnect.addListener.mock.calls[0][0]();
});

it("returns the next default voice to port 8000 after voices stop but another feature still holds the backend", async () => {
  const { host, sockets } = setup();
  const held = acquireBackend();
  host.onMessage.addListener.mock.calls[0][0]({ port: 15555 });
  await held.ready;
  const first = port();
  connect(first);
  sockets[0].onclose();
  await vi.waitFor(() => expect(sockets[1]?.url).toBe("ws://127.0.0.1:15555/stream"));
  first.onDisconnect.addListener.mock.calls[0][0]();
  const second = port();
  connect(second);
  expect(sockets.at(-1)?.url).toBe("ws://127.0.0.1:8000/stream");
  second.onDisconnect.addListener.mock.calls[0][0]();
  held.release();
});

it("reports the backend unavailable when connectNative is missing", async () => {
  vi.stubGlobal("chrome", { runtime: {} });
  const held = acquireBackend();
  await expect(held.ready).resolves.toBeNull();
  held.release();
});

it("starts the next default voice from port 8000 after the native backend dies", async () => {
  const { host, sockets } = setup();
  const first = port();
  connect(first);
  sockets[0].onclose();
  host.onMessage.addListener.mock.calls[0][0]({ port: 16666 });
  await vi.waitFor(() => expect(sockets[1]?.url).toBe("ws://127.0.0.1:16666/stream"));
  host.onDisconnect.addListener.mock.calls[0][0]();
  const second = port();
  connect(second);
  expect(sockets.at(-1)?.url).toBe("ws://127.0.0.1:8000/stream");
  first.onDisconnect.addListener.mock.calls[0][0]();
  second.onDisconnect.addListener.mock.calls[0][0]();
});
