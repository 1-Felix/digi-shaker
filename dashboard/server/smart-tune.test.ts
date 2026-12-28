import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import type { ShakeParams } from "./db";
import type { Esp32Status } from "./esp32-client";
import type { Observation } from "./optimizer";
import { SmartTune } from "./smart-tune";

const saved: ShakeParams = { center: 60, amplitude: 10, frequency: 6, shakeDuration: 30, restDuration: 10 };
const TRIAL_SHAKES = 360;
/** The Digivice's step count before each trial. */
const DIGIVICE = 5000;
const CRASHES = ["brownout", "panic", "int_wdt", "task_wdt", "wdt"];

/** A shaker and a store that keep only what the real ones would show the user. */
function setup(config = saved) {
  const world = {
    saved: { ...config },
    calibrations: [] as Array<Observation & { center: number; seconds: number }>,
    applied: { ...config },
    moving: false,
    trialEnded: true,
    changes: 0,
  };
  const tune = new SmartTune(
    {
      beginTrial(params) { world.applied = params; world.trialEnded = false; return true; },
      endTrial() { world.applied = world.saved; world.trialEnded = true; },
      sendCommand(action) { world.moving = action === "start"; return true; },
      sendConfig(params) { world.saved = params; world.applied = params; return true; },
    },
    {
      getConfig: () => world.saved,
      getObservations: (center) => world.calibrations.filter((c) => c.center === center),
      insertCalibration(oscillations, steps, center, amplitude, frequency, seconds) {
        world.calibrations.push({ oscillations, steps, center, amplitude, frequency, seconds });
      },
    },
    () => world.changes++,
  );
  let uptimeMs = 100_000;
  function report(state: Esp32Status["state"], stepCount: number, extra: Partial<Esp32Status> = {}) {
    uptimeMs += 500;
    tune.onStatus({
      type: "status", state, stepCount, cycleCount: 0, angle: 60,
      uptimeMs, resetReason: "poweron", params: world.applied, ...extra,
    });
  }
  /** Runs a whole trial and leaves the tuner waiting for the reading. */
  function shake(startSteps = 1000) {
    tune.runTrial(DIGIVICE);
    report("idle", startSteps);
    const { expectedOscillations } = tune.view().trial!;
    report("shaking", startSteps + 4);
    report("resting", startSteps + expectedOscillations);
    return expectedOscillations;
  }
  return { world, tune, report, shake };
}

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

