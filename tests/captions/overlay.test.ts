import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCaptionOverlay, type CaptionOverlay } from "../../src/pages/content/captions/overlay";

type Box = { x: number; y: number; w: number; h: number };

const boxes = new WeakMap<Element, Box>();
const frames: FrameRequestCallback[] = [];
let frameId = 0;
let overlay: CaptionOverlay | undefined;
let view = { width: 409, height: 253 };

function setBox(el: Element, box: Box) {
  boxes.set(el, box);
}

function installLayout() {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const box = boxes.get(this) ?? { x: 0, y: 0, w: 0, h: 0 };
    return {
      x: box.x,
      y: box.y,
      left: box.x,
      top: box.y,
      width: box.w,
      height: box.h,
      right: box.x + box.w,
      bottom: box.y + box.h,
      toJSON() { return this; },
    } as DOMRect;
  });
  Object.defineProperty(window, "innerWidth", { configurable: true, get: () => view.width });
  Object.defineProperty(window, "innerHeight", { configurable: true, get: () => view.height });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.push(callback);
    return ++frameId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    void id;
  });
  window.requestAnimationFrame = (callback: FrameRequestCallback) => {
    frames.push(callback);
    return ++frameId;
  };
  window.cancelAnimationFrame = () => {};
}

function flushFrame() {
  const pending = frames.splice(0, frames.length);
  for (const callback of pending) callback(performance.now());
}

function framesFor(count: number) {
  for (let i = 0; i < count; i++) flushFrame();
}

async function microtasks() {
  await Promise.resolve();
  await Promise.resolve();
}

function root() {
  return document.getElementById("hdx-bilingual-caption")!;
}

function button() {
  return root().querySelector<HTMLButtonElement>('[data-role="enable"]')!;
}

function captionBottom() {
  const el = root();
  const bottom = Number.parseFloat(el.style.bottom);
  const position = el.style.position;
  if (position === "fixed") return view.height - bottom;
  const host = el.parentElement!;
  return host.getBoundingClientRect().bottom - bottom;
}

function expectDisabled() {
  const el = button();
  expect(el.hidden).toBe(true);
  expect(el.disabled).toBe(true);
  expect(el.tabIndex).toBe(-1);
  expect(el.style.pointerEvents).toBe("none");
  el.focus();
  expect(document.activeElement).not.toBe(el);
}

function expectEnabled() {
  const el = button();
  expect(el.hidden).toBe(false);
  expect(el.disabled).toBe(false);
  expect(el.tabIndex).toBe(0);
  expect(el.style.pointerEvents).toBe("auto");
}

const actions = ["下載語言包", "重試", "設定 LiveCaption"];

function playerElement() {
  return document.getElementById("movie_player")!;
}

function sizePlayer(width = view.width, height = view.height) {
  const player = playerElement();
  setBox(player, { x: 0, y: 0, w: width, h: height });
  const video = player.querySelector("video");
  if (video) setBox(video, { x: 0, y: 0, w: width, h: height });
}

interface FixtureOptions {
  full?: boolean;
  slider?: boolean;
  lineOnly?: boolean;
  hidden?: boolean;
  actionsUnmeasured?: boolean;
  separateRows?: boolean;
  english?: boolean;
  lower?: boolean;
}

