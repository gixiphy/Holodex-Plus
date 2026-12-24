import { afterEach, beforeEach, expect, it, vi } from "vitest";

const get = vi.hoisted(() => vi.fn());
const set = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@utils", async () => {
  const actual = await vi.importActual<typeof import("../../src/utils/options")>("../../src/utils/options");
  return {
    entries: (object: object) => Object.entries(object),
    optionChoices: actual.optionChoices,
    Options: {
      schema: actual.Options.schema,
      name: actual.Options.name,
      description: actual.Options.description,
      get,
      set,
    },
  };
});

function page() {
  document.body.innerHTML = `<form id="options"></form>
    <details id="livecaption"><div id="livecaption-mac" hidden></div><a id="livecaption-download"></a><code id="livecaption-command"></code></details>
    <details id="local-models"><div id="local-models-status"></div></details>`;
}

function chromeStub(connect: ReturnType<typeof vi.fn>) {
  vi.stubGlobal("chrome", {
    runtime: {
      connect,
      getPlatformInfo: async () => ({ os: "linux" }),
      getManifest: () => ({ permissions: [] }),
      getURL: (path: string) => path,
      id: "a".repeat(32),
    },
  });
}

beforeEach(() => {
  get.mockImplementation(async (key: string) => {
    const schema = (await import("../../src/utils/options")).Options.schema();
    return schema[key as keyof typeof schema];
  });
});

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("lets the user choose engines and does not start the backend until local models are expanded", async () => {
  page();
  const connect = vi.fn(() => ({
    onMessage: { addListener: vi.fn() },
    onDisconnect: { addListener: vi.fn() },
    postMessage: vi.fn(),
    disconnect: vi.fn(),
  }));
  chromeStub(connect);
  vi.resetModules();
  await import("../../src/pages/options/index");
  document.dispatchEvent(new Event("DOMContentLoaded"));
  await vi.waitFor(() => expect(document.querySelectorAll("select").length).toBeGreaterThan(1));
  const selects = [...document.querySelectorAll("select")].map((select) => [...select.options].map((option) => option.value));
  expect(selects.some((values) => values.includes("whisper-small") && values.includes("whisper-turbo"))).toBe(true);
  expect(selects.some((values) => values.includes("hy-mt3"))).toBe(true);
  expect([...document.querySelectorAll("h2")].some((node) => node.textContent === "推測說話者標籤")).toBe(false);
  expect(connect).not.toHaveBeenCalled();
  const translation = [...document.querySelectorAll("select")].find((select) =>
    [...select.options].some((option) => option.value === "hy-mt3"))!;
  translation.value = "browser";
  translation.dispatchEvent(new Event("change"));
  await Promise.resolve();
  expect(connect).not.toHaveBeenCalled();

  const details = document.querySelector<HTMLDetailsElement>("#local-models")!;
  details.open = true;
  details.dispatchEvent(new Event("toggle"));
  expect(connect).toHaveBeenCalledWith({ name: "local-models" });
  const listener = connect.mock.results[0].value.onMessage.addListener.mock.calls[0][0];
  listener({
    event: "models",
    items: [
      { id: "whisper-small", label: "Whisper small", license: "MIT", bytes: 190085487, state: "missing" },
      { id: "whisper-turbo", label: "Whisper large-v3-turbo", license: "MIT", bytes: 1, state: "downloading", percent: 42 },
      { id: "hy-mt3", label: "Hy-MT3 1.8B", license: "Apache-2.0", bytes: 1, state: "ready" },
      { id: "speakers", label: "多人聲分辨", license: "MIT", bytes: 1, state: "unavailable", reason: "僅支援 Apple Silicon" },
      { id: "hy-mt3", label: "Hy-MT3 1.8B", license: "Apache-2.0", bytes: 1, state: "failed", reason: "下載失敗，請檢查網路後重試" },
    ],
  });
  const text = document.getElementById("local-models-status")!.textContent ?? "";
  expect(text).toContain("未下載");
  expect(text).toContain("下載中 42%");
  expect(text).toContain("已下載");
  expect(text).toContain("僅支援 Apple Silicon");
  expect(text).toContain("下載失敗，請檢查網路後重試");
  const retry = [...document.querySelectorAll("button")].find((button) => button.textContent === "重試下載");
  expect(retry?.disabled).toBe(false);
});

