import { expect, test } from "bun:test";
import { createBattleDetector } from "./battle-detector";

const RATE = 48_000;
const BEEPS_HZ = [8343, 7804, 7523, 7031, 7570, 8531, 9351, 7546];
const BEAT_S = 0.2155;

function shaking(seconds: number): Float32Array {
  let seed = 1;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  return Float32Array.from({ length: seconds * RATE }, (_, i) => {
    const knock = Math.exp(-(((i / RATE) * 14) % 1) * 12);
    return (random() - 0.5) * (0.004 + 0.02 * knock);
  });
}

function addTone(audio: Float32Array, hz: number, from: number, seconds: number) {
  const start = Math.round(from * RATE);
  for (let i = 0; i < seconds * RATE; i++) audio[start + i]! += 0.0015 * Math.sin((2 * Math.PI * hz * i) / RATE);
}

function hear(audio: Float32Array): number[] {
  const detector = createBattleDetector(RATE);
  const heardAt: number[] = [];
  for (let i = 0; i < audio.length; i += 128) {
    if (detector.push(audio.subarray(i, i + 128)) !== null) heardAt.push(i / RATE);
  }
  return heardAt;
}

test("hears the melody once, while it is still playing", () => {
  const audio = shaking(12);
  BEEPS_HZ.forEach((hz, i) => addTone(audio, hz, 6 + i * BEAT_S, 0.05));
  const heardAt = hear(audio);
  expect(heardAt).toHaveLength(1);
  expect(heardAt[0]).toBeWithin(6, 8);
});

test("stays quiet when there is only shaking", () => {
  expect(hear(shaking(12))).toEqual([]);
});

test("ignores a steady whine", () => {
  const audio = shaking(12);
  addTone(audio, 7804, 5, 5);
  expect(hear(audio)).toEqual([]);
});

test("ignores beeps in another rhythm", () => {
  const audio = shaking(12);
  BEEPS_HZ.forEach((hz, i) => addTone(audio, hz, 5 + i * 0.5, 0.05));
  expect(hear(audio)).toEqual([]);
});