function buildEmbed(options: FixtureOptions = {}) {
  const full = options.full ?? true;
  document.body.innerHTML = `
    <div id="movie_player" class="html5-video-player"><video class="html5-main-video"></video></div>
    <div id="player-controls">
      <div class="player-controls-top"><div class="player-controls-top-right">
        <volume-controls><div role="slider" class="volume"></div></volume-controls>
        <button aria-label="顯示播放器控制項" class="show-controls"></button>
      </div></div>
      <div class="player-controls-background"></div>
      <div class="bottom-area" id="bottom-area">
        <div class="fullscreen-slot"><button class="fullscreen-button"><span class="player-bottom-controls-fullscreen-icon-visible-area"></span></button></div>
        <div role="slider" aria-label="跳轉滑桿" class="progress-slider" aria-valuenow="10">
          <div class="ytPlayerProgressBarProgressBar">
            <div class="ytPlayerProgressBarHeatseekerContainer"></div>
            <yt-progress-bar-line class="ytProgressBarLineHost">
              <div class="ytProgressBarLineProgressBarLine"></div>
              <div class="ytProgressBarLineProgressBarPlayed"></div>
            </yt-progress-bar-line>
            <yt-progress-bar-playhead class="ytProgressBarPlayheadHost"><div class="ytProgressBarPlayheadProgressBarPlayheadDot"></div></yt-progress-bar-playhead>
          </div>
        </div>
        <div class="lower-row">
          <div class="lower-one"><button aria-label="${options.english ? "Share" : "分享"}"></button></div>
          <div class="lower-two"><button aria-label="${options.english ? "Watch later" : "稍後觀看"}"></button></div>
          <div class="lower-three"><button aria-label="${options.english ? "More videos" : "更多影片"}"></button></div>
          <div class="lower-four"><a aria-label="${options.english ? "Watch on YouTube" : "在 YouTube 上觀看"}"></a></div>
        </div>
      </div>
    </div>`;
  sizePlayer();
  setBox(document.querySelector(".volume")!, { x: 4, y: 4, w: 40, h: 40 });
  setBox(document.querySelector(".show-controls")!, { x: 0, y: 0, w: 12, h: 12 });
  setBox(document.querySelector(".player-controls-background")!, { x: 0, y: 0, w: view.width, h: view.height });
  setBox(document.getElementById("player-controls")!, { x: 0, y: 0, w: view.width, h: view.height });
  setBox(document.getElementById("bottom-area")!, { x: 0, y: 120, w: view.width, h: view.height - 120 });

  const slider = document.querySelector<HTMLElement>(".progress-slider")!;
  setBox(slider, { x: 30, y: 157, w: 349, h: 44 });
  setBox(document.querySelector(".ytPlayerProgressBarProgressBar")!, { x: 30, y: 174, w: 349, h: 6 });
  setBox(document.querySelector(".ytProgressBarLineHost")!, { x: 30, y: 176, w: 349, h: 3 });
  setBox(document.querySelector(".ytProgressBarLineProgressBarLine")!, { x: 30, y: 176, w: 349, h: 3 });
  setBox(document.querySelector(".ytProgressBarPlayheadProgressBarPlayheadDot")!, { x: 100, y: 172, w: 10, h: 10 });
  setBox(document.querySelector(".fullscreen-button")!, { x: 337, y: 125, w: 48, h: 48 });
  setBox(document.querySelector(".player-bottom-controls-fullscreen-icon-visible-area")!, { x: 337, y: 125, w: 48, h: 48 });

  const labels = [...document.querySelectorAll<HTMLElement>(".lower-one button, .lower-two button, .lower-three button, .lower-four a")];
  labels.forEach((el, index) => {
    const box = options.actionsUnmeasured ? { x: 0, y: 0, w: 0, h: 0 } : { x: 40 + index * 80, y: 210, w: 60, h: 32 };
    setBox(el, box);
    setBox(el.parentElement!, options.actionsUnmeasured ? { x: 0, y: 0, w: 0, h: 0 } : box);
  });

  if (options.lineOnly) {
    const line = document.querySelector(".ytProgressBarLineHost")!;
    const lineInner = document.querySelector(".ytProgressBarLineProgressBarLine")!;
    document.querySelector(".fullscreen-slot")?.remove();
    for (const el of document.querySelectorAll(".lower-one, .lower-two, .lower-three, .lower-four")) el.remove();
    line.append(lineInner);
    document.querySelector(".ytPlayerProgressBarProgressBar")?.remove();
    document.querySelector(".ytProgressBarPlayheadHost")?.remove();
    if (options.slider === false) {
      slider.replaceWith(line);
      if (!line.contains(lineInner)) line.append(lineInner);
    } else {
      slider.replaceChildren(line);
      if (!line.contains(lineInner)) line.append(lineInner);
    }
  }
  if (!full && !options.lineOnly) {
    for (const el of document.querySelectorAll(".lower-one, .lower-two, .lower-three, .lower-four")) el.remove();
  }
  if (options.lower === false) {
    for (const el of document.querySelectorAll(".lower-one, .lower-two, .lower-three, .lower-four")) el.remove();
  }
  if (options.hidden) {
    document.getElementById("bottom-area")!.style.display = "none";
  }
  return playerElement();
}

