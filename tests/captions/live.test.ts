import { afterEach, describe, expect, it, vi } from "vitest";
import { startBilingualCaptions } from "../../src/pages/content/captions";
import { BuiltInTranslator, detectSource } from "../../src/pages/content/captions/translator";

import * as playerControls from "../../src/pages/content/captions/player";
import { captureVoice } from "../../src/pages/content/captions/voice";

const get = vi.hoisted(() => vi.fn());
vi.mock("../../src/pages/content/captions/voice", () => ({ captureVoice: vi.fn() }));
vi.mock("@utils", () => ({ Options: { get } }));

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function mockModels() {
  const detect = vi.fn(async (text: string) => ({ languages: [{ language: text.split(" ")[0] }] }));
  const translate = vi.fn(async (text: string) => "譯文 " + text);
  const create = vi.fn(async (_options: { signal: AbortSignal; monitor(target: EventTarget): void }) => ({ translate }));
  vi.stubGlobal("chrome", { i18n: { detectLanguage: detect } });
  const availability = vi.fn(async () => "available");
  vi.stubGlobal("Translator", { create, availability });
  return { create, translate, availability };
}

async function mountLivePlayer() {
  get.mockResolvedValueOnce(true).mockResolvedValueOnce("zh-Hant");
  document.body.innerHTML = `
    <div id="movie_player" class="ytp-live">
      <video class="html5-main-video"></video>
      <div class="ytp-right-controls"><button class="ytp-subtitles-button">CC</button></div>
    </div>`;
  const install = playerControls.installTranslationButton;
  // jsdom has no trusted pointer events.
  vi.spyOn(playerControls, "installTranslationButton").mockImplementation((doc, toggle) =>
    install(doc, (player) => toggle(player, true)));
  const stop = vi.fn();
  vi.mocked(captureVoice).mockReturnValue(stop);
  dispose = await startBilingualCaptions();
  const toggle = document.querySelector<HTMLButtonElement>(".hdx-translate-button")!;
  return { toggle, stop };
}

