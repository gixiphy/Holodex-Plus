/** Watch YouTube's caption segment text without touching YouTube internals. */

export function observeCaptionText(
  player: HTMLElement,
  onChange: (text: string) => void,
): () => void {
  let last = "";
  let timer: ReturnType<typeof setTimeout> | null = null;

  const read = () => {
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
    if (timer) clearTimeout(timer);
    timer = setTimeout(read, 120);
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
