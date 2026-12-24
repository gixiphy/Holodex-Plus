import { entries, optionChoices, Options } from "@utils";
import "@assets/styles/tailwind.css";

// const HelpIcon = () => `
// <svg class="w-4 h-4 text-gray-400 hover:text-red-400 transition-colors" viewBox="0 0 24 24" fill="currentColor">
//   <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 17h-2v-2h2v2zm2.07-7.75l-.9.92C13.45 12.9 13 13.5 13 15h-2v-.5c0-1.1.45-2.1 1.17-2.83l1.24-1.26c.37-.36.59-.86.59-1.41 0-1.1-.9-2-2-2s-2 .9-2 2H8c0-2.21 1.79-4 4-4s4 1.79 4 4c0 .88-.36 1.68-.93 2.25z"/>
// </svg>`;

document.addEventListener("DOMContentLoaded", async () => {
  const form = document.getElementById("options") as HTMLFormElement;
  if (!form) return;

  // Add base styles to form
  form.className = "max-w-2xl mx-auto p-6 space-y-4 bg-gray-900 text-gray-100";

  // Add title
  const title = document.createElement("h1");
  title.className = "text-2xl font-bold text-pink-500 mb-6";
  title.textContent = "Holodex+ Options";

  form.prepend(title);

  const setup = document.querySelector<HTMLDetailsElement>("#livecaption")!;
  setup.open = location.hash === "#livecaption";
  if ((await chrome.runtime.getPlatformInfo()).os === "mac" && chrome.runtime.getManifest().permissions?.includes("nativeMessaging")) {
    document.getElementById("livecaption-mac")!.hidden = false;
    document.querySelector<HTMLAnchorElement>("#livecaption-download")!.href =
      chrome.runtime.getURL("install-livecaption.sh");
    document.getElementById("livecaption-command")!.textContent =
      `bash "$HOME/Downloads/install-livecaption.sh" ${chrome.runtime.id}`;
  }

  for (const [ option, defaultValue ] of entries(Options.schema())) {
    const container = document.createElement("div");
    container.className =
      "items-center justify-between p-4 rounded-lg bg-gray-800 hover:bg-gray-750 transition-colors";

    // Heading section
    const heading = document.createElement("h2");
    heading.className = "text-lg font-bold text-red-500";
    heading.textContent = Options.name(option);

    // Label section
    const labelSection = document.createElement("div");
    labelSection.className = "flex items-center space-x-2";

    const text = document.createElement("span");
    text.className = "text-gray-200";
    text.textContent = Options.description(option);

    // Add tooltip if description exists
    // const desc = Options.description(name);
    // if (desc) {
    //   const tooltip = document.createElement("div");
    //   tooltip.className = "relative group";

    //   const helpIconWrapper = document.createElement("div");
    //   helpIconWrapper.classList.add("absolute", "left-1/2", "-translate-x-1/2", "bottom-full", "mb-2");
    //   helpIconWrapper.innerHTML = HelpIcon();
    //   tooltip.appendChild(helpIconWrapper);

    //   const tooltipText = document.createElement("div");
    //   tooltipText.className =
    //     "invisible group-hover:visible absolute left-1/2 -translate-x-1/2 bottom-full mb-2 px-3 py-2 bg-gray-700 text-sm text-gray-200 rounded-lg whitespace-nowrap";
    //   tooltipText.textContent = desc;
    //   tooltip.appendChild(tooltipText);

    //   labelSection.appendChild(tooltip);
    // }

    const choices = optionChoices(option);
    labelSection.appendChild(text);

    if (choices) {
      const select = document.createElement("select");
      select.className = "bg-gray-700 text-gray-100 rounded px-2 py-1";
      const current = (await Options.get(option)) ?? defaultValue;
      for (const choice of choices) {
        const item = document.createElement("option");
        item.value = choice;
        item.textContent = choice;
        item.selected = current === choice;
        select.appendChild(item);
      }
      const labels: Record<string, string> = {
        sensevoice: "SenseVoice（預設）",
        "whisper-small": "Whisper small",
        "whisper-turbo": "Whisper large-v3-turbo",
        browser: "瀏覽器內建（預設）",
        "hy-mt3": "Hy-MT3 1.8B",
      };
      select.addEventListener("change", () => {
        void Options.set(option, select.value as never).then(() => {
          if ((option === "translationModel" && select.value === "hy-mt3")
            || (option === "voiceModel" && (select.value === "whisper-small" || select.value === "whisper-turbo"))) {
            queuePrepare(select.value);
          }
        });
      });
      for (const item of Array.from(select.options)) {
        if (labels[item.value]) item.textContent = labels[item.value];
      }
      labelSection.appendChild(select);
    } else {
      // Toggle switch
      const switchContainer = document.createElement("label");
      switchContainer.className =
        "relative inline-flex items-center cursor-pointer";

      const input = document.createElement("input");
      input.type = "checkbox";
      input.className = "sr-only peer";
      input.checked = Boolean((await Options.get(option)) ?? defaultValue);
      input.addEventListener("change", () => Options.set(option, input.checked));

      const slider = document.createElement("div");
      slider.className = `
        w-11 h-6 
        bg-gray-600 
        peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-red-800 
        rounded-full peer 
        peer-checked:after:translate-x-full 
        peer-checked:after:border-white 
        after:content-[''] 
        after:absolute 
        after:top-[2px] 
        after:left-[2px] 
        after:bg-white 
        after:border-gray-300 
        after:border 
        after:rounded-full 
        after:h-5 
        after:w-5 
        after:transition-all 
        peer-checked:bg-red-600
      `;

      switchContainer.appendChild(input);
      switchContainer.appendChild(slider);
      labelSection.appendChild(switchContainer);
    }

    container.appendChild(heading);
    container.appendChild(labelSection);

    form.appendChild(container);
  }

  const models = document.querySelector<HTMLDetailsElement>("#local-models");
  const status = document.getElementById("local-models-status");
  let modelPort: ReturnType<typeof chrome.runtime.connect> | undefined;
  let sawModels = false;
  const pendingPrepare = new Set<string>();
  const prepareTimers = new Map<string, number>();

  function rerunHint() {
    return "請重跑安裝指令，並重新整理播放頁和設定頁後再試。";
  }

  function armPrepareTimeout(id: string) {
    window.clearTimeout(prepareTimers.get(id));
    prepareTimers.set(id, window.setTimeout(() => {
      if (!status) return;
      const note = document.createElement("p");
      note.dataset.prepare = id;
      note.textContent = rerunHint();
      status.appendChild(note);
    }, 5000));
  }

  function sendPrepare(id: string) {
    if (!modelPort) {
      pendingPrepare.add(id);
      return;
    }
    modelPort.postMessage({ prepare: id });
    armPrepareTimeout(id);
  }

  function queuePrepare(id: string) {
    if (!models) return;
    pendingPrepare.add(id);
    if (!models.open) {
      models.open = true;
      models.dispatchEvent(new Event("toggle"));
      return;
    }
    if (sawModels) {
      pendingPrepare.delete(id);
      sendPrepare(id);
    }
  }

  models?.addEventListener("toggle", () => {
    if (!models.open) {
      modelPort?.disconnect();
      modelPort = undefined;
      sawModels = false;
      return;
    }
    if (!status || modelPort) return;
    status.textContent = "正在查詢本機模型…";
    try {
      modelPort = chrome.runtime.connect({ name: "local-models" } as never);
    } catch {
      status.textContent = "這個瀏覽器無法啟動本機後端。";
      return;
    }
    modelPort.onMessage.addListener((message) => {
      if (message?.event === "prepare") {
        window.clearTimeout(prepareTimers.get(message.id));
        prepareTimers.delete(message.id);
        return;
      }
      if (message?.reason) {
        status.textContent = message.reason;
        return;
      }
      if (message?.event !== "models" || !Array.isArray(message.items)) return;
      status.replaceChildren();
      if (message.whisperDevice) {
        const device = document.createElement("p");
        device.textContent = `Whisper 目前使用 ${message.whisperDevice}`;
        status.appendChild(device);
      }
      for (const item of message.items) {
        const row = document.createElement("div");
        row.className = "rounded bg-gray-900 p-3 space-y-1";
        const title = document.createElement("p");
        title.textContent = `${item.label}（${item.license}，${Math.round(item.bytes / 1e6)} MB）`;
        const downloadText = item.state === "ready" ? "已下載"
          : item.state === "downloading" ? `下載中 ${item.percent ?? 0}%`
          : item.state === "unavailable" ? `不可用：${item.reason}`
          : item.state === "failed" ? item.reason
          : `未下載，約 ${Math.round(item.bytes / 1e6)} MB`;
        const check = item.check;
        const checkFailed = check?.state === "failed";
        if (check?.state) {
          window.clearTimeout(prepareTimers.get(item.id));
          prepareTimers.delete(item.id);
        }
        const state = document.createElement("p");
        if (check?.state === "checking") state.textContent = "正在檢查系統是否允許執行…";
        else if (check?.state === "ready") state.textContent = "元件可用";
        else if (checkFailed) state.textContent = check.reason;
        else state.textContent = downloadText;
        row.append(title, state);
        if (check?.state) {
          const download = document.createElement("p");
          download.textContent = downloadText;
          row.appendChild(download);
        }
        if (!checkFailed && (item.state === "missing" || item.state === "failed" || item.state === "unavailable")) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "rounded bg-pink-600 px-3 py-1";
          button.textContent = item.state === "failed" ? "重試下載" : "下載";
          button.disabled = item.state === "unavailable";
          button.addEventListener("click", () => modelPort?.postMessage({ download: item.id }));
          row.appendChild(button);
        }
        status.appendChild(row);
      }
      if (!sawModels) {
        sawModels = true;
        const queued = [...pendingPrepare];
        pendingPrepare.clear();
        if (queued.length) {
          for (const id of queued) sendPrepare(id);
        } else {
          void Promise.all([Options.get("voiceModel"), Options.get("translationModel")]).then(([voice, translation]) => {
            if (!sawModels) return;
            if (voice === "whisper-small" || voice === "whisper-turbo") sendPrepare(voice);
            if (translation === "hy-mt3") sendPrepare("hy-mt3");
          });
        }
      }
    });
    modelPort.onDisconnect.addListener(() => {
      modelPort = undefined;
      sawModels = false;
      if (models.open && status && !status.childElementCount) status.textContent = "無法連線本機後端，請重跑安裝指令。";
    });
  });
  if (models && location.hash === "#local-models") {
    models.open = true;
    models.dispatchEvent(new Event("toggle"));
  }
});
