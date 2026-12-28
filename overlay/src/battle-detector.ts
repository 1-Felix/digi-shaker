// Finds the D3's battle melody in microphone audio while the shaker rattles.
//
// The melody is eight beeps of about 50 ms, one every 216 ms. Each beep puts its energy
// in one or two narrow bands, while the shaking spreads over all of them. So: flatten
// the spectrum against what the shaking usually sounds like, keep the strongest narrow
// band that comes and goes within a beep's length, and add up the eight moments where
// the beeps would have been, less whatever sounded halfway between them.

const FFT_SIZE = 2048;
const HOP = 256;
const LOWEST_HZ = 4000;
const HIGHEST_HZ = 14_000;

const BEEP_S = 0.048;
const BEAT_S = 0.2155;
const BEATS = 8;
const BEAT_SLACK_FRAMES = 2;
// How long after a beep its band must be quiet again. The gap to the next beep is far longer.
const GONE_AFTER_S = 0.075;

const BACKGROUND_DB_PER_S = 9;
const NEIGHBOR_BINS = 15;
const NEIGHBOR_STEP = 3;
// Shaking alone reaches about this much, so only what exceeds it counts.
const BEEP_FLOOR_DB = 8;
// Keeps a few loud beeps from passing for a whole melody.
const BEEP_CEILING_DB = 6;

export const BATTLE_SCORE = 18;
const COOLDOWN_S = 5;
const WARM_UP_S = 3;

export interface BattleDetector {
  /** Feed consecutive samples. Returns the score as soon as enough of a battle melody was heard. */
  push(samples: Float32Array): number | null;
  /** The score of the last two seconds or so, for display and tuning. */
  readonly score: number;
}

export function createBattleDetector(sampleRate: number): BattleDetector {
  const binHz = sampleRate / FFT_SIZE;
  const first = Math.ceil(LOWEST_HZ / binHz);
  const bins = Math.floor(Math.min(HIGHEST_HZ, sampleRate / 2 - 500) / binHz) - first + 1;
  const framesPerS = sampleRate / HOP;
  const beepFrames = Math.round(BEEP_S * framesPerS);
  const backgroundStep = BACKGROUND_DB_PER_S / framesPerS;

  const powerSpectrum = createPowerSpectrum(FFT_SIZE);
  const input = new Float32Array(FFT_SIZE);
  let filled = 0;

  const level = new Float32Array(bins);
  const background = new Float32Array(bins);
  const excess = new Float32Array(bins);
  const recent = Array.from({ length: beepFrames }, () => new Float32Array(bins));
  const goneFrames = Math.round(GONE_AFTER_S * framesPerS);
  const sums = new Float32Array(bins);
  const averages = Array.from({ length: 2 * goneFrames + 1 }, () => new Float32Array(bins));
  const neighbors = new Float32Array((2 * NEIGHBOR_BINS) / NEIGHBOR_STEP + 1);

  const beeps = new Float32Array(Math.ceil((BEATS + 1) * BEAT_S * framesPerS) + 2 * BEAT_SLACK_FRAMES + 1);
  let frame = 0;
  let score = 0;
  let quietUntil = WARM_UP_S * framesPerS;

  function analyze(): number | null {
    const power = powerSpectrum(input);
    for (let i = 0; i < bins; i++) level[i] = 10 * Math.log10(power[first + i]! + 1e-12);
    if (frame === 0) background.set(level);
    for (let i = 0; i < bins; i++) {
      excess[i] = level[i]! - background[i]!;
      background[i]! += Math.sign(excess[i]!) * backgroundStep;
    }

    const oldest = recent[frame % beepFrames]!;
    const after = averages[frame % averages.length]!;
    const during = averages[(frame + goneFrames + 1) % averages.length]!;
    const before = averages[(frame + 1) % averages.length]!;
    let beep = 0;
    for (let i = 0; i < bins; i++) {
      for (let k = 0; k < neighbors.length; k++) {
        const j = i - NEIGHBOR_BINS + k * NEIGHBOR_STEP;
        neighbors[k] = excess[Math.max(0, Math.min(bins - 1, j))]!;
      }
      const narrow = excess[i]! - neighbors.sort()[neighbors.length >> 1]!;
      sums[i]! += narrow - oldest[i]!;
      oldest[i] = narrow;
      after[i] = sums[i]! / beepFrames;
      beep = Math.max(beep, during[i]! - Math.max(before[i]!, after[i]!, 0));
    }
    beeps[frame % beeps.length] = Math.min(Math.max(beep - BEEP_FLOOR_DB, 0), BEEP_CEILING_DB);
    frame++;

    score = 0;
    for (let beat = 0; beat < BEATS; beat++) {
      const at = frame - 1 - BEAT_SLACK_FRAMES - Math.round(beat * BEAT_S * framesPerS);
      let loudest = 0;
      for (let f = at - BEAT_SLACK_FRAMES; f <= at + BEAT_SLACK_FRAMES; f++) {
        if (f >= 0) loudest = Math.max(loudest, beeps[f % beeps.length]!);
      }
      const between = at - Math.round((BEAT_S / 2) * framesPerS);
      score += loudest - (between >= 0 ? beeps[between % beeps.length]! : 0);
    }

    if (frame < quietUntil || score < BATTLE_SCORE) return null;
    quietUntil = frame + COOLDOWN_S * framesPerS;
    return score;
  }

  return {
    push(samples) {
      let found: number | null = null;
      for (let taken = 0; taken < samples.length; ) {
        const part = samples.subarray(taken, taken + FFT_SIZE - filled);
        input.set(part, filled);
        filled += part.length;
        taken += part.length;
        if (filled < FFT_SIZE) break;
        found = analyze() ?? found;
        input.copyWithin(0, HOP);
        filled = FFT_SIZE - HOP;
      }
      return found;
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