describe("a tuning session", () => {
  test("measures the current setting, then a new one, and applies the best", () => {
    const { world, tune, report } = setup();
    expect(tune.view()).toMatchObject({ phase: "off", current: null, best: null, trial: null });

    tune.start();
    expect(tune.view()).toMatchObject({ phase: "ready", next: { amplitude: 10, frequency: 6 } });

    tune.runTrial(DIGIVICE);
    expect(tune.view()).toMatchObject({ phase: "preparing", trial: { startSteps: null, expectedOscillations: TRIAL_SHAKES } });
    expect(world.applied).toEqual({ center: 60, amplitude: 10, frequency: 6, shakeDuration: 60, restDuration: 30 });
    expect(world.moving).toBe(false);

    report("idle", 1000);
    expect(tune.view()).toMatchObject({ phase: "shaking", trial: { startSteps: 1000, oscillations: 0 } });
    expect(world.moving).toBe(true);

    report("idle", 1000);
    report("shaking", 1003);
    jest.advanceTimersByTime(60_000);
    report("resting", 1359);
    expect(tune.view()).toMatchObject({ phase: "reading", trial: { startSteps: null, oscillations: 359 } });
    expect(world).toMatchObject({ moving: false, applied: saved, saved, calibrations: [] });

    expect(tune.submit(DIGIVICE, DIGIVICE + 108)).toBeNull();
    expect(world.calibrations).toEqual([
      { oscillations: 359, steps: 108, center: 60, amplitude: 10, frequency: 6, seconds: 59.8 },
    ]);
    const { next } = tune.view();
    expect(next).not.toMatchObject({ amplitude: 10, frequency: 6 });

    tune.runTrial(DIGIVICE);
    report("idle", 1359);
    report("shaking", 1360);
    const shakes = next!.frequency * 60;
    report("resting", 1359 + shakes);
    tune.submit(DIGIVICE, DIGIVICE + Math.round(shakes * 0.6));
    expect(world.saved).toEqual(saved);

    tune.finish();
    const tuned = { ...saved, amplitude: next!.amplitude, frequency: next!.frequency };
    expect(world).toMatchObject({ saved: tuned, applied: tuned });
    expect(tune.view()).toMatchObject({ phase: "off", previous: { amplitude: 10, frequency: 6 } });

    tune.undo();
    expect(world).toMatchObject({ saved, applied: saved });
    expect(tune.view().previous).toBeNull();
  });

  test("reports rates with rest time included", () => {
    const { tune, shake } = setup();
    tune.start();
    tune.submit(DIGIVICE, DIGIVICE + shake() / 2);

    // Half of 6 Hz is 180 steps per minute of shaking, and 30 of 40 seconds are shaking
    const { current, best } = tune.view();
    expect(current).toEqual(best);
    expect(current!.stepsPerMin).toBeCloseTo(135, 0);
  });

  test("accepts only step counts that the shakes can explain", () => {
    const { world, tune, shake } = setup();
    tune.start();
    expect(tune.submit(DIGIVICE, DIGIVICE + 10)).not.toBeNull();
    shake();

    const refused: Array<[unknown, unknown]> = [
      [DIGIVICE, DIGIVICE - 1], [DIGIVICE, DIGIVICE + TRIAL_SHAKES + 1], [DIGIVICE, DIGIVICE + 1.5],
      [DIGIVICE, NaN], [DIGIVICE, "5012"], [DIGIVICE, undefined], [NaN, DIGIVICE], [-1, 0], [undefined, 12],
    ];
    for (const [start, end] of refused) {
      expect(tune.submit(start as number, end as number)).not.toBeNull();
    }
    expect(world.calibrations).toEqual([]);
    expect(tune.view().phase).toBe("reading");
    expect(tune.submit(DIGIVICE, DIGIVICE)).toBeNull();
    expect(world.calibrations).toMatchObject([{ steps: 0 }]);
  });

  test("the best setting can be measured again, and tuning goes on after it", () => {
    const { world, tune, report } = setup();
    world.calibrations.push(
      { oscillations: 480, steps: 400, center: 60, amplitude: 22, frequency: 8, seconds: 60 },
      { oscillations: 480, steps: 200, center: 60, amplitude: 10, frequency: 8, seconds: 60 },
    );
    tune.start();
    expect(tune.view().repeat).toMatchObject({ amplitude: 22, frequency: 8 });

    expect(tune.runTrial(DIGIVICE, "repeat")).toBeNull();
    expect(world.applied).toMatchObject({ amplitude: 22, frequency: 8, shakeDuration: 60 });
    report("idle", 1000);
    report("shaking", 1004);
    report("resting", 1480);
    expect(tune.submit(DIGIVICE, DIGIVICE + 390)).toBeNull();
    expect(world.calibrations.at(-1)).toMatchObject({ amplitude: 22, frequency: 8, steps: 390 });
    expect(tune.runTrial(DIGIVICE + 390)).toBeNull();
  });

  test("a trial can still run when it is unlikely to gain anything", () => {
    const { world, tune, shake } = setup();
    tune.start();
    for (let i = 0; i < 20 && tune.view().worthwhile; i++) tune.submit(DIGIVICE, DIGIVICE + shake());
    expect(tune.view()).toMatchObject({ phase: "ready", worthwhile: false });
    const { length } = world.calibrations;
    expect(tune.submit(DIGIVICE, DIGIVICE + shake())).toBeNull();
    expect(world.calibrations).toHaveLength(length + 1);
  });

  test("the best setting is not repeated outside the servo's range or after a crash", () => {
    const { world, tune, report } = setup();
    world.calibrations.push({ oscillations: 480, steps: 400, center: 60, amplitude: 90, frequency: 8, seconds: 60 });
    tune.start();
    expect(tune.view()).toMatchObject({ best: { amplitude: 90 }, repeat: null });
    expect(tune.runTrial(DIGIVICE, "repeat")).not.toBeNull();

    world.calibrations[0].amplitude = 20;
    expect(tune.runTrial(DIGIVICE, "repeat")).toBeNull();
    report("idle", 1000);
    report("idle", 0, { uptimeMs: 900, resetReason: "brownout" });
    expect(tune.view()).toMatchObject({ phase: "ready", best: null, repeat: null });
  });

  test("a trial starts only with the Digivice's step count", () => {
    const { world, tune } = setup();
    tune.start();
    for (const count of [NaN, -1, 1.5, undefined as unknown as number]) {
      expect(tune.runTrial(count)).not.toBeNull();
    }
    expect(tune.view().phase).toBe("ready");
    expect(world.trialEnded).toBe(true);
    expect(tune.runTrial(0)).toBeNull();
    expect(tune.view()).toMatchObject({ phase: "preparing", trial: { digiviceStart: 0 } });
  });

  test("the step count before a trial can be corrected after it", () => {
    const { world, tune, shake } = setup();
    tune.start();
    shake();
    expect(tune.view().trial).toMatchObject({ digiviceStart: DIGIVICE });
    expect(tune.submit(DIGIVICE + 40, DIGIVICE + 100)).toBeNull();
    expect(world.calibrations).toMatchObject([{ steps: 60 }]);
  });

  describe("the last step count entered", () => {
    function measured() {
      const w = setup();
      w.tune.start();
      expect(w.tune.view().digiviceCount).toBeNull();
      w.shake();
      w.tune.submit(DIGIVICE, DIGIVICE + 100);
      return w;
    }

    test("is offered for the next trial", () => {
      const { tune, report } = measured();
      report("idle", 1360);
      expect(tune.view().digiviceCount).toEqual({ steps: DIGIVICE + 100, outdated: false });
    });

    const NEXT = DIGIVICE + 200;
    const moves: Record<string, [steps: number, act: (w: ReturnType<typeof setup>) => void]> = {
      "the shaker moved": [DIGIVICE + 100, (w) => w.report("shaking", 1400)],
      "a trial was stopped": [NEXT, ({ tune, report }) => {
        tune.runTrial(NEXT); report("idle", 1400); report("shaking", 1410); tune.abortTrial();
      }],
      "a trial was discarded": [DIGIVICE, (w) => { w.shake(); w.tune.discard(); }],
      "tuning ended and the shaker moved": [DIGIVICE + 100, ({ tune, report }) => {
        tune.cancel(); report("shaking", 1400); tune.start();
      }],
    };
    for (const [name, [steps, act]] of Object.entries(moves)) {
      test(`is marked as outdated after ${name}`, () => {
        const w = measured();
        const { changes } = w.world;
        act(w);
        expect(w.tune.view()).toMatchObject({ phase: "ready", digiviceCount: { steps, outdated: true } });
        expect(w.world.changes).toBeGreaterThan(changes);
      });
    }
  });

  test("keeps the swing inside the servo's range", () => {
    const { world, tune, shake } = setup({ ...saved, center: 165 });
    tune.start();
    tune.submit(DIGIVICE, DIGIVICE + shake());
    for (let i = 0; i < 10 && tune.view().next; i++) {
      expect(tune.view().next!.amplitude).toBeLessThanOrEqual(15);
      tune.submit(DIGIVICE, DIGIVICE + shake());
    }
    expect(world.calibrations.length).toBeGreaterThan(2);
  });

  test("stores the reading for the center angle of the trial", () => {
    const { world, tune, shake } = setup();
    tune.start();
    shake();
    world.saved = { ...saved, center: 80 };
    tune.submit(DIGIVICE, DIGIVICE + 100);
    expect(world.calibrations[0].center).toBe(60);
    expect(tune.view().current).toBeNull();
  });

  test("finishing without a better setting leaves nothing to undo", () => {
    const { world, tune, shake } = setup();
    tune.start();
    tune.submit(DIGIVICE, DIGIVICE + shake());
    tune.finish();
    expect(tune.view()).toMatchObject({ phase: "off", previous: null });
    expect(world.saved).toEqual(saved);
  });

  test("announces every change", () => {
    const { world, tune } = setup();
    tune.start();
    tune.runTrial(DIGIVICE);
    tune.cancel();
    expect(world.changes).toBe(3);
  });
});

