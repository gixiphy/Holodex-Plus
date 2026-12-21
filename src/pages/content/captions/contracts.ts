/** Isolated-content-script ↔ page bridge for bilingual captions. */

export const CAPTION_CHANNEL = "hdx-bilingual-caption";
export const CAPTION_VERSION = 1;

export type CaptionMessage = {
  channel: string;
  version: number;
  type: "caption" | "translation";
  text: string;
  id: number;
  sourceLanguage?: string;
  progress?: number;
  activate?: boolean;
  error?: string;
};

export function parseCaptionMessage(data: unknown): CaptionMessage | null {
  if (!data || typeof data !== "object") return null;
  const msg = data as Partial<CaptionMessage>;
  if (msg.channel !== CAPTION_CHANNEL) return null;
  if (msg.version !== CAPTION_VERSION) return null;
  if (msg.type !== "caption" && msg.type !== "translation") return null;
  if (typeof msg.text !== "string" || typeof msg.id !== "number") return null;
  if (msg.sourceLanguage !== undefined &&
      (typeof msg.sourceLanguage !== "string" || !/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(msg.sourceLanguage))) return null;
  if (msg.progress !== undefined &&
      (typeof msg.progress !== "number" || !Number.isInteger(msg.progress) || msg.progress < 0 || msg.progress > 100)) return null;
  if (msg.activate !== undefined && typeof msg.activate !== "boolean") return null;
  if (msg.error !== undefined && typeof msg.error !== "string") return null;
  return msg as CaptionMessage;
}

const ALLOWED_ORIGINS = new Set([
  "https://www.youtube.com",
  "https://youtube.com",
  "https://player.twitch.tv",
  "https://www.holodex.net",
  "https://holodex.net",
  "http://localhost:8080",
]);

export function isCaptionOrigin(origin: string): boolean {
  return ALLOWED_ORIGINS.has(origin);
}
