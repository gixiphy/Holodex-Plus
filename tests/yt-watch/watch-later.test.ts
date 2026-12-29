// @vitest-environment-options { "url": "https://www.youtube.com/shorts/AAAAAAAAAAA" }
import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const sendMessage = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../../src/pages/content/captions", () => ({ startBilingualCaptions: vi.fn() }));
vi.mock("webextension-polyfill", () => {
  const store = { get: async () => ({}), set: async () => {} };
  const api = { runtime: { sendMessage, getURL: (path: string) => path }, storage: { local: store, sync: store } };
  return { ...api, default: api };
});
vi.mock("@utils", async (original) => ({
  ...(await original<typeof import("@utils")>()),
  Options: { get: async () => true },
}));

const A = "AAAAAAAAAAA";
const B = "BBBBBBBBBBB";
const ORIGIN = "https://www.youtube.com";
const VERSION = "2.20261201.00.00";
const NOW = 1800000000;

const ytButton = (name: string) =>
  `<button-view-model><label><button aria-label="${name}"><div><svg></svg></div></button><div><span>${name}</span></div></label></button-view-model>`;
const bar = `<reel-action-bar-view-model>${ytButton("Comments")}${ytButton("Share")}</reel-action-bar-view-model>`;
const reel = (active: boolean) =>
  `<ytd-reel-video-renderer${active ? " is-active" : ""}><div id="actions">${bar}</div></ytd-reel-video-renderer>`;

const reply = (status = "STATUS_SUCCEEDED", http = 200) =>
  new Response(JSON.stringify({ status }), { status: http });

let fetchMock: ReturnType<typeof vi.fn<(url: string, init: RequestInit) => Promise<Response>>>;
const listeners: [string, EventListenerOrEventListenerObject][] = [];

const main = () => document.querySelector("main")!;
const tick = () => vi.advanceTimersByTimeAsync(500);
const setConfig = (extra: Record<string, unknown> = {}) => {
  document.head.innerHTML = "";
  const script = document.createElement("script");
  script.type = "text/plain"; // jsdom would otherwise run it
  script.textContent = `ytcfg.set(${JSON.stringify({ INNERTUBE_CONTEXT_CLIENT_VERSION: VERSION, LOGGED_IN: true, ...extra })});`;
  document.head.append(script);
};
const clearCookies = () => {
  for (const name of ["SAPISID", "__Secure-3PAPISID"]) {
    document.cookie = `${name}=; path=/; secure; max-age=0`;
  }
};
const navigate = (pageType: string, url: string) => {
  history.pushState({}, "", url);
  document.dispatchEvent(new CustomEvent("yt-navigate-finish", { detail: { pageType, response: { url } } }));
};
const open = async (html = bar) => {
  main().innerHTML = html;
  navigate("shorts", `/shorts/${A}`);
  await tick();
};
const host = (scope: ParentNode = document) => scope.querySelector<HTMLElement>("#holodex-watch-later")!;
const button = (scope?: ParentNode) => host(scope).querySelector("button")!;
const press = async (scope?: ParentNode) => {
  button(scope).click();
  await tick();
};
const expectShown = (text: string, pressed: boolean, scope?: ParentNode) => {
  expect(host(scope).textContent).toBe(text);
  expect(button(scope).getAttribute("aria-pressed")).toBe(String(pressed));
};
const request = (index = -1) => {
  const [url, init] = fetchMock.mock.calls.at(index)!;
  return { url, init, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) };
};
const add = (id: string) => [{ action: "ACTION_ADD_VIDEO", addedVideoId: id }];
const remove = (id: string) => [{ action: "ACTION_REMOVE_VIDEO_BY_VIDEO_ID", removedVideoId: id }];
const auth = (cookie: string) => {
  return `SAPISIDHASH ${NOW}_${createHash("sha1").update(`${NOW} ${cookie} ${ORIGIN}`).digest("hex")}`;
};

