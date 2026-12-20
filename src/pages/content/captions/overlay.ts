/** A single overlay showing the original caption plus its translation. */

export interface CaptionOverlay {
  update(original: string, translated: string | null): void;
  setNote(note: string | null, action?: { label: string; click: (event: MouseEvent) => void }): void;
  dispose(): void;
}

const ID = "hdx-bilingual-caption";

export function createCaptionOverlay(player: HTMLElement): CaptionOverlay {
  const root = player.ownerDocument.createElement("div");
  root.id = ID;
  root.style.cssText = [
    "position:absolute",
    "left:50%",
    "bottom:clamp(60px,12%,96px)",
    "width:max-content",
    "pointer-events:none",
    "transform:translateX(-50%)",
    "max-width:85%",
    "box-sizing:border-box",
    "padding:10px 16px",
    "border-radius:8px",
    "background:rgba(0,0,0,0.78)",
    "color:#fff",
    "font:16px/1.45 sans-serif",
    "text-align:center",
    "z-index:2147483647",
    "display:none",
  ].join(";");
  root.innerHTML =
    '<style>.html5-video-player:has(> #hdx-bilingual-caption [data-role="original"]:not(:empty)) .ytp-caption-window-container{opacity:0}</style>' +
    '<div data-role="original" style="white-space:pre-wrap"></div>' +
    '<div data-role="translated" style="margin-top:4px;color:#8be9fd;white-space:pre-wrap"></div>' +
    '<div data-role="note" style="margin-top:4px;font-size:12px;color:#ffb86c"></div>' +
    '<button data-role="enable" type="button" hidden style="margin-top:8px;font-size:12px;color:white;background:#333;padding:4px 8px;pointer-events:auto;cursor:pointer">下載語言包</button>';
  player.appendChild(root);

  const original = root.querySelector<HTMLElement>('[data-role="original"]');
  const translated = root.querySelector<HTMLElement>('[data-role="translated"]');
  const note = root.querySelector<HTMLElement>('[data-role="note"]');
  const enable = root.querySelector<HTMLButtonElement>('[data-role="enable"]');

  return {
    update(text, replacement) {
      root.style.display = text || note?.textContent ? "block" : "none";
      if (original) original.textContent = text;
      if (translated) {
        translated.textContent = replacement ?? "";
        translated.style.display = replacement ? "block" : "none";
      }
    },
    setNote(value, action) {
      root.style.display = value || original?.textContent ? "block" : "none";
      if (enable) {
        enable.hidden = !action;
        enable.textContent = action?.label ?? "";
        enable.onclick = action ? (event) => {
          event.stopPropagation();
          action.click(event);
        } : null;
      }
      if (note) {
        note.textContent = value ?? "";
        note.style.display = value ? "block" : "none";
      }
    },
    dispose() {
      root.remove();
    },
  };
}
