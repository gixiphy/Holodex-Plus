import { storage } from "webextension-polyfill";

// To add something to options, just add it to `schema`
const schema = {
  // key: default-value
  remoteYoutubeLikeButton: true,
  holodexButtonInYoutube: true,
  openHolodexInNewTab: true,
  twitchAudioLock: true,
  bilingualCaptions: false,
  captionSourceLanguage: "en",
  captionTargetLanguage: "zh-Hant",
  // openInHolodexContextMenu: false,
};
type Schema = typeof schema;
type Description = {
  name: string;
  description: string;
  choices?: readonly string[];
};
const descriptions: Partial<Record<keyof Schema, Description>> = {
  remoteYoutubeLikeButton: {
    name: "Like Button on Holodex",
    description: "Add a 'Like on YouTube' button to Holodex videos - clicking it will open YouTube in a new tab",
  },
  holodexButtonInYoutube: {
    name: "Holodex Button on YouTube",
    description: "Add a 'View in Holodex' button below YouTube videos for quick access to Holodex features",
  },
  openHolodexInNewTab: {
    name: "Open in New Tab",
    description: "When clicking the extension icon, open Holodex in a new tab instead of the current one",
  },
  twitchAudioLock: {
    name: "Keep selected audio in multiview",
    description:
      "Prevent players from taking over audio when Holodex Mute Others is on. Use Holodex media controls to choose audio reliably. Changes apply to open Holodex tabs.",
  },
  bilingualCaptions: {
    name: "即時雙語字幕",
    description: "在 YouTube 與 Holodex 播放頁同時顯示原文與翻譯字幕（使用瀏覽器內建翻譯）。",
  },
  captionSourceLanguage: {
    name: "字幕原文語言",
    description: "要翻譯的字幕原文語言。",
    choices: ["en", "ja", "zh-Hant"],
  },
  captionTargetLanguage: {
    name: "字幕翻譯語言",
    description: "雙語字幕顯示的翻譯目標語言。",
    choices: ["zh-Hant", "zh-Hans", "en", "ja"],
  },
  // openInHolodexContextMenu: {
  //   name: "Holodex Context Menu",
  //   description: "Add 'Open in Holodex' to the right-click menu for video links",
  // },
};

export const Options = {
  /** Get the options storage schema */
  schema(): Schema {
    return { ...schema };
  },

  /** Get an option's description */
  name<K extends keyof Schema>(key: K): string | null {
    return descriptions[key]?.name ?? null;
  },

  /** Get an option's description */
  description<K extends keyof Schema>(key: K): string | null {
    return descriptions[key]?.description ?? null;
  },

  /** Get an option */
  async get<K extends keyof Schema>(key: K): Promise<Schema[K] | null> {
    const result = await storage.local.get(key);
    return key in result ? result[key] : schema[key];
  },

  /** Set an option */
  async set<K extends keyof Schema>(key: K, value: Schema[K]): Promise<void> {
    await storage.local.set({ [key]: value });
  },

  // This probably shouldn't be used as it is, because it doesn't listen for changes
  // in *just* the options storage.
  /**
   * Listen for changes in the options storage
   */
  /* subscribe(callback: (changes: { [K in keyof Schema]?: browser.Storage.StorageChange }) => void) {
    storage.onChanged.addListener((changes, type) => {
      if (type !== "local") return;
      callback(changes);
    });
  }, */
} as const;

/** Fixed choices for select-style options; null for boolean toggles. */
export function optionChoices<K extends keyof Schema>(key: K): readonly string[] | null {
  return descriptions[key]?.choices ?? null;
}