describe("leaving a trial early", () => {
  type World = ReturnType<typeof setup>;
  const prepare = ({ tune }: World) => { tune.start(); tune.runTrial(DIGIVICE); };
  const command = (w: World) => { prepare(w); w.report("idle", 1000); };
  const shaking = (w: World) => { command(w); w.report("shaking", 1100); };

  const routes: Record<string, [arrange: (w: World) => void, act: (w: World) => void]> = {
    "the ESP32 never takes the trial settings": [prepare, () => jest.advanceTimersByTime(10_000)],
    "the shaker never starts": [command, (w) => { w.report("idle", 1000); jest.advanceTimersByTime(10_000); w.report("idle", 1000); }],
    "the shake is too short": [shaking, (w) => w.report("idle", 1000 + 0.94 * TRIAL_SHAKES)],
    "the shake is too long": [shaking, (w) => w.report("resting", 1000 + 1.06 * TRIAL_SHAKES)],
    "the settings change": [shaking, (w) => w.report("shaking", 1200, { params: saved })],
    "the settings change before the first shake": [command, (w) => w.report("idle", 1000, { params: saved })],
    "the ESP32 restarts": [shaking, (w) => w.report("idle", 0, { uptimeMs: 900, params: saved })],
    "the ESP32 crashes": [shaking, (w) => w.report("idle", 0, { uptimeMs: 900, resetReason: "brownout" })],
    "a command aborts it while preparing": [prepare, (w) => w.tune.abortTrial()],
    "a command aborts it while shaking": [shaking, (w) => w.tune.abortTrial()],
    "the user finds it too rough while preparing": [prepare, (w) => w.tune.tooRough()],
    "the user finds it too rough while shaking": [shaking, (w) => w.tune.tooRough()],
  };

  for (const [name, [arrange, act]] of Object.entries(routes)) {
    test(`stops the shaker and keeps the saved settings when ${name}`, () => {
      const w = setup();
      arrange(w);
      expect(w.tune.trialRunning).toBe(true);
      expect(w.world.trialEnded).toBe(false);

      act(w);

      expect(w.world).toEqual({
        saved, applied: saved, moving: false, trialEnded: true, calibrations: [],
        changes: expect.any(Number),
      });
      expect(w.tune.view()).toMatchObject({ phase: "ready", trial: null, notice: expect.any(String) });
    });
  }

  test("cancelling ends tuning", () => {
    const w = setup();
    shaking(w);
    w.tune.cancel();
    expect(w.world).toMatchObject({ saved, applied: saved, moving: false, trialEnded: true });
    expect(w.tune.view()).toMatchObject({ phase: "off", trial: null, notice: null });
  });

  test("a trial inside the 5% tolerance counts", () => {
    const w = setup();
    shaking(w);
    w.report("resting", 1000 + 0.96 * TRIAL_SHAKES);
    expect(w.tune.view().phase).toBe("reading");
  });

  test("a late response still counts, and the timers stop with it", () => {
    const w = setup();
    prepare(w);
    jest.advanceTimersByTime(9_000);
    w.report("shaking", 990, { params: saved });
    w.report("idle", 1000);
    jest.advanceTimersByTime(9_000);
    w.report("shaking", 1002);
    jest.advanceTimersByTime(60_000);
    expect(w.tune.view().phase).toBe("shaking");
  });

  test("a trial waits for the last shake to stop, even with matching settings", () => {
    const { world, tune, report } = setup({ ...saved, shakeDuration: 60, restDuration: 30 });
    tune.start();
    tune.runTrial(DIGIVICE);
    report("shaking", 990);
    expect(tune.view().phase).toBe("preparing");
    expect(world.moving).toBe(false);
    report("idle", 1000);
    expect(tune.view().trial?.startSteps).toBe(1000);
  });

  test("a new trial clears the notice", () => {
    const w = setup();
    shaking(w);
    w.tune.abortTrial();
    w.tune.runTrial(DIGIVICE);
    expect(w.tune.view().notice).toBeNull();
  });
});

