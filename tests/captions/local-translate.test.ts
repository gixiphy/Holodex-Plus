import { afterEach, expect, it, vi } from "vitest";
import { startBilingualCaptions } from "../../src/pages/content/captions";
import * as playerControls from "../../src/pages/content/captions/player";
import { captureVoice } from "../../src/pages/content/captions/voice";

const runtime = vi.hoisted(() => ({
  onConnect: { addListener: vi.fn() },
  getURL: (path: string) => `chrome-extension://test/${path}`,
}));
const get = vi.hoisted(() => vi.fn());
vi.mock("webextension-polyfill", () => ({ runtime }));
vi.mock("../../src/pages/content/captions/voice", () => ({
  captureVoice: vi.fn(),
  voicePortName: vi.fn(),
}));
vi.mock("@utils", () => ({ Options: { get } }));
vi.mock("../../src/pages/content/captions/contracts", async () => {
  const actual = await vi.importActual<typeof import("../../src/pages/content/captions/contracts")>(
    "../../src/pages/content/captions/contracts",
  );
  return actual;
});
import { releaseLocalTranslate } from "../../src/pages/background/local-translate";
import { resetLocalTranslator } from "../../src/pages/content/captions/local-translator";

function port(url: string) {
  return {
    name: "local-translate",
    sender: { tab: { id: 1 }, url },
    onDisconnect: { addListener: vi.fn() },
    onMessage: { addListener: vi.fn() },
    disconnect: vi.fn(),
    postMessage: vi.fn(),
  };
}

const connect = runtime.onConnect.addListener.mock.calls.find((call) => true)?.[0];

function setup(options: { holdOpen?: boolean } = {}) {
  const host = {
    onMessage: { addListener: vi.fn() },
    onDisconnect: { addListener: vi.fn() },
    disconnect: vi.fn(),
  };
  const connectNative = vi.fn(() => host);
  vi.stubGlobal("chrome", { runtime: { connectNative } });
  const sockets: {
    url: string;
    sent: string[];
    close: ReturnType<typeof vi.fn>;
    onopen(): void;
    onclose(): void;
    onmessage(event: { data: string }): void;
    send(data: string): void;
    addEventListener(type: string, listener: (event: { data: string }) => void): void;
  }[] = [];
  vi.stubGlobal("WebSocket", class {
    static OPEN = 1;
    onclose = vi.fn();
    onopen = vi.fn();
    onerror = vi.fn();
    readyState = 1;
    sent: string[] = [];
    listeners: ((event: { data: string }) => void)[] = [];
    messageHandler: (event: { data: string }) => void = () => {};
    close = vi.fn();
    send = (data: string) => { this.sent.push(data); };
    set onmessage(handler: (event: { data: string }) => void) { this.messageHandler = handler; }
    get onmessage() {
      return (event: { data: string }) => {
        this.messageHandler?.(event);
        for (const listener of this.listeners) listener(event);
      };
    }
    addEventListener = (_type: string, listener: (event: { data: string }) => void) => { this.listeners.push(listener); };
    removeEventListener = (_type: string, listener: (event: { data: string }) => void) => {
      this.listeners = this.listeners.filter((item) => item !== listener);
    };
    constructor(public url: string) {
      sockets.push(this);
      if (!options.holdOpen) queueMicrotask(() => this.onopen());
    }
  });
  const fetchSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);
  return { host, connectNative, sockets, fetchSpy };
}

async function readyHost(host: { onMessage: { addListener: ReturnType<typeof vi.fn> } }) {
  await vi.waitFor(() => expect(host.onMessage.addListener).toHaveBeenCalled());
  host.onMessage.addListener.mock.calls[0][0]({ port: 18888 });
}

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  releaseLocalTranslate();
  resetLocalTranslator();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("accepts Holodex origins and rejects other sites", async () => {
  const { host, sockets } = setup();
  const accepted = port("https://www.holodex.net/multiview");
  connect(accepted);
  expect(accepted.onMessage.addListener).toHaveBeenCalled();
  const also = port("https://holodex.net/watch");
  connect(also);
  expect(also.onMessage.addListener).toHaveBeenCalled();
  const rejected = port("https://evil.example/");
  connect(rejected);
  expect(rejected.onMessage.addListener).not.toHaveBeenCalled();
  host.onMessage.addListener.mock.calls[0]?.[0]({ port: 18888 });
  expect(sockets.every((socket) => socket.url.startsWith("ws://127.0.0.1:"))).toBe(true);
});

