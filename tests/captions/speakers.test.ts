import { afterEach, expect, it, vi } from "vitest";
import { startBilingualCaptions } from "../../src/pages/content/captions";
import * as playerControls from "../../src/pages/content/captions/player";
import { captureVoice } from "../../src/pages/content/captions/voice";

const get = vi.hoisted(() => vi.fn());
vi.mock("../../src/pages/content/captions/voice", () => ({
  captureVoice: vi.fn(),
  voicePortName: vi.fn(),
}));
vi.mock("@utils", () => ({ Options: { get } }));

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
  vi.stubGlobal("chrome", { i18n: { detectLanguage: vi.fn(async () => ({ languages: [{ language: "ja" }] })) } });
  vi.stubGlobal("Translator", {
    availability: vi.fn(async () => "available"),
    create: vi.fn(async () => ({ translate })),
  });
  return { translate };
}

async function mount(speakers: boolean) {
  get.mockImplementation(async (key: string) => {
    if (key === "bilingualCaptions") return true;
    if (key === "captionTargetLanguage") return "zh-Hant";
    if (key === "speakerLabels") return speakers;
    if (key === "voiceModel") return "sensevoice";
    if (key === "translationModel") return "browser";
    return null;
  });
  document.body.innerHTML = `
    <div id="movie_player" class="ytp-live">
      <video class="html5-main-video"></video>
      <div class="ytp-right-controls"><button class="ytp-subtitles-button">CC</button></div>
    </div>`;
  const install = playerControls.installTranslationButton;
  vi.spyOn(playerControls, "installTranslationButton").mockImplementation((doc, toggle) =>
    install(doc, (player) => toggle(player, true)));
  vi.mocked(captureVoice).mockReturnValue(vi.fn());
  dispose = await startBilingualCaptions();
  document.querySelector<HTMLButtonElement>(".hdx-translate-button")!.click();
  return vi.mocked(captureVoice).mock.calls[0][1];
}

it("labels two speakers in one player and does not send labels to translation", async () => {
  const { translate } = mockModels();
  const receive = await mount(true);
  receive("こんにちは\nはい", { speakers: ["1", "2"] });
  await vi.waitFor(() => expect(document.body.textContent).toContain("推測說話者 1："));
  expect(document.body.textContent).toContain("推測說話者 2：");
  await vi.waitFor(() => expect(translate).toHaveBeenCalled());
  expect(translate.mock.calls[0][0]).toBe("こんにちは\nはい");
  expect(String(translate.mock.calls[0][0])).not.toContain("推測說話者");
});

it("numbers speakers separately in two players", async () => {
  mockModels();
  const first = await mount(true);
  first("A\nB", { speakers: ["1", "2"] });
  await vi.waitFor(() => expect(document.body.textContent).toContain("推測說話者 1：A"));
  dispose?.();
  document.body.replaceChildren();
  vi.mocked(captureVoice).mockClear();
  const second = await mount(true);
  second("C\nD", { speakers: ["1", "2"] });
  await vi.waitFor(() => expect(document.body.textContent).toContain("推測說話者 1：C"));
  expect(document.body.textContent).not.toContain("推測說話者 1：A");
});

it("shows no speaker labels when the option is off", async () => {
  mockModels();
  const receive = await mount(false);
  receive("こんにちは\nはい", { speakers: ["1", "2"] });
  await vi.waitFor(() => expect(document.querySelector('[data-role="original"]')?.textContent).toContain("こんにちは"));
  expect(document.body.textContent).not.toContain("推測說話者");
});
