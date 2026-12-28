// Runs the smart tuning trials. The shaker cannot see how many steps the
// Digivice counts, so the user reads its step count before and after each trial.
import type { ShakeParams } from "./db";
import type { Esp32Client, Esp32Status } from "./esp32-client";
import { isReboot } from "./auto-resume";
import {
  estimate, recommend, type Estimate, type Observation, type Recommendation, type Setting,
} from "./optimizer";

const TRIAL_SHAKE_S = 60;
/** Longer than any delay before our stop arrives, so the firmware cannot start a second cycle. */
const TRIAL_REST_S = 30;
const RESPONSE_TIMEOUT_MS = 10_000;
/** A trial counts only if its oscillations are this close to frequency x duration. */
const MAX_MISCOUNT = 0.05;
const CRASH_REASONS = new Set(["brownout", "panic", "int_wdt", "task_wdt", "wdt"]);

type State =
  | { phase: "off" }
  | { phase: "ready" }
  /** Waiting for an idle status with the trial settings. */
  | { phase: "preparing"; params: ShakeParams; digiviceStart: number }
  /** `seen` turns true with the first status that says "shaking". */
  | {
      phase: "shaking"; params: ShakeParams; digiviceStart: number; startSteps: number;
      startedAtMs: number; uptimeMs: number; seen: boolean;
    }
  /** Waiting for the user to read the Digivice. */
  | {
      phase: "reading"; params: ShakeParams; digiviceStart: number;
      startSteps: number; oscillations: number;
    };

export interface SmartTuneView {
  phase: State["phase"];
  /** Every rate is in real steps per minute, rest included. */
  current: Estimate | null;
  best: Estimate | null;
  next: Estimate | null;
  /** Whether `next` is likely enough to beat `best`. The user can run it either way. */
  worthwhile: boolean;
  /** The best setting, when the servo's range allows measuring it again. */
  repeat: Estimate | null;
  trial: {
    amplitude: number;
    frequency: number;
    /** The Digivice's step count before the trial. `startSteps` is the shaker's own count. */
    digiviceStart: number;
    startSteps: number | null;
    expectedOscillations: number;
    oscillations: number | null;
  } | null;
  /** The last step count the user entered. It is outdated once the shaker has moved again. */
  digiviceCount: { steps: number; outdated: boolean } | null;
  /** What undo goes back to. */
  previous: Setting | null;
  /** Why the last trial ended early or does not count. */
  notice: string | null;
}

export type Shaker = Pick<Esp32Client, "beginTrial" | "endTrial" | "sendCommand" | "sendConfig">;

export interface TuningStore {
  getConfig(): ShakeParams;
  getObservations(centerAngle: number): Observation[];
  insertCalibration(
    oscillations: number, steps: number,
    centerAngle: number, amplitude: number, frequency: number, shakingDurationS: number,
  ): void;
}

function sameSetting(a: Setting, b: Setting): boolean {
  // The firmware stores the frequency as a 32-bit float
  return a.amplitude === b.amplitude && Math.abs(a.frequency - b.frequency) < 0.01;
}

function sameParams(a: ShakeParams, b: ShakeParams): boolean {
  return sameSetting(a, b) && a.center === b.center &&
    a.shakeDuration === b.shakeDuration && a.restDuration === b.restDuration;
}

function isStepCount(count: number): boolean {
  return Number.isSafeInteger(count) && count >= 0;
}

function expectedOscillations(params: ShakeParams): number {
  return params.frequency * params.shakeDuration;
}