it("sends CC and voice lines to the same local translator and never calls fetch", async () => {
  const { host, sockets, fetchSpy } = setup();
  const page = port("https://www.youtube.com/watch?v=x");
  connect(page);
  const receive = page.onMessage.addListener.mock.calls[0][0];
  receive({ id: "1", text: "cc line", source: "ja", target: "zh-Hant" });
  await readyHost(host);
  await vi.waitFor(() => expect(sockets[0]?.url).toBe("ws://127.0.0.1:18888/holodex/translate"));
  receive({ id: "2", text: "voice line", source: "ja", target: "zh-Hant" });
  await vi.waitFor(() => expect(sockets[0].sent.some((item) => item.includes("voice line"))).toBe(true));
  expect(sockets.every((socket) => socket.url.startsWith("ws://127.0.0.1:"))).toBe(true);
  expect(fetchSpy).not.toHaveBeenCalled();
  const sent = sockets[0].sent.map((item) => JSON.parse(item) as { id?: string; text?: string });
  const cc = sent.find((item) => item.text === "cc line")!;
  const voice = sent.find((item) => item.text === "voice line")!;
  expect(cc.id).not.toBe(voice.id);
  sockets[0].onmessage({ data: JSON.stringify({ id: cc.id, text: "字幕" }) });
  sockets[0].onmessage({ data: JSON.stringify({ id: voice.id, text: "語音" }) });
  await vi.waitFor(() => expect(page.postMessage).toHaveBeenCalledWith({ id: "2", text: "語音" }));
  page.onDisconnect.addListener.mock.calls[0][0]();
});

it("cancels a sentence timeout but does not cancel a model load timeout", async () => {
  const { host, sockets } = setup();
  const page = port("https://player.twitch.tv/?channel=x");
  connect(page);
  const receive = page.onMessage.addListener.mock.calls[0][0];
  receive({ prepare: true });
  await readyHost(host);
  await vi.waitFor(() => expect(sockets[0]?.sent).toContain(JSON.stringify({ prepare: true })));
  expect(sockets[0].sent.some((item) => item.includes("cancel"))).toBe(false);
  receive({ id: "9", text: "slow", source: "ja", target: "zh-Hant" });
  await vi.waitFor(() => expect(sockets[0].sent.some((item) => item.includes("slow"))).toBe(true));
  const slow = sockets[0].sent.map((item) => JSON.parse(item) as { id?: string }).find((item) => item.id)!;
  receive({ cancel: "9" });
  expect(sockets[0].sent).toContain(JSON.stringify({ cancel: slow.id }));
  page.onDisconnect.addListener.mock.calls[0][0]();
});

it("keeps the translation connection while the model is loading", async () => {
  const { host, sockets } = setup();
  const page = port("https://www.youtube.com/watch?v=x");
  connect(page);
  page.onMessage.addListener.mock.calls[0][0]({ prepare: true });
  await readyHost(host);
  await vi.waitFor(() => expect(sockets[0]?.sent).toContain(JSON.stringify({ prepare: true })));
  vi.useFakeTimers();
  sockets[0].onmessage({ data: JSON.stringify({ event: "loading" }) });
  page.onDisconnect.addListener.mock.calls[0][0]();
  await vi.advanceTimersByTimeAsync(120000);
  expect(host.disconnect).not.toHaveBeenCalled();
  sockets[0].onmessage({ data: JSON.stringify({ event: "ready" }) });
  await vi.advanceTimersByTimeAsync(120000);
  expect(host.disconnect).toHaveBeenCalled();
});