function start(note = "首次翻譯需下載語言包。", label = "下載語言包") {
  const click = vi.fn();
  overlay = createCaptionOverlay(playerElement());
  overlay.update("原文", "譯文");
  overlay.setNote(note, { label, click });
  return click;
}

function pointer(type: string, target: EventTarget, init: Record<string, unknown> = {}) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init });
  if ("pointerId" in init) Object.defineProperty(event, "pointerId", { value: init.pointerId });
  target.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  view = { width: 409, height: 253 };
  frames.length = 0;
  installLayout();
});

afterEach(() => {
  overlay?.dispose();
  overlay = undefined;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  frames.length = 0;
});

describe("multiview caption overlay layout", () => {
  it("keeps original and translation on separate light backgrounds aligned to the picture center", () => {
    buildEmbed({ hidden: true });
    start();
    framesFor(3);
    const original = root().querySelector<HTMLElement>('[data-role="original"]')!;
    const translated = root().querySelector<HTMLElement>('[data-role="translated"]')!;
    expect(root().parentElement).toBe(document.body);
    expect(root().style.position).toBe("fixed");
    expect(root().style.background === "" || root().style.background === "transparent" || root().style.backgroundColor === "transparent" || root().style.background.includes("rgba(0, 0, 0, 0)")).toBe(true);
    expect(original.style.background.replace(/\s/g, "")).toContain("rgba(0,0,0,0.35)");
    expect(translated.style.background.replace(/\s/g, "")).toContain("rgba(0,0,0,0.35)");
    expect(root().style.background).not.toContain("0.78");
    expect(root().style.alignItems).toBe("center");
    expect(Number.parseFloat(root().style.left)).toBeCloseTo(view.width / 2, 0);
    expect(original.textContent).toBe("原文");
    expect(translated.textContent).toBe("譯文");
    expect(root().style.pointerEvents).toBe("none");
  });

  it.each(actions)("avoids the hittable red line on first measurement when only the line remains: %s", (label) => {
    const click = vi.fn();
    buildEmbed({ lineOnly: true, slider: true });
    expect(document.querySelector(".ytPlayerProgressBarProgressBar")).toBeNull();
    expect(document.querySelector(".ytProgressBarPlayheadProgressBarPlayheadDot")).toBeNull();
    expect(document.querySelector(".player-bottom-controls-fullscreen-icon-visible-area")).toBeNull();
    expect(document.querySelector('[aria-label="分享"]')).toBeNull();
    overlay = createCaptionOverlay(playerElement());
    overlay.update("原文", "譯文");
    overlay.setNote("提示", { label, click });
    framesFor(3);
    expect(root().style.display).not.toBe("none");
    // Embedded captions keep the fixed 18% baseline and never lift for controls.
    expect(captionBottom()).toBeCloseTo(233, 0);
    expectDisabled();
    button().dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
    expect(click).not.toHaveBeenCalled();
  });

  it("avoids a hittable line host when the slider is missing", () => {
    buildEmbed({ lineOnly: true, slider: false });
    expect(document.querySelector('[role="slider"][aria-label="跳轉滑桿"]')).toBeNull();
    expect(document.querySelector(".ytPlayerProgressBarProgressBar")).toBeNull();
    start();
    framesFor(2);
    expect(captionBottom()).toBeCloseTo(233, 0);
    expectDisabled();
  });

  it("uses the visible picture after contain metadata arrives", () => {
    view = { width: 320, height: 240 };
    buildEmbed({ hidden: true });
    const video = document.querySelector("video")!;
    video.style.objectFit = "contain";
    start();
    framesFor(3);
    expect(captionBottom()).toBeCloseTo(221, 0);
    Object.defineProperty(video, "videoWidth", { configurable: true, value: 1600 });
    Object.defineProperty(video, "videoHeight", { configurable: true, value: 900 });
    video.dispatchEvent(new Event("loadedmetadata"));
    framesFor(3);
    expect(captionBottom()).toBeCloseTo(196, 0);
  });
});