export class SmartTune {
  private state: State = { phase: "off" };
  private unstable: Setting[] = [];
  private previous: Setting | null = null;
  private digiviceCount: SmartTuneView["digiviceCount"] = null;
  private notice: string | null = null;
  private confirmTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private shaker: Shaker,
    private store: TuningStore,
    private onChange: () => void,
  ) {}

  get trialRunning(): boolean {
    return this.state.phase === "preparing" || this.state.phase === "shaking";
  }

  view(): SmartTuneView {
    const { state } = this;
    const config = this.store.getConfig();
    const dutyCycle = config.shakeDuration / (config.shakeDuration + config.restDuration);
    const withRest = (e: Estimate | null) => e && {
      ...e, stepsPerMin: e.stepsPerMin * dutyCycle, uncertainty: e.uncertainty * dutyCycle,
    };
    const { best, next, worthwhile, repeat } = this.recommendation();
    return {
      phase: state.phase,
      current: withRest(estimate(this.store.getObservations(config.center), config)),
      best: withRest(best),
      next: withRest(next),
      worthwhile,
      repeat: withRest(repeat),
      trial: "params" in state ? {
        amplitude: state.params.amplitude,
        frequency: state.params.frequency,
        digiviceStart: state.digiviceStart,
        startSteps: "startSteps" in state ? state.startSteps : null,
        expectedOscillations: expectedOscillations(state.params),
        oscillations: "oscillations" in state ? state.oscillations : null,
      } : null,
      digiviceCount: this.digiviceCount,
      previous: this.previous,
      notice: this.notice,
    };
  }

  start() {
    if (this.state.phase === "off") this.enter({ phase: "ready" });
  }

  /**
   * Measures the proposed setting, or the best one again. Takes the Digivice's step
   * count before the trial. Returns the reason when it cannot start.
   */
  runTrial(digiviceStart: number, which: "next" | "repeat" = "next"): string | null {
    if (this.state.phase !== "ready") return "Smart tuning is not ready for a trial";
    const setting = this.recommendation()[which];
    if (!setting) return "No setting is left to try";
    if (!isStepCount(digiviceStart)) return "Enter the Digivice's step count first";
    this.digiviceCount = { steps: digiviceStart, outdated: false };
    const params: ShakeParams = {
      center: this.store.getConfig().center,
      amplitude: setting.amplitude,
      frequency: setting.frequency,
      shakeDuration: TRIAL_SHAKE_S,
      restDuration: TRIAL_REST_S,
    };
    this.shaker.sendCommand("stop");
    this.shaker.beginTrial(params);
    this.enter({ phase: "preparing", params, digiviceStart });
    this.confirmTimer = setTimeout(
      () => this.voidTrial("The shaker did not confirm the trial settings, so the trial did not start."),
      RESPONSE_TIMEOUT_MS,
    );
    return null;
  }

  onStatus(status: Esp32Status) {
    if (status.state === "shaking" && this.digiviceCount?.outdated === false) {
      this.digiviceCount = { ...this.digiviceCount, outdated: true };
      this.onChange();
    }
    const { state } = this;
    switch (state.phase) {
      case "preparing":
        if (status.state !== "idle" || !sameParams(status.params, state.params)) return;
        this.shaker.sendCommand("start");
        this.enter({
          phase: "shaking", params: state.params, digiviceStart: state.digiviceStart,
          startSteps: status.stepCount, startedAtMs: Date.now(), uptimeMs: status.uptimeMs, seen: false,
        });
        return;

      case "shaking": {
        const trialAgeMs = Date.now() - state.startedAtMs;
        // An ESP32 that has been up for less time than the trial booted during it
        if (isReboot(state.uptimeMs, status.uptimeMs) || status.uptimeMs < trialAgeMs) {
          this.voidAfterReboot(state.params, status.resetReason);
          return;
        }
        if (!sameParams(status.params, state.params)) {
          this.voidTrial("The ESP32 lost the trial settings, so the trial does not count.");
          return;
        }
        state.uptimeMs = status.uptimeMs;
        if (status.state === "shaking") {
          state.seen = true;
        } else if (state.seen) {
          this.completeTrial(
            state.params, state.digiviceStart, state.startSteps, status.stepCount - state.startSteps,
          );
        } else if (trialAgeMs >= RESPONSE_TIMEOUT_MS) {
          this.voidTrial("The shaker did not start.");
        }
        return;
      }

      case "reading":
        if (status.state === "shaking") {
          this.enter({ phase: "ready" }, "The shaker started before you saved the step count, so the trial does not count.");
        }
    }
  }

  /** Ends a running trial without a reading. */
  abortTrial() {
    if (this.trialRunning) this.voidTrial("The trial was stopped, so it does not count.");
  }

  /** Rejects the running trial, or the proposed one, and everything at least as violent. */
  tooRough() {
    const { state } = this;
    if (state.phase === "preparing" || state.phase === "shaking") {
      this.voidTrial(this.exclude(state.params));
    } else if (state.phase === "ready") {
      const { next } = this.recommendation();
      if (next) this.enter({ phase: "ready" }, this.exclude(next));
    }
  }

  /**
   * Stores the steps between two Digivice step counts. Returns the reason when it cannot.
   * The start is passed again because the user can correct it.
   */
  submit(digiviceStart: number, digiviceEnd: number): string | null {
    if (this.state.phase !== "reading") return "No trial is waiting for a step count";
    const { params, oscillations } = this.state;
    if (!isStepCount(digiviceStart) || !isStepCount(digiviceEnd)) {
      return "Enter both step counts as whole numbers";
    }
    const steps = digiviceEnd - digiviceStart;
    if (steps < 0) return "The step count after the run is lower than before it";
    if (steps > oscillations) {
      return `That is ${steps} steps, but the shaker made only ${oscillations} shakes`;
    }
    this.store.insertCalibration(
      oscillations, steps, params.center, params.amplitude, params.frequency, params.shakeDuration,
    );
    this.digiviceCount = { steps: digiviceEnd, outdated: false };
    this.enter({ phase: "ready" });
    return null;
  }

  discard() {
    if (this.state.phase === "reading") this.enter({ phase: "ready" });
  }

  finish() {
    const { best } = this.recommendation();
    if (this.state.phase !== "ready" || !best) return;
    const config = this.store.getConfig();
    if (!sameSetting(best, config)) {
      this.previous = { amplitude: config.amplitude, frequency: config.frequency };
    }
    this.shaker.sendConfig({ ...config, amplitude: best.amplitude, frequency: best.frequency });
    this.end();
  }

  cancel() {
    if (this.trialRunning) this.leaveTrial();
    this.end();
  }

  undo() {
    if (this.state.phase !== "off" || !this.previous) return;
    this.shaker.sendConfig({ ...this.store.getConfig(), ...this.previous });
    this.previous = null;
    this.end();
  }

  private recommendation(): Recommendation & { repeat: Estimate | null } {
    const config = this.store.getConfig();
    const maxAmplitude = Math.min(config.center, 180 - config.center);
    const recommendation = recommend(this.store.getObservations(config.center), config, {
      maxAmplitude, unstable: this.unstable,
    });
    const { best } = recommendation;
    return { ...recommendation, repeat: best && best.amplitude <= maxAmplitude ? best : null };
  }

  private completeTrial(
    params: ShakeParams, digiviceStart: number, startSteps: number, oscillations: number,
  ) {
    const expected = expectedOscillations(params);
    if (Math.abs(oscillations - expected) > MAX_MISCOUNT * expected) {
      this.voidTrial(`The shaker made ${oscillations} of ${expected} shakes, so the trial does not count.`);
      return;
    }
    this.leaveTrial();
    this.enter({ phase: "reading", params, digiviceStart, startSteps, oscillations });
  }

  private voidAfterReboot(params: ShakeParams, resetReason: string | undefined) {
    if (resetReason && CRASH_REASONS.has(resetReason)) {
      this.voidTrial(`The ESP32 crashed during the trial (${resetReason}). ${this.exclude(params)}`);
    } else {
      this.voidTrial("The ESP32 restarted during the trial, so it does not count.");
    }
  }

  private exclude({ amplitude, frequency }: Setting): string {
    this.unstable.push({ amplitude, frequency });
    return `Tuning now skips settings at or above ${amplitude}° and ${frequency} Hz.`;
  }

  private voidTrial(notice: string) {
    this.leaveTrial();
    this.enter({ phase: "ready" }, notice);
  }

  private leaveTrial() {
    this.shaker.sendCommand("stop");
    this.shaker.endTrial();
  }

  private end() {
    this.unstable = [];
    this.enter({ phase: "off" });
  }

  private enter(state: State, notice: string | null = null) {
    clearTimeout(this.confirmTimer);
    this.state = state;
    this.notice = notice;
    this.onChange();
  }
}
