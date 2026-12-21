export const TWITCH_PLAYER = ".video-player__container";

export function previewPlayButton(doc: Document) {
  return doc.querySelector<HTMLButtonElement>(
    "#player-controls .ytmCuedOverlayHost:not(.ytmCuedOverlayHidden) .ytmCuedOverlayPlayButton",
  );
}

export function installTranslationButton(doc: Document, toggle: (player: HTMLElement, trusted: boolean) => void) {
  const button = doc.createElement("button");
  button.type = "button";
  button.style.cssText = "display:inline-flex;align-items:center;justify-content:center;vertical-align:top";
  button.innerHTML = `<svg viewBox="0 0 24 24" width="23" height="23" aria-hidden="true"
    fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3 6h12M9 3v3m4 0C12 11 8 15 3 17m2-8c1 3 3 5 6 6m1 6 4.5-11L21 21m-7.5-3h6"/>
  </svg>`;
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    // The embedded player renders its toolbar outside #movie_player.
    const player = button.closest<HTMLElement>(`#movie_player, .html5-video-player, ${TWITCH_PLAYER}`)
      ?? doc.getElementById("movie_player");
    if (player) toggle(player, event.isTrusted);
  });

  function setActive(active: boolean) {
    button.title = active ? "關閉翻譯" : "開啟雙語翻譯";
    button.setAttribute("aria-label", button.title);
    button.setAttribute("aria-pressed", String(active));
    button.style.color = active ? "#8be9fd" : "#fff";
    button.style.boxShadow = active ? "inset 0 -3px #8be9fd" : "";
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

  setActive(false);
  mount();
  const observer = new MutationObserver(mount);
  observer.observe(doc, { childList: true, subtree: true });
  return {
    setActive,
    dispose() {
      observer.disconnect();
      button.remove();
    },
  };
}
