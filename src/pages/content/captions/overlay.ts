/** A single overlay showing the original caption plus its translation. */

export interface CaptionOverlay {
  /** Omit `translated` to keep the previous translation, dimmed as stale. */
  update(original: string, translated?: string | null, stale?: boolean): void;
  setNote(note: string | null, action?: { label: string; click: (event: MouseEvent) => void }): void;
  dispose(): void;
}

const ID = "hdx-bilingual-caption";
const GAP = 8;
const BACKGROUND = "rgba(0,0,0,0.35)";

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

interface BoxState {
  raw: Rect;
  visible: Rect | null;
  hidden: boolean;
  exited: boolean;
  measurable: boolean;
}

interface ActionGesture {
  pointerId: number | null;
  cancelled: boolean;
  released: boolean;
  button: number;
}

interface KeyGesture {
  key: " " | "Enter";
  cancelled: boolean;
}

const ACTION_NAMES: Array<[string, RegExp]> = [
  ["share", /^(分享|share)$/i],
  ["later", /^(稍後觀看|watch later)$/i],
  ["more", /^(更多影片|more videos)$/i],
  ["youtube", /^(在\s*youtube\s*上觀看|watch on youtube)$/i],
];

const TOGGLE_NAME = /(顯示播放器控制項|隱藏播放器控制項|show player controls|hide player controls)/i;
const PROGRESS_ANCHORS = ".ytPlayerProgressBarProgressBar, yt-progress-bar-line.ytProgressBarLineHost, .ytProgressBarLineProgressBarLine";
const LINE_SELECTORS = "yt-progress-bar-line.ytProgressBarLineHost, .ytProgressBarLineProgressBarLine";
const INTERNAL_PROGRESS = ".ytPlayerProgressBarHeatseekerContainer, .ytHeatSeekerHost, .ytProgressBarLineProgressBarBackground, .ytProgressBarLineProgressBarLoaded, .ytProgressBarLineProgressBarHovered, .ytProgressBarLineProgressBarPlayed, .ytProgressBarPlayheadHost, .ytProgressBarPlayheadProgressBarPlayheadDot";
const TRANSITION_PROPERTIES = new Set([
  "display", "visibility", "opacity", "transform", "translate", "scale", "rotate",
  "top", "right", "bottom", "left", "inset", "width", "height", "clip", "clip-path",
  "all",
]);

function rectOf(left: number, top: number, width: number, height: number): Rect {
  return { left, top, width, height, right: left + width, bottom: top + height };
}

function fromDom(rect: DOMRect | DOMRectReadOnly): Rect {
  return rectOf(rect.left, rect.top, rect.width, rect.height);
}

function nonempty(rect: Rect) {
  return rect.width > 0 && rect.height > 0;
}

function intersect(a: Rect, b: Rect): Rect | null {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.right, b.right);
  const bottom = Math.min(a.bottom, b.bottom);
  if (right - left <= 0 || bottom - top <= 0) return null;
  return rectOf(left, top, right - left, bottom - top);
}

function overlapsX(a: Rect, b: Rect) {
  return Math.min(a.right, b.right) > Math.max(a.left, b.left);
}

function round(value: number) {
  return Math.round(value * 100) / 100;
}

function keyOf(rect: Rect | null) {
  if (!rect) return "none";
  return [rect.left, rect.top, rect.right, rect.bottom].map(round).join(",");
}