describe("pausing a trial", () => {
  type World = ReturnType<typeof setup>;

  /** Pauses 120 shakes (20 seconds) into a trial at 6 Hz, by the given means. */
  function paused(pause: (w: World) => void = (w) => w.tune.pause()) {
    const w = setup();
    w.tune.start();
    w.tune.runTrial(DIGIVICE);
    w.report("idle", 1000);
    w.report("shaking", 1118);
    pause(w);
    expect(w.world.moving).toBe(false);
    expect(w.tune.view().phase).toBe("pausing");
    w.report("shaking", 1119);
    w.report("idle", 1120);
    return w;
  }

  test("measures only the rest after resuming and adds both parts", () => {
    const { world, tune, report } = paused();
    expect(tune.view()).toMatchObject({
      phase: "paused", trial: { oscillations: 120, expectedOscillations: TRIAL_SHAKES, usable: true },
    });
    expect(tune.trialRunning).toBe(true);
    expect(world).toMatchObject({ saved, calibrations: [], trialEnded: false });

    tune.resume();
    expect(world.applied).toEqual({ center: 60, amplitude: 10, frequency: 6, shakeDuration: 40, restDuration: 30 });
    report("idle", 1120);
    expect(world.moving).toBe(true);
    report("shaking", 1200);
    report("resting", 1360);
    expect(tune.view()).toMatchObject({ phase: "reading", trial: { oscillations: TRIAL_SHAKES } });
    expect(world).toMatchObject({ moving: false, applied: saved, trialEnded: true });

    expect(tune.submit(DIGIVICE, DIGIVICE + 180)).toBeNull();
    expect(world.calibrations).toMatchObject([{ oscillations: TRIAL_SHAKES, steps: 180, seconds: 60 }]);
  });

  test("survives a reset of the shaker's count, before and after it stands still", () => {
    const { tune, report } = setup();
    tune.start();
    tune.runTrial(DIGIVICE);
    report("idle", 1000);
    report("shaking", 1118);
    tune.pause();
    report("idle", 0);
    expect(tune.view().trial?.oscillations).toBe(118);

    report("idle", 0);
    tune.resume();
    report("idle", 0);
    report("shaking", 100);
    report("resting", 240);
    expect(tune.view()).toMatchObject({ phase: "reading", trial: { oscillations: 358 } });
  });

  test("can happen more than once", () => {
    const { tune, report } = paused();
    tune.resume();
    report("idle", 1120);
    report("shaking", 1180);
    tune.pause();
    report("idle", 1180);
    expect(tune.view()).toMatchObject({ phase: "paused", trial: { oscillations: 180 } });
  });

  test("leaves out the shakes since the battle began, however late the shaker stops", () => {
    const { tune, report } = setup();
    tune.start();
    tune.runTrial(DIGIVICE);
    report("idle", 1000);
    report("shaking", 1200);
    tune.battleHeard();
    tune.pause();
    report("shaking", 1225);
    report("idle", 1230);
    // The melody takes 1.75 seconds, about 11 shakes at 6 Hz
    expect(tune.view()).toMatchObject({
      phase: "paused", trial: { oscillations: 189 }, notice: expect.stringContaining("battle"),
    });
  });

  test("leaves them out too when the user was faster than the overlay", () => {
    const { tune } = paused((w) => { w.tune.pause(); w.tune.battleHeard(); });
    expect(tune.view().trial?.oscillations).toBe(107);
  });

  test("asks for the reading when the trial was almost over", () => {
    const { world, tune, report } = setup();
    tune.start();
    tune.runTrial(DIGIVICE);
    report("idle", 1000);
    report("shaking", 1340);
    tune.pause();
    report("idle", 1342);
    expect(tune.view()).toMatchObject({ phase: "reading", trial: { oscillations: 342 } });
    expect(world.trialEnded).toBe(true);
  });

  test("allows ending early only with enough shakes", () => {
    const { world, tune } = paused();
    tune.finishEarly();
    expect(tune.view().phase).toBe("reading");
    expect(world).toMatchObject({ applied: saved, trialEnded: true });
    tune.submit(DIGIVICE, DIGIVICE + 60);
    expect(world.calibrations).toMatchObject([{ oscillations: 120, steps: 60, seconds: 20 }]);

    const short = setup();
    short.tune.start();
    short.tune.runTrial(DIGIVICE);
    short.report("idle", 1000);
    short.report("shaking", 1050);
    short.tune.pause();
    short.report("idle", 1050);
    short.tune.finishEarly();
    expect(short.tune.view()).toMatchObject({ phase: "paused", trial: { usable: false } });
  });

  test("keeps the first part when the shaker does not start again", () => {
    const { world, tune, report } = paused();
    tune.resume();
    jest.advanceTimersByTime(10_000);
    expect(tune.view()).toMatchObject({ phase: "paused", trial: { oscillations: 120 }, notice: expect.any(String) });
    tune.resume();
    tune.pause();
    expect(tune.view()).toMatchObject({ phase: "paused", trial: { oscillations: 120 }, notice: null });
    tune.resume();
    report("idle", 1120);
    expect(world.moving).toBe(true);
  });

  test("before the first shake drops the trial", () => {
    const { world, tune } = setup();
    tune.start();
    tune.runTrial(DIGIVICE);
    tune.pause();
    expect(tune.view()).toMatchObject({ phase: "ready", notice: expect.any(String) });
    expect(world.trialEnded).toBe(true);
  });

  for (const [name, act] of Object.entries({
    "discarding": (w: World) => w.tune.discard(),
    "another command": (w: World) => w.tune.abortTrial(),
  })) {
    test(`ends without a calibration by ${name}`, () => {
      const w = paused();
      act(w);
      expect(w.tune.view()).toMatchObject({ phase: "ready", trial: null });
      expect(w.world).toMatchObject({ saved, applied: saved, moving: false, trialEnded: true, calibrations: [] });
    });
  }
});

