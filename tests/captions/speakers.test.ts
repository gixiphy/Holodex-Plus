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
  vi.useRealTimers();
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

async function mount(options: { cc?: "true" | "false"; model?: string } = {}) {
  get.mockImplementation(async (key: string) => {
    if (key === "bilingualCaptions") return true;
    if (key === "captionTargetLanguage") return "zh-Hant";
    if (key === "voiceModel") return options.model ?? "sensevoice";
    if (key === "translationModel") return "browser";
    if (key === "speakerLabels") return true;
    return null;
  });
  document.body.innerHTML = playerMarkup();
  if (options.cc) {
    const player = document.getElementById("movie_player")!;
    player.classList.remove("ytp-live");
    player.insertAdjacentHTML("afterbegin", '<span class="ytp-caption-segment">こんにちは</span>');
    const cc = player.querySelector<HTMLButtonElement>(".ytp-subtitles-button")!;
    cc.setAttribute("aria-pressed", options.cc);
    cc.onclick = () => cc.setAttribute("aria-pressed", String(cc.getAttribute("aria-pressed") !== "true"));
  }
  const install = playerControls.installTranslationButton;
  vi.spyOn(playerControls, "installTranslationButton").mockImplementation((doc, toggle) =>
    install(doc, (player) => toggle(player, true)));
  vi.mocked(captureVoice).mockReturnValue(vi.fn());
  dispose = await startBilingualCaptions();
  return document.querySelector<HTMLButtonElement>(".hdx-translate-button")!;
}

