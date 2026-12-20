type Translator = {
  translate(text: string): Promise<string>;
};
type LanguagePair = { sourceLanguage: string; targetLanguage: string };
type CreateOptions = LanguagePair & { signal: AbortSignal; monitor(target: EventTarget): void };

const browser = globalThis as typeof globalThis & {
  Translator?: {
    availability(options: LanguagePair): Promise<string>;
    create(options: CreateOptions): Promise<Translator>;
  };
};

function languageCode(language: string) {
  if (language === "zh-TW") return "zh-Hant";
  if (language === "zh-Hans" || language === "zh-CN") return "zh";
  return language;
}

export async function detectSource(text: string, previous: string, voice: boolean) {
  if (!/\p{L}/u.test(text)) return "";
  const { languages, isReliable } = await chrome.i18n.detectLanguage(text);
  const best = languages[0]?.language;
  if (isReliable === false) {
    if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return "ja";
    if (/\p{Script=Hangul}/u.test(text)) return "ko";
    // Short kanji-only replies like 大丈夫 are often classified as Chinese.
    if (previous === "ja" && text.length <= 10 && /\p{Script=Han}/u.test(text)) return "ja";
    if (/^[\p{Script=Latin}\p{N}\p{P}\s]+$/u.test(text)) {
      // English is the only Latin-script language in LiveCaption's SenseVoice model.
      if (voice || previous === "en") return "en";
    }
  }
  return best && best !== "und" ? languageCode(best) : "";
}

// Chrome can drop the fraction in 七点四 or read 点 as an hour in temperatures.
function normalizeMeasurements(text: string) {
  const digits = (part: string) => part.replace(/[零〇一二三四五六七八九]/g,
    (digit) => String("〇一二三四五六七八九".indexOf(digit === "零" ? "〇" : digit)));
  return text.replace(/([零〇一二三四五六七八九十百千万億兆0-9]+)点([零〇一二三四五六七八九0-9]+)/g,
    (match, whole: string, fraction: string, offset: number) => {
      const unit = text.slice(offset + match.length);
      if (!text.slice(0, offset).endsWith("マグニチュード") &&
          !/^(度|パーセント|[%％]|倍|キロ|メートル|センチ|ミリ|秒)/.test(unit)) return match;
      const number = digits(whole).replace(/^(\d?)十(\d?)$/, (_, tens, ones) => (tens || "1") + (ones || "0"));
      return /^\d+$/.test(number) ? number + "." + digits(fraction) : match;
    });
}

type PendingCaption = { sourceLanguage: string; progress(percent: number): void };

export class BuiltInTranslator {
  private readonly instances = new Map<string, Promise<Translator>>();
  private readonly waiting = new Map<Window, PendingCaption>();
  private readonly downloads = new Map<string, number>();
  private readonly stalled = new Set<string>();

  constructor(private readonly targetLanguage: string) {}

  async availability(sourceLanguage: string): Promise<string> {
    if (!browser.Translator) return "unavailable";
    try {
      return await browser.Translator.availability({
        sourceLanguage, targetLanguage: languageCode(this.targetLanguage),
      });
    } catch {
      return "unavailable";
    }
  }

  async translate(text: string, sourceLanguage: string, activate: boolean, player: Window, progress: PendingCaption["progress"]) {
    const targetLanguage = languageCode(this.targetLanguage);
    this.waiting.delete(player);
    if (!sourceLanguage || sourceLanguage === targetLanguage) return "";

    const request = { sourceLanguage, progress };
    this.waiting.set(player, request);
    let instance = this.instances.get(sourceLanguage);
    if (!instance) {
      instance = this.create({ sourceLanguage, targetLanguage }, activate);
      this.instances.set(sourceLanguage, instance);
    }
    try {
      const percent = this.downloads.get(sourceLanguage);
      if (percent !== undefined) progress(percent);
      const translator = await instance;
      // Chrome translates sequentially. Skip lines superseded during the download.
      if (this.waiting.get(player) !== request) return "";
      return await translator.translate(sourceLanguage === "ja" ? normalizeMeasurements(text) : text);
    } catch (error) {
      if (this.instances.get(sourceLanguage) === instance) this.instances.delete(sourceLanguage);
      throw error;
    } finally {
      if (this.waiting.get(player) === request) this.waiting.delete(player);
    }
  }

  private async create(pair: LanguagePair, activate: boolean) {
    const { sourceLanguage } = pair;
    const controller = new AbortController();
    const timeout = new Promise<never>((_, reject) => {
      controller.signal.onabort = () => reject(new Error("timeout"));
    });
    const expire = () => {
      this.stalled.add(sourceLanguage);
      controller.abort();
    };
    let timer = setTimeout(expire, 30000);
    const report = (percent: number) => {
      if (controller.signal.aborted || percent <= (this.downloads.get(sourceLanguage) ?? -1)) return;
      clearTimeout(timer);
      timer = setTimeout(expire, 30000);
      this.downloads.set(sourceLanguage, percent);
      for (const request of this.waiting.values()) {
        if (request.sourceLanguage === sourceLanguage) request.progress(percent);
      }
    };
    try {
      const state = await Promise.race([timeout, this.availability(sourceLanguage)]);
      if (state === "unavailable") throw new Error("unavailable");
      if (state !== "available" && !activate) {
        if (this.stalled.has(sourceLanguage)) throw new Error("timeout");
        if (state === "downloadable") throw new Error("downloadable");
      }
      this.stalled.delete(sourceLanguage);
      if (state !== "available") report(0);
      const load = () => Promise.race([timeout, browser.Translator!.create({
        ...pair,
        signal: controller.signal,
        monitor: (target) => target.addEventListener("downloadprogress", (event) => {
          if (state !== "available") report(Math.floor((event as ProgressEvent).loaded * 100));
        }),
      })]);
      try {
        return await load();
      } catch (error) {
        // Chrome can lose the translation service on the first load of an installed pack.
        if (state !== "available" || !(error instanceof DOMException) || error.name !== "NotSupportedError") throw error;
        return await load();
      }
    } catch (error) {
      if (controller.signal.aborted) throw new Error("timeout");
      if (error instanceof DOMException && error.name === "NotAllowedError") throw new Error("downloadable");
      throw error;
    } finally {
      clearTimeout(timer);
      controller.signal.onabort = null;
      this.downloads.delete(sourceLanguage);
    }
  }
}