it("prepares a selected engine after the first model status and reports check results", async () => {
  page();
  const port = {
    onMessage: { addListener: vi.fn() },
    onDisconnect: { addListener: vi.fn() },
    postMessage: vi.fn(),
    disconnect: vi.fn(),
  };
  const connect = vi.fn(() => port);
  chromeStub(connect);
  vi.resetModules();
  await import("../../src/pages/options/index");
  document.dispatchEvent(new Event("DOMContentLoaded"));
  await vi.waitFor(() => expect(document.querySelectorAll("select").length).toBeGreaterThan(1));
  const translation = [...document.querySelectorAll("select")].find((select) =>
    [...select.options].some((option) => option.value === "hy-mt3"))!;
  translation.value = "hy-mt3";
  translation.dispatchEvent(new Event("change"));
  await vi.waitFor(() => expect(connect).toHaveBeenCalled());
  expect(document.querySelector<HTMLDetailsElement>("#local-models")!.open).toBe(true);
  const listener = port.onMessage.addListener.mock.calls[0][0];
  listener({ event: "models", items: [{ id: "hy-mt3", label: "Hy-MT3 1.8B", license: "Apache-2.0", bytes: 1, state: "missing" }] });
  expect(port.postMessage.mock.calls.filter((call) => call[0]?.prepare === "hy-mt3")).toHaveLength(1);
  listener({
    event: "models",
    items: [{ id: "hy-mt3", label: "Hy-MT3 1.8B", license: "Apache-2.0", bytes: 1, state: "ready", check: { state: "checking" } }],
  });
  expect(document.getElementById("local-models-status")!.textContent).toContain("正在檢查系統是否允許執行…");
  listener({ event: "prepare", id: "hy-mt3", ok: true });
  listener({
    event: "models",
    items: [{ id: "hy-mt3", label: "Hy-MT3 1.8B", license: "Apache-2.0", bytes: 1, state: "ready", check: { state: "ready" } }],
  });
  expect(document.getElementById("local-models-status")!.textContent).toContain("元件可用");
  listener({ event: "prepare", id: "hy-mt3", ok: false, reason: "元件被系統標記，請重跑安裝指令" });
  listener({
    event: "models",
    items: [{
      id: "hy-mt3", label: "Hy-MT3 1.8B", license: "Apache-2.0", bytes: 1, state: "failed",
      reason: "下載失敗", check: { state: "failed", reason: "元件被系統標記，請重跑安裝指令" },
    }],
  });
  const status = document.getElementById("local-models-status")!;
  expect(status.textContent).toContain("請重跑安裝指令");
  expect([...status.querySelectorAll("button")].some((button) => button.textContent === "重試下載")).toBe(false);
});

it("keeps download progress visible after the component check passes", async () => {
  page();
  const port = {
    onMessage: { addListener: vi.fn() },
    onDisconnect: { addListener: vi.fn() },
    postMessage: vi.fn(),
    disconnect: vi.fn(),
  };
  chromeStub(vi.fn(() => port));
  vi.resetModules();
  await import("../../src/pages/options/index");
  document.dispatchEvent(new Event("DOMContentLoaded"));
  await vi.waitFor(() => expect(document.querySelectorAll("select").length).toBeGreaterThan(1));
  const details = document.querySelector<HTMLDetailsElement>("#local-models")!;
  details.open = true;
  details.dispatchEvent(new Event("toggle"));
  const listener = port.onMessage.addListener.mock.calls[0][0];
  const status = document.getElementById("local-models-status")!;
  listener({
    event: "models",
    items: [{
      id: "hy-mt3", label: "Hy-MT3 1.8B", license: "Apache-2.0", bytes: 1348432160,
      state: "downloading", percent: 42, check: { state: "ready" },
    }],
  });
  expect(status.textContent).toContain("元件可用");
  expect(status.textContent).toContain("下載中 42%");
  listener({
    event: "models",
    items: [{
      id: "hy-mt3", label: "Hy-MT3 1.8B", license: "Apache-2.0", bytes: 1348432160,
      state: "missing", check: { state: "ready" },
    }],
  });
  expect(status.textContent).toContain("元件可用");
  expect(status.textContent).toContain("未下載");
  expect([...status.querySelectorAll("button")].some((button) => button.textContent === "下載")).toBe(true);
  listener({
    event: "models",
    items: [{
      id: "hy-mt3", label: "Hy-MT3 1.8B", license: "Apache-2.0", bytes: 1348432160,
      state: "failed", reason: "檔案核對失敗", check: { state: "ready" },
    }],
  });
  expect(status.textContent).toContain("元件可用");
  expect(status.textContent).toContain("檔案核對失敗");
  expect([...status.querySelectorAll("button")].some((button) => button.textContent === "重試下載")).toBe(true);
});

