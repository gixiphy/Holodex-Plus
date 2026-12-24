import { afterEach, expect, it, vi } from "vitest";

const get = vi.hoisted(() => vi.fn());
const set = vi.hoisted(() => vi.fn());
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

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("lets the user choose engines and does not start the backend until local models are expanded", async () => {
  document.body.innerHTML = `<form id="options"></form>
    <details id="livecaption"><div id="livecaption-mac" hidden></div><a id="livecaption-download"></a><code id="livecaption-command"></code></details>
    <details id="local-models"><div id="local-models-status"></div></details>`;
  get.mockImplementation(async (key: string) => {
    const schema = (await import("../../src/utils/options")).Options.schema();
    return schema[key as keyof typeof schema];
  });
  const connect = vi.fn(() => ({
    onMessage: { addListener: vi.fn() },
    onDisconnect: { addListener: vi.fn() },
    postMessage: vi.fn(),
    disconnect: vi.fn(),
  }));
  vi.stubGlobal("chrome", {
    runtime: {
      connect,
      getPlatformInfo: async () => ({ os: "linux" }),
      getManifest: () => ({ permissions: [] }),
      getURL: (path: string) => path,
      id: "a".repeat(32),
    },
  });
  await import("../../src/pages/options/index");
  document.dispatchEvent(new Event("DOMContentLoaded"));
  await vi.waitFor(() => expect(document.querySelectorAll("select").length).toBeGreaterThan(1));
  const selects = [...document.querySelectorAll("select")].map((select) => [...select.options].map((option) => option.value));
  expect(selects.some((values) => values.includes("whisper-small") && values.includes("whisper-turbo"))).toBe(true);
  expect(selects.some((values) => values.includes("hy-mt3"))).toBe(true);
  const speaker = [...document.querySelectorAll("h2")].some((node) => node.textContent === "推測說話者標籤");
  expect(speaker).toBe(true);
  expect(connect).not.toHaveBeenCalled();
  const voice = [...document.querySelectorAll("select")].find((select) =>
    [...select.options].some((option) => option.value === "whisper-small"))!;
  voice.value = "whisper-turbo";
  voice.dispatchEvent(new Event("change"));
  const translation = [...document.querySelectorAll("select")].find((select) =>
    [...select.options].some((option) => option.value === "hy-mt3"))!;
  translation.value = "hy-mt3";
  translation.dispatchEvent(new Event("change"));
  const speakerToggle = [...document.querySelectorAll("h2")]
    .find((node) => node.textContent === "推測說話者標籤")!
    .parentElement!.querySelector("input")!;
  speakerToggle.checked = true;
  speakerToggle.dispatchEvent(new Event("change"));
  expect(set).toHaveBeenCalledWith("voiceModel", "whisper-turbo");
  expect(set).toHaveBeenCalledWith("translationModel", "hy-mt3");
  expect(set).toHaveBeenCalledWith("speakerLabels", true);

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
