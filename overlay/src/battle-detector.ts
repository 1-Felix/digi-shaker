// Finds the D3's battle melody in microphone audio while the shaker rattles.
//
// The melody is eight short beeps. The D3 makes each one by dividing its 32,768 Hz clock,
// so the pitches are exact, and the buzzer adds strong overtones up to 14 kHz and beyond.
// The shaking spreads over all pitches instead. So: flatten the spectrum against what the
// shaking usually sounds like, measure how far each note's overtones stick out and then
// vanish again, and add that up along the melody's rhythm.

const CLOCK_HZ = 32_768;
const MELODY_HZ = [27.5, 21, 18.5, 14, 26, 11.5, 17.5, 13].map((divider) => CLOCK_HZ / divider);
const BEEP_S = 0.05;
const BEAT_S = 0.2186;

const FFT_SIZE = 2048;
const HOP = 256;
// Below this the servo hums, above it microphones pick up little.
const LOWEST_HZ = 1700;
const HIGHEST_HZ = 14_500;

const BEAT_SLACK_FRAMES = 2;
// How long after a beep its pitch must be gone again. The gap to the next beep is far longer.
const GONE_AFTER_S = 0.075;
const BACKGROUND_DB_PER_S = 9;
const NEIGHBOR_BINS = 15;
const NEIGHBOR_STEP = 3;
// Keeps one loud overtone from passing for a whole note.
const OVERTONE_CEILING_DB = 12;

// Leaving out the best notes means a loud tune that shares a few of them can't pass.
const NOTES_NEEDED = 6;

/** Average dB by which the melody's overtones stick out. Shaking alone stays around 2. */
export const BATTLE_SCORE = 2.5;
const COOLDOWN_S = 5;
const WARM_UP_S = 3;

export interface BattleDetector {
  /** Feed consecutive samples. Returns the score when a battle melody was just heard. */
  push(samples: Float32Array): number | null;
  /** How much the last two seconds resemble the melody. */
  readonly score: number;
}