it("does not add a rerun hint after a check status arrives", async () => {
  page();
  const port = {
    onMessage: { addListener: vi.fn() },
    onDisconnect: { addListener: vi.fn() },
    postMessage: vi.fn(),
    disconnect: vi.fn(),
  };
  chromeStub(vi.fn(() => port));
  vi.resetModules();
  await import("../../src/pages/options/index");
  document.dispatchEvent(new Event("DOMContentLoaded"));
  await vi.waitFor(() => expect(document.querySelectorAll("select").length).toBeGreaterThan(1));
  const translation = [...document.querySelectorAll("select")].find((select) =>
    [...select.options].some((option) => option.value === "hy-mt3"))!;
  vi.useFakeTimers();
  translation.value = "hy-mt3";
  translation.dispatchEvent(new Event("change"));
  await vi.waitFor(() => expect(port.onMessage.addListener).toHaveBeenCalled());
  const listener = port.onMessage.addListener.mock.calls[0][0];
  listener({ event: "models", items: [{ id: "hy-mt3", label: "Hy-MT3 1.8B", license: "Apache-2.0", bytes: 1, state: "missing" }] });
  listener({
    event: "models",
    items: [{ id: "hy-mt3", label: "Hy-MT3 1.8B", license: "Apache-2.0", bytes: 1, state: "missing", check: { state: "checking" } }],
  });
  await vi.advanceTimersByTimeAsync(5000);
  expect(document.getElementById("local-models-status")!.textContent).toContain("正在檢查系統是否允許執行…");
  expect(document.getElementById("local-models-status")!.textContent).not.toContain("請重跑安裝指令");
  listener({ event: "prepare", id: "hy-mt3", ok: false, reason: "元件檢查失敗，請重跑安裝指令" });
  listener({
    event: "models",
    items: [{
      id: "hy-mt3", label: "Hy-MT3 1.8B", license: "Apache-2.0", bytes: 1, state: "missing",
      check: { state: "failed", reason: "元件檢查失敗，請重跑安裝指令" },
    }],
  });
  await vi.advanceTimersByTimeAsync(5000);
  const text = document.getElementById("local-models-status")!.textContent ?? "";
  expect(text).toContain("元件檢查失敗，請重跑安裝指令");
  expect(text.split("請重跑安裝指令").length - 1).toBe(1);
});

it("asks to rerun the installer when prepare gets no reply", async () => {
  page();
  const port = {
    onMessage: { addListener: vi.fn() },
    onDisconnect: { addListener: vi.fn() },
    postMessage: vi.fn(),
    disconnect: vi.fn(),
  };
  chromeStub(vi.fn(() => port));
  vi.resetModules();
  await import("../../src/pages/options/index");
  document.dispatchEvent(new Event("DOMContentLoaded"));
  await vi.waitFor(() => expect(document.querySelectorAll("select").length).toBeGreaterThan(1));
  const voice = [...document.querySelectorAll("select")].find((select) =>
    [...select.options].some((option) => option.value === "whisper-small"))!;
  vi.useFakeTimers();
  voice.value = "whisper-small";
  voice.dispatchEvent(new Event("change"));
  await vi.waitFor(() => expect(port.onMessage.addListener).toHaveBeenCalled());
  port.onMessage.addListener.mock.calls[0][0]({
    event: "models",
    items: [{ id: "whisper-small", label: "Whisper small", license: "MIT", bytes: 1, state: "ready" }],
  });
  expect(port.postMessage).toHaveBeenCalledWith({ prepare: "whisper-small" });
  await vi.advanceTimersByTimeAsync(5000);
  expect(document.getElementById("local-models-status")!.textContent).toContain("請重跑安裝指令");
  expect(document.getElementById("local-models-status")!.textContent).toContain("重新整理播放頁和設定頁");
});
