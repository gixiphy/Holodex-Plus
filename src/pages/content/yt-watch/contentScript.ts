import { Options, loadSVGElement } from "@utils";
import { runtime } from "webextension-polyfill";
import logoRaw from "@assets/img/logo.svg?raw"
import outlineRaw from "@assets/img/outline.svg?raw";
import { startBilingualCaptions } from "../captions";

void startBilingualCaptions();

// Holodex button injected into YouTube pages
(async () => {
  if (!(await Options.get("holodexButtonInYoutube"))) return;
  console.log("[Holodex+] yt-watch script loaded");

  const logo = loadSVGElement(logoRaw);
  const outline = loadSVGElement(outlineRaw);

  let pageUrl: string;
  let pageType: string;
  let pageObserver: MutationObserver | undefined;
  let stopWatchingScroll: (() => void) | undefined;

  const selectors = {
    activeShorts: "ytd-reel-video-renderer[is-active] #actions reel-action-bar-view-model",
    shorts: "reel-action-bar-view-model",
    shortsReady: "button-view-model svg",
    watch: "#actions #top-level-buttons-computed",
    buttonID: "#holodex-button",
    tooltip: "yt-tooltip",
    tooltipID: "#holodex-tooltip",
    watchButton: () => { return selectors.watch + " " + selectors.buttonID; },
  }

  // This fires on both new page (re)load and internal navigation to another page
  // allowing it to clear the rendered flag.
  document.addEventListener("yt-navigate-finish", (evt: any) => {
    console.debug("[Holodex+] yt-navigate-finish event.detail:", evt.detail);
    pageUrl = "https://www.youtube.com" + evt.detail.response.url;
    pageType = evt.detail.pageType;
    pageObserver?.disconnect();
    pageObserver = undefined;
    stopWatchingScroll?.();
    stopWatchingScroll = undefined;

    if (pageType !== "shorts" && pageType !== "watch") return;
    const ytdApp = document.querySelector("ytd-app");
    if (!ytdApp) return;

    render.tooltip(ytdApp.querySelector(selectors.tooltip));

    // Setup mutation observer to (re)render on Watch and Shorts pages,
    // both for new page (re)load and internal navigation to another page.
    let pending = false;
    const schedule = () => {
      if (pending) return;
      pending = true;
      setTimeout(async () => {
        pending = false;
        if (pageObserver !== observer) return;
        const target = findTarget(ytdApp);
        if (!target) return;
        await render.button(target);

        // Shorts keep observing: the next reel's action bar can show up after this one is done.
        if (pageType === "watch" && ytdApp.querySelector(selectors.watchButton())) observer.disconnect();
      }, 200);
    };
    const observer = new MutationObserver(schedule);
    pageObserver = observer;
    observer.observe(ytdApp, {
      childList: true, subtree: true, attributes: true, attributeFilter: ["is-active"],
    });
    if (pageType === "shorts") {
      // A preloaded bar can move into view without any DOM mutation.
      // Capture also catches scroll events from inner containers, which do not bubble.
      const events = ["scroll", "transitionend"];
      const options = { capture: true, passive: true };
      for (const type of events) window.addEventListener(type, schedule, options);
      stopWatchingScroll = () => {
        for (const type of events) window.removeEventListener(type, schedule, options);
      };
    }
    schedule();
  });

  /** The action bar that still needs a Holodex button, or null when there is nothing to do yet. */
  function findTarget(ytdApp: Element) {
    if (pageType === "watch") {
      return ytdApp.querySelector(selectors.watchButton()) ? null : ytdApp.querySelector(selectors.watch);
    }
    const active = ytdApp.querySelector(selectors.activeShorts);
    const bars = active ? [active] : [...ytdApp.querySelectorAll(selectors.shorts)];
    // Dedupe per bar: buttons left in earlier reels must not block the current one.
    return bars.find((bar) =>
      bar.querySelector(selectors.shortsReady) && !bar.querySelector(selectors.buttonID)
      && (active || inViewport(bar))) ?? null;
  }

  function inViewport(bar: Element) {
    const hasBox = ({ width, height }: DOMRect) => width > 0 && height > 0;
    let rect = bar.getBoundingClientRect();
    // A host with `display: contents` has no box of its own, so measure a button inside it.
    if (!hasBox(rect)) {
      const inner = [...bar.querySelectorAll("button")].map((node) => node.getBoundingClientRect()).find(hasBox);
      if (!inner) return false;
      rect = inner;
    }
    const { top, right, bottom, left } = rect;
    return bottom > 0 && right > 0 && top < window.innerHeight && left < window.innerWidth;
  }

  const render: { tooltip: Function, button: Function } = {
    tooltip: async (target: Element) => {
      const nodes = document.querySelectorAll(selectors.tooltipID);
      if (nodes.length === 1) return;

      console.debug("[Holodex+] (re)rendering Holodex tooltip within", target);
      const cloneTooltip = target.firstChild?.cloneNode(true) as HTMLElement;
      cloneTooltip.id = "holodex-tooltip";
      target.appendChild(cloneTooltip);

      console.debug("[Holodex+] Holodex tooltip rendered:",
        target.querySelector(selectors.tooltipID));
    },
    button: async (target: Element) => {
      const nodes = target.querySelectorAll(selectors.buttonID)
      for (const node of nodes)
        node.remove();

      console.debug("[Holodex+] (re)rendering Holodex button within", target);
      const container = await createButton(target);
      if (!container) return;

      if (pageType === "shorts") target.insertBefore(container, target.firstChild);
      else target.querySelector("yt-button-view-model")?.after(container)

      console.debug("[Holodex+] Holodex button rendered:",
        target.querySelector(selectors.buttonID));
    },
  }

  function ytButton_Click() {
    const response = runtime.sendMessage({
      pageUrl,
      greeting: "ytButton_Click",
    });
    console.debug("[Holodex+] yt button clicked:", response);
  }

  function ytButton_MouseEnter(evt: Event) {
    const ytPopover = document.getElementById("holodex-tooltip");
    if (!ytPopover) return;

    const container = evt.currentTarget as Element;
    const ytButton = container.querySelector("button");
    if (!ytButton) return;

    const ytLogo = container.querySelector("svg");
    if (!ytLogo) return;
    ytLogo.outerHTML = logo.outerHTML;

    const rect = ytButton.getBoundingClientRect();
    const leftSide = rect.x + (rect.width - 60) / 2 + window.scrollX;
    const topSide = rect.y + rect.height + 16 + window.scrollY

    ytPopover.classList.add("ytTooltipContainerDefaultTooltipContent", ":popover-open");
    ytPopover.style.inset = `${ topSide }px auto auto ${ leftSide }px`;
    ytPopover.style.boxSizing = "content-box";
    ytPopover.style.display = "block";
    ytPopover.textContent = "Holodex";

    setTimeout(() => {
      ytPopover.classList.remove(":popover-open")
    }, 100);
  }

  function ytButton_MouseLeave(evt: Event) {
    const ytPopover = document.getElementById("holodex-tooltip");
    if (!ytPopover) return;

    const ytLogo = (evt.currentTarget as Element).querySelector("svg");
    if (!ytLogo) return;
    ytLogo.outerHTML = outline.outerHTML;

    ytPopover.classList.add("ytPopoverComponentHostClosing", ":popover-open");
    setTimeout(() => {
      ytPopover.style.removeProperty("inset");
      ytPopover.style.removeProperty("box-sizing");
      ytPopover.style.removeProperty("display");
      ytPopover.textContent = "";
      ytPopover.classList.remove("ytTooltipContainerDefaultTooltipContent", "ytPopoverComponentHostClosing", ":popover-open")
    }, 50);
  }

  async function createButton(target: Element) {
    const source = pageType === "shorts"
      ? [...target.querySelectorAll("button-view-model")].filter((node) => node.querySelector("svg")).at(-1)
      : target.lastChild;
    const container = source?.cloneNode(true) as Element;
    container.id = "holodex-button";
    container.removeAttribute("hidden");
    container.addEventListener("click", ytButton_Click);
    container.addEventListener("focus", ytButton_MouseEnter);
    container.addEventListener("mouseenter", ytButton_MouseEnter);
    container.addEventListener("mouseleave", ytButton_MouseLeave);

    const ytButton = container.querySelector("button");
    if (!ytButton) return;
    ytButton.classList.add("yt-watch-holodex-btn");
    ytButton.setAttribute("aria-label", "Open in Holodex");

    if (pageType === "watch") {
      if (!showWatchIcon(ytButton)) return;
      return container;
    }

    const label = ytButton.nextSibling ?? ytButton.firstChild?.nextSibling;
    if (label) label.textContent = "Holodex";

    const holodexIcon = ytButton.querySelector("svg");
    if (!holodexIcon) return;
    holodexIcon.outerHTML = outline.outerHTML;

    return container;
  }

  function showWatchIcon(ytButton: HTMLButtonElement) {
    const current = ytButton.querySelector("svg");
    // YouTube sometimes clones the 24px icon slot before the source SVG exists.
    const slot = current?.parentElement ?? ytButton.querySelector(
      ".yt-icon-shape, yt-icon, .ytIconWrapperHost, .ytSpecButtonShapeNextIcon, .yt-spec-button-shape-next__icon",
    );
    if (!slot) return false;

    ytButton.querySelectorAll(
      ".ytSpecButtonShapeNextButtonTextContent, .yt-spec-button-shape-next__button-text-content",
    ).forEach((node) => node.remove());

    // Icon-only clones keep blank text nodes; writing "Holodex" there is what overflowed.
    for (const node of [...ytButton.childNodes]) {
      if (node.nodeType === Node.TEXT_NODE) node.remove();
    }

    ytButton.classList.remove(
      "ytSpecButtonShapeNextIconLeading",
      "yt-spec-button-shape-next--icon-leading",
    );
    if (!ytButton.classList.contains("ytSpecButtonShapeNextIconButton")
      && !ytButton.classList.contains("yt-spec-button-shape-next--icon-button")) {
      ytButton.classList.add("ytSpecButtonShapeNextIconButton");
    }

    const icon = outline.cloneNode(true) as SVGElement;
    icon.setAttribute("width", "24");
    icon.setAttribute("height", "24");
    icon.setAttribute("aria-hidden", "true");
    icon.style.width = "24px";
    icon.style.height = "24px";
    icon.style.display = "block";
    if (current) current.replaceWith(icon);
    else slot.replaceChildren(icon);

    const wrapper = ytButton.querySelector<HTMLElement>(".ytIconWrapperHost, yt-icon");
    if (wrapper) {
      wrapper.style.width = "24px";
      wrapper.style.height = "24px";
    }
    return true;
  }
})();