describe("a trial that is too violent", () => {
  const isRepeated = (tune: SmartTune) => tune.view().next?.amplitude === 10 && tune.view().next?.frequency === 6;

  for (const reason of CRASHES) {
    test(`is not proposed again after a reboot by ${reason}`, () => {
      const { tune, report } = setup();
      tune.start();
      tune.runTrial(DIGIVICE);
      report("idle", 1000);
      report("idle", 0, { uptimeMs: 900, resetReason: reason });
      expect(isRepeated(tune)).toBe(false);
      expect(tune.view().notice).toContain(reason);
    });
  }

  test("is recognized when the ESP32 had just booted before the trial", () => {
    const { tune, report } = setup();
    tune.start();
    tune.runTrial(DIGIVICE);
    report("idle", 0, { uptimeMs: 2_000 });
    report("shaking", 100, { uptimeMs: 20_000 });
    report("idle", 0, { uptimeMs: 8_000, resetReason: "brownout" });
    expect(isRepeated(tune)).toBe(false);
  });

  test("is recognized when the crash comes before the first shake and the ESP32 is slow to return", () => {
    const { tune, report } = setup();
    tune.start();
    tune.runTrial(DIGIVICE);
    report("idle", 1000);
    jest.advanceTimersByTime(20_000);
    expect(tune.view().phase).toBe("shaking");
    report("idle", 0, { uptimeMs: 900, resetReason: "brownout", params: saved });
    expect(isRepeated(tune)).toBe(false);
  });

  test("is recognized when the ESP32 has been up longer after the crash than before it", () => {
    const { tune, report } = setup();
    tune.start();
    tune.runTrial(DIGIVICE);
    report("idle", 0, { uptimeMs: 2_000 });
    report("shaking", 2, { uptimeMs: 3_000 });
    jest.advanceTimersByTime(20_000);
    report("idle", 0, { uptimeMs: 6_000, resetReason: "brownout", params: saved });
    expect(isRepeated(tune)).toBe(false);
  });

  for (const reason of ["poweron", "software", undefined]) {
    test(`may be repeated after a reboot by ${reason}`, () => {
      const { tune, report } = setup();
      tune.start();
      tune.runTrial(DIGIVICE);
      report("idle", 1000);
      report("idle", 0, { uptimeMs: 900, resetReason: reason });
      expect(isRepeated(tune)).toBe(true);
    });
  }

  test("is skipped after the user rejects the proposal, until tuning ends", () => {
    const { tune } = setup();
    tune.start();
    tune.tooRough();
    expect(tune.view()).toMatchObject({ phase: "ready", next: null });
    tune.runTrial(DIGIVICE);
    expect(tune.view().phase).toBe("ready");

    tune.cancel();
    tune.start();
    expect(isRepeated(tune)).toBe(true);
  });
});

describe("waiting for the reading", () => {
  test("ends without a calibration when the shaker moves again", () => {
    const { world, tune, report, shake } = setup();
    tune.start();
    shake();
    world.moving = true;
    report("shaking", 1400);
    expect(tune.view()).toMatchObject({ phase: "ready", notice: expect.any(String) });
    expect(world.moving).toBe(true);
    expect(tune.submit(DIGIVICE, DIGIVICE + 100)).not.toBeNull();
    expect(world.calibrations).toEqual([]);
  });

  test("ends without a calibration when the user discards it", () => {
    const { world, tune, shake } = setup();
    tune.start();
    shake();
    tune.discard();
    expect(tune.view().phase).toBe("ready");
    expect(world.calibrations).toEqual([]);
  });
});
