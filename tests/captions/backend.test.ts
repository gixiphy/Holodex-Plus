import { afterEach, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  onConnect: { addListener: vi.fn() },
  onMessage: { addListener: vi.fn() },
}));
vi.mock("webextension-polyfill", () => ({ runtime }));
import "../../src/pages/background/voice";

function port() {
  return {
    name: "live-caption",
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
  const sockets: { url: string; onclose(): Promise<void>; onopen(): void }[] = [];
  vi.stubGlobal("WebSocket", class {
    onclose = vi.fn();
    onopen = vi.fn();
    close = vi.fn();
    send = vi.fn();
    constructor(public url: string) { sockets.push(this); }
  });
  return { host, connectNative, sockets };
}

afterEach(() => vi.unstubAllGlobals());

it("shares a single cold start and closes the native port only after the last player", async () => {
  const { host, connectNative, sockets } = setup();
  const first = port(), second = port();
  connect(first);
  expect(sockets[0].url).toBe("ws://127.0.0.1:8000/stream");
  expect(connectNative).not.toHaveBeenCalled();
  const starting = sockets[0].onclose();
  connect(second);
  expect(connectNative).toHaveBeenCalledOnce();
  first.onDisconnect.addListener.mock.calls[0][0]();
  expect(host.disconnect).not.toHaveBeenCalled();
  host.onMessage.addListener.mock.calls[0][0]({ port: 13333 });
  await starting;
  expect(sockets.map((socket) => socket.url)).toEqual([
    "ws://127.0.0.1:8000/stream", "ws://127.0.0.1:13333/stream",
  ]);
  sockets[1].onopen();
  expect(second.postMessage).toHaveBeenCalledWith({ ready: true });
  second.onDisconnect.addListener.mock.calls[0][0]();
  expect(host.disconnect).toHaveBeenCalledOnce();
});

it("offers setup if both the standalone server and the native host are missing", async () => {
  const { host, sockets } = setup();
  const player = port();
  connect(player);
  const starting = sockets[0].onclose();
  host.onDisconnect.addListener.mock.calls[0][0]();
  await starting;
  expect(player.postMessage).toHaveBeenCalledWith({ error: expect.stringContaining("安裝") });
  player.onDisconnect.addListener.mock.calls[0][0]();
});

it("serves YouTube and Twitch players only", () => {
  const { sockets } = setup();
  const from = (url: string) => {
    const player = port();
    player.sender.url = url;
    const before = sockets.length;
    connect(player);
    const accepted = sockets.length > before;
    if (accepted) player.onDisconnect.addListener.mock.calls[0][0]();
    return accepted;
  };
  for (const url of [
    "https://www.youtube.com/watch?v=x", "https://www.twitch.tv/channel", "https://player.twitch.tv/?channel=x",
  ]) expect(from(url), url).toBe(true);
  for (const url of [
    "http://www.twitch.tv/channel", "https://www.twitch.tv.evil.example/", "https://clips.twitch.tv/x",
    "https://evil.example/https://www.twitch.tv/",
  ]) expect(from(url), url).toBe(false);
});