export function createBattleDetector(sampleRate: number): BattleDetector {
  const binHz = sampleRate / FFT_SIZE;
  const highestHz = Math.min(HIGHEST_HZ, sampleRate / 2 - 500);
  const first = Math.floor(LOWEST_HZ / binHz) - 1;
  const bins = Math.ceil(highestHz / binHz) + 1 - first + 1;
  const framesPerS = sampleRate / HOP;
  const beepFrames = Math.round(BEEP_S * framesPerS);
  const goneFrames = Math.round(GONE_AFTER_S * framesPerS);
  const backgroundStep = BACKGROUND_DB_PER_S / framesPerS;

  const overtones = MELODY_HZ.map((hz) => {
    const at: number[] = [];
    for (let overtone = hz; overtone <= highestHz; overtone += hz) {
      if (overtone >= LOWEST_HZ) at.push(Math.round(overtone / binHz) - first);
    }
    return at;
  });

  const watched = [...new Set(overtones.flat().flatMap((i) => [i - 1, i, i + 1]))];

  const powerSpectrum = createPowerSpectrum(FFT_SIZE);
  const input = new Float32Array(FFT_SIZE);
  let filled = 0;

  const background = new Float32Array(bins);
  const excess = new Float32Array(bins);
  const neighbors = new Float32Array((2 * NEIGHBOR_BINS) / NEIGHBOR_STEP + 1);
  const recent = Array.from({ length: beepFrames }, () => new Float32Array(bins));
  const sums = new Float32Array(bins);
  const averages = Array.from({ length: 2 * goneFrames + 1 }, () => new Float32Array(bins));

  const lastNote = MELODY_HZ.length - 1;
  const history = Math.ceil(lastNote * BEAT_S * framesPerS) + 2 * BEAT_SLACK_FRAMES + 1;
  const notes = MELODY_HZ.map(() => new Float32Array(history));
  const melody = new Float32Array(MELODY_HZ.length);
  let frame = 0;
  let score = 0;
  let quietUntil = WARM_UP_S * framesPerS;

  function analyze(): number | null {
    const power = powerSpectrum(input);
    for (let i = 0; i < bins; i++) {
      const level = 10 * Math.log10(power[first + i]! + 1e-12);
      if (frame === 0) background[i] = level;
      excess[i] = level - background[i]!;
      background[i]! += Math.sign(excess[i]!) * backgroundStep;
    }

    const oldest = recent[frame % beepFrames]!;
    const after = averages[frame % averages.length]!;
    const during = averages[(frame + goneFrames + 1) % averages.length]!;
    const before = averages[(frame + 1) % averages.length]!;
    for (const i of watched) {
      for (let k = 0; k < neighbors.length; k++) {
        const j = i - NEIGHBOR_BINS + k * NEIGHBOR_STEP;
        neighbors[k] = excess[Math.max(0, Math.min(bins - 1, j))]!;
      }
      const narrow = excess[i]! - neighbors.sort()[neighbors.length >> 1]!;
      sums[i]! += narrow - oldest[i]!;
      oldest[i] = narrow;
      after[i] = sums[i]! / beepFrames;
    }
    const cameAndWent = (i: number) => during[i]! - Math.max(before[i]!, after[i]!, 0);

    notes.forEach((note, n) => {
      let sum = 0;
      for (const i of overtones[n]!) {
        const peak = Math.max(cameAndWent(i - 1), cameAndWent(i), cameAndWent(i + 1));
        sum += Math.max(0, Math.min(peak, OVERTONE_CEILING_DB));
      }
      note[frame % history] = sum / overtones[n]!.length;
    });
    frame++;

    notes.forEach((note, n) => {
      const at = frame - 1 - BEAT_SLACK_FRAMES - Math.round((lastNote - n) * BEAT_S * framesPerS);
      let loudest = 0;
      for (let f = at - BEAT_SLACK_FRAMES; f <= at + BEAT_SLACK_FRAMES; f++) {
        if (f >= 0) loudest = Math.max(loudest, note[f % history]!);
      }
      melody[n] = loudest;
    });
    melody.sort();
    score = 0;
    for (let n = 0; n < NOTES_NEEDED; n++) score += melody[n]! / NOTES_NEEDED;

    if (frame < quietUntil || score < BATTLE_SCORE) return null;
    quietUntil = frame + COOLDOWN_S * framesPerS;
    return score;
  }

  return {
    push(samples) {
      let heard: number | null = null;
      for (let taken = 0; taken < samples.length; ) {
        const part = samples.subarray(taken, taken + FFT_SIZE - filled);
        input.set(part, filled);
        filled += part.length;
        taken += part.length;
        if (filled < FFT_SIZE) break;
        heard = analyze() ?? heard;
        input.copyWithin(0, HOP);
        filled = FFT_SIZE - HOP;
      }
      return heard;
    },
    get score() {
      return score;
    },
  };
}

function createPowerSpectrum(size: number): (samples: Float32Array) => Float32Array {
  const re = new Float32Array(size);
  const im = new Float32Array(size);
  const power = new Float32Array(size / 2 + 1);
  const cos = Float32Array.from({ length: size / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / size));
  const sin = Float32Array.from({ length: size / 2 }, (_, i) => Math.sin((2 * Math.PI * i) / size));
  const hann = Float32Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
  const bits = Math.log2(size);
  const reversed = Uint16Array.from({ length: size }, (_, i) => {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    return r;
  });

  return (samples) => {
    for (let i = 0; i < size; i++) re[reversed[i]!] = samples[i]! * hann[i]!;
    im.fill(0);
    for (let half = 1; half < size; half *= 2) {
      const stride = size / (2 * half);
      for (let start = 0; start < size; start += 2 * half) {
        for (let k = 0; k < half; k++) {
          const a = start + k;
          const b = a + half;
          const c = cos[k * stride]!;
          const s = sin[k * stride]!;
          const x = re[b]! * c + im[b]! * s;
          const y = im[b]! * c - re[b]! * s;
          re[b] = re[a]! - x;
          im[b] = im[a]! - y;
          re[a]! += x;
          im[a]! += y;
        }
      }
    }
    for (let i = 0; i < power.length; i++) power[i] = re[i]! ** 2 + im[i]! ** 2;
    return power;
  };
}
