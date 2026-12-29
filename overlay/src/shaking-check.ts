// Tells whether the microphone hears the shaker.
//
// Loudness alone can't tell, because music or talking is loud too. But the shaker rattles in
// the rhythm of its known frequency, so look for that rhythm in the loudness.

export const LEVELS_PER_S = 100;

const SHORTEST_WINDOW = 4 * LEVELS_PER_S;
/** Slow shaking needs a longer window to show a rhythm. */
const PERIODS_IN_WINDOW = 6;
const CHECK_EVERY = LEVELS_PER_S;
/** The rattling needs a moment to become steady, and statuses can arrive late. */
const SETTLING = LEVELS_PER_S / 2;
const MOST_PERIODS_COMPARED = 8;
/** The servo's real frequency can be slightly off. */
const TOLERANCE = 0.06;
const TOLERANCE_STEPS = 6;

/**
 * Felix's recordings with the shaker score 0.44 to 0.65, and one without it at most 0.07. With
 * added noise, battles start to go unheard at about 0.3.
 */
const HEARD_SCORE = 0.3;
/** One poor window can be a cough or the start of a rest. */
const MISSES_NEEDED = 2;

export interface ShakingCheck {
  /** Null until there was enough shaking to tell. */
  readonly heard: boolean | null;
  /** Feed consecutive loudness levels in dB. The frequency is null while the shaker does not shake. */
  push(levels: Float32Array, frequency: number | null): void;
}

export function createShakingCheck(): ShakingCheck {
  let heard: boolean | null = null;
  let misses = 0;
  let recent: number[] = [];
  let settling = SETTLING;
  let sinceCheck = 0;
  let lastFrequency: number | null = null;

  return {
    get heard() {
      return heard;
    },
    push(levels, frequency) {
      if (frequency !== lastFrequency) {
        lastFrequency = frequency;
        recent = [];
        settling = SETTLING;
        sinceCheck = 0;
      }
      if (frequency === null) return;
      const window = Math.max(SHORTEST_WINDOW, Math.ceil((PERIODS_IN_WINDOW * LEVELS_PER_S) / frequency));

      for (const level of levels) {
        if (settling > 0) {
          settling--;
          continue;
        }
        recent.push(level);
        if (recent.length > window) recent.shift();
        sinceCheck++;
        if (recent.length < window || sinceCheck < CHECK_EVERY) continue;

        sinceCheck = 0;
        misses = rhythmScore(recent, frequency) >= HEARD_SCORE ? 0 : misses + 1;
        if (misses === 0) heard = true;
        else if (misses >= MISSES_NEEDED) heard = false;
      }
    },
  };
}

/** How well the levels repeat with the given frequency, from about 0 to 1. */
export function rhythmScore(levels: ArrayLike<number>, frequency: number): number {
  const waves = withoutSlowChanges(levels, Math.round(LEVELS_PER_S / frequency));
  const energy = correlation(waves, 0);
  if (energy < 1e-6) return 0;

  // The last periods overlap too little to compare.
  const periods = Math.min(MOST_PERIODS_COMPARED, Math.floor((waves.length * frequency) / LEVELS_PER_S) - 1);
  let best = 0;
  for (let step = -TOLERANCE_STEPS; step <= TOLERANCE_STEPS; step++) {
    const period = LEVELS_PER_S / (frequency * (1 + (TOLERANCE * step) / TOLERANCE_STEPS));
    let sum = 0;
    for (let k = 1; k <= periods; k++) {
      const lag = Math.floor(k * period);
      const part = k * period - lag;
      sum += (1 - part) * correlation(waves, lag) + part * correlation(waves, lag + 1);
    }
    best = Math.max(best, sum / periods / energy);
  }
  return best;
}

function withoutSlowChanges(levels: ArrayLike<number>, period: number): Float32Array {
  const waves = new Float32Array(levels.length - period);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += levels[i]!;
  for (let i = 0; i < waves.length; i++) {
    sum += levels[i + period]! - levels[i]!;
    waves[i] = levels[i + (period >> 1)]! - sum / period;
  }
  return waves;
}

function correlation(waves: Float32Array, lag: number): number {
  const length = waves.length - lag;
  if (length <= 0) return 0;
  let sum = 0;
  for (let i = 0; i < length; i++) sum += waves[i]! * waves[i + lag]!;
  return sum / length;
}

export interface LevelMeter {
  /** Feed consecutive samples. Returns the next batch of levels when it is full. */
  push(samples: Float32Array): Float32Array | null;
}

/** Measures loudness for the check above, mostly of the rattle's high pitches. */
export function createLevelMeter(sampleRate: number, batchSize = LEVELS_PER_S / 2): LevelMeter {
  const samplesPerLevel = Math.round(sampleRate / LEVELS_PER_S);
  let batch = new Float32Array(batchSize);
  let filled = 0;
  let power = 0;
  let counted = 0;
  let previous = 0;

  return {
    push(samples) {
      let full: Float32Array | null = null;
      for (const sample of samples) {
        power += (sample - previous) ** 2;
        previous = sample;
        if (++counted < samplesPerLevel) continue;
        batch[filled++] = 10 * Math.log10(power / counted + 1e-12);
        power = counted = 0;
        if (filled < batchSize) continue;
        full = batch;
        batch = new Float32Array(batchSize);
        filled = 0;
      }
      return full;
    },
  };
}
