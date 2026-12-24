import { storage } from "webextension-polyfill";

// To add something to options, just add it to `schema`
const schema = {
  // key: default-value
  remoteYoutubeLikeButton: true,
  holodexButtonInYoutube: true,
  openHolodexInNewTab: true,
  twitchAudioLock: true,
  bilingualCaptions: true,
  captionTargetLanguage: "zh-Hant",
  voiceModel: "sensevoice",
  translationModel: "browser",
  speakerLabels: false,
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
    name: "顯示播放器翻譯按鈕",
    description: "在 YouTube 播放器的字幕鍵旁，以及 Twitch 播放器右下控制列顯示翻譯按鈕。每支影片預設關閉翻譯。變更後請重新整理播放頁。",
  },
  captionTargetLanguage: {
    name: "字幕翻譯語言",
    description: "自動偵測原文語言。在 Chrome 點播放器翻譯按鈕即可開始或停止，直播和沒有 CC 的影片會使用本機 LiveCaption。首次使用請先完成上方設定。",
    choices: ["zh-Hant", "zh-Hans", "en", "ja"],
  },
  voiceModel: {
    name: "本機辨識引擎",
    description: "預設使用 SenseVoice。Whisper 需先下載模型，且只在 Apple Silicon 的 Chrome 可用。變更後請重新整理播放頁。",
    choices: ["sensevoice", "whisper-small", "whisper-turbo"],
  },
  translationModel: {
    name: "翻譯模型",
    description: "預設使用瀏覽器內建翻譯。Hy-MT3 只在你明確選擇後使用，譯文留在這台機器。變更後請重新整理播放頁。",
    choices: ["browser", "hy-mt3"],
  },
  speakerLabels: {
    name: "推測說話者標籤",
    description: "同一支影片出現多位說話者時，在字幕標上推測的說話者編號。標籤是推測，不是身分確認。",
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