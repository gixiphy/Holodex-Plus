import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startBilingualCaptions } from "../../src/pages/content/captions";
import { CAPTION_CHANNEL, CAPTION_VERSION } from "../../src/pages/content/captions/contracts";
import * as playerControls from "../../src/pages/content/captions/player";
import { captureVoice } from "../../src/pages/content/captions/voice";
import manifest from "../../manifest.json";

const get = vi.hoisted(() => vi.fn());
vi.mock("../../src/pages/content/captions/voice", () => ({ captureVoice: vi.fn() }));
vi.mock("@utils", () => ({ Options: { get } }));

const stop = vi.fn();
const path = location.pathname;
let dispose: (() => void) | undefined;

const playerHTML = `
  <div class="video-player__container">
    <video></video>
    <div class="player-controls">
      <div class="player-controls__left-control-group"><button></button></div>
      <div class="player-controls__right-control-group"><button data-a-target="player-settings-button"></button></div>
    </div>
  </div>`;

beforeEach(() => {
  get.mockImplementation(async (key: string) => key === "bilingualCaptions" ? true : "zh-Hant");
  vi.mocked(captureVoice).mockReturnValue(stop);
  const install = playerControls.installTranslationButton;
  // jsdom has no trusted pointer events.
  vi.spyOn(playerControls, "installTranslationButton").mockImplementation((doc, toggle) =>
    install(doc, (player) => toggle(player, true)));
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  history.replaceState(null, "", path);
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function mount(html = playerHTML) {
  document.body.innerHTML = html;
  dispose = await startBilingualCaptions();
  return document.querySelector<HTMLButtonElement>(".hdx-translate-button")!;
}

const group = () => document.querySelector(".player-controls__right-control-group")!;
const overlay = () => document.getElementById("hdx-bilingual-caption");
const isOff = (button: HTMLElement) => {
  expect(overlay()).toBeNull();
  expect(button.getAttribute("aria-pressed")).toBe("false");
};

function addPlayButton() {
  const play = document.createElement("button");
  play.dataset.aTarget = "player-overlay-play-button";
  play.onclick = vi.fn();
  document.querySelector(".video-player__container")!.append(play);
  return play.onclick;
}

function startPlaying() {
  const video = document.querySelector("video")!;
  Object.defineProperties(video, { paused: { value: false }, readyState: { value: 4 } });
  video.dispatchEvent(new Event("playing"));
}

describe("Twitch player translation", () => {
  it("runs on both Twitch player hosts but not in chat frames", () => {
    const script = manifest.content_scripts.find(({ js }) => js[0].includes("/twitch/"));
    expect(script).toMatchObject({
      matches: ["https://www.twitch.tv/*", "https://player.twitch.tv/*"],
      exclude_matches: ["https://www.twitch.tv/embed/*", "https://www.twitch.tv/popout/*"],
      all_frames: true,
    });
  });

  it("mounts one button at the left of the right controls and restores it with its state", async () => {
    const button = await mount();
    expect(group().firstElementChild).toBe(button);
    expect(button.style.width).toBe("30px");
    isOff(button);
    button.click();
    const rebuilt = document.createElement("div");
    rebuilt.className = "player-controls__right-control-group";
    rebuilt.append(document.createElement("button"));
    group().replaceWith(rebuilt);
    await vi.waitFor(() => expect(rebuilt.firstElementChild).toBe(button));
    expect(document.querySelectorAll(".hdx-translate-button")).toHaveLength(1);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(stop).not.toHaveBeenCalled();
  });

  it("mounts when the player renders after the content script starts", async () => {
    await mount("");
    document.body.innerHTML = playerHTML;
    await vi.waitFor(() => expect(group().firstElementChild?.className).toBe("hdx-translate-button"));
  });

  it("captures the clicked container's video and stops without pausing it", async () => {
    const button = await mount(playerHTML + playerHTML);
    const [first, second] = document.querySelectorAll(".video-player__container");
    second.querySelector(".player-controls__right-control-group")!.prepend(button);
    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    button.click();
    expect(captureVoice).toHaveBeenCalledOnce();
    expect(vi.mocked(captureVoice).mock.calls[0][0]).toBe(second.querySelector("video"));
    expect(second.contains(overlay())).toBe(true);
    expect(first.contains(overlay())).toBe(false);
    button.click();
    button.click();
    button.click();
    expect(stop).toHaveBeenCalledTimes(2);
    expect(pause).not.toHaveBeenCalled();
    isOff(button);
  });

  it("plays an unstarted video, allows cancellation, then waits for playback", async () => {
    const button = await mount();
    const play = addPlayButton();
    button.click();
    expect(play).toHaveBeenCalledOnce();
    expect(overlay()!.textContent).toContain("等待影片開始播放");
    button.click();
    expect(play).toHaveBeenCalledOnce();
    button.click();
    expect(play).toHaveBeenCalledOnce();
    button.click();
    isOff(button);
    document.querySelector("video")!.dispatchEvent(new Event("playing"));
    expect(captureVoice).not.toHaveBeenCalled();
    button.click();
    startPlaying();
    expect(captureVoice).toHaveBeenCalledOnce();
  });

  it("does not start from a cancelled wait even if playback begins", async () => {
    const button = await mount();
    addPlayButton();
    button.click();
    button.click();
    button.click();
    button.click();
    startPlaying();
    expect(captureVoice).not.toHaveBeenCalled();
  });

  it("explains a playback timeout and then closes", async () => {
    const button = await mount();
    const play = addPlayButton();
    vi.useFakeTimers();
    button.click();
    vi.advanceTimersByTime(20000);
    expect(overlay()!.textContent).toContain("影片尚未開始播放");
    expect(button.getAttribute("aria-pressed")).toBe("false");
    button.click();
    expect(play).toHaveBeenCalledTimes(2);
    expect(button.dataset.mode).toBe("translate");
    vi.advanceTimersByTime(8000);
    expect(overlay()!.textContent).toContain("等待影片開始播放");
    vi.advanceTimersByTime(12000);
    expect(overlay()!.textContent).toContain("影片尚未開始播放");
    expect(button.getAttribute("aria-pressed")).toBe("false");
    vi.advanceTimersByTime(8000);
    isOff(button);
  });

  it("starts the live caption mode selected while waiting for playback", async () => {
    const button = await mount();
    const play = addPlayButton();
    button.click();
    button.click();
    expect(button.dataset.mode).toBe("live");
    expect(play).toHaveBeenCalledOnce();
    expect(captureVoice).not.toHaveBeenCalled();
    startPlaying();
    expect(play).toHaveBeenCalledOnce();
    expect(captureVoice).toHaveBeenCalledOnce();
    expect(vi.mocked(captureVoice).mock.calls[0][4]).toEqual({ model: "sensevoice", speakers: false });
    expect(button.dataset.mode).toBe("live");
  });

  it("captures the new player when the button moves before switching to live captions", async () => {
    const button = await mount(playerHTML + playerHTML);
    const [first, second] = document.querySelectorAll(".video-player__container");
    button.click();
    expect(vi.mocked(captureVoice).mock.calls[0][0]).toBe(first.querySelector("video"));
    second.querySelector(".player-controls__right-control-group")!.prepend(button);
    button.click();
    expect(stop).toHaveBeenCalledOnce();
    expect(captureVoice).toHaveBeenCalledTimes(2);
    expect(vi.mocked(captureVoice).mock.calls[1][0]).toBe(second.querySelector("video"));
    expect(vi.mocked(captureVoice).mock.calls[1][4]).toEqual({ model: "sensevoice", speakers: false });
    expect(button.dataset.mode).toBe("live");
  });

  it("keeps the playback timeout after switching to speaker translation", async () => {
    const button = await mount();
    addPlayButton();
    vi.useFakeTimers();
    button.click();
    button.click();
    expect(overlay()!.textContent).toContain("開始後會使用即時字幕");
    button.click();
    expect(overlay()!.textContent).toContain("開始後會使用多人聲辨識翻譯");
    vi.advanceTimersByTime(20000);
    expect(overlay()!.textContent).toContain("影片尚未開始播放");
    expect(button.getAttribute("aria-pressed")).toBe("false");
  });

  it.each(["video-ad-label", "video-ad-countdown"])("waits for %s to go away and can be cancelled", async (target) => {
    const button = await mount();
    const ad = document.createElement("span");
    ad.dataset.aTarget = target;
    const wrapper = document.createElement("div");
    wrapper.append(ad);
    const container = document.querySelector(".video-player__container")!;
    container.append(wrapper);
    button.click();
    expect(overlay()!.textContent).toContain("廣告結束後");
    button.click();
    button.click();
    button.click();
    wrapper.remove();
    await new Promise((resolve) => setTimeout(resolve));
    expect(captureVoice).not.toHaveBeenCalled();
    container.append(wrapper);
    button.click();
    ad.remove();
    await vi.waitFor(() => expect(captureVoice).toHaveBeenCalledOnce());
  });

  it.each<[string, () => void]>([
    ["route change", () => { history.pushState(null, "", "/other"); document.body.append("next page"); }],
    ["back navigation", () => { history.replaceState(null, "", "/other"); window.dispatchEvent(new Event("popstate")); }],
    ["video removal", () => document.querySelector("video")!.remove()],
    ["player removal", () => document.querySelector(".video-player__container")!.remove()],
  ])("stops capturing on %s", async (_name, leave) => {
    const button = await mount();
    button.click();
    document.body.append("chat message");
    await new Promise((resolve) => setTimeout(resolve));
    expect(stop).not.toHaveBeenCalled();
    leave();
    await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
    isOff(button);
  });

  it("stops watching the page once turned off", async () => {
    const button = await mount();
    // Track only this session: the button's own observer stays alive so the button can be remounted.
    const live = new Set<MutationObserver>();
    const { observe, disconnect } = MutationObserver.prototype;
    vi.spyOn(MutationObserver.prototype, "observe").mockImplementation(function (this: MutationObserver, ...args) {
      live.add(this);
      return observe.apply(this, args);
    });
    const disconnected = vi.spyOn(MutationObserver.prototype, "disconnect").mockImplementation(function (this: MutationObserver) {
      live.delete(this);
      return disconnect.call(this);
    });
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    button.click();
    // One observer watches the page, the other keeps the caption overlay placed.
    expect(live.size).toBe(2);
    const popstate = add.mock.calls.filter(([type]) => type === "popstate");
    expect(popstate).toHaveLength(1);
    button.click();
    button.click();
    button.click();
    expect(live.size).toBe(0);
    expect(remove).toHaveBeenCalledWith(...popstate[0]);
  });

  it("shows capture and backend failures and turns the button off", async () => {
    const button = await mount();
    vi.mocked(captureVoice).mockImplementationOnce(() => { throw new Error("No audio track"); });
    button.click();
    expect(overlay()!.textContent).toContain("無法擷取此影片的聲音");
    expect(button.getAttribute("aria-pressed")).toBe("false");
    button.click();
    const [, , onEnd] = vi.mocked(captureVoice).mock.calls[1];
    onEnd("LiveCaption 連線中斷。", true);
    expect(overlay()!.textContent).toContain("LiveCaption 連線中斷。");
    expect(overlay()!.querySelector("button")!.textContent).toBe("設定 LiveCaption");
    expect(button.getAttribute("aria-pressed")).toBe("false");
    document.querySelector("video")!.remove();
    await vi.waitFor(() => expect(overlay()).toBeNull());
    button.click();
    expect(overlay()!.textContent).toContain("請先播放影片");
  });

  it("translates an embedded player's caption in Holodex and replies only to that frame", async () => {
    vi.stubGlobal("Translator", {
      availability: async () => "available",
      create: async () => ({ translate: async (text: string) => "譯文 " + text }),
    });
    await mount("<iframe></iframe><iframe></iframe>");
    const [frame, other] = [...document.querySelectorAll("iframe")].map(({ contentWindow }) =>
      ({ window: contentWindow!, post: vi.spyOn(contentWindow!, "postMessage").mockImplementation(() => {}) }));
    const send = (origin: string, id: number) => window.dispatchEvent(new MessageEvent("message", {
      origin,
      source: frame.window,
      data: {
        channel: CAPTION_CHANNEL, version: CAPTION_VERSION, type: "caption", text: "こんにちは", id, sourceLanguage: "ja",
      },
    }));
    send("https://player.twitch.tv.evil.example", 1);
    send("https://player.twitch.tv", 2);
    await vi.waitFor(() => expect(frame.post).toHaveBeenCalled());
    expect(frame.post.mock.calls).toEqual([
      [expect.objectContaining({ type: "translation", text: "譯文 こんにちは", id: 2 }), "https://player.twitch.tv"],
    ]);
    expect(other.post).not.toHaveBeenCalled();
  });
});
