/**
 * Replaceable translation seam. The built-in adapter wraps Chrome's Translator
 * API; it never downloads a model on its own — create() is only reached from a
 * user gesture (the overlay's enable button), so a `downloadable` language pair
 * stays under the user's control.
 */

export interface TranslationAdapter {
  availability(): Promise<string>;
  translate(text: string): Promise<string>;
}

export class BuiltInTranslator implements TranslationAdapter {
  private instance: { translate(input: string): Promise<string> } | null = null;

  constructor(
    private readonly sourceLanguage: string,
    private readonly targetLanguage: string,
  ) {}

  private get api(): any {
    return (globalThis as any).Translator;
  }

  async availability(): Promise<string> {
    const api = this.api;
    if (!api || typeof api.availability !== "function") return "unavailable";
    try {
      return await api.availability({
        sourceLanguage: this.sourceLanguage,
        targetLanguage: this.targetLanguage,
      });
    } catch {
      return "unavailable";
    }
  }

  async translate(text: string): Promise<string> {
    const api = this.api;
    if (!api || typeof api.create !== "function") {
      throw new Error("Translator unavailable");
    }
    const instance =
      this.instance ??
      (await api.create({
        sourceLanguage: this.sourceLanguage,
        targetLanguage: this.targetLanguage,
      }));
    this.instance = instance;
    return instance.translate(text);
  }
}
