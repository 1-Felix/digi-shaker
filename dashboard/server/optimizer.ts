// Picks the next shake settings to try. The shaker cannot sense the Digivice's
// pedometer, so the only evidence is the step counts the user reads off it.
//
// A Gaussian process models the ratio of registered steps to oscillations over
// (amplitude, frequency). The objective is frequency x ratio: real steps per
// second of shaking. Rest time scales every setting equally, so it is left out.

export interface Setting {
  amplitude: number;
  frequency: number;
}

export interface Observation extends Setting {
  oscillations: number;
  steps: number;
}

export interface Estimate extends Setting {
  /** Real steps per minute of shaking. */
  stepsPerMin: number;
  /** One standard deviation of stepsPerMin. */
  uncertainty: number;
}

export interface Recommendation {
  /** Gentlest of the measured settings that tie for the highest rate, or null before the first measurement. */
  best: Estimate | null;
  /** Most promising setting to measure, or null when the limits allow none. */
  next: Estimate | null;
  /** Whether `next` is expected to gain enough to be worth a trial. */
  worthwhile: boolean;
}

export const AMPLITUDES = [5, 7, 10, 12, 15, 20, 25, 30, 40, 50, 60, 75, 90];
export const FREQUENCIES = Array.from({ length: 13 }, (_, i) => 2 + i * 0.5);

const PRIOR_RATIO = 0.5;
const RATIO_SD = 0.2;
/** Prior rise in ratio when the amplitude doubles: a bigger swing registers more. */
const RATIO_PER_DOUBLING = 0.08;
const LOG_AMPLITUDE_SCALE = 0.7;
const FREQUENCY_SCALE = 3;
/** Run-to-run spread beyond counting noise. */
const RUN_SD = 0.03;
/** A trial moves at most this far from a setting that has already run. */
const MAX_FREQUENCY_STEP = 1;
const MAX_AMPLITUDE_FACTOR = 1.5;
/** A smaller relative gain is worth neither another trial nor a more violent setting. */
const MIN_GAIN = 0.03;

/** Proportional to the peak speed that the servo is asked for. */
const violence = (s: Setting) => s.amplitude * s.frequency;

function kernel(a: Setting, b: Setting): number {
  const da = Math.log(a.amplitude / b.amplitude) / LOG_AMPLITUDE_SCALE;
  const df = (a.frequency - b.frequency) / FREQUENCY_SCALE;
  const d = Math.sqrt(5 * (da * da + df * df));
  return RATIO_SD ** 2 * (1 + d + (d * d) / 3) * Math.exp(-d);
}

function cholesky(m: number[][]): number[][] {
  const l = m.map((row) => row.map(() => 0));
  for (let i = 0; i < m.length; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = m[i][j];
      for (let k = 0; k < j; k++) sum -= l[i][k] * l[j][k];
      l[i][j] = i === j ? Math.sqrt(sum) : sum / l[j][j];
    }
  }
  return l;
}

function solveLower(l: number[][], b: number[]): number[] {
  const x: number[] = [];
  for (let i = 0; i < b.length; i++) {
    let sum = b[i];
    for (let k = 0; k < i; k++) sum -= l[i][k] * x[k];
    x.push(sum / l[i][i]);
  }
  return x;
}

function fit(observations: Observation[]): (s: Setting) => Estimate {
  const trend = (s: Setting) => RATIO_PER_DOUBLING * Math.log2(s.amplitude / 20);
  const ratios = observations.map((o) => o.steps / o.oscillations - trend(o));
  const mean = (PRIOR_RATIO + ratios.reduce((a, b) => a + b, 0)) / (ratios.length + 1);
  const l = cholesky(observations.map((a, i) => observations.map((b, j) => {
    const noise = i === j ? 0.25 / a.oscillations + RUN_SD ** 2 : 0;
    return kernel(a, b) + noise;
  })));
  const residual = solveLower(l, ratios.map((r) => r - mean));

  return (s) => {
    const v = solveLower(l, observations.map((o) => kernel(s, o)));
    const ratio = mean + trend(s) + v.reduce((sum, x, i) => sum + x * residual[i], 0);
    const variance = RATIO_SD ** 2 - v.reduce((sum, x) => sum + x * x, 0);
    return {
      amplitude: s.amplitude,
      frequency: s.frequency,
      stepsPerMin: 60 * s.frequency * Math.min(Math.max(ratio, 0), 1),
      uncertainty: 60 * s.frequency * Math.sqrt(Math.max(variance, 0)),
    };
  };
}

function normalCdf(z: number): number {
  // Abramowitz and Stegun 26.2.17, absolute error below 7.5e-8
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const tail = Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI) *
    t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? 1 - tail : tail;
}

function expectedGain(candidate: Estimate, incumbent: number): number {
  const { stepsPerMin, uncertainty } = candidate;
  if (uncertainty < 1e-9) return Math.max(stepsPerMin - incumbent, 0);
  const z = (stepsPerMin - incumbent) / uncertainty;
  const density = Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI);
  return (stepsPerMin - incumbent) * normalCdf(z) + uncertainty * density;
}

/** What the observations say about one setting, or null when there are none. */
export function estimate(observations: Observation[], setting: Setting): Estimate | null {
  return observations.length === 0 ? null : fit(observations)(setting);
}

export interface Limits {
  /** Largest amplitude that stays inside the servo's 0-180 degree range. */
  maxAmplitude: number;
  /** Settings that reset the ESP32. Anything at least as violent is skipped. */
  unstable: Setting[];
}

export function recommend(
  observations: Observation[],
  current: Setting,
  limits: Limits,
): Recommendation {
  const allowed = (s: Setting) =>
    !limits.unstable.some((u) => s.amplitude >= u.amplitude && s.frequency >= u.frequency);

  if (observations.length === 0) {
    const next = allowed(current) ? fit([])(current) : null;
    return { best: null, next, worthwhile: next !== null };
  }

  const predict = fit(observations);
  const measured = observations.filter(allowed).map(predict);
  const incumbent = Math.max(0, ...measured.map((e) => e.stepsPerMin));
  const best = measured
    .filter((e) => e.stepsPerMin >= (1 - MIN_GAIN) * incumbent)
    .reduce<Estimate | null>((a, b) => (a && violence(a) <= violence(b) ? a : b), null);

  // A measurement gentler than the grid counts as the grid's gentlest setting,
  // because otherwise nothing would be within reach of it
  const nearMeasured = (s: Setting) => observations.some((o) =>
    Math.abs(s.frequency - Math.max(o.frequency, FREQUENCIES[0])) <= MAX_FREQUENCY_STEP &&
    Math.abs(Math.log(s.amplitude / Math.max(o.amplitude, AMPLITUDES[0]))) <= Math.log(MAX_AMPLITUDE_FACTOR) + 1e-9);

  let next: Estimate | null = null;
  let bestGain = -Infinity;
  for (const amplitude of AMPLITUDES) {
    if (amplitude > limits.maxAmplitude) continue;
    for (const frequency of FREQUENCIES) {
      const s = { amplitude, frequency };
      if (!allowed(s) || !nearMeasured(s)) continue;
      const candidate = predict(s);
      const gain = expectedGain(candidate, incumbent);
      if (gain > bestGain) [next, bestGain] = [candidate, gain];
    }
  }
  return { best, next, worthwhile: bestGain > MIN_GAIN * incumbent };
}
