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

const withSignal = expect.objectContaining({ signal: expect.any(AbortSignal) });
const translated = () => document.querySelector<HTMLElement>('[data-role="translated"]')!;
const note = () => document.querySelector('[data-role="note"]')!.textContent;

function mockModels() {
  const detect = vi.fn(async (text: string) => ({ languages: [{ language: text.split(" ")[0] }] }));
  const translate = vi.fn(async (text: string, _options?: { signal?: AbortSignal }) => "譯文 " + text);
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

  it("keeps voice captions inside the languages LiveCaption can recognize", async () => {
    const detectLanguage = vi.fn(async () => ({ isReliable: true, languages: [{ language: "fr" }] }));
    vi.stubGlobal("chrome", { i18n: { detectLanguage } });
    expect(await detectSource("Nice!", "", true)).toBe("en");
    expect(await detectSource("ナイス", "", true)).toBe("ja");
    expect(await detectSource("나이스", "", true)).toBe("ko");
    expect(detectLanguage).not.toHaveBeenCalled();
    expect(await detectSource("Nice!", "", false)).toBe("fr");
  });

  it("preserves Japanese decimal measurements and retries a crashed installed model once", async () => {
    const { create, translate } = mockModels();
    create.mockRejectedValueOnce(new DOMException("Service crashed", "NotSupportedError"));
    const adapter = new BuiltInTranslator("zh-Hant");
    const text = "マグニチュード七点四。気温は二十七点五度。三点二塁打。";
    await adapter.translate(text, "ja", false, window, vi.fn());
    expect(create).toHaveBeenCalledTimes(2);
    expect(translate).toHaveBeenCalledWith("マグニチュード7.4。気温は27.5度。三点二塁打。", withSignal);
    await adapter.translate("三点五度", "zh", false, window, vi.fn());
    expect(translate).toHaveBeenLastCalledWith("三点五度", withSignal);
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
    toggle.click();
    toggle.click();
    expect(stop).toHaveBeenCalledTimes(2);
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
    expect(play).toHaveBeenCalledOnce();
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
    toggle.click();
    toggle.click();
    expect(stop).toHaveBeenCalledTimes(2);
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
    toggle.click();
    toggle.click();
    expect(stop).toHaveBeenCalledTimes(2);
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
    const install = playerControls.installTranslationButton;
    vi.spyOn(playerControls, "installTranslationButton").mockImplementation((doc, toggle) =>
      install(doc, (player) => toggle(player, true)));
    vi.mocked(captureVoice).mockReturnValue(vi.fn());
    dispose = await startBilingualCaptions();
    const toggle = document.querySelector<HTMLButtonElement>(".hdx-translate-button")!;
    toggle.click();
    expect(cc.getAttribute("aria-pressed")).toBe("true");
    await vi.waitFor(() => expect(document.body.textContent).toContain("譯文 ja こんにちは"));
    expect(captureVoice).not.toHaveBeenCalled();
    toggle.click();
    expect(toggle.dataset.mode).toBe("live");
    expect(cc.getAttribute("aria-pressed")).toBe("false");
    expect(captureVoice).toHaveBeenCalledOnce();
    expect(vi.mocked(captureVoice).mock.calls[0][4]).toEqual({ model: "sensevoice", speakers: false });
    toggle.click();
    expect(toggle.dataset.mode).toBe("speakers");
    expect(cc.getAttribute("aria-pressed")).toBe("false");
    toggle.click();
    expect(toggle.dataset.mode).toBe("off");
    expect(cc.getAttribute("aria-pressed")).toBe("false");
  });

  it("allows cancelling during preroll and tears down the player on navigation", async () => {
    const { toggle, stop } = await mountLivePlayer();
    const player = document.getElementById("movie_player")!;
    player.classList.add("ad-showing");
    toggle.click();
    toggle.click();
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
    button.click();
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
    vi.useFakeTimers();
    let finish!: (value: string) => void;
    // This model ignores the abort signal, so only the timeout can release the queue.
    translate.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    toggle.click();
    const [, receive] = vi.mocked(captureVoice).mock.calls[0];
    receive("ja 古い");
    await vi.advanceTimersByTimeAsync(0);
    expect(translate).toHaveBeenCalledOnce();
    receive("ja 新しい");
    await vi.advanceTimersByTimeAsync(9999);
    expect(translate).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(document.body.textContent).toContain("譯文 ja 新しい");
    expect(translate.mock.calls[0][1]!.signal!.aborted).toBe(true);
    finish("過期");
    const cc = document.createElement("span");
    cc.className = "ytp-caption-segment";
    cc.textContent = "ja 字幕";
    document.body.append(cc);
    await vi.advanceTimersByTimeAsync(180);
    const output = document.querySelector('[data-role="translated"]')!;
    expect(output.textContent).toBe("譯文 ja 新しい");
    toggle.click();
    toggle.click();
    toggle.click();
    expect(stop).toHaveBeenCalledTimes(2);
    cc.textContent = "ja 次の字幕";
    expect(document.getElementById("hdx-bilingual-caption")).toBeNull();
  });

  it("keeps showing translations when speech outpaces the model", async () => {
    const { translate } = mockModels();
    const { toggle } = await mountLivePlayer();
    vi.useFakeTimers();
    let running = 0, peak = 0;
    translate.mockImplementation(async (text) => {
      peak = Math.max(peak, ++running);
      await new Promise((resolve) => setTimeout(resolve, 800));
      running--;
      return "譯文 " + text;
    });
    toggle.click();
    const [, receive] = vi.mocked(captureVoice).mock.calls[0];
    const seen = new Set<string>();
    for (let line = 1; line <= 10; line++) {
      receive(`ja は${line}`);
      await vi.advanceTimersByTimeAsync(500);
      seen.add(translated().textContent!);
    }
    seen.delete("");
    expect(seen.size).toBeGreaterThanOrEqual(4);
    await vi.advanceTimersByTimeAsync(1100);
    expect(translated().textContent).toBe("譯文 ja は10");
    expect(peak).toBe(1);
    expect(translate.mock.calls.length).toBeLessThan(10);
  });

  it("dims the previous translation and leaves the newest line's timers alone", async () => {
    const { translate } = mockModels();
    const { toggle } = await mountLivePlayer();
    vi.useFakeTimers();
    const finish: ((value: string) => void)[] = [];
    translate.mockImplementation(() => new Promise((resolve) => { finish.push(resolve); }));
    toggle.click();
    const [, receive] = vi.mocked(captureVoice).mock.calls[0];
    receive("ja は1");
    await vi.advanceTimersByTimeAsync(0);
    receive("ja は2");
    await vi.advanceTimersByTimeAsync(1000);
    finish[0]("第1句");
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector('[data-role="original"]')!.textContent).toBe("ja は2");
    expect(translated().textContent).toBe("第1句");
    expect(translated().hasAttribute("data-stale")).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(note()).toBe("正在翻譯…");
    await vi.advanceTimersByTimeAsync(8000);
    expect(translated().textContent).toBe("第1句");
    finish[1]("第2句");
    await vi.advanceTimersByTimeAsync(0);
    expect(translated().textContent).toBe("第2句");
    expect(translated().hasAttribute("data-stale")).toBe(false);
    expect(note()).toBe("");
    receive("ja は3");
    expect(translated().textContent).toBe("第2句");
    expect(translated().hasAttribute("data-stale")).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    finish[2]("第3句");
    await vi.advanceTimersByTimeAsync(7999);
    expect(translated().textContent).toBe("第3句");
    await vi.advanceTimersByTimeAsync(1);
    expect(translated().textContent).toBe("");
  });

  it.each([
    ["an empty result", "zh-Hant 最新", ""],
    ["an error", "xx 最新", "瀏覽器不支援此語言組合，目前僅顯示原文。"],
    ["a cleared caption", "", ""],
  ])("does not bring back an older translation after %s", async (_, latest, message) => {
    const { translate, availability } = mockModels();
    availability.mockImplementation((async ({ sourceLanguage }: { sourceLanguage: string }) =>
      sourceLanguage === "xx" ? "unavailable" : "available") as never);
    const { toggle } = await mountLivePlayer();
    vi.useFakeTimers();
    toggle.click();
    const [, receive] = vi.mocked(captureVoice).mock.calls[0];
    receive("ja は1");
    await vi.advanceTimersByTimeAsync(0);
    expect(translated().textContent).toBe("譯文 ja は1");
    let finish!: (value: string) => void;
    translate.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    receive("ja は2");
    await vi.advanceTimersByTimeAsync(0);
    receive(latest);
    await vi.advanceTimersByTimeAsync(0);
    expect(translated().textContent).toBe("");
    finish("第2句");
    await vi.advanceTimersByTimeAsync(0);
    expect(translated().textContent).toBe("");
    expect(note()).toBe(message);
  });

  it("hides the previous translation while another language downloads", async () => {
    const { create, availability } = mockModels();
    const { toggle } = await mountLivePlayer();
    vi.useFakeTimers();
    toggle.click();
    const [, receive] = vi.mocked(captureVoice).mock.calls[0];
    receive("ja は1");
    await vi.advanceTimersByTimeAsync(0);
    availability.mockResolvedValue("downloading");
    create.mockImplementationOnce(() => new Promise(() => {}));
    receive("Hello");
    await vi.advanceTimersByTimeAsync(0);
    expect(translated().textContent).toBe("");
    expect(note()).toContain("正在下載語言包（en → zh-Hant）0%");
  });

  it("drops results from before the translation was stopped and restarted", async () => {
    const { translate } = mockModels();
    const { toggle } = await mountLivePlayer();
    vi.useFakeTimers();
    let finish!: (value: string) => void;
    translate.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    toggle.click();
    vi.mocked(captureVoice).mock.calls[0][1]("ja は1");
    await vi.advanceTimersByTimeAsync(0);
    toggle.click();
    toggle.click();
    toggle.click();
    toggle.click();
    vi.mocked(captureVoice).mock.calls.at(-1)![1]("ja は2");
    finish("前次");
    await Promise.resolve();
    await Promise.resolve();
    expect(translated().textContent).not.toBe("前次");
    await vi.advanceTimersByTimeAsync(0);
    expect(translated().textContent).toBe("譯文 ja は2");
  });

  it("gives a queued line a new model after the previous one hangs", async () => {
    const { create } = mockModels();
    vi.useFakeTimers();
    const hung = vi.fn((_text: string) => new Promise<string>(() => {}));
    const healthy = vi.fn(async (text: string) => "新 " + text);
    create.mockResolvedValueOnce({ translate: hung }).mockResolvedValueOnce({ translate: healthy });
    const adapter = new BuiltInTranslator("zh-Hant");
    const line = (text: string) => adapter.translate(text, "ja", false, window, vi.fn());
    const first = line("1").catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(0);
    const skipped = line("2");
    await vi.advanceTimersByTimeAsync(0);
    const latest = line("3");
    // A superseded line settles at once instead of waiting for the hung one.
    expect(await skipped).toBe("");
    await vi.advanceTimersByTimeAsync(10000);
    expect(await first).toBe("failed");
    expect(await latest).toBe("新 3");
    expect(hung).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("queues each player separately", async () => {
    const { translate } = mockModels();
    const frame = document.body.appendChild(document.createElement("iframe")).contentWindow!;
    let finish!: (value: string) => void;
    translate.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const adapter = new BuiltInTranslator("zh-Hant");
    const first = adapter.translate("1", "ja", false, window, vi.fn());
    const queued = adapter.translate("2", "ja", false, window, vi.fn());
    await vi.waitFor(() => expect(translate).toHaveBeenCalledOnce());
    expect(await adapter.translate("3", "ja", false, frame, vi.fn())).toBe("譯文 3");
    finish("完成");
    expect(await Promise.all([first, queued])).toEqual(["", "完成"]);
  });

  it("ignores out-of-order replies from the top frame", async () => {
    mockModels();
    get.mockResolvedValueOnce(true).mockResolvedValueOnce("zh-Hant");
    const win = document.body.appendChild(document.createElement("iframe")).contentWindow! as Window & typeof globalThis;
    Object.defineProperty(win.location, "ancestorOrigins", { value: ["https://holodex.net"] });
    const post = vi.spyOn(win.parent, "postMessage").mockImplementation(() => {});
    const doc = win.document;
    doc.body.innerHTML = `
      <div id="movie_player">
        <span class="ytp-caption-segment">ja は1</span>
        <div class="ytp-right-controls"><button class="ytp-subtitles-button" aria-pressed="true"></button></div>
      </div>`;
    dispose = await startBilingualCaptions(win);
    vi.useFakeTimers();
    doc.querySelector<HTMLButtonElement>(".hdx-translate-button")!.click();
    const caption = doc.querySelector(".ytp-caption-segment")!;
    for (const text of ["ja は2", "ja は3"]) {
      await vi.advanceTimersByTimeAsync(200);
      caption.textContent = text;
    }
    await vi.advanceTimersByTimeAsync(200);
    const ids = post.mock.calls.map(([message]) => (message as { id: number }).id);
    expect(ids).toHaveLength(3);
    const reply = (id: number, text: string, extra = {}) => {
      const event = new win.MessageEvent("message", {
        origin: "https://holodex.net",
        data: { channel: "hdx-bilingual-caption", version: 1, type: "translation", id, text, ...extra },
      });
      Object.defineProperty(event, "source", { value: win.parent });
      win.dispatchEvent(event);
    };
    const output = doc.querySelector('[data-role="translated"]')!;
    reply(ids[1], "第2句");
    expect(output.textContent).toBe("第2句");
    reply(ids[0], "第1句");
    reply(ids[0], "");
    reply(ids[1], "", { error: "failed" });
    reply(ids[1], "", { progress: 10 });
    expect(output.textContent).toBe("第2句");
    expect(doc.querySelector('[data-role="note"]')!.textContent).toBe("");
    reply(ids[2], "第3句");
    reply(ids[1], "第2句");
    expect(output.textContent).toBe("第3句");
  });
});
