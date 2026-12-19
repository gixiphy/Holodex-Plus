/** A single overlay showing the original caption plus its translation. */

export interface CaptionOverlay {
  update(original: string, translated: string | null): void;
  setNote(note: string | null): void;
  onEnable(handler: () => void): void;
  dispose(): void;
}

const ID = "hdx-bilingual-caption";

export function createCaptionOverlay(doc: Document, showEnable: boolean): CaptionOverlay {
  let root = doc.getElementById(ID) as HTMLElement | null;
  if (!root) {
    root = doc.createElement("div");
    root.id = ID;
    root.style.cssText = [
      "position:fixed",
      "left:50%",
      "bottom:80px",
      "transform:translateX(-50%)",
      "max-width:80vw",
      "min-width:240px",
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
      '<div data-role="original" style="white-space:pre-wrap"></div>' +
      '<div data-role="translated" style="margin-top:4px;color:#8be9fd;white-space:pre-wrap"></div>' +
      '<div data-role="note" style="margin-top:4px;font-size:12px;color:#ffb86c"></div>' +
      (showEnable
        ? '<button data-role="enable" type="button" style="margin-top:8px;font-size:12px">啟用翻譯</button>'
        : "");
    (doc.body ?? doc.documentElement).appendChild(root);
  }

  const original = root.querySelector<HTMLElement>('[data-role="original"]');
  const translated = root.querySelector<HTMLElement>('[data-role="translated"]');
  const note = root.querySelector<HTMLElement>('[data-role="note"]');
  const enable = root.querySelector<HTMLButtonElement>('[data-role="enable"]');

  return {
    update(text, replacement) {
      if (!root) return;
      root.style.display = text ? "block" : "none";
      if (original) original.textContent = text;
      if (translated) {
        translated.textContent = replacement ?? "";
        translated.style.display = replacement ? "block" : "none";
      }
    },
    setNote(value) {
      if (note) {
        note.textContent = value ?? "";
        note.style.display = value ? "block" : "none";
      }
    },
    onEnable(handler) {
      enable?.addEventListener("click", handler);
    },
    dispose() {
      root?.remove();
      root = null;
    },
  };
}