describe("automatic caption translation", () => {
  it("detects each line, reuses language pairs and skips unknown or matching languages", async () => {
    const { create } = mockModels();
    const adapter = new BuiltInTranslator("zh-Hant");
    const line = async (text: string) =>
      adapter.translate(text, await detectSource(text, "", false), false, window, vi.fn());
    await Promise.all(["ja 一", "en two", "ja 三"].map(line));
    expect(await line("zh-Hant 四")).toBe("");
    expect(await line("und")).toBe("");
    expect(create.mock.calls).toEqual([
      [expect.objectContaining({ sourceLanguage: "ja", targetLanguage: "zh-Hant" })],
      [expect.objectContaining({ sourceLanguage: "en", targetLanguage: "zh-Hant" })],
    ]);
  });

  it("uses script and the player's recent language for unreliable short lines only", async () => {
    const detectLanguage = vi.fn(async () => ({ isReliable: false, languages: [{ language: "zh" }] }));
    vi.stubGlobal("chrome", { i18n: { detectLanguage } });
    expect(await detectSource("♪ 123 …", "", true)).toBe("");
    expect(detectLanguage).not.toHaveBeenCalled();
    expect(await detectSource("こんにちは", "", true)).toBe("ja");
    expect(await detectSource("大丈夫？", "ja", true)).toBe("ja");
    expect(await detectSource("大丈夫？", "", true)).toBe("zh");
    expect(await detectSource("진짜?", "ja", true)).toBe("ko");
    detectLanguage.mockResolvedValue({ isReliable: false, languages: [{ language: "sr" }] });
    expect(await detectSource("Hello!", "", true)).toBe("en");
    expect(await detectSource("Hello!", "en", false)).toBe("en");
    detectLanguage.mockResolvedValue({ isReliable: true, languages: [{ language: "fr" }] });
    expect(await detectSource("Bonjour", "en", false)).toBe("fr");
  });

  it("preserves Japanese decimal measurements and retries a crashed installed model once", async () => {
    const { create, translate } = mockModels();
    create.mockRejectedValueOnce(new DOMException("Service crashed", "NotSupportedError"));
    const adapter = new BuiltInTranslator("zh-Hant");
    const text = "マグニチュード七点四。気温は二十七点五度。三点二塁打。";
    await adapter.translate(text, "ja", false, window, vi.fn());
    expect(create).toHaveBeenCalledTimes(2);
    expect(translate).toHaveBeenCalledWith("マグニチュード7.4。気温は27.5度。三点二塁打。");
    await adapter.translate("三点五度", "zh", false, window, vi.fn());
    expect(translate).toHaveBeenLastCalledWith("三点五度");
  });

  it("shares download progress but translates only the latest line in each player", async () => {
    const { create, availability, translate } = mockModels();
    availability.mockResolvedValue("downloadable");
    let finish!: (translator: { translate: typeof translate }) => void;
    const monitor = new EventTarget();
    create.mockImplementationOnce(async (options) => {
      options.monitor(monitor);
      return new Promise<{ translate: typeof translate }>((resolve) => { finish = resolve; });
    });
    const adapter = new BuiltInTranslator("zh-Hant");
    const first = vi.fn(), second = vi.fn(), latest = vi.fn();
    const old = adapter.translate("old", "ja", true, window, first);
    const frame = document.body.appendChild(document.createElement("iframe"));
    const other = adapter.translate("other", "ja", false, frame.contentWindow!, second);
    await vi.waitFor(() => expect(first).toHaveBeenCalledWith(0));
    monitor.dispatchEvent(Object.assign(new Event("downloadprogress"), { loaded: 0.42 }));
    const current = adapter.translate("current", "ja", false, window, latest);
    expect(latest).toHaveBeenCalledWith(42);
    expect(second).toHaveBeenCalledWith(42);
    expect(create).toHaveBeenCalledOnce();
    finish({ translate });
    expect(await Promise.all([old, other, current])).toEqual(["", "譯文 other", "譯文 current"]);
    expect(translate).toHaveBeenCalledTimes(2);
  });

  it("starts with the player gesture, times out despite new captions and retries the latest line", async () => {
    const { create, availability } = mockModels();
    availability.mockResolvedValue("downloadable");
    create.mockImplementationOnce(() => new Promise(() => {}));
    const { toggle } = await mountLivePlayer();
    vi.useFakeTimers();
    const activation = { isActive: true };
    vi.stubGlobal("navigator", { userActivation: activation });
    toggle.click();
    const [, receive] = vi.mocked(captureVoice).mock.calls[0];
    receive("ja 最初");
    await vi.advanceTimersByTimeAsync(20000);
    expect(document.body.textContent).toContain("正在下載語言包");
    activation.isActive = false;
    receive("ja 最新");
    await vi.advanceTimersByTimeAsync(10000);
    expect(create.mock.calls[0][0].signal.aborted).toBe(true);
    expect(document.body.textContent).toContain("30 秒");
    const retry = document.querySelector<HTMLButtonElement>('[data-role="enable"]')!;
    expect(retry.textContent).toBe("重試");
    retry.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(document.body.textContent).toContain("譯文 ja 最新");
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("can retry a blocked model download from the overlay without enabling YouTube CC", async () => {
    const { create, availability } = mockModels();
    availability.mockResolvedValue("downloadable");
    const { toggle, stop } = await mountLivePlayer();
    expect(captureVoice).not.toHaveBeenCalled();
    toggle.click();
    expect(captureVoice).toHaveBeenCalledOnce();
    const [video, receive] = vi.mocked(captureVoice).mock.calls[0];
    expect(video).toBe(document.querySelector("video"));
    receive("ja こんにちは");
    const button = document.querySelector<HTMLButtonElement>('[data-role="enable"]')!;
    await vi.waitFor(() => expect(button.hidden).toBe(false));
    expect(create).not.toHaveBeenCalled();
    button.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("譯文 ja こんにちは"));
    expect(button.hidden).toBe(true);
    toggle.click();
    expect(stop).toHaveBeenCalledOnce();
    expect(document.getElementById("hdx-bilingual-caption")).toBeNull();
  });

  it("starts from a multiview thumbnail, allows cancellation and waits for the live toolbar", async () => {
    const { toggle, stop } = await mountLivePlayer();
    const video = document.querySelector("video")!;
    document.querySelector(".ytp-right-controls")!.remove();
    document.body.insertAdjacentHTML("beforeend", `
      <div id="player-controls">
        <div class="ytmCuedOverlayHost"><button class="ytmCuedOverlayPlayButton"></button></div>
        <div class="player-controls-top"></div>
      </div>`);
    const top = document.querySelector(".player-controls-top")!;
    const play = vi.fn();
    document.querySelector(".ytmCuedOverlayPlayButton")!.addEventListener("click", play);
    await vi.waitFor(() => expect(toggle.parentElement).toBe(top));
    toggle.click();
    expect(play).toHaveBeenCalledOnce();
    toggle.click();
    expect(document.getElementById("hdx-bilingual-caption")).toBeNull();
    video.dispatchEvent(new Event("playing"));
    expect(captureVoice).not.toHaveBeenCalled();

    toggle.click();
    Object.defineProperties(video, { paused: { value: false }, readyState: { value: 4 } });
    video.dispatchEvent(new Event("playing"));
    expect(captureVoice).not.toHaveBeenCalled();
    top.insertAdjacentHTML("beforeend", '<div class="player-controls-top-right"></div>');
    await vi.waitFor(() => expect(captureVoice).toHaveBeenCalledOnce());
    expect(toggle.parentElement).toBe(top.querySelector(".player-controls-top-right"));
    expect(document.querySelectorAll(".hdx-translate-button")).toHaveLength(1);
    toggle.click();
    expect(stop).toHaveBeenCalledOnce();
  });

  it("follows the detached Holodex toolbar and toggles voice on its live video", async () => {
    const { toggle, stop } = await mountLivePlayer();
    const player = document.getElementById("movie_player")!;
    player.classList.remove("ytp-live");
    player.querySelector(".ytp-right-controls")!.remove();
    document.body.insertAdjacentHTML("beforeend", `
      <div id="player-controls">
        <div class="player-controls-top-right">
          <volume-controls></volume-controls>
          <yt-closed-captions-toggle-button><button aria-pressed="false"></button></yt-closed-captions-toggle-button>
        </div>
        <div class="ytwPlayerTimeDisplayLiveDot"></div>
      </div>`);
    const bar = document.querySelector(".player-controls-top-right")!;
    await vi.waitFor(() => expect(toggle.nextElementSibling).toBe(bar.querySelector("yt-closed-captions-toggle-button")));
    toggle.click();
    expect(vi.mocked(captureVoice).mock.calls[0][0]).toBe(player.querySelector("video"));
    expect(document.querySelector("body > #hdx-bilingual-caption")).not.toBeNull();
    bar.replaceChildren(document.createElement("yt-closed-captions-toggle-button"));
    await vi.waitFor(() => expect(bar.firstElementChild).toBe(toggle));
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    toggle.click();
    expect(stop).toHaveBeenCalledOnce();
    expect(document.querySelector("#hdx-bilingual-caption")).toBeNull();
  });

  it("uses the separate embed CC toggle for recordings and restores it on stop", async () => {
    mockModels();
    get.mockResolvedValueOnce(true).mockResolvedValueOnce("zh-Hant");
    document.body.innerHTML = `
      <div id="movie_player"><video></video><span class="ytp-caption-segment">ja こんにちは</span></div>
      <div id="player-controls"><div class="player-controls-top-right">
        <yt-closed-captions-toggle-button><button aria-pressed="false"></button></yt-closed-captions-toggle-button>
      </div></div>`;
    const cc = document.querySelector("button")!;
    cc.onclick = () => cc.setAttribute("aria-pressed", String(cc.getAttribute("aria-pressed") !== "true"));
    dispose = await startBilingualCaptions();
    const toggle = document.querySelector<HTMLButtonElement>(".hdx-translate-button")!;
    toggle.click();
    expect(cc.getAttribute("aria-pressed")).toBe("true");
    await vi.waitFor(() => expect(document.body.textContent).toContain("譯文 ja こんにちは"));
    expect(captureVoice).not.toHaveBeenCalled();
    toggle.click();
    expect(cc.getAttribute("aria-pressed")).toBe("false");
  });

  it("allows cancelling during preroll and tears down the player on navigation", async () => {
    const { toggle, stop } = await mountLivePlayer();
    const player = document.getElementById("movie_player")!;
    player.classList.add("ad-showing");
    toggle.click();
    toggle.click();
    player.classList.remove("ad-showing");
    await Promise.resolve();
    expect(captureVoice).not.toHaveBeenCalled();
    player.classList.add("ad-showing");
    toggle.click();
    player.classList.remove("ad-showing");
    await vi.waitFor(() => expect(captureVoice).toHaveBeenCalledOnce());
    document.dispatchEvent(new Event("yt-navigate-start"));
    expect(stop).toHaveBeenCalledOnce();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
  });

  it("stays off until clicked, mounts by CC and resets when navigating", async () => {
    const { create } = mockModels();
    get.mockResolvedValueOnce(true).mockResolvedValueOnce("zh-Hant");
    document.body.innerHTML = `
      <div id="movie_player">
        <span class="ytp-caption-segment">ja こんにちは</span>
        <div class="ytp-right-controls"><button class="ytp-subtitles-button" aria-pressed="false"></button></div>
      </div>`;
    const cc = document.querySelector<HTMLButtonElement>(".ytp-subtitles-button")!;
    cc.onclick = () => cc.setAttribute("aria-pressed", String(cc.getAttribute("aria-pressed") !== "true"));
    dispose = await startBilingualCaptions();
    const button = document.querySelector<HTMLButtonElement>(".hdx-translate-button")!;
    expect(button.nextElementSibling).toBe(cc);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(document.getElementById("hdx-bilingual-caption")).toBeNull();
    expect(create).not.toHaveBeenCalled();
    button.click();
    expect(cc.getAttribute("aria-pressed")).toBe("true");
    await vi.waitFor(() => expect(document.querySelector("#movie_player [data-role=translated]")?.textContent).toBe("譯文 ja こんにちは"));
    button.click();
    expect(document.getElementById("hdx-bilingual-caption")).toBeNull();
    expect(cc.getAttribute("aria-pressed")).toBe("false");
    cc.click();
    button.click();
    document.dispatchEvent(new Event("yt-navigate-start"));
    expect(cc.getAttribute("aria-pressed")).toBe("true");
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(document.getElementById("hdx-bilingual-caption")).toBeNull();
    cc.parentElement!.replaceChildren(cc);
    await vi.waitFor(() => expect(cc.previousElementSibling).toBe(button));
  });

  it("ignores late translations and keeps CC translation off after capture stops", async () => {
    const { translate } = mockModels();
    const { toggle, stop } = await mountLivePlayer();
    let finish!: (value: string) => void;
    translate.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    toggle.click();
    const [, receive] = vi.mocked(captureVoice).mock.calls[0];
    receive("ja 古い");
    await vi.waitFor(() => expect(translate).toHaveBeenCalledOnce());
    receive("ja 新しい");
    await vi.waitFor(() => expect(document.body.textContent).toContain("譯文 ja 新しい"));
    finish("過期");
    const cc = document.createElement("span");
    cc.className = "ytp-caption-segment";
    cc.textContent = "ja 字幕";
    document.body.append(cc);
    await new Promise((resolve) => setTimeout(resolve, 180));
    const output = document.querySelector('[data-role="translated"]')!;
    expect(output.textContent).toBe("譯文 ja 新しい");
    toggle.click();
    expect(stop).toHaveBeenCalledOnce();
    cc.textContent = "ja 次の字幕";
    expect(document.getElementById("hdx-bilingual-caption")).toBeNull();
  });
});