beforeEach(async () => {
  vi.resetModules();
  sendMessage.mockClear();
  const listen = document.addEventListener.bind(document);
  vi.spyOn(document, "addEventListener").mockImplementation((type, listener, options) => {
    listeners.push([type, listener]);
    listen(type, listener, options);
  });
  for (const method of ["log", "debug"] as const) vi.spyOn(console, method).mockImplementation(() => {});
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
    { width: 48, height: 400, top: 100, bottom: 500, left: 500, right: 548, x: 500, y: 100 } as DOMRect,
  );
  // WebCrypto resolves on real I/O; hash in-process so fake timers stay deterministic.
  vi.spyOn(crypto.subtle, "digest").mockImplementation(async (_algorithm, data) =>
    Uint8Array.from(createHash("sha1").update(data as Uint8Array).digest()).buffer);
  fetchMock = vi.fn(async () => reply());
  vi.stubGlobal("fetch", fetchMock);

  history.replaceState({}, "", `/shorts/${A}`);
  setConfig();
  document.cookie = "SAPISID=fake/cookie; path=/";
  document.body.innerHTML = "<ytd-app><yt-tooltip><div></div></yt-tooltip><main></main></ytd-app>";
  await import("../../src/pages/content/yt-watch/contentScript");
  await vi.waitFor(() => expect(listeners.some(([type]) => type === "yt-navigate-finish")).toBe(true));
  vi.useFakeTimers({ now: NOW * 1000 });
});

afterEach(async () => {
  navigate("browse", "/");
  await vi.runOnlyPendingTimersAsync();
  vi.useRealTimers();
  for (const [type, listener] of listeners.splice(0)) document.removeEventListener(type, listener);
  vi.unstubAllGlobals();
  clearCookies();
});

it("T1 saves the current Short to Watch later", async () => {
  await open();
  expectShown("稍後觀看", false);
  await press();
  const { url, init, headers, body } = request();
  expect(new URL(url, ORIGIN).href).toBe(`${ORIGIN}/youtubei/v1/browse/edit_playlist`);
  expect(init.method).toBe("POST");
  expect(body.playlistId).toBe("WL");
  expect(body.actions).toEqual(add(A));
  expect(body.context.client).toEqual({ clientName: "WEB", clientVersion: VERSION });
  expect(headers).toMatchObject({
    Authorization: auth("fake/cookie"),
    "X-Goog-AuthUser": "0",
    "X-Origin": ORIGIN,
    "X-Youtube-Client-Name": "1",
    "X-Youtube-Client-Version": VERSION,
  });
  expect(headers).not.toHaveProperty("X-Goog-PageId");
  expectShown("已存入", true);
});

it("T1 falls back to the __Secure-3PAPISID cookie", async () => {
  clearCookies();
  document.cookie = "__Secure-3PAPISID=other; path=/; secure";
  await open();
  await press();
  expect(request().headers.Authorization).toBe(auth("other"));
});

it("T2 removes the Short on the second press", async () => {
  await open();
  await press();
  await press();
  expect(request().body.actions).toEqual(remove(A));
  expectShown("稍後觀看", false);
});

it.each([
  ["no cookie", () => clearCookies()],
  ["LOGGED_IN false", () => setConfig({ LOGGED_IN: false })],
  ["no client version", () => setConfig({ INNERTUBE_CONTEXT_CLIENT_VERSION: undefined })],
])("T3 fails without a request when signed out: %s", async (_name, signOut) => {
  signOut();
  await open();
  await press();
  expect(fetchMock).not.toHaveBeenCalled();
  expectShown("失敗", false);
  expect(button().getAttribute("aria-label")).toContain("登入 YouTube");
});

it.each([
  ["HTTP 401", async () => reply("STATUS_SUCCEEDED", 401)],
  ["failed status", async () => reply("STATUS_FAILED")],
  ["network error", async () => { throw new TypeError("offline"); }],
])("T4 shows failure on %s and retries the save", async (_name, failure) => {
  fetchMock.mockImplementationOnce(failure);
  await open();
  await press();
  expectShown("失敗", false);
  await press();
  expect(request().body.actions).toEqual(add(A));
  expectShown("已存入", true);
});

it("T4 gives up after 15 seconds", async () => {
  fetchMock.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
    init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  }));
  await open();
  await press();
  expectShown("處理中", false);
  await vi.advanceTimersByTimeAsync(15000);
  expectShown("失敗", false);
});

it("T5 keeps the saved state when removal fails and retries removal", async () => {
  await open();
  await press();
  fetchMock.mockImplementationOnce(async () => reply("STATUS_FAILED"));
  await press();
  expectShown("失敗", true);
  await press();
  expect(request().body.actions).toEqual(remove(A));
  expectShown("稍後觀看", false);
});

const activate = (index: number) => {
  const reels = [...document.querySelectorAll("ytd-reel-video-renderer")];
  reels.forEach((node, i) => node.toggleAttribute("is-active", i === index));
  return reels[index];
};

