// Runs the smart tuning trials. The shaker cannot see how many steps the
// Digivice counts, so every trial ends with the user reading that number.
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
  | { phase: "preparing"; params: ShakeParams }
  /** `seen` turns true with the first status that says "shaking". */
  | {
      phase: "shaking"; params: ShakeParams; startSteps: number;
      startedAtMs: number; uptimeMs: number; seen: boolean;
    }
  /** Waiting for the user to read the Digivice. */
  | { phase: "reading"; params: ShakeParams; startSteps: number; oscillations: number };

export interface SmartTuneView {
  phase: State["phase"];
  /** Every rate is in real steps per minute, rest included. */
  current: Estimate | null;
  best: Estimate | null;
  next: Estimate | null;
  trial: {
    amplitude: number;
    frequency: number;
    startSteps: number | null;
    expectedOscillations: number;
    oscillations: number | null;
  } | null;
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

function expectedOscillations(params: ShakeParams): number {
  return params.frequency * params.shakeDuration;
}

export class SmartTune {
  private state: State = { phase: "off" };
  private unstable: Setting[] = [];
  private previous: Setting | null = null;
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
    const { best, next } = this.recommendation();
    return {
      phase: state.phase,
      current: withRest(estimate(this.store.getObservations(config.center), config)),
      best: withRest(best),
      next: withRest(next),
      trial: "params" in state ? {
        amplitude: state.params.amplitude,
        frequency: state.params.frequency,
        startSteps: "startSteps" in state ? state.startSteps : null,
        expectedOscillations: expectedOscillations(state.params),
        oscillations: "oscillations" in state ? state.oscillations : null,
      } : null,
      previous: this.previous,
      notice: this.notice,
    };
  }

  start() {
    if (this.state.phase === "off") this.enter({ phase: "ready" });
  }

  runTrial() {
    if (this.state.phase !== "ready") return;
    const { next } = this.recommendation();
    if (!next) return;
    const params: ShakeParams = {
      center: this.store.getConfig().center,
      amplitude: next.amplitude,
      frequency: next.frequency,
      shakeDuration: TRIAL_SHAKE_S,
      restDuration: TRIAL_REST_S,
    };
    this.shaker.sendCommand("stop");
    this.shaker.beginTrial(params);
    this.enter({ phase: "preparing", params });
    this.confirmTimer = setTimeout(
      () => this.voidTrial("The shaker did not confirm the trial settings, so the trial did not start."),
      RESPONSE_TIMEOUT_MS,
    );
  }

  onStatus(status: Esp32Status) {
    const { state } = this;
    switch (state.phase) {
      case "preparing":
        if (status.state !== "idle" || !sameParams(status.params, state.params)) return;
        this.shaker.sendCommand("start");
        this.enter({
          phase: "shaking", params: state.params,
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
          this.completeTrial(state.params, state.startSteps, status.stepCount - state.startSteps);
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

  /** Stores the reading. Returns the reason when it cannot. */
  submit(steps: number): string | null {
    if (this.state.phase !== "reading") return "No trial is waiting for a step count";
    const { params, oscillations } = this.state;
    if (!Number.isInteger(steps) || steps < 0 || steps > oscillations) {
      return `Enter a whole number from 0 to ${oscillations}`;
    }
    this.store.insertCalibration(
      oscillations, steps, params.center, params.amplitude, params.frequency, params.shakeDuration,
    );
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

  private recommendation(): Recommendation {
    const config = this.store.getConfig();
    return recommend(this.store.getObservations(config.center), config, {
      maxAmplitude: Math.min(config.center, 180 - config.center),
      unstable: this.unstable,
    });
  }

  private completeTrial(params: ShakeParams, startSteps: number, oscillations: number) {
    const expected = expectedOscillations(params);
    if (Math.abs(oscillations - expected) > MAX_MISCOUNT * expected) {
      this.voidTrial(`The shaker made ${oscillations} of ${expected} shakes, so the trial does not count.`);
      return;
    }
    this.leaveTrial();
    this.enter({ phase: "reading", params, startSteps, oscillations });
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
