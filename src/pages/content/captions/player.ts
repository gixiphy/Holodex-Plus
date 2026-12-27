export const TWITCH_PLAYER = ".video-player__container";

export type TranslateMode = "off" | "translate" | "live" | "speakers";

export function previewPlayButton(doc: Document) {
  return doc.querySelector<HTMLButtonElement>(
    "#player-controls .ytmCuedOverlayHost:not(.ytmCuedOverlayHidden) .ytmCuedOverlayPlayButton",
  );
}

const LABELS: Record<TranslateMode, string> = {
  off: "開啟翻譯",
  translate: "翻譯中，按一下切換為即時字幕",
  live: "即時字幕中，按一下切換為多人聲",
  speakers: "多人聲翻譯中，按一下關閉",
};

export function installTranslationButton(doc: Document, toggle: (player: HTMLElement, trusted: boolean) => void) {
  const button = doc.createElement("button");
  button.type = "button";
  button.style.cssText = "display:inline-flex;align-items:center;justify-content:center;vertical-align:top";
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    // The embedded player renders its toolbar outside #movie_player.
    const player = button.closest<HTMLElement>(`#movie_player, .html5-video-player, ${TWITCH_PLAYER}`)
      ?? doc.getElementById("movie_player");
    if (player) toggle(player, event.isTrusted);
  });

  function setMode(mode: TranslateMode) {
    button.title = LABELS[mode];
    button.setAttribute("aria-label", button.title);
    button.setAttribute("aria-pressed", String(mode !== "off"));
    button.dataset.mode = mode;
    button.style.color = mode === "off" ? "#fff" : "#8be9fd";
    button.style.boxShadow = mode === "off" ? "" : "inset 0 -3px #8be9fd";
    const person = mode === "speakers"
      ? `<circle cx="18.2" cy="7.2" r="2.1" fill="currentColor" stroke="none"/>
         <path d="M15.2 13.2c.5-1.6 1.6-2.4 3-2.4s2.5.8 3 2.4"/>`
      : mode === "live"
        ? `<path stroke-width="1.4" d="M17.5 3.5v3M20 2v6M22.5 3.5v3"/>`
        : "";
    button.innerHTML = `<svg viewBox="0 0 24 24" width="23" height="23" aria-hidden="true"
      fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
      <path d="M3 6h12M9 3v3m4 0C12 11 8 15 3 17m2-8c1 3 3 5 6 6m1 6 4.5-11L21 21m-7.5-3h6"/>
      ${person}
    </svg>`;
  }

  function mount() {
    const toolbar = doc.getElementById("player-controls");
    const right = toolbar?.querySelector(".player-controls-top-right");
    const embedded = right ?? (toolbar && previewPlayButton(doc) ? toolbar.querySelector(".player-controls-top") : null);
    if (button.isConnected && (!embedded || button.parentElement === embedded)) return;
    const controls = embedded ?? doc.querySelector("#movie_player .ytp-right-controls, .html5-video-player .ytp-right-controls");
    if (!controls) return mountTwitch();
    button.className = embedded ? "icon-button hdx-translate-button" : "ytp-button hdx-translate-button";
    const cc = controls.querySelector("yt-closed-captions-toggle-button, .ytp-subtitles-button, .ytp-settings-button");
    if (embedded && !right) controls.append(button);
    else if (cc) cc.before(button);
    else controls.prepend(button);
  }

  function mountTwitch() {
    const controls = doc.querySelector(`${TWITCH_PLAYER} .player-controls__right-control-group`);
    if (!controls) return;
    button.className = "hdx-translate-button";
    // Twitch has no shared class for its icon buttons, so match their size here.
    Object.assign(button.style, {
      width: "30px", height: "30px", padding: "0", border: "0", background: "transparent", cursor: "pointer",
    });
    controls.prepend(button);
  }

  setMode("off");
  mount();
  const observer = new MutationObserver(mount);
  observer.observe(doc, { childList: true, subtree: true });
  return {
    setMode,
    dispose() {
      observer.disconnect();
      button.remove();
    },
  };
}
