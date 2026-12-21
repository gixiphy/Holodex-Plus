/** Watch YouTube's caption segment text without touching YouTube internals. */

export function observeCaptionText(
  player: HTMLElement,
  onChange: (text: string) => void,
): () => void {
  let last = "";
  let timer: ReturnType<typeof setTimeout> | null = null;
  let deadline = 0;

  const read = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    let text = "";
    player.querySelectorAll(".ytp-caption-segment").forEach((node) => {
      text += (node.textContent ?? "") + " ";
    });
    text = text.replace(/\s+/g, " ").trim();
    if (text === last) return;
    last = text;
    onChange(text);
  };

  read();

  const schedule = () => {
    // Unrelated player updates must not postpone a caption for more than 300 ms.
    const now = Date.now();
    if (!timer) deadline = now + 300;
    else if (now >= deadline) return;
    else clearTimeout(timer);
    timer = setTimeout(read, Math.min(120, deadline - now));
  };

  const observer = new MutationObserver(schedule);
  observer.observe(player, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  // Captions can be repainted without a mutation we observe; a slow poll is cheap.
  const interval = setInterval(read, 1000);

  return () => {
    observer.disconnect();
    clearInterval(interval);
    if (timer) clearTimeout(timer);
  };
}