export function createCaptionOverlay(player: HTMLElement): CaptionOverlay {
  const doc = player.ownerDocument;
  const win = doc.defaultView ?? window;
  doc.getElementById(ID)?.remove();

  const embedUrl = /youtube(?:-nocookie)?\.com$/.test(win.location.hostname) && win.location.pathname.startsWith("/embed/");
  // A player inside an iframe (Holodex embeds YouTube and Twitch) frames the picture
  // with the iframe window; the video element inside leaves room for host controls.
  const framed = win.top !== win;
  let embedded = !!doc.getElementById("player-controls") || embedUrl;

  const root = doc.createElement("div");
  root.id = ID;
  root.style.cssText = [
    embedded ? "position:fixed" : "position:absolute",
    "left:50%",
    "bottom:8px",
    "width:max-content",
    "pointer-events:none",
    "transform:translateX(-50%)",
    "box-sizing:border-box",
    "display:none",
    "flex-direction:column",
    "align-items:center",
    "gap:4px",
    "background:transparent",
    "padding:0",
    "color:#fff",
    "text-align:center",
    "z-index:2147483647",
  ].join(";");

  const pill = [
    `background:${BACKGROUND}`,
    "border-radius:6px",
    "padding:2px 8px",
    "box-sizing:border-box",
    "max-width:100%",
    "width:fit-content",
    "white-space:pre-wrap",
    "overflow-wrap:anywhere",
    "word-break:break-word",
    "text-shadow:0 1px 2px rgba(0,0,0,0.9),0 0 1px rgba(0,0,0,0.9)",
    "pointer-events:none",
    "line-height:1.4",
  ].join(";");

  root.innerHTML =
    `<style>
      :is(.html5-video-player,body,:fullscreen):has(#${ID}[data-original-visible="true"]) .ytp-caption-window-container{opacity:0}
      /* The delay keeps fast translations from flickering. */
      #${ID} [data-stale]{opacity:.5;transition:opacity .2s .4s}
      #${ID} [data-role="original"],#${ID} [data-role="translated"],#${ID} [data-role="note"]{overflow:hidden}
    </style>` +
    `<div data-role="original" style="${pill};color:#fff"></div>` +
    `<div data-role="translated" style="${pill};color:#8be9fd;display:none"></div>` +
    `<div data-role="note" style="${pill};font-size:12px;color:#ffb86c;display:none"></div>` +
    `<button data-role="enable" type="button" hidden style="margin-top:2px;font-size:12px;color:white;background:rgba(0,0,0,0.35);border:1px solid rgba(255,255,255,0.35);border-radius:6px;padding:4px 8px;pointer-events:none;cursor:pointer;text-shadow:0 1px 2px rgba(0,0,0,0.9)">下載語言包</button>`;

  const original = root.querySelector<HTMLElement>('[data-role="original"]')!;
  const translated = root.querySelector<HTMLElement>('[data-role="translated"]')!;
  const note = root.querySelector<HTMLElement>('[data-role="note"]')!;
  const enable = root.querySelector<HTMLButtonElement>('[data-role="enable"]')!;

  let originalText = "";
  let translatedText = "";
  let noteText = "";
  let action: { label: string; click: (event: MouseEvent) => void } | undefined;
  let actionId = 0;
  let disposed = false;

  let buttonsEnabled = false;
  let stableFrames = 0;
  let lastSignature = "";
  let frame: number | undefined;
  let pausedForGeometry = false;
  let videoOnlyFullscreen = false;
  let originalVisible = false;

  let knownRoot: Element | null = null;
  let lastProgressTop: number | null = null;
  let lastBaseline = "";
  let hadProgressHistory = false;
  let awaitingRemeasure = false;
  let lastControlSignature = "";
  const activeTransitions = new Map<string, EventTarget>();
  const transitionTargetIds = new WeakMap<Element, number>();
  const runningAnimationIds = new WeakMap<object, number>();
  let nextTransitionId = 0;

  function transitionTargetId(target: Element) {
    let id = transitionTargetIds.get(target);
    if (id === undefined) {
      id = ++nextTransitionId;
      transitionTargetIds.set(target, id);
    }
    return id;
  }

  function runningAnimationId(animation: object) {
    let id = runningAnimationIds.get(animation);
    if (id === undefined) {
      id = ++nextTransitionId;
      runningAnimationIds.set(animation, id);
    }
    return id;
  }

  const pointerGestures = new Map<number, ActionGesture>();
  let anonymousPointer: ActionGesture | null = null;
  let sawPointerDown = false;
  let releaseFallback: ActionGesture | null = null;
  let releaseTimer: ReturnType<typeof setTimeout> | undefined;
  const keyGestures = new Map<string, KeyGesture>();

  const cleanup: Array<() => void> = [];
  let watchedVideo: HTMLVideoElement | null = null;

  function styleOf(el: Element) {
    return win.getComputedStyle(el);
  }

  function viewport(): Rect {
    const width = win.innerWidth || doc.documentElement.clientWidth || 0;
    const height = win.innerHeight || doc.documentElement.clientHeight || 0;
    return rectOf(0, 0, width, height);
  }

  function rawRect(el: Element): Rect {
    return fromDom(el.getBoundingClientRect());
  }

  function displayHidden(el: Element) {
    let node: Element | null = el;
    while (node) {
      if (node instanceof HTMLElement && node.hidden && node !== root) {
        // The hidden attribute is not by itself display:none in every stylesheet.
      }
      const style = styleOf(node);
      if (style.display === "none") return true;
      if (node === doc.documentElement) break;
      node = node.parentElement;
    }
    return false;
  }

  function clipBounds(el: Element): Rect {
    let bounds = viewport();
    let node = el.parentElement;
    while (node) {
      const style = styleOf(node);
      const overflow = `${style.overflow} ${style.overflowX} ${style.overflowY}`;
      if (/(hidden|clip|auto|scroll)/.test(overflow)) {
        const rect = rawRect(node);
        if (nonempty(rect)) {
          const next = intersect(bounds, rect);
          if (!next) return rectOf(rect.left, rect.top, 0, 0);
          bounds = next;
        }
      }
      node = node.parentElement;
    }
    return bounds;
  }

  function boxState(el: Element): BoxState {
    const raw = rawRect(el);
    const hidden = displayHidden(el);
    if (hidden) return { raw, visible: null, hidden, exited: el.isConnected, measurable: false };
    if (!nonempty(raw)) return { raw, visible: null, hidden, exited: false, measurable: false };
    const visible = intersect(raw, clipBounds(el));
    if (!visible) return { raw, visible: null, hidden, exited: el.isConnected, measurable: false };
    return { raw, visible, hidden, exited: false, measurable: true };
  }

  function currentVideo(): HTMLVideoElement | null {
    return player.querySelector<HTMLVideoElement>("video.html5-main-video") ?? player.querySelector("video");
  }

  function contentBox(el: Element): Rect {
    const rect = rawRect(el);
    const style = styleOf(el);
    const px = (value: string) => Number.parseFloat(value) || 0;
    const left = rect.left + px(style.borderLeftWidth) + px(style.paddingLeft);
    const top = rect.top + px(style.borderTopWidth) + px(style.paddingTop);
    const width = Math.max(0, rect.width - px(style.borderLeftWidth) - px(style.borderRightWidth) - px(style.paddingLeft) - px(style.paddingRight));
    const height = Math.max(0, rect.height - px(style.borderTopWidth) - px(style.borderBottomWidth) - px(style.paddingTop) - px(style.paddingBottom));
    return rectOf(left, top, width, height);
  }

  function positionPart(value: string | undefined, fallback: number) {
    if (!value) return fallback;
    if (value === "left" || value === "top") return 0;
    if (value === "right" || value === "bottom") return 1;
    if (value === "center") return 0.5;
    if (value.endsWith("%")) return (Number.parseFloat(value) || 0) / 100;
    return fallback;
  }

  function pictureRect(): Rect | null {
    const video = currentVideo();
    let source: Rect | null = null;
    if (video && nonempty(rawRect(video))) {
      const box = contentBox(video);
      const sw = video.videoWidth;
      const sh = video.videoHeight;
      if (sw > 0 && sh > 0 && nonempty(box)) {
        const style = styleOf(video);
        const fit = style.objectFit || "fill";
        let width = box.width;
        let height = box.height;
        if (fit === "contain" || fit === "cover" || fit === "scale-down" || fit === "none") {
          if (fit === "none") {
            width = sw;
            height = sh;
          } else {
            const contain = Math.min(box.width / sw, box.height / sh);
            const scale = fit === "cover" ? Math.max(box.width / sw, box.height / sh)
              : fit === "scale-down" ? Math.min(1, contain) : contain;
            width = sw * scale;
            height = sh * scale;
          }
        }
        const parts = (style.objectPosition || "50% 50%").trim().split(/\s+/);
        const px = positionPart(parts[0], 0.5);
        const py = positionPart(parts[1] ?? parts[0], 0.5);
        const drawn = rectOf(box.left + (box.width - width) * px, box.top + (box.height - height) * py, width, height);
        source = fit === "cover" || fit === "none" || fit === "scale-down" ? intersect(drawn, box) : drawn;
      } else {
        source = box;
      }
    } else if (nonempty(rawRect(player))) {
      source = rawRect(player);
    }

    if (!source || !nonempty(source)) {
      const view = viewport();
      // Layout that has not been measured at all still keeps captions inside the frame.
      if (!nonempty(rawRect(player)) && (!video || !nonempty(rawRect(video))) && nonempty(view) && !embedded) return view;
      if (!nonempty(rawRect(player)) && (!video || !nonempty(rawRect(video))) && nonempty(view) && embedded && !hadProgressHistory) return view;
      return null;
    }

    let area: Rect | null = source;
    const playerBox = rawRect(player);
    if (nonempty(playerBox)) area = area && intersect(area, playerBox);
    if (area) area = intersect(area, clipBounds(video ?? player));
    if (area) area = intersect(area, viewport());
    return area && nonempty(area) ? area : null;
  }

  function controlRoot(): Element | null {
    return doc.getElementById("player-controls");
  }

  function isVolume(el: Element) {
    return !!el.closest("volume-controls, .ytdVolumeControlsMuteIcon, .ytp-volume-panel, .ytp-volume-slider");
  }

  function tooLarge(el: Element) {
    if (el === doc.body || el === doc.documentElement || el === player) return true;
    if (el.id === "player-controls" || el.id === "movie_player") return true;
    if (el.classList.contains("player-controls-background") || el.classList.contains("html5-video-player")) return true;
    return false;
  }

  function progressScope(): ParentNode {
    const controls = controlRoot();
    if (controls) return controls;
    return player;
  }

  function progressHitBoxes(): { boxes: Rect[]; anchors: Element[]; completeProgress: boolean; exited: boolean; anyAnchor: boolean } {
    const scope = progressScope();
    const anchors = [...scope.querySelectorAll(PROGRESS_ANCHORS)].filter((el) => !isVolume(el));
    const boxes: Rect[] = [];
    let exitedCount = 0;
    let body = false;
    let timeline = false;
    for (const anchor of anchors) {
      if (anchor.matches(".ytPlayerProgressBarProgressBar")) body = true;
      if (anchor.matches(LINE_SELECTORS) || anchor.querySelector(".ytProgressBarPlayheadProgressBarPlayheadDot, yt-progress-bar-playhead")) timeline = true;
      const candidates = new Set<Element>([anchor]);
      let node: Element | null = anchor;
      while (node && !tooLarge(node)) {
        if (
          node.matches('[role="slider"], .ytPlayerProgressBarProgressBar, yt-progress-bar-line.ytProgressBarLineHost, .ytProgressBarLineProgressBarLine')
          && !isVolume(node)
        ) candidates.add(node);
        if (node === controlRoot()) break;
        node = node.parentElement;
      }
      for (const descendant of anchor.querySelectorAll(LINE_SELECTORS)) candidates.add(descendant);
      let anchorExited = false;
      let anchorHit = false;
      for (const candidate of candidates) {
        const state = boxState(candidate);
        if (state.visible) {
          boxes.push(state.visible);
          anchorHit = true;
        } else if (state.exited) {
          anchorExited = true;
        }
      }
      if (!anchorHit && anchorExited) exitedCount++;
    }
    if (anchors.some((el) => el.querySelector(".ytProgressBarPlayheadProgressBarPlayheadDot, .ytProgressBarPlayheadHost, yt-progress-bar-playhead"))) timeline = true;
    const root = controlRoot();
    if (root?.querySelector(".ytProgressBarPlayheadProgressBarPlayheadDot, yt-progress-bar-playhead.ytProgressBarPlayheadHost")) timeline = true;
    return {
      boxes,
      anchors,
      completeProgress: body && timeline,
      exited: anchors.length > 0 && exitedCount === anchors.length && boxes.length === 0,
      anyAnchor: anchors.length > 0,
    };
  }

  function labelOf(el: Element) {
    return (el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent || "").replace(/\s+/g, " ").trim();
  }

  function actionKind(el: Element) {
    const names = [el.getAttribute("aria-label"), el.getAttribute("title"), el.textContent]
      .filter((value): value is string => !!value)
      .map((value) => value.replace(/\s+/g, " ").trim());
    for (const name of names) {
      for (const [kind, pattern] of ACTION_NAMES) if (pattern.test(name)) return kind;
    }
    return null;
  }

  function interactiveAncestor(el: Element) {
    return el.closest("button, a, [role='button']") ?? el;
  }

  interface LowerRow {
    recognized: boolean;
    members: Element[];
    boxes: Rect[];
    hittable: boolean;
    exited: boolean;
    signature: string;
  }

  function lowerActions(progress: Rect | null, progressCenter: number | null): LowerRow {
    const controls = controlRoot();
    const empty: LowerRow = { recognized: false, members: [], boxes: [], hittable: false, exited: false, signature: "" };
    if (!controls) return empty;
    const found = new Map<Element, string>();
    for (const el of controls.querySelectorAll("button, a, [role='button'], [aria-label], [title]")) {
      if (root.contains(el)) continue;
      const kind = actionKind(el);
      if (!kind) continue;
      const target = interactiveAncestor(el);
      if (target.closest(".player-controls-top, .player-controls-top-right")) continue;
      if (TOGGLE_NAME.test(labelOf(target))) continue;
      found.set(target, kind);
    }
    const members = [...found.keys()];
    if (new Set(found.values()).size < 2) {
      return { ...empty, members, signature: members.map((el) => `${actionKind(el)}:${keyOf(rawRect(el))}`).join("|") };
    }

    const states = members.map((el) => ({ el, state: boxState(el) }));
    const measurable = states.filter((item) => item.state.visible);
    const positioned = states.filter((item) => item.state.visible || (!item.state.hidden && nonempty(item.state.raw)));
    const signature = states.map((item) => `${found.get(item.el)}:${keyOf(item.state.raw)}:${item.state.hidden ? "h" : ""}:${item.state.exited ? "x" : ""}:${keyOf(item.state.visible)}`).join("|");

    if (measurable.length === 0 && positioned.length >= 2 && positioned.every((item) => item.state.exited) && progress && progressCenter !== null) {
      const row = positioned.filter((item) => {
        const box = item.state.raw;
        return (box.top + box.bottom) / 2 > progressCenter && overlapsX(box, progress);
      });
      const centers = row.map((item) => (item.state.raw.top + item.state.raw.bottom) / 2);
      const aligned = centers.length >= 2 && Math.max(...centers) - Math.min(...centers) <= Math.max(12, ...row.map((item) => item.state.raw.height));
      if (aligned && new Set(row.map((item) => found.get(item.el))).size >= 2) {
        return { recognized: true, members, boxes: [], hittable: false, exited: true, signature };
      }
    }

    if (measurable.length >= 2 && progress && progressCenter !== null) {
      const kinds = new Set<string>();
      const row: typeof measurable = [];
      for (const item of measurable) {
        const box = item.state.visible!;
        const center = (box.top + box.bottom) / 2;
        if (center <= progressCenter) continue;
        if (!overlapsX(box, progress)) continue;
        row.push(item);
      }
      if (row.length >= 2) {
        const centers = row.map((item) => (item.state.visible!.top + item.state.visible!.bottom) / 2);
        const aligned = Math.max(...centers) - Math.min(...centers) <= Math.max(12, ...row.map((item) => item.state.visible!.height));
        for (const item of row) kinds.add(found.get(item.el)!);
        if (aligned && kinds.size >= 2) {
          return {
            recognized: true,
            members,
            boxes: row.map((item) => item.state.visible!),
            hittable: true,
            exited: false,
            signature,
          };
        }
      }
      return { ...empty, members, signature };
    }

    // No measurable boxes: semantic actions must share a row container apart from progress and fullscreen.
    if (measurable.length === 0) {
      let common: Element | null = members[0];
      for (const member of members.slice(1)) {
        while (common && !common.contains(member)) common = common.parentElement;
      }
      const progressNode = controls.querySelector(".ytPlayerProgressBarProgressBar, " + LINE_SELECTORS);
      const fullscreen = controls.querySelector(".player-bottom-controls-fullscreen-icon-visible-area");
      const separate = !!common && common !== controls && controls.contains(common)
        && (!progressNode || !common.contains(progressNode))
        && (!fullscreen || !common.contains(fullscreen))
        && !tooLarge(common);
      if (separate) {
        const exited = states.every((item) => item.state.exited) || displayHidden(common!);
        return {
          recognized: true,
          members,
          boxes: [],
          hittable: false,
          exited,
          signature,
        };
      }
    }
    return { ...empty, members, signature };
  }

  function fullscreenState() {
    const controls = controlRoot();
    const icon = controls?.querySelector(".player-bottom-controls-fullscreen-icon-visible-area") ?? null;
    if (!icon) return { present: false, box: null as Rect | null, hittable: false, exited: false, signature: "missing" };
    const button = interactiveAncestor(icon);
    const target = button !== icon && !tooLarge(button) ? button : icon;
    const state = boxState(target);
    const iconState = boxState(icon);
    const visible = state.visible ?? iconState.visible;
    return {
      present: true,
      box: visible,
      hittable: !!visible,
      exited: !visible && (state.exited || iconState.exited),
      signature: `${keyOf(state.raw)}:${keyOf(visible)}:${state.exited}`,
    };
  }

  function regularControlBoxes(): Rect[] {
    const boxes: Rect[] = [];
    for (const el of player.querySelectorAll(".ytp-progress-bar-container, .ytp-chrome-bottom")) {
      const state = boxState(el);
      const style = styleOf(el);
      if (state.visible && style.visibility !== "hidden" && Number(style.opacity || "1") > 0) boxes.push(state.visible);
      else if (state.visible && el.matches(".ytp-progress-bar-container")) boxes.push(state.visible);
    }
    return boxes;
  }

  function baselineKey(picture: Rect | null) {
    const view = viewport();
    const fs = doc.fullscreenElement;
    return [
      keyOf(view),
      keyOf(rawRect(player)),
      keyOf(picture),
      keyOf(clipBounds(player)),
      fs ? (fs === currentVideo() ? "video" : fs.tagName + (fs.id ? `#${fs.id}` : "")) : "window",
      root.parentElement === doc.body ? "body" : root.parentElement?.tagName ?? "",
      win.scrollX,
      win.scrollY,
    ].join(";");
  }

  interface ControlSample {
    limitTop: number | null;
    combinationComplete: boolean;
    allExited: boolean;
    progressReliable: boolean;
    progressExited: boolean;
    pause: boolean;
    signature: string;
    root: Element | null;
  }

  function sampleControls(picture: Rect | null): ControlSample {
    const controls = controlRoot();
    if (controls) embedded = true;
    const baseline = baselineKey(picture);
    const baselineChanged = lastBaseline !== "" && baseline !== lastBaseline;

    if (!embedded) {
      const boxes = regularControlBoxes().filter((box) => !picture || overlapsX(box, picture));
      const top = boxes.length ? Math.min(...boxes.map((box) => box.top)) : null;
      lastBaseline = baseline;
      return {
        limitTop: top,
        combinationComplete: true,
        allExited: false,
        progressReliable: true,
        progressExited: false,
        pause: false,
        signature: boxes.map(keyOf).join("|"),
        root: null,
      };
    }

    const progress = progressHitBoxes();
    const progressBoxes = progress.boxes.filter((box) => !picture || overlapsX(box, picture) || true);
    const currentProgressTop = progressBoxes.length ? Math.min(...progressBoxes.map((box) => box.top)) : null;
    const progressUnion = progressBoxes.length
      ? rectOf(
        Math.min(...progressBoxes.map((box) => box.left)),
        Math.min(...progressBoxes.map((box) => box.top)),
        Math.max(...progressBoxes.map((box) => box.right)) - Math.min(...progressBoxes.map((box) => box.left)),
        Math.max(...progressBoxes.map((box) => box.bottom)) - Math.min(...progressBoxes.map((box) => box.top)),
      )
      : null;
    const progressCenter = progressUnion ? (progressUnion.top + progressUnion.bottom) / 2 : null;
    const referenceProgress = progressUnion ?? (progress.anchors[0] ? rawRect(progress.anchors[0]) : null);
    const lower = lowerActions(referenceProgress && nonempty(referenceProgress) ? referenceProgress : progressUnion, progressCenter ?? (referenceProgress && nonempty(referenceProgress) ? (referenceProgress.top + referenceProgress.bottom) / 2 : null));
    const fullscreen = fullscreenState();

    const rootChanged = knownRoot !== null && controls !== knownRoot;
    if (controls) knownRoot = controls;

    if (baselineChanged && hadProgressHistory) awaitingRemeasure = true;

    let limitTop: number | null = currentProgressTop;
    let pause = false;
    const progressReliable = progress.completeProgress && currentProgressTop !== null;
    const confirmedExit = progress.exited;

    if (awaitingRemeasure) {
      // A measurable progress hit box, including a remaining red line and its slider,
      // is enough to place caption text again. The complete progress combination
      // only decides whether the caption action buttons may be enabled.
      const measurableProgress = currentProgressTop !== null && progress.anchors.some((anchor) => anchor.isConnected);
      if (measurableProgress || confirmedExit) {
        awaitingRemeasure = false;
      } else {
        pause = true;
        limitTop = null;
      }
    } else if (currentProgressTop === null && lastProgressTop !== null && !confirmedExit && !baselineChanged) {
      // Same coordinate baseline: retain the last reliable progress boundary while measurement is lost.
      limitTop = lastProgressTop;
    }

    if (!awaitingRemeasure && currentProgressTop !== null) {
      if (lastProgressTop !== null && !progressReliable && !baselineChanged && !confirmedExit) {
        limitTop = Math.min(lastProgressTop, currentProgressTop);
      }
      if (progressReliable || !hadProgressHistory || lastProgressTop === null || baselineChanged) {
        lastProgressTop = currentProgressTop;
      } else if (limitTop !== null) {
        lastProgressTop = limitTop;
      }
      hadProgressHistory = true;
    }
    if (confirmedExit && currentProgressTop === null && !awaitingRemeasure) {
      lastProgressTop = null;
    }
    if (currentProgressTop !== null) hadProgressHistory = true;

    if (!pause && limitTop === null && lastProgressTop !== null && !confirmedExit && !awaitingRemeasure) {
      limitTop = lastProgressTop;
    }

    const extra: number[] = [];
    if (fullscreen.box && (!picture || overlapsX(fullscreen.box, picture))) extra.push(fullscreen.box.top);
    for (const box of lower.boxes) if (!picture || overlapsX(box, picture)) extra.push(box.top);
    if (extra.length && !pause) {
      const extraTop = Math.min(...extra);
      limitTop = limitTop === null ? extraTop : Math.min(limitTop, extraTop);
    }

    const progressMemberOk = progress.completeProgress && (currentProgressTop !== null || progress.exited);
    const fullscreenOk = fullscreen.present && (fullscreen.hittable || fullscreen.exited);
    const lowerOk = lower.recognized && (lower.hittable || lower.exited);
    const combinationComplete = !!controls && progressMemberOk && fullscreenOk && lowerOk && !rootChanged;
    const allExited = combinationComplete && progress.exited && fullscreen.exited && lower.exited;

    lastBaseline = baseline;
    const signature = [
      controls ? "root" : "noroot",
      controls === knownRoot ? "same" : "changed",
      progress.anchors.map((el) => el.className).join(","),
      progressBoxes.map(keyOf).join("|"),
      progress.exited ? "px" : "",
      fullscreen.signature,
      lower.signature,
      lower.recognized ? "lower" : "nolower",
      combinationComplete ? "complete" : "incomplete",
      baseline,
    ].join(";");

    return {
      limitTop: pause ? null : limitTop,
      combinationComplete,
      allExited,
      progressReliable,
      progressExited: confirmedExit,
      pause,
      signature,
      root: controls,
    };
  }

  function hasContent() {
    return !!(originalText || translatedText || noteText || action);
  }

  function setButtonEnabled(enabled: boolean) {
    if (!action) enabled = false;
    if (enabled === buttonsEnabled && enable.hidden === !enabled && enable.disabled === !enabled) return;
    if (!enabled) {
      cancelGestures();
      enable.hidden = true;
      enable.disabled = true;
      enable.setAttribute("aria-disabled", "true");
      enable.tabIndex = -1;
      enable.inert = true;
      enable.style.pointerEvents = "none";
      if (doc.activeElement === enable) enable.blur();
    } else {
      enable.hidden = false;
      enable.disabled = false;
      enable.removeAttribute("aria-disabled");
      enable.tabIndex = 0;
      enable.inert = false;
      enable.style.pointerEvents = "auto";
    }
    buttonsEnabled = enabled;
  }

  function cancelGestures() {
    for (const gesture of pointerGestures.values()) {
      if (!gesture.released) gesture.cancelled = true;
    }
    if (anonymousPointer && !anonymousPointer.released) anonymousPointer.cancelled = true;
    for (const gesture of keyGestures.values()) gesture.cancelled = true;
  }

  function mountTarget(): HTMLElement {
    const fs = doc.fullscreenElement;
    videoOnlyFullscreen = !!fs && (fs === currentVideo() || fs instanceof HTMLVideoElement);
    if (fs instanceof HTMLElement && !videoOnlyFullscreen && (fs === player || fs.contains(player))) return fs;
    return embedded ? doc.body : player;
  }

  function place() {
    const target = mountTarget();
    if (root.parentElement !== target) target.appendChild(root);
    const fixed = target === doc.body || target === doc.fullscreenElement;
    root.style.position = embedded || target === doc.fullscreenElement ? "fixed" : "absolute";
    if (!embedded && target === player) root.style.position = "absolute";
    if (embedded && target !== doc.body && target !== doc.fullscreenElement) root.style.position = "fixed";

    const picture = pictureRect();
    const controls = sampleControls(picture);
    return { picture, controls, fixed, target };
  }

  function setStyle(el: HTMLElement, property: string, value: string) {
    if (el.style.getPropertyValue(property) !== value) el.style.setProperty(property, value);
  }

  function layout(options: { countFrame: boolean; fromInput?: boolean } = { countFrame: false }) {
    if (disposed) return;
    const placed = place();
    const { picture, controls } = placed;
    const content = hasContent();

    let geometryChanged = lastControlSignature !== "" && controls.signature !== lastControlSignature;
    if (controls.signature !== lastControlSignature && lastControlSignature !== "") {
      // A changed control sample restarts stability.
      geometryChanged = true;
    }
    lastControlSignature = controls.signature;

    const transitionActive = activeTransitions.size > 0;
    if (embedded && (geometryChanged || transitionActive || !controls.combinationComplete || controls.pause || awaitingRemeasure)) {
      stableFrames = 0;
    }

    if (embedded && options.countFrame && controls.combinationComplete && !transitionActive && !controls.pause && !awaitingRemeasure) {
      if (!geometryChanged && controls.signature === lastSignature) stableFrames += 1;
      else stableFrames = 1;
    }
    lastSignature = controls.signature;

    let eligible = false;
    if (!embedded) eligible = !!action;
    else eligible = !!action && controls.combinationComplete && stableFrames >= 2 && !transitionActive && !controls.pause;

    // Revoke before moving the caption.
    if (!eligible && buttonsEnabled) setButtonEnabled(false);

    const unavailable = !content || !picture || controls.pause || videoOnlyFullscreen || doc.hidden;
    if (unavailable) {
      pausedForGeometry = controls.pause || !picture || videoOnlyFullscreen;
      setButtonEnabled(false);
      if (root.style.display !== "none") root.style.display = "none";
      originalVisible = false;
      root.removeAttribute("data-original-visible");
      schedule();
      return;
    }
    pausedForGeometry = false;

    const area = picture!;
    // Embedded players frame the picture with the iframe window itself; the video
    // element inside leaves room for the host controls, so its box sits too high.
    // Embedded YouTube matches the Twitch embed's caption height: a fixed share of
    // the picture, never lifted by the host controls (that clamp hid every tune).
    const frameBottom = framed && !embedded ? viewport().height : area.bottom;
    let bottom = frameBottom - (embedded ? area.height * 0.18 : GAP);
    if (controls.limitTop !== null && !embedded) bottom = Math.min(bottom, controls.limitTop - GAP);
    const topLimit = area.top + GAP;
    const available = bottom - topLimit;
    const maxWidth = Math.max(0, area.width - GAP * 2);

    const viewHeight = area.height;
    const font = Math.max(11, viewHeight * 0.03);
    const line = font * 1.4 + 4;
    const buttonHeight = Math.max(enable.offsetHeight || 0, 28) + 6;

    let showButton = eligible;
    let textBudget = available;
    if (showButton) {
      if (available >= buttonHeight + line) textBudget = available - buttonHeight;
      else showButton = false;
    }
    if (!showButton) setButtonEnabled(false);

    const linesAvailable = Math.floor(textBudget / line);
    const wantOriginal = !!originalText;
    const wantTranslated = !!translatedText;
    const wantNote = !!noteText;

    let showOriginal = wantOriginal;
    let showTranslated = wantTranslated;
    let showNote = wantNote;
    let originalLines = 0;
    let translatedLines = 0;
    let noteLines = 0;

    if (linesAvailable < 1 && !(showButton && available >= buttonHeight)) {
      if (root.style.display !== "none") root.style.display = "none";
      setButtonEnabled(false);
      originalVisible = false;
      root.removeAttribute("data-original-visible");
      schedule();
      return;
    }

    let remaining = Math.max(0, linesAvailable);
    // Prefer one line for each language before allowing extra wrapping.
    if (showOriginal && remaining > 0) { originalLines = 1; remaining--; }
    if (showTranslated && remaining > 0) { translatedLines = 1; remaining--; }
    if (showNote && remaining > 0) { noteLines = 1; remaining--; }
    if (showButton && remaining === 0 && linesAvailable === 0) {
      // Button-only space.
    }
    if (remaining > 0 && showOriginal) {
      const extra = Math.min(remaining, viewHeight <= 340 ? 1 : 3);
      originalLines += extra;
      remaining -= extra;
    }
    if (remaining > 0 && showTranslated) {
      const extra = Math.min(remaining, viewHeight <= 340 ? 1 : 3);
      translatedLines += extra;
      remaining -= extra;
    }
    if (remaining > 0 && showNote) {
      noteLines += Math.min(remaining, 2);
    }
    showOriginal = showOriginal && originalLines > 0;
    showTranslated = showTranslated && translatedLines > 0;
    showNote = showNote && noteLines > 0;

    if (!showOriginal && !showTranslated && !showNote && !showButton) {
      if (root.style.display !== "none") root.style.display = "none";
      originalVisible = false;
      root.removeAttribute("data-original-visible");
      schedule();
      return;
    }

    const center = (area.left + area.right) / 2;
    let left = center;
    let bottomCss: number;
    if (root.style.position === "fixed") {
      bottomCss = viewport().height - bottom;
    } else {
      const host = root.parentElement ?? player;
      const hostRect = rawRect(host);
      const hostBottom = nonempty(hostRect) ? hostRect.bottom : viewport().height;
      bottomCss = hostBottom - bottom;
      left = center - (nonempty(hostRect) ? hostRect.left : 0);
    }

    setStyle(root, "left", `${round(left)}px`);
    setStyle(root, "bottom", `${round(bottomCss)}px`);
    setStyle(root, "top", "auto");
    setStyle(root, "max-width", `${round(maxWidth)}px`);
    setStyle(root, "max-height", `${round(Math.max(0, available))}px`);
    setStyle(root, "transform", "translateX(-50%)");
    setStyle(root, "font-size", `${round(font)}px`);
    setStyle(root, "display", "flex");
    root.dataset.safeBottom = String(round(bottom));
    const applyClamp = (el: HTMLElement, visible: boolean, lines: number) => {
      setStyle(el, "display", visible ? "block" : "none");
      if (visible) {
        setStyle(el, "display", "-webkit-box");
        setStyle(el, "-webkit-box-orient", "vertical");
        setStyle(el, "-webkit-line-clamp", String(Math.max(1, lines)));
        setStyle(el, "overflow", "hidden");
      }
    };
    setStyle(original, "font-size", `${round(font)}px`);
    setStyle(translated, "font-size", `${round(font)}px`);
    applyClamp(original, showOriginal, originalLines);
    applyClamp(translated, showTranslated, translatedLines);
    applyClamp(note, showNote, noteLines);

    originalVisible = showOriginal;
    if (showOriginal) root.setAttribute("data-original-visible", "true");
    else root.removeAttribute("data-original-visible");

    if (showButton && eligible) setButtonEnabled(true);
    else setButtonEnabled(false);
    schedule();
  }

  function schedule() {
    if (disposed || frame !== undefined) return;
    if (!hasContent() || doc.hidden) return;
    if (typeof win.requestAnimationFrame !== "function") return;
    frame = win.requestAnimationFrame(() => {
      frame = undefined;
      if (disposed) return;
      checkRunningAnimations();
      layout({ countFrame: true });
    });
  }

  function revoke() {
    stableFrames = 0;
    setButtonEnabled(false);
  }

  function refreshAfterSignal(forceRevoke: boolean) {
    if (disposed) return;
    if (forceRevoke) revoke();
    const before = lastControlSignature;
    layout({ countFrame: false });
    if (before && lastControlSignature !== before && embedded) {
      // layout already reset stability when the signature changed.
    }
  }

  function checkRunningAnimations() {
    const controls = controlRoot();
    if (!controls || typeof (controls as Element & { getAnimations?: () => Animation[] }).getAnimations !== "function") return;
    try {
      const animations = (controls as Element & { getAnimations: (options?: { subtree: boolean }) => Animation[] }).getAnimations({ subtree: true });
      const current = new Set<string>();
      for (const animation of animations) {
        if (animation.playState !== "running" && animation.playState !== "paused") continue;
        const effect = animation.effect as KeyframeEffect | null;
        const target = effect?.target;
        if (!(target instanceof Element) || !relevantControlTarget(target)) continue;
        if (target.matches(INTERNAL_PROGRESS) || target.closest(INTERNAL_PROGRESS)) continue;
        const key = `running:${runningAnimationId(animation)}`;
        current.add(key);
        activeTransitions.set(key, target);
      }
      for (const name of [...activeTransitions.keys()]) {
        if (name.startsWith("running:") && !current.has(name)) activeTransitions.delete(name);
      }
    } catch {
      // Animation inspection is optional when the platform does not expose it.
    }
  }

  function relevantControlTarget(target: Element) {
    if (root.contains(target)) return false;
    const controls = controlRoot();
    if (controls && (target === controls || controls.contains(target) || target.contains(controls))) {
      if (target.matches(INTERNAL_PROGRESS)) return false;
      return true;
    }
    if (!embedded && player.contains(target) && target.closest(".ytp-progress-bar-container, .ytp-chrome-bottom, .ytp-chrome-controls")) return true;
    return target.matches(PROGRESS_ANCHORS) || !!target.closest('[role="slider"]');
  }

  function isToggle(target: EventTarget | null) {
    if (!(target instanceof Element) || root.contains(target)) return false;
    const control = target.closest("button, [role='button'], a") ?? target;
    return TOGGLE_NAME.test(labelOf(control)) || TOGGLE_NAME.test(labelOf(target));
  }

  function eventInsideOverlay(event: Event) {
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    if (path.includes(root) || path.includes(enable)) return true;
    return event.target instanceof Node && root.contains(event.target);
  }

  function pendingMutationsChanged() {
    if (!observer) return false;
    const records = observer.takeRecords();
    return records.some(relevantMutation);
  }

  function relevantMutation(record: MutationRecord) {
    const target = record.target instanceof Element ? record.target : record.target.parentElement;
    if (!target || root.contains(target)) return false;
    if (record.type === "attributes" && record.attributeName === "aria-valuenow") return false;
    if (target.matches(INTERNAL_PROGRESS) || (target.closest(INTERNAL_PROGRESS) && record.type === "attributes")) {
      if (record.type === "attributes") return false;
    }
    if (record.type === "characterData") return false;
    if (record.type === "childList") {
      const changed = [...record.addedNodes, ...record.removedNodes];
      if (changed.length && changed.every((node) => node === root || (node instanceof Node && root.contains(node)))) return false;
      if (target === original || target === translated || target === note || target === enable) return false;
    }
    const controls = controlRoot();
    if (controls && (target === controls || controls.contains(target) || target.contains(controls))) return true;
    if (target === player || player.contains(target) || target.contains(player)) return true;
    if (target === doc.body || target === doc.documentElement) return record.type === "childList";
    return false;
  }

  function safetyCheck() {
    if (disposed || !embedded) return;
    const pending = pendingMutationsChanged();
    checkRunningAnimations();
    const previous = lastControlSignature;
    const wasEnabled = buttonsEnabled;
    if (activeTransitions.size > 0) revoke();
    layout({ countFrame: false });
    if (pending && previous !== lastControlSignature && wasEnabled) revoke();
    if (activeTransitions.size > 0) revoke();
  }

  function pointerIdOf(event: Event): number | null {
    const id = (event as MouseEvent & { pointerId?: number }).pointerId;
    return typeof id === "number" ? id : null;
  }

  function onPointerDown(event: Event) {
    const mouse = event as MouseEvent;
    if (isToggle(event.target) && !eventInsideOverlay(event)) {
      revoke();
      layout({ countFrame: false });
      return;
    }
    if (!(event.target instanceof Node) || !enable.contains(event.target)) {
      if (embedded && !eventInsideOverlay(event)) safetyCheck();
      return;
    }
    safetyCheck();
    if (mouse.button !== 0 && mouse.button !== undefined) return;
    const id = pointerIdOf(event);
    // A compatibility mousedown belongs to the pointerdown that just started this gesture.
    if (event.type === "mousedown" && id === null && sawPointerDown) return;
    if (event.type === "pointerdown") sawPointerDown = true;
    const gesture: ActionGesture = {
      pointerId: id,
      cancelled: !buttonsEnabled || enable.disabled,
      released: false,
      button: mouse.button ?? 0,
    };
    if (id === null) anonymousPointer = gesture;
    else pointerGestures.set(id, gesture);
  }

  function onPointerUp(event: Event) {
    const id = pointerIdOf(event);
    const gesture = id === null ? anonymousPointer : pointerGestures.get(id);
    if (!gesture) return;
    gesture.released = true;
    releaseFallback = gesture;
    if (releaseTimer !== undefined) clearTimeout(releaseTimer);
    releaseTimer = setTimeout(() => {
      if (releaseFallback === gesture) releaseFallback = null;
      releaseTimer = undefined;
    }, 0);
  }

  function onPointerCancel(event: Event) {
    const id = pointerIdOf(event);
    if (id === null) anonymousPointer = null;
    else pointerGestures.delete(id);
  }

  function blockedPointerClick(event: MouseEvent) {
    if (event.detail === 0) return false;
    const id = pointerIdOf(event);
    if (id !== null) {
      if (pointerGestures.has(id)) return pointerGestures.get(id)!.cancelled;
      if (releaseFallback?.pointerId === id) return releaseFallback.cancelled;
      return false;
    }
    const fallback = releaseFallback ?? anonymousPointer;
    if (fallback?.cancelled && (event.target === enable || (event.target instanceof Node && enable.contains(event.target)))) {
      if ((event.button ?? 0) === fallback.button || event.button === 0) return true;
    }
    if (id !== null) {
      for (const gesture of pointerGestures.values()) {
        if (gesture.pointerId === id && gesture.cancelled) return true;
      }
    }
    return false;
  }

  function onClick(event: MouseEvent) {
    if (!(event.target instanceof Node) || !enable.contains(event.target)) {
      if (isToggle(event.target) && !eventInsideOverlay(event)) {
        revoke();
        layout({ countFrame: false });
      }
      return;
    }
    event.stopPropagation();
    safetyCheck();
    if (blockedPointerClick(event)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      releaseFallback = null;
      return;
    }
    if (!action || !buttonsEnabled || enable.disabled || enable.hidden) {
      event.preventDefault();
      return;
    }
    const callback = action.click;
    callback(event);
    if (releaseFallback) releaseFallback = null;
  }

  function onKeyDown(event: KeyboardEvent) {
    if ((event.key === "Enter" || event.key === " ") && isToggle(event.target) && !eventInsideOverlay(event)) {
      revoke();
      layout({ countFrame: false });
      return;
    }
    if (event.key === "Tab") {
      safetyCheck();
      return;
    }
    const onButton = event.target instanceof Node && enable.contains(event.target);
    if (!onButton) return;
    if (event.key !== " " && event.key !== "Enter") return;
    safetyCheck();
    const key = event.key as " " | "Enter";
    const existing = keyGestures.get(key);
    if (event.repeat && existing?.cancelled) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!event.repeat) {
      keyGestures.set(key, { key, cancelled: !buttonsEnabled || enable.disabled });
    } else if (!existing) {
      keyGestures.set(key, { key, cancelled: !buttonsEnabled || enable.disabled });
    }
    if (!buttonsEnabled || enable.disabled) {
      const gesture = keyGestures.get(key);
      if (gesture) gesture.cancelled = true;
      event.preventDefault();
    }
  }

  function onKeyUp(event: KeyboardEvent) {
    if (event.key !== " " && event.key !== "Enter") return;
    const gesture = keyGestures.get(event.key);
    if (!gesture) return;
    const onButton = event.target instanceof Node && enable.contains(event.target);
    if (gesture.cancelled && onButton && event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
    }
    if (gesture.cancelled && onButton && event.key === "Enter") {
      // Enter activates on keydown; a cancelled release does not start a new action.
    }
    keyGestures.delete(event.key);
  }

  function onFocusIn(event: FocusEvent) {
    if (event.target === enable && (!buttonsEnabled || enable.disabled)) {
      enable.blur();
      return;
    }
    if (event.target === enable) safetyCheck();
    else if (embedded && !eventInsideOverlay(event)) {
      const previous = lastControlSignature;
      layout({ countFrame: false });
      if (previous !== lastControlSignature) revoke();
    }
  }

  function onTransition(event: Event) {
    const target = event.target;
    if (!(target instanceof Element) || !relevantControlTarget(target)) return;
    if (target.matches(INTERNAL_PROGRESS) || target.closest(INTERNAL_PROGRESS)) return;
    const property = (event as TransitionEvent).propertyName;
    if (event.type.startsWith("transition") && property && !TRANSITION_PROPERTIES.has(property)) return;
    const kind = event.type.startsWith("animation") ? "animation" : "transition";
    const name = kind === "animation" ? (event as AnimationEvent).animationName || "" : property || "";
    const pseudo = (event as TransitionEvent).pseudoElement || (event as AnimationEvent).pseudoElement || "";
    const key = `${kind}:${name}:${pseudo}:${transitionTargetId(target)}`;
    if (event.type === "transitionrun" || event.type === "transitionstart" || event.type === "animationstart") {
      activeTransitions.set(key, target);
      revoke();
      layout({ countFrame: false });
    } else if (event.type === "transitionend" || event.type === "transitioncancel" || event.type === "animationend" || event.type === "animationcancel") {
      activeTransitions.delete(key);
      checkRunningAnimations();
      for (const [entry, owner] of activeTransitions) {
        if (owner instanceof Node && !owner.isConnected) activeTransitions.delete(entry);
      }
      stableFrames = 0;
      layout({ countFrame: false });
    }
  }

  function listen(target: EventTarget, type: string, handler: EventListener, capture = true) {
    target.addEventListener(type, handler, capture);
    cleanup.push(() => target.removeEventListener(type, handler, capture));
  }

  listen(doc, "pointerdown", onPointerDown as EventListener);
  listen(doc, "mousedown", onPointerDown as EventListener);
  listen(doc, "pointerup", onPointerUp as EventListener);
  listen(doc, "mouseup", onPointerUp as EventListener);
  listen(doc, "pointercancel", onPointerCancel as EventListener);
  listen(doc, "click", onClick as EventListener);
  listen(doc, "keydown", onKeyDown as EventListener);
  listen(doc, "keyup", onKeyUp as EventListener);
  listen(doc, "focusin", onFocusIn as EventListener);
  for (const type of ["transitionrun", "transitionstart", "transitionend", "transitioncancel", "animationstart", "animationend", "animationcancel"]) {
    listen(doc, type, onTransition);
  }
  const remeasure = () => {
    if (disposed) return;
    layout({ countFrame: false });
  };
  listen(win, "resize", remeasure);
  listen(win, "scroll", remeasure);
  listen(doc, "fullscreenchange", () => {
    if (embedded) {
      awaitingRemeasure = hadProgressHistory;
      revoke();
    }
    layout({ countFrame: false });
  });
  listen(doc, "visibilitychange", () => {
    if (!doc.hidden) {
      stableFrames = 0;
      layout({ countFrame: false });
    }
  });
  listen(doc, "loadedmetadata", remeasure);
  listen(doc, "resize", (event) => {
    if (event.target instanceof HTMLVideoElement || event.target === player) remeasure();
  });

  const observer = new MutationObserver((records) => {
    if (disposed || typeof Element === "undefined" || typeof Node === "undefined") return;
    const relevant = records.filter(relevantMutation);
    bindVideo();
    if (!relevant.length) return;
    const previous = lastControlSignature;
    const rootBefore = knownRoot;
    layout({ countFrame: false });
    const structural = relevant.some((record) => record.type === "childList");
    if (embedded && (previous !== lastControlSignature || (structural && rootBefore !== controlRoot()))) {
      if (previous !== lastControlSignature) revoke();
    }
    for (const [name, owner] of activeTransitions) {
      if (owner instanceof Node && !owner.isConnected) activeTransitions.delete(name);
    }
  });
  observer.observe(doc.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class", "style", "hidden", "aria-hidden", "aria-label", "disabled"],
    characterData: false,
  });
  cleanup.push(() => observer.disconnect());

  function bindVideo() {
    const video = currentVideo();
    if (video === watchedVideo) return;
    if (watchedVideo) {
      watchedVideo.removeEventListener("loadedmetadata", remeasure);
      watchedVideo.removeEventListener("resize", remeasure);
    }
    watchedVideo = video;
    if (video) {
      video.addEventListener("loadedmetadata", remeasure);
      video.addEventListener("resize", remeasure);
    }
  }

  let resizeObserver: ResizeObserver | undefined;
  if (typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(() => remeasure());
    resizeObserver.observe(player);
    cleanup.push(() => resizeObserver?.disconnect());
  }

  function writeContent() {
    original.textContent = originalText;
    translated.textContent = translatedText;
    note.textContent = noteText;
    if (action) enable.textContent = action.label;
  }

  mountTarget().appendChild(root);
  bindVideo();
  setButtonEnabled(false);
  layout({ countFrame: false });

  return {
    update(text, replacement, stale = replacement === undefined) {
      originalText = text;
      if (replacement !== undefined) translatedText = replacement ?? "";
      translated.toggleAttribute("data-stale", stale);
      writeContent();
      layout({ countFrame: false });
    },
    setNote(value, nextAction) {
      noteText = value ?? "";
      const changed = nextAction?.click !== action?.click || nextAction?.label !== action?.label || (!!nextAction !== !!action);
      if (changed) {
        actionId++;
        cancelGestures();
      }
      action = nextAction;
      writeContent();
      if (!nextAction) setButtonEnabled(false);
      layout({ countFrame: false });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelGestures();
      if (frame !== undefined) win.cancelAnimationFrame(frame);
      frame = undefined;
      if (releaseTimer !== undefined) clearTimeout(releaseTimer);
      for (const stop of cleanup) stop();
      if (watchedVideo) {
        watchedVideo.removeEventListener("loadedmetadata", remeasure);
        watchedVideo.removeEventListener("resize", remeasure);
      }
      pointerGestures.clear();
      keyGestures.clear();
      anonymousPointer = null;
      releaseFallback = null;
      activeTransitions.clear();
      root.remove();
      void actionId;
      void pausedForGeometry;
      void originalVisible;
    },
  };
}