describe("caption action eligibility", () => {
  it.each(actions)("reidentifies the lower row when the same nodes become measurable: %s", async (label) => {
    buildEmbed({ actionsUnmeasured: true });
    // Separate wrappers under the shared bottom area cannot prove a shared row while boxes are absent.
    const bottom = document.getElementById("bottom-area")!;
    for (const el of [...document.querySelectorAll(".lower-one, .lower-two, .lower-three, .lower-four")]) bottom.append(el);
    document.querySelector(".lower-row")?.remove();
    const click = vi.fn();
    const members = [...document.querySelectorAll(".lower-one button, .lower-two button")];
    overlay = createCaptionOverlay(playerElement());
    overlay.update("原文", "譯文");
    overlay.setNote("提示", { label, click });
    framesFor(3);
    expectDisabled();

    members.forEach((el, index) => setBox(el, { x: 40 + index * 80, y: 210, w: 60, h: 32 }));
    document.querySelectorAll(".lower-three button, .lower-four a").forEach((el, index) => setBox(el, { x: 200 + index * 80, y: 210, w: 60, h: 32 }));
    expect([...document.querySelectorAll(".lower-one button, .lower-two button")]).toEqual(members);
    flushFrame();
    expectDisabled();

    setBox(members[0], { x: 40, y: 208, w: 60, h: 32 });
    flushFrame();
    expectDisabled();
    setBox(members[0], { x: 40, y: 210, w: 60, h: 32 });
    flushFrame();
    expectDisabled();
    flushFrame();
    expectEnabled();
    expect(captionBottom()).toBeCloseTo(233, 0);
    button().dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
    expect(click).toHaveBeenCalledOnce();
    await microtasks();
  });

  it.each(["misaligned", "no-overlap"])("keeps a lower row unknown when measurable boxes are %s", (kind) => {
    buildEmbed({ actionsUnmeasured: true });
    const bottom = document.getElementById("bottom-area")!;
    for (const el of [...document.querySelectorAll(".lower-one, .lower-two, .lower-three, .lower-four")]) bottom.append(el);
    document.querySelector(".lower-row")?.remove();
    start();
    framesFor(2);
    const members = [...document.querySelectorAll<HTMLElement>(".lower-one button, .lower-two button, .lower-three button, .lower-four a")];
    members.forEach((el, index) => {
      if (kind === "misaligned") setBox(el, { x: 40 + index * 70, y: 195 + index * 14, w: 50, h: 8 });
      else setBox(el, { x: 500 + index * 10, y: 210, w: 8, h: 20 });
    });
    framesFor(4);
    expectDisabled();
  });

  it.each(actions)("restores %s when the complete controls are hidden from the first measurement", (label) => {
    buildEmbed({ hidden: true });
    const click = start("提示", label);
    expectDisabled();
    flushFrame();
    expectDisabled();
    flushFrame();
    expectEnabled();
    button().dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    pointer("click", button(), { detail: 0 });
    expect(click.mock.calls.length).toBeGreaterThanOrEqual(1);
  });

  it("restores initially hidden controls in English and when boxes are clipped outside the viewport", () => {
    buildEmbed({ hidden: true, english: true });
    start();
    framesFor(2);
    expectEnabled();
    overlay?.dispose();

    buildEmbed();
    document.getElementById("bottom-area")!.style.overflow = "hidden";
    setBox(document.getElementById("bottom-area")!, { x: 0, y: 400, w: 409, h: 10 });
    for (const el of document.querySelectorAll(".progress-slider, .ytPlayerProgressBarProgressBar, .ytProgressBarLineHost, .ytProgressBarLineProgressBarLine, .fullscreen-button, .player-bottom-controls-fullscreen-icon-visible-area, .lower-one button, .lower-two button, .lower-three button, .lower-four a")) {
      const rect = el.getBoundingClientRect();
      setBox(el, { x: rect.left, y: 500 + rect.top, w: rect.width, h: rect.height });
    }
    start();
    framesFor(2);
    expectEnabled();
  });

  it.each([
    ["only red line", () => buildEmbed({ lineOnly: true })],
    ["missing lower row", () => buildEmbed({ lower: false })],
    ["zero size without exit", () => {
      buildEmbed();
      for (const el of document.querySelectorAll(".progress-slider, .ytPlayerProgressBarProgressBar, .ytProgressBarLineHost, .ytProgressBarLineProgressBarLine, .fullscreen-button, .player-bottom-controls-fullscreen-icon-visible-area, .lower-one button, .lower-two button, .lower-three button, .lower-four a")) {
        setBox(el, { x: 0, y: 0, w: 0, h: 0 });
      }
    }],
    ["opacity only", () => {
      buildEmbed();
      document.getElementById("bottom-area")!.style.opacity = "0";
      for (const el of document.querySelectorAll(".progress-slider, .ytPlayerProgressBarProgressBar, .ytProgressBarLineHost, .ytProgressBarLineProgressBarLine, .fullscreen-button, .player-bottom-controls-fullscreen-icon-visible-area, .lower-one button, .lower-two button, .lower-three button, .lower-four a")) {
        setBox(el, { x: 0, y: 0, w: 0, h: 0 });
      }
    }],
    ["aria-hidden only", () => {
      buildEmbed();
      document.getElementById("bottom-area")!.setAttribute("aria-hidden", "true");
      for (const el of document.querySelectorAll(".progress-slider, .ytPlayerProgressBarProgressBar, .ytProgressBarLineHost, .ytProgressBarLineProgressBarLine, .fullscreen-button, .player-bottom-controls-fullscreen-icon-visible-area, .lower-one button, .lower-two button, .lower-three button, .lower-four a")) {
        setBox(el, { x: 0, y: 0, w: 0, h: 0 });
      }
    }],
  ])("keeps actions disabled for %s", (_name, setup) => {
    setup();
    const click = start();
    framesFor(4);
    expectDisabled();
    button().dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(click).not.toHaveBeenCalled();
  });

  it("keeps avoiding a hittable progress slider in a mixed collapsed state", () => {
    buildEmbed();
    for (const el of document.querySelectorAll<HTMLElement>(".fullscreen-slot, .lower-one, .lower-two, .lower-three, .lower-four")) el.style.display = "none";
    start();
    framesFor(3);
    expect(captionBottom()).toBeCloseTo(233, 0);
    expectEnabled();
  });

  it("keeps buttons usable through their own pointer and keyboard input", () => {
    buildEmbed();
    const click = start();
    framesFor(3);
    expectEnabled();
    const el = button();
    pointer("pointerdown", el, { pointerId: 1 });
    pointer("pointerup", el, { pointerId: 1 });
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
    el.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
    el.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true, cancelable: true }));
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
    expectEnabled();
    expect(click).toHaveBeenCalledTimes(3);
  });

  it("revokes eligibility as soon as the native controls toggle starts a transition", () => {
    buildEmbed();
    start();
    framesFor(3);
    expectEnabled();
    pointer("pointerdown", document.querySelector(".show-controls")!, { pointerId: 4 });
    expectDisabled();
  });

  it("revokes before repositioning when only control geometry moves", () => {
    buildEmbed();
    start();
    framesFor(3);
    expectEnabled();
    const order: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        const target = record.target as HTMLElement;
        if (target === button() && (record.attributeName === "hidden" || record.attributeName === "disabled")) order.push("button");
        if (target === root() && record.attributeName === "style") order.push("position");
      }
    });
    observer.observe(root(), { attributes: true, subtree: true });
    setBox(document.querySelector(".progress-slider")!, { x: 30, y: 140, w: 349, h: 44 });
    flushFrame();
    const records = observer.takeRecords();
    for (const record of records) {
      const target = record.target as HTMLElement;
      if (target === button() && (record.attributeName === "hidden" || record.attributeName === "disabled")) order.push("button");
      if (target === root() && record.attributeName === "style") order.push("position");
    }
    observer.disconnect();
    expectDisabled();
    if (order.includes("button") && order.includes("position")) {
      expect(order.indexOf("button")).toBeLessThan(order.indexOf("position"));
    }
    expect(captionBottom()).toBeCloseTo(233, 0);
  });
});

