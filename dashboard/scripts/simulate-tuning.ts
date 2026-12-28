// Compares tuning strategies on simulated shakers. Run: bun scripts/simulate-tuning.ts
//
// Each simulated shaker is a random servo and pendulum model. The first table
// keeps only shakers that reproduce the five ratios in assets/Calibration View.png
// to within 0.08. The second table keeps every shaker and starts with one setting.
import {
  AMPLITUDES, FREQUENCIES, recommend, type Observation, type Setting,
} from "../server/optimizer";

const SCREENSHOT = [
  { amplitude: 10, frequency: 8, ratio: 0.48 },
  { amplitude: 90, frequency: 5.5, ratio: 0.5 },
  { amplitude: 90, frequency: 4, ratio: 0.53 },
  { amplitude: 12, frequency: 5.5, ratio: 0.26 },
  { amplitude: 90, frequency: 2, ratio: 0.64 },
];
const SHAKERS = Number(process.argv[2] ?? 200);
const MAX_AMPLITUDE = 60;
const TRIAL_SECONDS = 60;
const CHECKPOINTS = [0, 2, 4, 6, 8, 10, 12];

let seed = 1;
function random(): number {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const between = (lo: number, hi: number) => lo + random() * (hi - lo);
const gaussian = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());

type Shaker = (s: Setting) => number;

function randomShaker(): Shaker {
  const slew = between(250, 600);
  const power = between(0.3, 2.5);
  const threshold = Math.log(between(5, 40)) + power * Math.log(between(3, 7));
  const width = between(0.1, 0.8);
  const top = between(0.5, 1);
  const rolloff = between(4, 20);
  const sharpness = between(1, 12);
  const sweetSpot = between(0, 0.6);
  const sweetAmplitude = Math.log(between(7, 60));
  const sweetFrequency = between(2, 8);
  return ({ amplitude, frequency }) => {
    const reached = Math.min(amplitude, slew / (4 * frequency));
    const drive = Math.log(reached) + power * Math.log(frequency);
    const distance = ((Math.log(amplitude) - sweetAmplitude) / 0.7) ** 2 + ((frequency - sweetFrequency) / 2) ** 2;
    const base = top / (1 + Math.exp((threshold - drive) / width)) / (1 + (frequency / rolloff) ** sharpness);
    return base * (1 - sweetSpot + sweetSpot * Math.exp(-distance));
  };
}

function plausibleShaker(): Shaker {
  for (;;) {
    const shaker = randomShaker();
    if (SCREENSHOT.every((s) => Math.abs(shaker(s) - s.ratio) < 0.08)) return shaker;
  }
}

function measure(shaker: Shaker, s: Setting, seconds: number): Observation {
  const oscillations = Math.round(s.frequency * seconds);
  const p = Math.min(Math.max(shaker(s) + 0.03 * gaussian(), 0.01), 0.99);
  let steps = 0;
  for (let i = 0; i < oscillations; i++) if (random() < p) steps++;
  return { ...s, oscillations, steps };
}

const grid = AMPLITUDES.filter((a) => a <= MAX_AMPLITUDE)
  .flatMap((amplitude) => FREQUENCIES.map((frequency) => ({ amplitude, frequency })));
const limits = { maxAmplitude: MAX_AMPLITUDE, unstable: [] };

type Strategy = (seen: Observation[], start: Setting) => Setting | null;

const rate = (o: Observation) => (o.frequency * o.steps) / o.oscillations;
const top = (seen: Observation[]) => seen.reduce((a, b) => (rate(b) > rate(a) ? b : a));
const measured = (seen: Observation[], s: Setting) =>
  seen.some((o) => o.amplitude === s.amplitude && o.frequency === s.frequency);

function neighbours(s: Setting): Setting[] {
  const a = AMPLITUDES.indexOf(s.amplitude);
  return [[0, 1], [1, 0], [0, -1], [-1, 0]].map(([da, df]) => ({
    amplitude: AMPLITUDES[a + da], frequency: s.frequency + df,
  })).filter((n) => n.amplitude <= MAX_AMPLITUDE && n.frequency >= 2 && n.frequency <= 8);
}

const strategies: Record<string, Strategy> = {
  "smart tuning": (seen, start) => {
    const { next, worthwhile } = recommend(seen, start, limits);
    return worthwhile ? next : null;
  },
  "hill climb": (seen, start) =>
    seen.length === 0 ? start : neighbours(top(seen)).find((n) => !measured(seen, n)) ?? null,
  "random grid": (seen, start) =>
    seen.length === 0 ? start : grid[Math.floor(random() * grid.length)],
};

const quantile = (xs: number[], q: number) => [...xs].sort((a, b) => a - b)[Math.floor(q * (xs.length - 1))];
const percent = (x: number) => `${Math.round(100 * x)}%`.padStart(5);

for (const history of [true, false]) {
  console.log(`\n${history ? "Starting from the five screenshot settings" : "Starting from one setting (15 deg, 7 Hz)"}, ${TRIAL_SECONDS} s trials`);
  console.log("share of the best possible steps/min: median (worst tenth), by number of trials");
  console.log("strategy".padEnd(14), CHECKPOINTS.map((c) => String(c).padStart(13)).join(""), "  trials used");
  for (const [name, strategy] of Object.entries(strategies)) {
    const scores: number[][] = CHECKPOINTS.map(() => []);
    const used: number[] = [];
    seed = 42;
    for (let i = 0; i < SHAKERS; i++) {
      const shaker = history ? plausibleShaker() : randomShaker();
      const value = (s: Setting) => s.frequency * shaker(s);
      const optimum = Math.max(...grid.map(value));
      const seen: Observation[] = history
        ? SCREENSHOT.map((s) => measure(shaker, s, 180)) : [measure(shaker, { amplitude: 15, frequency: 7 }, TRIAL_SECONDS)];
      let stopped = false;
      let trials = 0;
      for (let t = 0; t <= 12; t++) {
        const pick = name === "smart tuning" ? recommend(seen, seen[0], limits).best! : top(seen);
        const at = CHECKPOINTS.indexOf(t);
        if (at >= 0) scores[at].push(value(pick) / optimum);
        const next = stopped || t === 12 ? null : strategy(seen, seen[0]);
        if (next) { seen.push(measure(shaker, next, TRIAL_SECONDS)); trials++; } else stopped = true;
      }
      used.push(trials);
    }
    console.log(name.padEnd(14), scores.map((s) => `${percent(quantile(s, 0.5))} (${percent(quantile(s, 0.1)).trim()})`.padStart(13)).join(""), "  ", quantile(used, 0.5), `(p90 ${quantile(used, 0.9)})`);
  }
}
