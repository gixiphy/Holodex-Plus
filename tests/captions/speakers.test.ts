import { afterEach, expect, it, vi } from "vitest";
import { startBilingualCaptions } from "../../src/pages/content/captions";
import * as playerControls from "../../src/pages/content/captions/player";
import { captureVoice } from "../../src/pages/content/captions/voice";

const get = vi.hoisted(() => vi.fn());
const set = vi.hoisted(() => vi.fn());
vi.mock("../../src/pages/content/captions/voice", () => ({
  captureVoice: vi.fn(),
  voicePortName: vi.fn(),
}));
vi.mock("@utils", () => ({ Options: { get, set } }));

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function mockModels() {
  const translate = vi.fn(async (text: string) => "譯 " + text);
  vi.stubGlobal("chrome", {
    i18n: { detectLanguage: vi.fn(async () => ({ languages: [{ language: "ja" }] })) },
    runtime: { sendMessage: vi.fn() },
  });
  vi.stubGlobal("Translator", {
    availability: vi.fn(async () => "available"),
    create: vi.fn(async () => ({ translate })),
  });
  return { translate };
}

function playerMarkup() {
  return `
    <div id="movie_player" class="ytp-live">
      <video class="html5-main-video"></video>
      <div class="ytp-right-controls"><button class="ytp-subtitles-button">CC</button></div>
    </div>`;
}

async function mount() {
  get.mockImplementation(async (key: string) => {
    if (key === "bilingualCaptions") return true;
    if (key === "captionTargetLanguage") return "zh-Hant";
    if (key === "voiceModel") return "sensevoice";
    if (key === "translationModel") return "browser";
    if (key === "speakerLabels") return true;
    return null;
  });
  document.body.innerHTML = playerMarkup();
  const install = playerControls.installTranslationButton;
  vi.spyOn(playerControls, "installTranslationButton").mockImplementation((doc, toggle) =>
    install(doc, (player) => toggle(player, true)));
  vi.mocked(captureVoice).mockReturnValue(vi.fn());
  dispose = await startBilingualCaptions();
  return document.querySelector<HTMLButtonElement>(".hdx-translate-button")!;
}

it("cycles translate, speakers and off, and keeps speaker mode on this player", async () => {
  mockModels();
  const button = await mount();
  button.click();
  expect(vi.mocked(captureVoice).mock.calls[0][4]).toEqual({ model: "sensevoice", speakers: false });
  expect(button.getAttribute("aria-label")).toBe("翻譯中，按一下切換為多人聲");
  expect(button.getAttribute("aria-pressed")).toBe("true");
  button.click();
  expect(captureVoice).toHaveBeenCalledTimes(2);
  expect(vi.mocked(captureVoice).mock.calls[1][4]).toEqual({ model: "sensevoice", speakers: true });
  expect(button.getAttribute("aria-label")).toBe("多人聲翻譯中，按一下關閉");
  expect(button.querySelector("circle")).not.toBeNull();
  expect(set).not.toHaveBeenCalled();
  button.click();
  expect(button.getAttribute("aria-pressed")).toBe("false");
  expect(button.getAttribute("aria-label")).toBe("開啟翻譯");
  button.click();
  expect(vi.mocked(captureVoice).mock.calls.at(-1)![4]).toEqual({ model: "sensevoice", speakers: false });
});

it("labels two speakers in one player and does not send labels to translation", async () => {
  const { translate } = mockModels();
  const button = await mount();
  button.click();
  button.click();
  const receive = vi.mocked(captureVoice).mock.calls[1][1];
  receive("こんにちは\nはい", { speakers: ["1", "2"] });
  await vi.waitFor(() => expect(document.body.textContent).toContain("① こんにちは"));
  expect(document.body.textContent).toContain("② はい");
  expect(document.body.textContent).not.toContain("推測說話者");
  await vi.waitFor(() => expect(translate).toHaveBeenCalled());
  expect(translate.mock.calls[0][0]).toBe("こんにちは\nはい");
  expect(String(translate.mock.calls[0][0])).not.toContain("①");
  translate.mockRejectedValueOnce(new Error("failed"));
  receive("だめ", { speakers: ["1", "2"] });
  await vi.waitFor(() => expect(document.querySelector('[data-role="enable"]')).not.toBeNull());
  document.querySelector<HTMLButtonElement>('[data-role="enable"]')!.click();
  await vi.waitFor(() => expect(translate.mock.calls.at(-1)![0]).toBe("だめ"));
  expect(String(translate.mock.calls.at(-1)![0])).not.toContain("①");
});

