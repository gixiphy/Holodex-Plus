import { afterEach, expect, it, vi } from "vitest";
import { voicePortName } from "../../src/pages/content/captions/voice";

const runtime = vi.hoisted(() => ({
  onConnect: { addListener: vi.fn() },
  onMessage: { addListener: vi.fn() },
}));
vi.mock("webextension-polyfill", () => ({ runtime }));
import "../../src/pages/background/voice";

function port(name = "live-caption") {
  return {
    name,
    sender: { tab: { id: 1 }, url: "https://www.youtube.com/watch?v=x" },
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
  const sockets: { url: string; onclose(): void; onopen(): void; send: ReturnType<typeof vi.fn> }[] = [];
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

it("keeps the default port name, port 8000 and config message", () => {
  expect(voicePortName()).toBe("live-caption");
  expect(voicePortName({ model: "nope", speakers: false })).toBe("live-caption");
  const { sockets, connectNative } = setup();
  const player = port();
  connect(player);
  expect(sockets[0].url).toBe("ws://127.0.0.1:8000/stream");
  expect(connectNative).not.toHaveBeenCalled();
  sockets[0].onopen();
  expect(sockets[0].send).toHaveBeenCalledWith(JSON.stringify({
    event: "config",
    source_lang: "auto",
    target_lang: "none",
    strict_offline: true,
    save_transcript: false,
  }));
  player.onDisconnect.addListener.mock.calls[0][0]();
});

it("connects Whisper only through the native host and never tries port 8000", async () => {
  const { host, connectNative, sockets } = setup();
  const player = port("live-caption:whisper-small:0");
  connect(player);
  expect(sockets).toHaveLength(0);
  expect(connectNative).toHaveBeenCalledOnce();
  host.onMessage.addListener.mock.calls[0][0]({ port: 17777 });
  await vi.waitFor(() => expect(sockets[0]?.url).toBe("ws://127.0.0.1:17777/holodex/voice?model=whisper-small&speakers=0"));
  expect(sockets.every((socket) => !socket.url.includes(":8000"))).toBe(true);
  player.onDisconnect.addListener.mock.calls[0][0]();
});

it("asks to rerun the installer when the native host has no new voice path", async () => {
  const { host } = setup();
  const player = port("live-caption:whisper-turbo:1");
  connect(player);
  host.onDisconnect.addListener.mock.calls[0][0]();
  await vi.waitFor(() => expect(player.postMessage).toHaveBeenCalledWith({
    error: expect.stringContaining("重跑"),
  }));
  player.onDisconnect.addListener.mock.calls[0][0]();
});
