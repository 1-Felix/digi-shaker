import { describe, expect, test } from "bun:test";
import { recommend, type Observation, type Setting } from "./optimizer";

const limits = { maxAmplitude: 60, unstable: [] as Setting[] };
const current = { amplitude: 10, frequency: 6 };

function observed(amplitude: number, frequency: number, ratio: number): Observation {
  const oscillations = frequency * 60;
  return { amplitude, frequency, oscillations, steps: Math.round(oscillations * ratio) };
}

/** Registers best at 20 degrees, and less the faster it shakes. */
const shaker = (s: Setting) => {
  const sizePenalty = 0.3 * Math.log2(s.amplitude / 20) ** 2;
  return Math.max(0.9 - sizePenalty - 0.05 * s.frequency, 0.02);
};

/** Runs trials until the optimizer calls no further one worthwhile. */
function tune(ratio: (s: Setting) => number, tuneLimits = limits) {
  const observations: Observation[] = [];
  const proposals: Setting[] = [];
  for (;;) {
    const { best, next, worthwhile } = recommend(observations, current, tuneLimits);
    if (!next || !worthwhile) return { best, proposals, observations };
    if (proposals.length === 20) throw new Error("tuning did not stop");
    proposals.push(next);
    observations.push(observed(next.amplitude, next.frequency, ratio(next)));
  }
}

describe("recommend", () => {
  test("proposes the current setting when nothing has been measured", () => {
    const { best, next } = recommend([], current, limits);
    expect(best).toBeNull();
    expect(next).toMatchObject(current);
  });

  test("starts from stored calibrations", () => {
    const { best, next } = recommend(
      [observed(10, 8, 0.48), observed(12, 5.5, 0.26)], current, limits,
    );
    expect(best).toMatchObject({ amplitude: 10, frequency: 8 });
    expect(next).not.toMatchObject(current);
  });

  test("keeps every step close to a measured setting and inside the limits", () => {
    const { proposals } = tune(() => 1, { maxAmplitude: 25, unstable: [] });

    expect(proposals.length).toBeGreaterThan(2);
    for (const [i, p] of proposals.entries()) {
      if (i === 0) continue;
      const closeToMeasured = proposals.slice(0, i).some((m) =>
        Math.abs(p.frequency - m.frequency) <= 1 &&
        p.amplitude <= m.amplitude * 1.5 && p.amplitude >= m.amplitude / 1.5);
      expect(closeToMeasured).toBe(true);
      expect(p.frequency).toBeLessThanOrEqual(8);
      expect(p.amplitude).toBeLessThanOrEqual(25);
    }
  });

  test("never returns a setting as violent as an unstable one", () => {
    const unstable = [{ amplitude: 15, frequency: 6.5 }];
    const tooViolent = (s: Setting) => s.amplitude >= 15 && s.frequency >= 6.5;

    expect(tune(() => 1).proposals.some(tooViolent)).toBe(true);

    const { best, proposals } = tune(() => 1, { maxAmplitude: 60, unstable });
    expect(proposals.some(tooViolent)).toBe(false);
    expect(best && tooViolent(best)).toBe(false);

    const measuredBefore = recommend(
      [observed(20, 8, 0.9), observed(10, 6, 0.3)], current, { maxAmplitude: 60, unstable },
    );
    expect(measuredBefore.best).toMatchObject({ amplitude: 10, frequency: 6 });
  });

  test("proposes nothing when the only known setting is unstable", () => {
    const unstable = [current];
    expect(recommend([], current, { maxAmplitude: 60, unstable }))
      .toEqual({ best: null, next: null, worthwhile: false });
  });

  test("prefers the gentler of two settings that register about the same", () => {
    const tie = [observed(40, 8, 0.56), observed(15, 8, 0.55)];
    expect(recommend(tie, current, limits).best).toMatchObject({ amplitude: 15, frequency: 8 });

    const clearWin = [observed(40, 8, 0.75), observed(15, 8, 0.45)];
    expect(recommend(clearWin, current, limits).best).toMatchObject({ amplitude: 40, frequency: 8 });
  });

  test("proposes a trial when the only measurement is gentler than any setting it can try", () => {
    const { next } = recommend([observed(3, 0.5, 0.2)], current, limits);
    expect(next).not.toBeNull();
    expect(next!.amplitude).toBeLessThanOrEqual(7);
    expect(next!.frequency).toBeLessThanOrEqual(3);
  });

  test("stops by itself close to the best setting", () => {
    const { best, proposals } = tune(shaker);
    const rate = (s: Setting) => 60 * s.frequency * shaker(s);

    expect(proposals.length).toBeLessThanOrEqual(12);
    // The best setting of this shaker is 20 degrees at 8 Hz, 240 steps/min
    expect(rate(best!)).toBeGreaterThan(0.95 * 240);
  });

  test("still proposes a setting inside the limits after it has stopped", () => {
    const unstable = [{ amplitude: 30, frequency: 7 }];
    const { observations } = tune(shaker, { maxAmplitude: 25, unstable });
    for (let i = 0; i < 10; i++) {
      const { next } = recommend(observations, current, { maxAmplitude: 25, unstable });
      expect(next!.amplitude).toBeLessThanOrEqual(25);
      expect(observations.some((o) =>
        Math.abs(o.frequency - next!.frequency) <= 1 && next!.amplitude <= o.amplitude * 1.5)).toBe(true);
      observations.push(observed(next!.amplitude, next!.frequency, shaker(next!)));
    }
  });
});