describe("late gestures", () => {
  it.each(actions)("ignores an old pointer click after a transition and accepts a new gesture: %s", (label) => {
    buildEmbed();
    const received: MouseEvent[] = [];
    const click = vi.fn((event: MouseEvent) => { received.push(event); });
    overlay = createCaptionOverlay(playerElement());
    overlay.setNote("提示", { label, click });
    framesFor(3);
    expectEnabled();
    const el = button();
    pointer("pointerdown", el, { pointerId: 7 });
    const transition = new Event("transitionstart", { bubbles: true });
    Object.defineProperty(transition, "propertyName", { value: "transform" });
    document.querySelector(".progress-slider")!.dispatchEvent(transition);
    expectDisabled();
    const end = new Event("transitionend", { bubbles: true });
    Object.defineProperty(end, "propertyName", { value: "transform" });
    document.querySelector(".progress-slider")!.dispatchEvent(end);
    framesFor(3);
    expectEnabled();

    pointer("pointerup", el, { pointerId: 7 });
    const oldClick = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 });
    Object.defineProperty(oldClick, "pointerId", { value: 7 });
    el.dispatchEvent(oldClick);
    expect(click).not.toHaveBeenCalled();

    const independent = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 });
    el.dispatchEvent(independent);
    expect(click).toHaveBeenCalledOnce();
    expect(received[0]).toBe(independent);

    pointer("pointerdown", el, { pointerId: 8 });
    pointer("pointerup", el, { pointerId: 8 });
    const fresh = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 });
    Object.defineProperty(fresh, "pointerId", { value: 8 });
    el.dispatchEvent(fresh);
    expect(click).toHaveBeenCalledTimes(2);
  });

  it("blocks an old mouse click without pointerId and ignores release outside the button", () => {
    buildEmbed();
    const click = start();
    framesFor(3);
    pointer("mousedown", button());
    setBox(document.querySelector(".progress-slider")!, { x: 30, y: 145, w: 349, h: 44 });
    flushFrame();
    framesFor(3);
    expectEnabled();
    pointer("mouseup", document.body);
    button().dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    expect(click).not.toHaveBeenCalled();
  });

  it.each(actions)("cancels an old Space release and keeps independent clicks: %s", (label) => {
    buildEmbed();
    const click = start("提示", label);
    framesFor(3);
    const el = button();
    el.focus();
    el.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
    const transition = new Event("transitionstart", { bubbles: true });
    Object.defineProperty(transition, "propertyName", { value: "opacity" });
    document.getElementById("bottom-area")!.dispatchEvent(transition);
    const end = new Event("transitionend", { bubbles: true });
    Object.defineProperty(end, "propertyName", { value: "opacity" });
    document.getElementById("bottom-area")!.dispatchEvent(end);
    framesFor(3);
    expectEnabled();
    el.focus();
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
    expect(click).toHaveBeenCalledOnce();

    const keyup = new KeyboardEvent("keyup", { key: " ", bubbles: true, cancelable: true });
    el.dispatchEvent(keyup);
    expect(keyup.defaultPrevented).toBe(true);
    if (!keyup.defaultPrevented) el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
    expect(click).toHaveBeenCalledOnce();

    el.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
    const next = new KeyboardEvent("keyup", { key: " ", bubbles: true, cancelable: true });
    el.dispatchEvent(next);
    expect(next.defaultPrevented).toBe(false);
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
    expect(click).toHaveBeenCalledTimes(2);
  });

  it.each(actions)("restores %s after a transition observed through getAnimations finishes", (label) => {
    buildEmbed();
    const controls = document.getElementById("player-controls")!;
    const target = document.getElementById("bottom-area")!;
    const animation = {
      id: "",
      playState: "running",
      effect: { target },
    };
    let listed: unknown[] = [animation];
    Object.defineProperty(controls, "getAnimations", {
      configurable: true,
      value: () => listed,
    });
    start("提示", label);
    framesFor(3);
    expectDisabled();

    animation.playState = "finished";
    listed = [];
    const end = new Event("transitionend", { bubbles: true });
    Object.defineProperty(end, "propertyName", { value: "opacity" });
    target.dispatchEvent(end);
    flushFrame();
    expectDisabled();
    framesFor(5);
    expectEnabled();
  });

  it.each(actions)("keeps %s disabled until every parallel transition on the same node ends", (label) => {
    buildEmbed();
    start("提示", label);
    framesFor(3);
    expectEnabled();
    const target = document.getElementById("bottom-area")!;
    const dispatchTransition = (type: string, propertyName: string) => {
      const event = new Event(type, { bubbles: true });
      Object.defineProperty(event, "propertyName", { value: propertyName });
      target.dispatchEvent(event);
    };
    dispatchTransition("transitionrun", "opacity");
    dispatchTransition("transitionrun", "transform");
    expectDisabled();
    dispatchTransition("transitionend", "opacity");
    framesFor(3);
    expectDisabled();

    dispatchTransition("transitionend", "transform");
    flushFrame();
    expectDisabled();
    framesFor(2);
    expectEnabled();
  });

  it.each(["transitioncancel", "animationcancel"])("keeps overlapping transitions disabled when only one ends by %s", (cancelType) => {
    buildEmbed();
    start();
    framesFor(3);
    const target = document.getElementById("bottom-area")!;
    const dispatch = (type: string, field: "propertyName" | "animationName", value: string) => {
      const event = new Event(type, { bubbles: true });
      Object.defineProperty(event, field, { value });
      target.dispatchEvent(event);
    };
    if (cancelType === "animationcancel") {
      dispatch("animationstart", "animationName", "fade");
      dispatch("animationstart", "animationName", "move");
      dispatch("animationcancel", "animationName", "fade");
      framesFor(3);
      expectDisabled();
      dispatch("animationend", "animationName", "move");
    } else {
      dispatch("transitionstart", "propertyName", "opacity");
      dispatch("transitionstart", "propertyName", "transform");
      dispatch("transitioncancel", "propertyName", "opacity");
      framesFor(3);
      expectDisabled();
      dispatch("transitionend", "propertyName", "transform");
    }
    framesFor(3);
    expectEnabled();
  });

  it("does not cancel Space released on an external button", () => {
    buildEmbed();
    start();
    framesFor(3);
    button().dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
    const transition = new Event("animationstart", { bubbles: true });
    Object.defineProperty(transition, "animationName", { value: "controls" });
    document.getElementById("bottom-area")!.dispatchEvent(transition);
    const external = document.querySelector(".show-controls")!;
    const keyup = new KeyboardEvent("keyup", { key: " ", bubbles: true, cancelable: true });
    external.dispatchEvent(keyup);
    expect(keyup.defaultPrevented).toBe(false);
  });
});