it("cycles translate, live captions, speakers and off, and keeps speaker mode on this player", async () => {
  mockModels();
  const button = await mount();
  button.click();
  expect(vi.mocked(captureVoice).mock.calls[0][4]).toEqual({ model: "sensevoice", speakers: false });
  expect(button.getAttribute("aria-label")).toBe("翻譯中，按一下切換為即時字幕");
  expect(button.getAttribute("aria-pressed")).toBe("true");
  const translateIcon = button.innerHTML;
  button.click();
  expect(button.dataset.mode).toBe("live");
  expect(button.getAttribute("aria-label")).toBe("即時字幕中，按一下切換為多人聲");
  expect(button.title).toBe("即時字幕中，按一下切換為多人聲");
  expect(button.getAttribute("aria-pressed")).toBe("true");
  expect(button.querySelector("circle")).toBeNull();
  expect(button.innerHTML).not.toBe(translateIcon);
  expect(captureVoice).toHaveBeenCalledTimes(1);
  expect(set).not.toHaveBeenCalled();
  button.click();
  expect(button.dataset.mode).toBe("speakers");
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
  first.button.click();
  expect(first.button.dataset.mode).toBe("speakers");
  expect(second.button.dataset.mode).toBe("off");
  vi.mocked(captureVoice).mock.calls[1][1]("A\nB", { speakers: ["1", "2"] });
  await vi.waitFor(() => expect(first.win.document.body.textContent).toContain("① A"));
  second.button.click();
  expect(second.button.dataset.mode).toBe("translate");
  expect(first.button.dataset.mode).toBe("speakers");
  second.button.click();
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
  button.click();
  expect(button.dataset.mode).toBe("live");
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

const ccButton = () => document.querySelector<HTMLButtonElement>(".ytp-subtitles-button")!;

it("switches a captioned video to live speech recognition without speaker labels", async () => {
  const { translate } = mockModels();
  let finish!: (value: string) => void;
  translate.mockImplementationOnce(() => new Promise<string>((resolve) => { finish = resolve; }));
  const button = await mount({ cc: "false", model: "whisper-small" });
  vi.useFakeTimers();
  button.click();
  expect(button.dataset.mode).toBe("translate");
  expect(ccButton().getAttribute("aria-pressed")).toBe("true");
  expect(captureVoice).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(0);
  expect(translate).toHaveBeenCalledOnce();

  button.click();
  expect(button.dataset.mode).toBe("live");
  expect(ccButton().getAttribute("aria-pressed")).toBe("false");
  expect(captureVoice).toHaveBeenCalledOnce();
  expect(vi.mocked(captureVoice).mock.calls[0][0]).toBe(document.querySelector("video"));
  expect(vi.mocked(captureVoice).mock.calls[0][4]).toEqual({ model: "whisper-small", speakers: false });

  finish("過期的字幕譯文");
  document.querySelector(".ytp-caption-segment")!.textContent = "次の字幕";
  await vi.advanceTimersByTimeAsync(1200);
  expect(translate).toHaveBeenCalledOnce();
  expect(document.body.textContent).not.toContain("過期的字幕譯文");

  vi.mocked(captureVoice).mock.calls[0][1]("音声です", { speakers: ["1"] });
  await vi.advanceTimersByTimeAsync(0);
  expect(document.querySelector('[data-role="original"]')!.textContent).toBe("音声です");
  expect(document.querySelector('[data-role="translated"]')!.textContent).toBe("譯 音声です");

  const stop = vi.mocked(captureVoice).mock.results[0].value;
  button.click();
  expect(button.dataset.mode).toBe("speakers");
  expect(stop).toHaveBeenCalledOnce();
  expect(vi.mocked(captureVoice).mock.calls[1][4]).toEqual({ model: "whisper-small", speakers: true });
  button.click();
  expect(button.dataset.mode).toBe("off");
  expect(set).not.toHaveBeenCalled();
});

it("keeps captions the user enabled when switching to live captions", async () => {
  mockModels();
  const button = await mount({ cc: "true" });
  button.click();
  button.click();
  expect(button.dataset.mode).toBe("live");
  expect(ccButton().getAttribute("aria-pressed")).toBe("true");
  expect(captureVoice).toHaveBeenCalledOnce();
});

it("reuses live stream capture and drops translations from the previous step", async () => {
  const { translate } = mockModels();
  let finish!: (value: string) => void;
  translate.mockImplementationOnce(() => new Promise<string>((resolve) => { finish = resolve; }));
  const button = await mount({ model: "whisper-turbo" });
  vi.useFakeTimers();
  button.click();
  const [, receive] = vi.mocked(captureVoice).mock.calls[0];
  receive("古い話");
  await vi.advanceTimersByTimeAsync(0);
  expect(translate).toHaveBeenCalledOnce();

  button.click();
  expect(button.dataset.mode).toBe("live");
  expect(captureVoice).toHaveBeenCalledOnce();
  const stop = vi.mocked(captureVoice).mock.results[0].value;
  expect(stop).not.toHaveBeenCalled();
  finish("過期的語音譯文");
  await vi.advanceTimersByTimeAsync(0);
  expect(document.body.textContent).not.toContain("過期的語音譯文");
  expect(document.querySelector('[data-role="original"]')!.textContent).toBe("");

  receive("新しい話", { speakers: ["1"] });
  await vi.advanceTimersByTimeAsync(0);
  expect(document.querySelector('[data-role="original"]')!.textContent).toBe("新しい話");
  expect(document.querySelector('[data-role="translated"]')!.textContent).toBe("譯 新しい話");
  expect(vi.mocked(captureVoice).mock.calls[0][4]).toEqual({ model: "whisper-turbo", speakers: false });
});

it("starts live captions directly when selected during an ad", async () => {
  mockModels();
  const button = await mount({ cc: "false" });
  const player = document.getElementById("movie_player")!;
  player.classList.add("ad-showing");
  const ccClick = vi.fn();
  ccButton().addEventListener("click", ccClick);
  button.click();
  button.click();
  expect(button.dataset.mode).toBe("live");
  expect(document.body.textContent).toContain("開始後會使用即時字幕");
  expect(captureVoice).not.toHaveBeenCalled();
  player.classList.remove("ad-showing");
  await vi.waitFor(() => expect(captureVoice).toHaveBeenCalledOnce());
  expect(vi.mocked(captureVoice).mock.calls[0][4]).toEqual({ model: "sensevoice", speakers: false });
  expect(ccClick).not.toHaveBeenCalled();
});

it("returns to off when live captions fail and restarts with translation", async () => {
  mockModels();
  const button = await mount({ cc: "false" });
  button.click();
  vi.mocked(captureVoice).mockImplementationOnce(() => { throw new Error("No audio track"); });
  button.click();
  expect(button.dataset.mode).toBe("off");
  expect(document.body.textContent).toContain("無法擷取此影片的聲音");
  button.click();
  expect(button.dataset.mode).toBe("translate");
  expect(ccButton().getAttribute("aria-pressed")).toBe("true");
  expect(captureVoice).toHaveBeenCalledOnce();
});

it.each([
  ["navigation", () => document.dispatchEvent(new Event("yt-navigate-start"))],
  ["page exit", () => window.dispatchEvent(new Event("pagehide"))],
])("resets live captions on %s", async (_name, leave) => {
  mockModels();
  const button = await mount();
  button.click();
  button.click();
  expect(button.dataset.mode).toBe("live");
  leave();
  expect(button.dataset.mode).toBe("off");
  expect(vi.mocked(captureVoice).mock.results[0].value).toHaveBeenCalledOnce();
  expect(set).not.toHaveBeenCalled();
});
