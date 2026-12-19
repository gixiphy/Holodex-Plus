import { Options } from "@utils";
import {
  CAPTION_CHANNEL,
  CAPTION_VERSION,
  isCaptionOrigin,
  parseCaptionMessage,
} from "./contracts";
import { observeCaptionText } from "./observer";
import { createCaptionOverlay } from "./overlay";
import { BuiltInTranslator, type TranslationAdapter } from "./translator";

/**
 * Top-level pages translate locally; YouTube embeds have no Translator
 * permission, so they forward caption text to the top frame and render only
 * the translated text returned by it.
 */
export async function startBilingualCaptions(
  win: Window = window,
): Promise<() => void> {
  if (!(await Options.get("bilingualCaptions"))) return () => {};

  const source = (await Options.get("captionSourceLanguage")) || "en";
  const target = (await Options.get("captionTargetLanguage")) || "zh-Hant";
  const isTop = win.top === win;
  const overlay = createCaptionOverlay(win.document, isTop);
  const adapter: TranslationAdapter = new BuiltInTranslator(source, target);

  let disposed = false;
  let lastOriginal = "";
  let lastId = 0;

  const show = (original: string, translated: string | null) =>
    overlay.update(original, translated);

  const reply = (to: MessageEventSource, text: string, id: number) => {
    try {
      (to as Window).postMessage(
        { channel: CAPTION_CHANNEL, version: CAPTION_VERSION, type: "translation", text, id },
        "*",
      );
    } catch {
      /* frame went away */
    }
  };

  const translate = async (text: string, to: MessageEventSource | null, id: number) => {
    if (!text || disposed) return;
    try {
      const out = await adapter.translate(text);
      show(text, out);
      if (to) reply(to, out, id);
    } catch {
      overlay.setNote("尚無法翻譯：請按「啟用翻譯」並確認語言包已就緒");
    }
  };

  overlay.onEnable(() => {
    void translate(lastOriginal, null, lastId);
  });

  const stopObserve = observeCaptionText(win.document, (text) => {
    if (disposed) return;
    if (!text) {
      show("", null);
      return;
    }
    lastOriginal = text;
    show(text, null);
    lastId += 1;
    if (isTop) {
      void translate(text, null, lastId);
    } else {
      try {
        win.parent?.postMessage(
          { channel: CAPTION_CHANNEL, version: CAPTION_VERSION, type: "caption", text, id: lastId },
          "*",
        );
      } catch {
        /* no parent */
      }
    }
  });

  const onMessage = (event: MessageEvent) => {
    if (disposed || !isCaptionOrigin(event.origin)) return;
    const msg = parseCaptionMessage(event.data);
    if (!msg) return;
    if (isTop) {
      if (msg.type === "caption" && event.source && event.source !== win) {
        lastOriginal = msg.text;
        lastId = msg.id;
        show(msg.text, null);
        void translate(msg.text, event.source, msg.id);
      }
    } else if (msg.type === "translation" && event.source === win.parent) {
      show(lastOriginal, msg.text);
    }
  };
  win.addEventListener("message", onMessage);

  if (isTop) {
    void adapter.availability().then((state) => {
      if (!disposed) {
        overlay.setNote(state === "available" ? null : `翻譯模型：${ state }（按「啟用翻譯」）`);
      }
    });
  }

  return () => {
    disposed = true;
    stopObserve();
    win.removeEventListener("message", onMessage);
    overlay.dispose();
  };
}