it("T6 follows the next Short and remembers the previous one", async () => {
  await open(reel(true) + reel(false));
  await press(activate(0));
  navigate("shorts", `/shorts/${B}`);
  const second = activate(1);
  await tick();
  expectShown("稍後觀看", false, second);
  await press(second);
  expect(request().body.actions).toEqual(add(B));
  await press(second);
  expect(request().body.actions).toEqual(remove(B));
  navigate("shorts", `/shorts/${A}`);
  const first = activate(0);
  await tick();
  expectShown("已存入", true, first);
});

it("T7 records a late result only for the Short that was pressed", async () => {
  let finish!: (response: Response) => void;
  fetchMock.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await open();
  await press();
  expectShown("處理中", false);
  navigate("shorts", `/shorts/${B}`);
  await tick();
  expectShown("稍後觀看", false);
  finish(reply());
  await tick();
  expectShown("稍後觀看", false);
  navigate("shorts", `/shorts/${A}`);
  await tick();
  expectShown("已存入", true);
});

it("T8 updates a reused bar without duplicating buttons", async () => {
  await open();
  await press();
  history.pushState({}, "", `/shorts/${B}`);
  window.dispatchEvent(new Event("scroll"));
  await tick();
  expect(document.querySelectorAll("#holodex-watch-later")).toHaveLength(1);
  expectShown("稍後觀看", false);
  await press();
  expect(request().body.actions).toEqual(add(B));

  document.querySelector("#holodex-button")!.remove();
  await tick();
  expect(document.querySelectorAll("#holodex-watch-later")).toHaveLength(1);
  expectShown("已存入", true);
});

it("T8 only repaints when pressed before the bar caught up with a different state", async () => {
  await open();
  await press();
  history.pushState({}, "", `/shorts/${B}`);
  await press();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expectShown("稍後觀看", false);
  await press();
  expect(request().body.actions).toEqual(add(B));
});

it("T8 acts on the current Short at once when the shown state already matches", async () => {
  await open();
  history.pushState({}, "", `/shorts/${B}`);
  await press();
  expect(request().body.actions).toEqual(add(B));
});

it("fails when the URL has no Shorts id", async () => {
  await open();
  history.pushState({}, "", "/shorts/");
  await press();
  expect(fetchMock).not.toHaveBeenCalled();
  expectShown("失敗", false);
});

it("T9 sends one request for repeated presses and for the label", async () => {
  await open();
  button().click();
  button().click();
  await tick();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expectShown("已存入", true);
  host().querySelector<HTMLElement>("button + div")!.click();
  await tick();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expectShown("稍後觀看", false);
});

it.each([["string", "2"], ["number", 2]])("T10 uses the %s session index and brand account", async (_name, index) => {
  setConfig({ SESSION_INDEX: index, DELEGATED_SESSION_ID: "1234567890" });
  await open();
  await press();
  expect(request().headers).toMatchObject({ "X-Goog-AuthUser": "2", "X-Goog-PageId": "1234567890" });
});

it("T11 keeps the Holodex button first and unchanged", async () => {
  await open();
  const holodex = document.querySelector("reel-action-bar-view-model")!.firstElementChild as HTMLElement;
  expect(holodex.id).toBe("holodex-button");
  expect(holodex.nextElementSibling).toBe(host());
  expect(holodex.textContent!.trim()).toBe("Holodex");
  await press();
  expect(sendMessage).not.toHaveBeenCalled();
  holodex.click();
  expect(sendMessage).toHaveBeenCalledExactlyOnceWith({ pageUrl: `${ORIGIN}/shorts/${A}`, greeting: "ytButton_Click" });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("T11 adds no Watch later button on Watch pages", async () => {
  main().innerHTML = `<div id="actions"><div id="top-level-buttons-computed"><yt-button-view-model>${ytButton("Share")}</yt-button-view-model></div></div>`;
  navigate("watch", `/watch?v=${A}`);
  await tick();
  expect(document.querySelector("#holodex-button")).not.toBeNull();
  expect(host()).toBeNull();
});

it("T12 leaves the DOM alone while idle", async () => {
  await open();
  await press();
  const records: MutationRecord[] = [];
  const observer = new MutationObserver((batch) => records.push(...batch));
  observer.observe(main(), { childList: true, subtree: true, attributes: true, characterData: true });
  window.dispatchEvent(new Event("scroll"));
  await tick();
  expect([...records, ...observer.takeRecords()]).toHaveLength(0);
  observer.disconnect();
});
