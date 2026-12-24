import { afterEach, beforeEach, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  onConnect: { addListener: vi.fn() },
  getURL: (path: string) => `chrome-extension://test/${path}`,
}));
vi.mock("webextension-polyfill", () => ({ runtime }));

function port() {
  return {
    name: "local-models",
    sender: { url: "chrome-extension://test/src/pages/options/index.html" },
    onDisconnect: { addListener: vi.fn() },
    onMessage: { addListener: vi.fn() },
    postMessage: vi.fn(),
  };
}
const host = port();
const disconnect = vi.fn();
const connectNative = vi.fn(() => ({ ...host, disconnect }));
const opened: { url: string; close: ReturnType<typeof vi.fn> }[] = [];
let connect: (page: ReturnType<typeof port>) => void;

const leave = (page: ReturnType<typeof port>) => {
  for (const [listener] of page.onDisconnect.addListener.mock.calls) listener();
};
const hostReady = async () => {
  host.onMessage.addListener.mock.calls[0][0]({ port: 18888 });
  await new Promise((resolve) => setTimeout(resolve));
};

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  opened.length = 0;
  connectNative.mockImplementation(() => ({ ...host, disconnect }));
  vi.stubGlobal("chrome", { runtime: { connectNative } });
  vi.stubGlobal("WebSocket", class {
    static OPEN = 1;
    close = vi.fn();
    constructor(public url: string) { opened.push(this); }
  });
  await import("../../src/pages/background/local-translate");
  connect = runtime.onConnect.addListener.mock.calls[0][0];
});
afterEach(() => vi.unstubAllGlobals());

it("releases the backend when the page leaves before it is ready", async () => {
  const page = port();
  connect(page);
  leave(page);
  expect(disconnect).toHaveBeenCalledTimes(1);
  await hostReady();
  expect(opened).toHaveLength(0);
  expect(page.postMessage).not.toHaveBeenCalled();
});

it("keeps the backend for another page when one leaves before it is ready", async () => {
  const gone = port();
  const stays = port();
  connect(gone);
  connect(stays);
  leave(gone);
  await hostReady();
  expect(connectNative).toHaveBeenCalledTimes(1);
  expect(opened.map((socket) => socket.url)).toEqual(["ws://127.0.0.1:18888/holodex/models"]);
  expect(disconnect).not.toHaveBeenCalled();
  leave(stays);
  expect(opened[0].close).toHaveBeenCalled();
  expect(disconnect).toHaveBeenCalledTimes(1);
});
