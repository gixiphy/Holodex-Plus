type Translator = {
  translate(text: string, options: { signal: AbortSignal }): Promise<string>;
};
type CreateOptions = {
  sourceLanguage: string;
  targetLanguage: string;
  signal: AbortSignal;
  monitor(target: EventTarget): void;
};

type Port = {
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: { addListener(listener: (message: any) => void): void; removeListener(listener: (message: any) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
};

let port: Port | undefined;
let seq = 0;
const pending = new Map<string, { resolve(text: string): void; reject(error: Error): void }>();

function ensurePort() {
  if (port) return port;
  port = chrome.runtime.connect({ name: "local-translate" } as never) as unknown as Port;
  port.onMessage.addListener((message) => {
    const waiter = pending.get(String(message?.id ?? ""));
    if (!waiter) return;
    pending.delete(String(message.id));
    if (message.error) waiter.reject(new Error(String(message.error)));
    else waiter.resolve(String(message.text ?? ""));
  });
  port.onDisconnect.addListener(() => {
    port = undefined;
    for (const waiter of pending.values()) waiter.reject(new Error("local-failed"));
    pending.clear();
  });
  return port;
}

function targetCode(language: string) {
  if (language === "zh-Hans" || language === "zh-CN") return "zh";
  return language;
}

export function resetLocalTranslator() {
  port?.disconnect();
  port = undefined;
  pending.clear();
}

export function localTranslator(targetLanguage: string) {
  return {
    async availability() {
      return "available";
    },
    async create(options: CreateOptions): Promise<Translator> {
      const active = ensurePort();
      // Model load may outlive the 30s UI timeout. Do not cancel the backend load.
      await new Promise<void>((resolve, reject) => {
        const finish = (error?: Error) => {
          active.onMessage.removeListener(onMessage);
          if (error) reject(error);
          else resolve();
        };
        const onMessage = (message: { prepared?: boolean; error?: string }) => {
          if (message?.prepared === true) finish();
          else if (message?.prepared === false) finish(new Error(message.error || "local-unavailable"));
        };
        active.onMessage.addListener(onMessage);
        active.postMessage({ prepare: true });
        options.signal.addEventListener("abort", () => finish(new Error("timeout")), { once: true });
      });
      return {
        translate(text, { signal }) {
          const id = String(++seq);
          return new Promise<string>((resolve, reject) => {
            const cancel = () => {
              pending.delete(id);
              port?.postMessage({ cancel: id });
              reject(new Error("failed"));
            };
            if (signal.aborted) return cancel();
            signal.addEventListener("abort", cancel, { once: true });
            pending.set(id, {
              resolve: (value) => {
                signal.removeEventListener("abort", cancel);
                resolve(value);
              },
              reject: (error) => {
                signal.removeEventListener("abort", cancel);
                reject(error);
              },
            });
            ensurePort().postMessage({
              id,
              text,
              source: options.sourceLanguage,
              target: targetCode(targetLanguage),
            });
          });
        },
      };
    },
  };
}
