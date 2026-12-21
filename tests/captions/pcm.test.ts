import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";

function createProcessor() {
  const postMessage = vi.fn((samples: Int16Array) => sent.push(Array.from(samples)));
  const sent: number[][] = [];
  let Processor!: new () => { process(inputs: Float32Array[][]): boolean };
  new Function("AudioWorkletProcessor", "registerProcessor", readFileSync("public/live-caption-pcm.js", "utf8"))(
    class { port = { postMessage }; },
    (_name: string, value: typeof Processor) => { Processor = value; },
  );
  return { processor: new Processor(), sent };
}

it("sends silence while the paused player has no audio channels", () => {
  const { processor, sent } = createProcessor();
  for (let i = 0; i < 8; i++) expect(processor.process([[]])).toBe(true);
  expect(sent).toEqual([Array(1024).fill(0)]);
});

it("clamps and chunks audio, continuing with silence in the same chunk", () => {
  const { processor, sent } = createProcessor();
  for (const value of [0.5, -0.5, 2, -2]) processor.process([[new Float32Array(128).fill(value)]]);
  for (let i = 0; i < 4; i++) processor.process([[]]);
  expect(sent).toEqual([[16384, -16384, 32767, -32768, 0, 0, 0, 0].flatMap((value) => Array(128).fill(value))]);
});
