import { afterEach, expect, it, vi } from "vitest";
import { observeCaptionText } from "../../src/pages/content/captions/observer";

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

it("reads captions within 300 ms while other player elements keep changing", async () => {
  vi.useFakeTimers();
  document.body.innerHTML = '<div><span class="ytp-caption-segment"></span><time></time></div>';
  const player = document.querySelector("div")!;
  const caption = player.querySelector("span")!;
  const clock = player.querySelector("time")!;
  const onChange = vi.fn();
  const stop = observeCaptionText(player, onChange);
  let ticks = 0;
  const noise = setInterval(() => { clock.textContent = String(ticks++); }, 50);

  caption.textContent = "一";
  await vi.advanceTimersByTimeAsync(300);
  expect(onChange).toHaveBeenLastCalledWith("一");
  caption.textContent = "二";
  await vi.advanceTimersByTimeAsync(300);
  expect(onChange).toHaveBeenLastCalledWith("二");

  caption.textContent = "三";
  await vi.advanceTimersByTimeAsync(0);
  stop();
  await vi.advanceTimersByTimeAsync(2000);
  expect(onChange).toHaveBeenCalledTimes(2);
  clearInterval(noise);
});

it("still waits for a quiet 120 ms before reading", async () => {
  vi.useFakeTimers();
  document.body.innerHTML = '<div><span class="ytp-caption-segment"></span></div>';
  const player = document.querySelector("div")!;
  const onChange = vi.fn();
  const stop = observeCaptionText(player, onChange);
  player.querySelector("span")!.textContent = "一";
  await vi.advanceTimersByTimeAsync(119);
  expect(onChange).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(onChange).toHaveBeenCalledWith("一");
  stop();
});
