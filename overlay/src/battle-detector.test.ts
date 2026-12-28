import { expect, test } from "bun:test";
import { createBattleDetector } from "./battle-detector";

const RATE = 48_000;
const MELODY_HZ = [1191.6, 1560.4, 1771.2, 2340.6, 1260.3, 2849.4, 1872.5, 2520.6];
const BEAT_S = 0.2186;

function shaking(seconds: number): Float32Array {
  let seed = 1;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  return Float32Array.from({ length: seconds * RATE }, (_, i) => {
    const knock = Math.exp(-(((i / RATE) * 14) % 1) * 12);
    return (random() - 0.5) * (0.004 + 0.02 * knock);
  });
}

function addBeep(audio: Float32Array, hz: number, from: number, seconds = 0.05, volume = 0.0004) {
  const start = Math.round(from * RATE);
  for (let overtone = hz; overtone < 15_000; overtone += hz) {
    for (let i = 0; i < seconds * RATE; i++) {
      audio[start + i]! += volume * Math.sin((2 * Math.PI * overtone * i) / RATE);
    }
  }
}

function addMelody(audio: Float32Array, notes: number[], from: number, beat = BEAT_S, volume?: number) {
  notes.forEach((hz, i) => addBeep(audio, hz, from + i * beat, 0.05, volume));
}

function hear(audio: Float32Array): number[] {
  const detector = createBattleDetector(RATE);
  const heardAt: number[] = [];
  for (let i = 0; i < audio.length; i += 128) {
    if (detector.push(audio.subarray(i, i + 128)) !== null) heardAt.push(i / RATE);
  }
  return heardAt;
}

test("hears the melody once, by the time it ends", () => {
  const audio = shaking(12);
  addMelody(audio, MELODY_HZ, 6);
  const heardAt = hear(audio);
  expect(heardAt).toHaveLength(1);
  expect(heardAt[0]).toBeWithin(6, 6 + MELODY_HZ.length * BEAT_S + 0.2);
});

test("stays quiet when there is only shaking", () => {
  expect(hear(shaking(12))).toEqual([]);
});

test("ignores the same notes played backwards", () => {
  const audio = shaking(12);
  addMelody(audio, MELODY_HZ.toReversed(), 6, BEAT_S, 0.0012);
  expect(hear(audio)).toEqual([]);
});

test("ignores the same notes at half the speed, however loud", () => {
  const audio = shaking(12);
  addMelody(audio, MELODY_HZ, 6, BEAT_S * 2, 0.004);
  expect(hear(audio)).toEqual([]);
});

test("ignores a beeping alarm and a steady whine, however loud", () => {
  const audio = shaking(14);
  addMelody(audio, Array(16).fill(2048), 5, BEAT_S, 0.004);
  addBeep(audio, 1560, 9, 4, 0.004);
  expect(hear(audio)).toEqual([]);
});
