import { describe, expect, it } from "vitest";
import {
  CAPTION_CHANNEL,
  CAPTION_VERSION,
  isCaptionOrigin,
  parseCaptionMessage,
} from "../../src/pages/content/captions/contracts";
import { BuiltInTranslator } from "../../src/pages/content/captions/translator";

const own = { channel: CAPTION_CHANNEL, version: CAPTION_VERSION, id: 7 };

describe("caption bridge", () => {
  it("accepts only well-formed messages from this extension", () => {
    expect(parseCaptionMessage({ ...own, type: "caption", text: "original" })).toMatchObject({
      text: "original",
    });
    expect(parseCaptionMessage({ ...own, type: "translation", text: "譯文" })).toMatchObject({
      text: "譯文",
    });
    expect(parseCaptionMessage({ ...own, type: "caption", text: 1 })).toBeNull();
    expect(parseCaptionMessage({ ...own, type: "ping", text: "x" })).toBeNull();
    expect(parseCaptionMessage({ ...own, channel: "other", type: "caption", text: "x" })).toBeNull();
    expect(parseCaptionMessage({ ...own, version: 99, type: "caption", text: "x" })).toBeNull();
  });

  it("only trusts YouTube and Holodex origins", () => {
    expect(isCaptionOrigin("https://www.youtube.com")).toBe(true);
    expect(isCaptionOrigin("https://holodex.net")).toBe(true);
    expect(isCaptionOrigin("https://evil.example")).toBe(false);
  });
});

describe("BuiltInTranslator", () => {
  it("reports unavailable instead of throwing when the API is absent", async () => {
    await expect(new BuiltInTranslator("en", "zh-Hant").availability()).resolves.toBe(
      "unavailable",
    );
  });
});
