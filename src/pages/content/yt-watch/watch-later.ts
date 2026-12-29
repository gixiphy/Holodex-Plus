import { sha1 } from "@utils";

const TIMEOUT_MS = 15000;

/** Text of the inline scripts where YouTube writes its `ytcfg` settings. */
function readPageConfig() {
  const scripts = [...document.querySelectorAll("script:not([src])")].map((node) => node.textContent ?? "");
  const config = scripts.filter((text) => text.includes("ytcfg"));
  return (config.length ? config : scripts).join("\n");
}

function readCookie(name: string) {
  const prefix = `${name}=`;
  return document.cookie.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(prefix))?.slice(prefix.length);
}

/** Add a video to, or remove it from, the signed-in user's Watch later playlist. */
export async function editWatchLater(videoId: string, save: boolean): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const config = readPageConfig();
    const clientVersion = config.match(/"INNERTUBE_CONTEXT_CLIENT_VERSION"\s*:\s*"([^"]+)"/)?.[1];
    const loggedOut = /"LOGGED_IN"\s*:\s*false/.test(config);
    const sessionIndex = config.match(/"SESSION_INDEX"\s*:\s*"?(\d+)/)?.[1] ?? "0";
    const pageId = config.match(/"DELEGATED_SESSION_ID"\s*:\s*"([^"]+)"/)?.[1];
    const sapisid = readCookie("SAPISID") || readCookie("__Secure-3PAPISID");
    if (loggedOut || !sapisid || !clientVersion) return false;

    const origin = location.origin;
    const time = Math.floor(Date.now() / 1000);
    const hash = await sha1(`${time} ${sapisid} ${origin}`);
    const response = await fetch("/youtubei/v1/browse/edit_playlist", {
      method: "POST",
      credentials: "include",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `SAPISIDHASH ${time}_${hash}`,
        "X-Goog-AuthUser": sessionIndex,
        ...(pageId && { "X-Goog-PageId": pageId }),
        "X-Origin": origin,
        "X-Youtube-Client-Name": "1",
        "X-Youtube-Client-Version": clientVersion,
      },
      body: JSON.stringify({
        context: { client: { clientName: "WEB", clientVersion } },
        playlistId: "WL",
        actions: [save
          ? { action: "ACTION_ADD_VIDEO", addedVideoId: videoId }
          : { action: "ACTION_REMOVE_VIDEO_BY_VIDEO_ID", removedVideoId: videoId }],
      }),
    });
    if (!response.ok) return false;
    return (await response.json())?.status === "STATUS_SUCCEEDED";
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