it("keeps a leading circled number in the source line", async () => {
  const { translate } = mockModels();
  const button = await mount();
  button.click();
  button.click();
  vi.mocked(captureVoice).mock.calls[1][1]("① 原文", { speakers: ["1", "2"] });
  await vi.waitFor(() => expect(translate).toHaveBeenCalled());
  expect(translate.mock.calls[0][0]).toBe("① 原文");
});

it("shows overlap marks and no mark when the speaker is unknown", async () => {
  mockModels();
  const button = await mount();
  button.click();
  button.click();
  const receive = vi.mocked(captureVoice).mock.calls[1][1];
  receive("はい", { speakers: ["1、2"] });
  await vi.waitFor(() => expect(document.querySelector('[data-role="original"]')?.textContent).toBe("①② はい"));
  receive("うん", { speakers: [""] });
  await vi.waitFor(() => expect(document.querySelector('[data-role="original"]')?.textContent).toBe("うん"));
});

it("numbers speakers separately in two players", async () => {
  mockModels();
  get.mockImplementation(async (key: string) => {
    if (key === "bilingualCaptions") return true;
    if (key === "captionTargetLanguage") return "zh-Hant";
    if (key === "voiceModel") return "sensevoice";
    if (key === "translationModel") return "browser";
    return null;
  });
  const install = playerControls.installTranslationButton;
  vi.spyOn(playerControls, "installTranslationButton").mockImplementation((doc, toggle) =>
    install(doc, (player) => toggle(player, true)));
  vi.mocked(captureVoice).mockReturnValue(vi.fn());

  async function openPlayer() {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const win = frame.contentWindow!;
    win.document.body.innerHTML = playerMarkup();
    const stop = await startBilingualCaptions(win);
    return {
      win,
      stop,
      button: win.document.querySelector<HTMLButtonElement>(".hdx-translate-button")!,
    };
  }

  const first = await openPlayer();
  const second = await openPlayer();
  dispose = () => {
    first.stop();
    second.stop();
  };
  first.button.click();
  first.button.click();
  expect(first.button.dataset.mode).toBe("speakers");
  expect(second.button.dataset.mode).toBe("off");
  vi.mocked(captureVoice).mock.calls[1][1]("A\nB", { speakers: ["1", "2"] });
  await vi.waitFor(() => expect(first.win.document.body.textContent).toContain("① A"));
  second.button.click();
  expect(second.button.dataset.mode).toBe("translate");
  expect(first.button.dataset.mode).toBe("speakers");
  second.button.click();
  vi.mocked(captureVoice).mock.calls.at(-1)![1]("C\nD", { speakers: ["1", "2"] });
  await vi.waitFor(() => expect(second.win.document.body.textContent).toContain("① C"));
  expect(first.win.document.body.textContent).toContain("① A");
  expect(first.win.document.body.textContent).not.toContain("① C");
  expect(set).not.toHaveBeenCalled();
});

it("shows no speaker labels on the first translation step", async () => {
  mockModels();
  const button = await mount();
  button.click();
  vi.mocked(captureVoice).mock.calls[0][1]("こんにちは\nはい", { speakers: ["1", "2"] });
  await vi.waitFor(() => expect(document.querySelector('[data-role="original"]')?.textContent).toContain("こんにちは"));
  expect(document.body.textContent).not.toContain("推測說話者");
  expect(document.body.textContent).not.toContain("①");
});

it("returns to off when speaker recognition fails and opens local models when the model is missing", async () => {
  mockModels();
  const button = await mount();
  button.click();
  vi.mocked(captureVoice).mockImplementationOnce((_video, _onText, onEnd) => {
    onEnd("請先在設定頁下載多人聲模型", true);
    return vi.fn();
  });
  button.click();
  expect(button.getAttribute("aria-pressed")).toBe("false");
  expect(document.body.textContent).toContain("請先在設定頁下載多人聲模型");
  const open = document.querySelector<HTMLButtonElement>('[data-role="enable"]')!;
  expect(open.textContent).toBe("開啟設定");
  button.click();
  expect(vi.mocked(captureVoice).mock.calls.at(-1)![4]).toEqual({ model: "sensevoice", speakers: false });
});