describe("coordinate changes and lifecycle", () => {
  it("pauses the overlay when resizing loses the known progress boundary", () => {
    buildEmbed();
    start();
    framesFor(3);
    expect(root().getAttribute("data-original-visible")).toBe("true");
    view = { width: 369, height: 185 };
    sizePlayer(369, 185);
    document.getElementById("player-controls")!.remove();
    window.dispatchEvent(new Event("resize"));
    expectDisabled();
    expect(root().style.display).toBe("none");
    expect(root().hasAttribute("data-original-visible")).toBe(false);

    window.dispatchEvent(new Event("resize"));
    expect(root().style.display).toBe("none");
    view = { width: 409, height: 253 };
    sizePlayer();
    window.dispatchEvent(new Event("resize"));
    expect(root().style.display).toBe("none");
  });

  it("keeps text above a measurable new progress box while the lower row is missing", () => {
    buildEmbed();
    start();
    framesFor(3);
    view = { width: 369, height: 185 };
    sizePlayer(369, 185);
    setBox(document.querySelector(".progress-slider")!, { x: 20, y: 89, w: 320, h: 40 });
    setBox(document.querySelector(".ytPlayerProgressBarProgressBar")!, { x: 20, y: 110, w: 320, h: 4 });
    setBox(document.querySelector(".ytProgressBarLineHost")!, { x: 20, y: 111, w: 320, h: 3 });
    for (const el of document.querySelectorAll(".lower-one, .lower-two, .lower-three, .lower-four")) el.remove();
    window.dispatchEvent(new Event("resize"));
    framesFor(2);
    expect(root().style.display).not.toBe("none");
    expect(captionBottom()).toBeCloseTo(170, 0);
    expectDisabled();
  });

  it.each(actions)("keeps captions above the same measurable red line after resizing and keeps %s disabled", (label) => {
    const environment = (globalThis as typeof globalThis & {
      jsdom?: { reconfigure(options: { url: string }): void };
    }).jsdom;
    const previousUrl = window.location.href;
    environment?.reconfigure({ url: "https://www.youtube.com/embed/caption-resize" });
    try {
      document.body.innerHTML = `
        <div id="movie_player" class="html5-video-player"><video class="html5-main-video"></video></div>
        <div id="player-controls">
          <div role="slider" aria-label="跳轉滑桿" class="progress-slider" aria-valuenow="10">
            <yt-progress-bar-line class="ytProgressBarLineHost">
              <div class="ytProgressBarLineProgressBarLine"></div>
            </yt-progress-bar-line>
          </div>
        </div>`;
      sizePlayer();
      const player = playerElement();
      const controls = document.getElementById("player-controls")!;
      const slider = controls.querySelector<HTMLElement>('[role="slider"]')!;
      const line = slider.querySelector<HTMLElement>("yt-progress-bar-line.ytProgressBarLineHost")!;
      expect(window.location.hostname).toBe("www.youtube.com");
      expect(window.location.pathname.startsWith("/embed/")).toBe(true);
      expect(player.id).toBe("movie_player");
      expect([...controls.children]).toEqual([slider]);
      expect([...controls.querySelectorAll('[role="slider"]')]).toEqual([slider]);
      expect(controls.querySelector(".ytPlayerProgressBarProgressBar")).toBeNull();
      expect(controls.querySelector(".ytProgressBarPlayheadProgressBarPlayheadDot")).toBeNull();
      expect(controls.querySelector(".player-bottom-controls-fullscreen-icon-visible-area")).toBeNull();
      expect(controls.querySelector('[aria-label="分享"]')).toBeNull();
      expect(slider.contains(line)).toBe(true);
      setBox(controls, { x: 0, y: 0, w: 409, h: 253 });
      setBox(slider, { x: 30, y: 157, w: 349, h: 44 });
      setBox(line, { x: 30, y: 176, w: 349, h: 3 });
      setBox(line.querySelector(".ytProgressBarLineProgressBarLine")!, { x: 30, y: 176, w: 349, h: 3 });

      const click = vi.fn();
      overlay = createCaptionOverlay(player);
      overlay.update("原文", "譯文");
      overlay.setNote("提示", { label, click });
      framesFor(3);
      expect(root().style.display).toBe("flex");
      expect(root().getAttribute("data-original-visible")).toBe("true");
      expect(captionBottom()).toBeCloseTo(233, 0);
      expectDisabled();

      view = { width: 369, height: 185 };
      sizePlayer(369, 185);
      setBox(controls, { x: 0, y: 0, w: 369, h: 185 });
      setBox(slider, { x: 30, y: 100, w: 309, h: 44 });
      setBox(line, { x: 30, y: 119, w: 309, h: 3 });
      const inner = line.querySelector(".ytProgressBarLineProgressBarLine");
      if (inner) setBox(inner, { x: 30, y: 119, w: 309, h: 3 });
      window.dispatchEvent(new Event("resize"));
      framesFor(4);

      expect(document.getElementById("movie_player")).toBe(player);
      expect(document.getElementById("player-controls")).toBe(controls);
      expect(slider.isConnected).toBe(true);
      expect(line.isConnected).toBe(true);
      expect(controls.contains(slider)).toBe(true);
      expect(root().style.display).toBe("flex");
      expect(root().getAttribute("data-original-visible")).toBe("true");
      expect(root().querySelector('[data-role="translated"]')?.textContent).toBe("譯文");
      expect(captionBottom()).toBeCloseTo(170, 0);
      expect(Number.parseFloat(root().dataset.safeBottom ?? "")).toBeCloseTo(170, 0);
      expectDisabled();
      button().dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
      expect(click).not.toHaveBeenCalled();
    } finally {
      environment?.reconfigure({ url: previousUrl });
    }
  });

  it("keeps regular YouTube captions inside the player and its retry button usable", () => {
    document.body.innerHTML = `<div id="movie_player" class="html5-video-player"><video></video><div class="ytp-caption-window-container"></div></div>`;
    sizePlayer();
    const click = start("請重試", "重試");
    expect(root().parentElement).toBe(playerElement());
    expect(root().style.position).toBe("absolute");
    expectEnabled();
    button().click();
    expect(click).toHaveBeenCalledOnce();
  });

  it("removes the overlay and listeners on dispose and keeps one overlay when reopened", () => {
    buildEmbed();
    start();
    overlay?.dispose();
    expect(document.getElementById("hdx-bilingual-caption")).toBeNull();
    overlay = createCaptionOverlay(playerElement());
    overlay.update("again", null);
    const second = createCaptionOverlay(playerElement());
    expect(document.querySelectorAll("#hdx-bilingual-caption")).toHaveLength(1);
    second.dispose();
    overlay = undefined;
  });
});