type PagePort = {
  sent: unknown[];
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: { addListener(listener: (message: unknown) => void): void; removeListener(listener: (message: unknown) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
  reply(message: unknown): void;
};

function pagePort(options: { prepare?: "ready" | "fail" | "hang"; translate?: "reply" | "hang" } = {}): PagePort {
  const listeners: ((message: unknown) => void)[] = [];
  const sent: unknown[] = [];
  const port: PagePort = {
    sent,
    postMessage(message) {
      sent.push(message);
      const payload = message as { prepare?: boolean; id?: string; text?: string };
      if (payload.prepare && options.prepare !== "hang") {
        queueMicrotask(() => port.reply(options.prepare === "fail"
          ? { prepared: false, error: "local-unavailable" }
          : { prepared: true }));
      }
      if (payload.id && options.translate !== "hang") {
        queueMicrotask(() => port.reply({ id: payload.id, text: "本地 " + payload.text }));
      }
    },
    disconnect() {},
    onMessage: {
      addListener(listener) { listeners.push(listener); },
      removeListener(listener) {
        const index = listeners.indexOf(listener);
        if (index >= 0) listeners.splice(index, 1);
      },
    },
    onDisconnect: { addListener() {} },
    reply(message) { for (const listener of [...listeners]) listener(message); },
  };
  return port;
}

function mockCaptionModels(translationModel: string, connectImpl: () => PagePort) {
  const create = vi.fn(async () => ({ translate: vi.fn(async (text: string) => "瀏覽器 " + text) }));
  get.mockImplementation(async (key: string) => {
    if (key === "bilingualCaptions") return true;
    if (key === "captionTargetLanguage") return "zh-Hant";
    if (key === "voiceModel") return "sensevoice";
    if (key === "translationModel") return translationModel;
    if (key === "speakerLabels") return false;
    return null;
  });
  vi.stubGlobal("chrome", {
    i18n: { detectLanguage: vi.fn(async () => ({ languages: [{ language: "ja" }] })) },
    runtime: { connect: vi.fn(connectImpl) },
  });
  vi.stubGlobal("Translator", { availability: vi.fn(async () => "available"), create });
  return { create, connect: chrome.runtime.connect as unknown as ReturnType<typeof vi.fn> };
}

// Captured once: a second spyOn in the same test returns the spy itself.
const install = playerControls.installTranslationButton;

async function mountVoice() {
  document.body.innerHTML = `
    <div id="movie_player" class="ytp-live">
      <video class="html5-main-video"></video>
      <div class="ytp-right-controls"><button class="ytp-subtitles-button">CC</button></div>
    </div>`;
  vi.spyOn(playerControls, "installTranslationButton").mockImplementation((doc, toggle) =>
    install(doc, (player) => toggle(player, true)));
  vi.mocked(captureVoice).mockReturnValue(vi.fn());
  dispose = await startBilingualCaptions();
  document.querySelector<HTMLButtonElement>(".hdx-translate-button")!.click();
  return vi.mocked(captureVoice).mock.calls.at(-1)![1];
}

async function mountCC(text: string) {
  document.body.innerHTML = `
    <div id="movie_player">
      <video></video>
      <span class="ytp-caption-segment">${text}</span>
      <div class="ytp-right-controls"><button class="ytp-subtitles-button" aria-pressed="true">CC</button></div>
    </div>`;
  vi.spyOn(playerControls, "installTranslationButton").mockImplementation((doc, toggle) =>
    install(doc, (player) => toggle(player, true)));
  dispose = await startBilingualCaptions();
  document.querySelector<HTMLButtonElement>(".hdx-translate-button")!.click();
}

it("sends CC and voice captions to Hy-MT3 and never calls the browser translator", async () => {
  const local = pagePort();
  const { create, connect: connectPage } = mockCaptionModels("hy-mt3", () => local);
  await mountCC("ja こんにちは");
  await vi.waitFor(() => expect(document.body.textContent).toContain("本地"));
  expect(connectPage).toHaveBeenCalledWith({ name: "local-translate" });
  expect(local.sent.some((item) => JSON.stringify(item).includes("こんにちは"))).toBe(true);
  dispose?.();
  document.body.replaceChildren();
  const receive = await mountVoice();
  receive("ja はい");
  await vi.waitFor(() => expect(local.sent.some((item) => JSON.stringify(item).includes("はい"))).toBe(true));
  expect(create).not.toHaveBeenCalled();
});

it("does not fall back to the browser translator when Hy-MT3 fails", async () => {
  const local = pagePort({ prepare: "fail" });
  const { create } = mockCaptionModels("hy-mt3", () => local);
  const receive = await mountVoice();
  receive("ja はい");
  await vi.waitFor(() => expect(document.body.textContent).toContain("本機翻譯模型無法使用"));
  expect(create).not.toHaveBeenCalled();
});

it("shows a local loading note when Hy-MT3 is still loading", async () => {
  const local = pagePort({ prepare: "hang" });
  const { create } = mockCaptionModels("hy-mt3", () => local);
  const receive = await mountVoice();
  vi.useFakeTimers();
  receive("ja はい");
  await vi.advanceTimersByTimeAsync(30000);
  expect(document.body.textContent).toContain("模型仍在載入，請稍後重試。");
  expect(document.body.textContent).not.toContain("語言包");
  expect(local.sent.some((item) => JSON.stringify(item).includes("cancel"))).toBe(false);
  expect(create).not.toHaveBeenCalled();
});

it("cancels a local sentence after the 10 second timeout", async () => {
  const local = pagePort({ translate: "hang" });
  mockCaptionModels("hy-mt3", () => local);
  const receive = await mountVoice();
  vi.useFakeTimers();
  receive("ja はい");
  await vi.waitFor(() => expect(local.sent.some((item) => (item as { id?: string }).id)).toBe(true));
  await vi.advanceTimersByTimeAsync(10000);
  expect(local.sent.some((item) => (item as { cancel?: string }).cancel)).toBe(true);
});

it("keeps two tabs on their own translations when both use id 1", async () => {
  const { host, sockets } = setup();
  const first = port("https://www.youtube.com/watch?v=a");
  const second = port("https://www.youtube.com/watch?v=b");
  connect(first);
  connect(second);
  first.onMessage.addListener.mock.calls[0][0]({ id: "1", text: "AAA", source: "ja", target: "zh-Hant" });
  second.onMessage.addListener.mock.calls[0][0]({ id: "1", text: "BBB", source: "ja", target: "zh-Hant" });
  await readyHost(host);
  await vi.waitFor(() => expect(sockets[0]?.sent).toHaveLength(2));
  const sent = sockets[0].sent.map((item) => JSON.parse(item) as { id: string; text: string });
  const aaa = sent.find((item) => item.text === "AAA")!;
  const bbb = sent.find((item) => item.text === "BBB")!;
  expect(aaa.id).not.toBe(bbb.id);
  sockets[0].onmessage({ data: JSON.stringify({ id: aaa.id, text: "譯AAA" }) });
  await vi.waitFor(() => expect(first.postMessage).toHaveBeenCalledWith({ id: "1", text: "譯AAA" }));
  expect(second.postMessage).not.toHaveBeenCalledWith({ id: "1", text: "譯AAA" });
  sockets[0].onmessage({ data: JSON.stringify({ id: bbb.id, text: "譯BBB" }) });
  await vi.waitFor(() => expect(second.postMessage).toHaveBeenCalledWith({ id: "1", text: "譯BBB" }));
});

it("starts a new backend after the native host disconnects", async () => {
  const { host, connectNative } = setup();
  const page = port("https://www.youtube.com/watch?v=x");
  connect(page);
  const receive = page.onMessage.addListener.mock.calls[0][0];
  receive({ id: "1", text: "x", source: "ja", target: "zh-Hant" });
  await vi.waitFor(() => expect(host.onDisconnect.addListener).toHaveBeenCalled());
  host.onDisconnect.addListener.mock.calls[0][0]();
  await vi.waitFor(() => expect(page.postMessage).toHaveBeenCalledWith({ id: "1", error: "local-unavailable" }));
  receive({ id: "2", text: "y", source: "ja", target: "zh-Hant" });
  await vi.waitFor(() => expect(connectNative).toHaveBeenCalledTimes(2));
});

it("releases the translation backend after idle even if the page stays open", async () => {
  const { host, sockets } = setup();
  const page = port("https://www.youtube.com/watch?v=x");
  connect(page);
  page.onMessage.addListener.mock.calls[0][0]({ prepare: true });
  await readyHost(host);
  await vi.waitFor(() => expect(sockets[0]?.sent).toContain(JSON.stringify({ prepare: true })));
  vi.useFakeTimers();
  sockets[0].onmessage({ data: JSON.stringify({ event: "ready" }) });
  await vi.advanceTimersByTimeAsync(120000);
  expect(host.disconnect).toHaveBeenCalled();
});

it("shows the backend reason when Hy-MT3 is not downloaded", async () => {
  const local = pagePort({ prepare: "fail" });
  local.postMessage = (message) => {
    local.sent.push(message);
    const payload = message as { prepare?: boolean };
    if (payload.prepare) queueMicrotask(() => local.reply({ prepared: false, error: "請先在設定頁下載離線翻譯模型" }));
  };
  mockCaptionModels("hy-mt3", () => local);
  const receive = await mountVoice();
  receive("ja はい");
  await vi.waitFor(() => expect(document.body.textContent).toContain("請先在設定頁下載離線翻譯模型"));
  expect(document.body.textContent).not.toContain("Chrome 翻譯失敗");
});

it("keeps the other page's translation when one page leaves while connecting", async () => {
  const { host, sockets } = setup({ holdOpen: true });
  const gone = port("https://www.youtube.com/watch?v=gone");
  const stays = port("https://www.youtube.com/watch?v=stays");
  gone.postMessage = vi.fn(() => {
    throw new Error("Attempting to use a disconnected port object");
  });
  connect(gone);
  connect(stays);
  gone.onMessage.addListener.mock.calls[0][0]({ id: "1", text: "AAA", source: "ja", target: "zh-Hant" });
  stays.onMessage.addListener.mock.calls[0][0]({ id: "1", text: "BBB", source: "ja", target: "zh-Hant" });
  gone.onDisconnect.addListener.mock.calls[0][0]();
  await readyHost(host);
  await vi.waitFor(() => expect(sockets[0]?.url).toBe("ws://127.0.0.1:18888/holodex/translate"));
  sockets[0].onopen();
  await vi.waitFor(() => expect(sockets[0].sent.some((item) => item.includes("BBB"))).toBe(true));
  expect(sockets[0].sent.some((item) => item.includes("AAA"))).toBe(false);
  const sent = sockets[0].sent.map((item) => JSON.parse(item) as { id: string; text: string });
  const bbb = sent.find((item) => item.text === "BBB")!;
  sockets[0].onmessage({ data: JSON.stringify({ id: bbb.id, text: "譯BBB" }) });
  await vi.waitFor(() => expect(stays.postMessage).toHaveBeenCalledWith({ id: "1", text: "譯BBB" }));
  expect(sockets[0].close).not.toHaveBeenCalled();
});

it("reports unfinished sentences as soon as the translation socket closes", async () => {
  const { host, sockets } = setup();
  const page = port("https://www.youtube.com/watch?v=x");
  connect(page);
  page.onMessage.addListener.mock.calls[0][0]({ id: "1", text: "slow", source: "ja", target: "zh-Hant" });
  await readyHost(host);
  await vi.waitFor(() => expect(sockets[0]?.sent.some((item) => item.includes("slow"))).toBe(true));
  const started = Date.now();
  sockets[0].onclose();
  await vi.waitFor(() => expect(page.postMessage).toHaveBeenCalledWith({ id: "1", error: "local-unavailable" }));
  expect(Date.now() - started).toBeLessThan(10000);
});

it("does not open a local translation port when the browser translator is selected", async () => {
  const local = pagePort();
  const { create, connect: connectPage } = mockCaptionModels("browser", () => local);
  const receive = await mountVoice();
  receive("ja はい");
  await vi.waitFor(() => expect(create).toHaveBeenCalled());
  expect(connectPage).not.toHaveBeenCalled();
  expect(local.sent).toEqual([]);
});
