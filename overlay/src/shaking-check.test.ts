import { describe, expect, test } from "bun:test";
import { createLevelMeter, createShakingCheck, rhythmScore, type ShakingCheck } from "./shaking-check";

const RATE = 48_000;
const FREQUENCY = 7;

/** Noise whose loudness, from 0 to 1, follows the given function of time. */
function noise(seconds: number, loudness: (t: number) => number): Float32Array {
  let seed = 1;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  return Float32Array.from({ length: seconds * RATE }, (_, i) => (random() - 0.5) * loudness(i / RATE));
}

const knocks = (perSecond: number) => (t: number) => 0.001 + 0.02 * Math.exp(-((t * perSecond) % 1) * 5);
const shaking = (seconds: number, frequency = FREQUENCY) => noise(seconds, knocks(2 * frequency));

function listen(check: ShakingCheck, audio: Float32Array, frequency: number | null = FREQUENCY) {
  const meter = createLevelMeter(RATE);
  for (let i = 0; i < audio.length; i += 128) {
    const levels = meter.push(audio.subarray(i, i + 128));
    if (levels) check.push(levels, frequency);
  }
  return check.heard;
}

describe("shaking check", () => {
  test("hears the shaker within 5 seconds", () => {
    const check = createShakingCheck();
    expect(listen(check, shaking(4))).toBeNull();
    expect(listen(check, shaking(1))).toBe(true);
  });

  test("hears it across the frequencies the dashboard offers", () => {
    for (const frequency of [0.5, 1, 2, 3.5, 5, 8]) {
      expect(listen(createShakingCheck(), shaking(13, frequency), frequency)).toBe(true);
    }
  });

  test("hears it when the servo runs 4 % slower than set", () => {
    expect(listen(createShakingCheck(), shaking(7, FREQUENCY * 0.96))).toBe(true);
  });

  test("does not hear it in silence, a steady noise, or another rhythm", () => {
    const muted = new Float32Array(7 * RATE);
    const fan = noise(7, () => 0.05);
    const music = noise(7, knocks(2.2));
    const talking = noise(7, (t) => 0.001 + 0.05 * Math.max(0, Math.sin(2 * Math.PI * 4.1 * t) + Math.sin(2 * Math.PI * 2.7 * t)));
    for (const audio of [muted, fan, music, talking]) expect(listen(createShakingCheck(), audio)).toBe(false);
  });

  test("keeps its verdict during a rest", () => {
    const check = createShakingCheck();
    listen(check, shaking(6));
    expect(listen(check, noise(10, () => 0.001), null)).toBe(true);
    expect(listen(check, shaking(3))).toBe(true);
  });

  test("notices when the microphone goes silent, and when it is back", () => {
    const check = createShakingCheck();
    listen(check, shaking(6));
    expect(listen(check, new Float32Array(6 * RATE))).toBe(false);
    expect(listen(check, shaking(6))).toBe(true);
  });

  test("scores the rhythm of the wrong frequency low", () => {
    const levels = Array.from({ length: 400 }, (_, i) => 10 * Math.sin((2 * Math.PI * FREQUENCY * i) / 100));
    expect(rhythmScore(levels, FREQUENCY)).toBeGreaterThan(0.9);
    expect(rhythmScore(levels, 5)).toBeLessThan(0.2);
  });
});
