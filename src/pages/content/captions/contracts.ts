/** Isolated-content-script ↔ page bridge for bilingual captions. */

export const CAPTION_CHANNEL = "hdx-bilingual-caption";
export const CAPTION_VERSION = 1;

export type CaptionMessage = {
  channel: string;
  version: number;
  type: "caption" | "translation";
  text: string;
  id: number;
};

export function parseCaptionMessage(data: unknown): CaptionMessage | null {
  if (!data || typeof data !== "object") return null;
  const msg = data as Partial<CaptionMessage>;
  if (msg.channel !== CAPTION_CHANNEL) return null;
  if (msg.version !== CAPTION_VERSION) return null;
  if (msg.type !== "caption" && msg.type !== "translation") return null;
  if (typeof msg.text !== "string" || typeof msg.id !== "number") return null;
  return msg as CaptionMessage;
}

const ALLOWED_ORIGINS = new Set([
  "https://www.youtube.com",
  "https://youtube.com",
  "https://www.holodex.net",
  "https://holodex.net",
  "http://localhost:8080",
]);

export function isCaptionOrigin(origin: string): boolean {
  return ALLOWED_ORIGINS.has(origin);
}
