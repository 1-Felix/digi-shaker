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
/** A shake counts only if its oscillations are this close to frequency x duration. */
const MAX_MISCOUNT = 0.05;
/** The same limit for short shakes, where one oscillation weighs more. */
const MAX_MISCOUNT_SHAKES = 2;
/** The firmware's shortest useful shake. A pause this close to the end finishes the trial. */
const MIN_RESUME_S = 5;
/** A paused trial with less shaking than this says too little to be used. */
const MIN_USABLE_S = 20;
/** The overlay recognizes a battle when its melody ends. The Digivice stops counting when it starts. */
const BATTLE_MELODY_S = 1.75;
const STOPPED_EARLY = "The trial was stopped before the first shake.";
const CRASH_REASONS = new Set(["brownout", "panic", "int_wdt", "task_wdt", "wdt"]);

/** A trial is one shake of 60 seconds, or several shorter ones when it is paused. */
interface Trial {
  /** The settings of the current shake. */
  params: ShakeParams;
  digiviceStart: number;
  /** From the shakes that have ended. */
  oscillations: number;
}

type State =
  | { phase: "off" }
  | { phase: "ready" }
  /** Waiting for an idle status with the trial settings. */
  | { phase: "preparing"; trial: Trial }
  /** `seen` turns true with the first status that says "shaking". */
  | {
      phase: "shaking"; trial: Trial; startSteps: number; lastSteps: number;
      startedAtMs: number; uptimeMs: number; seen: boolean;
    }
  /** Waiting for the shaker to stand still. A battle limits how many steps count. */
  | { phase: "pausing"; trial: Trial; startSteps: number; lastSteps: number; battleSteps: number | null }
  | { phase: "paused"; trial: Trial }
  /** Waiting for the user to read the Digivice. */
  | { phase: "reading"; trial: Trial };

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
    /** The Digivice's step count before the trial. */
    digiviceStart: number;
    /** The shaker's own count when the current shake began. */
    startSteps: number | null;
    expectedOscillations: number;
    /** From the shakes that have ended. */
    oscillations: number;
    /** Whether that is enough to end the trial early. */
    usable: boolean;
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

const trialOscillations = (s: Setting) => s.frequency * TRIAL_SHAKE_S;
const isUsable = ({ params, oscillations }: Trial) => oscillations >= params.frequency * MIN_USABLE_S;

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

  /** True from the start of a trial until its shaking is over, pauses included. */
  get trialRunning(): boolean {
    return ["preparing", "shaking", "pausing", "paused"].includes(this.state.phase);
  }

  get trialPaused(): boolean {
    return this.state.phase === "paused";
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
      trial: "trial" in state ? {
        amplitude: state.trial.params.amplitude,
        frequency: state.trial.params.frequency,
        digiviceStart: state.trial.digiviceStart,
        startSteps: "startSteps" in state ? state.startSteps : null,
        expectedOscillations: trialOscillations(state.trial.params),
        oscillations: state.trial.oscillations,
        usable: isUsable(state.trial),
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
    this.shake({ params, digiviceStart, oscillations: 0 });
    return null;
  }

  /** Stops the shaker and keeps what was measured, so that the trial can go on later. */
  pause(notice: string | null = null) {
    const { state } = this;
    if (state.phase === "preparing") {
      this.shakeFailed(state.trial, notice ?? (state.trial.oscillations === 0 ? STOPPED_EARLY : null));
    } else if (state.phase === "shaking") {
      this.shaker.sendCommand("stop");
      const { trial, startSteps, lastSteps } = state;
      this.enter({ phase: "pausing", trial, startSteps, lastSteps, battleSteps: null }, notice);
    }
  }

  /** Pauses for a battle that the overlay has just heard. */
  battleHeard() {
    this.pause("The overlay heard a battle, so the trial is paused.");
    const { state } = this;
    if (state.phase === "pausing") {
      state.battleSteps ??= state.lastSteps - Math.round(BATTLE_MELODY_S * state.trial.params.frequency);
    }
  }

  resume() {
    if (this.state.phase !== "paused") return;
    const { trial } = this.state;
    this.shake({ ...trial, params: { ...trial.params, shakeDuration: this.remainingS(trial) } });
  }

  /** Ends a paused trial with the shakes it has. */
  finishEarly() {
    if (this.state.phase === "paused" && isUsable(this.state.trial)) this.askForReading(this.state.trial);
  }

  onStatus(status: Esp32Status) {
    if (status.state === "shaking" && this.digiviceCount?.outdated === false) {
      this.digiviceCount = { ...this.digiviceCount, outdated: true };
      this.onChange();
    }
    const { state } = this;
    switch (state.phase) {
      case "preparing":
        if (status.state !== "idle" || !sameParams(status.params, state.trial.params)) return;
        this.shaker.sendCommand("start");
        this.enter({
          phase: "shaking", trial: state.trial, startSteps: status.stepCount, lastSteps: status.stepCount,
          startedAtMs: Date.now(), uptimeMs: status.uptimeMs, seen: false,
        });
        return;

      case "shaking": {
        const trialAgeMs = Date.now() - state.startedAtMs;
        // An ESP32 that has been up for less time than the trial booted during it
        if (isReboot(state.uptimeMs, status.uptimeMs) || status.uptimeMs < trialAgeMs) {
          this.voidAfterReboot(state.trial.params, status.resetReason);
          return;
        }
        if (!sameParams(status.params, state.trial.params)) {
          this.voidTrial("The ESP32 lost the trial settings, so the trial does not count.");
          return;
        }
        state.uptimeMs = status.uptimeMs;
        state.lastSteps = status.stepCount;
        if (status.state === "shaking") {
          state.seen = true;
        } else if (state.seen) {
          this.completeShake(state.trial, status.stepCount - state.startSteps);
        } else if (trialAgeMs >= RESPONSE_TIMEOUT_MS) {
          this.shakeFailed(state.trial, "The shaker did not start.");
        }
        return;
      }

      case "pausing": {
        if (status.state !== "idle") return;
        // Marking an encounter resets the shaker's count
        const steps = state.battleSteps ?? Math.max(status.stepCount, state.lastSteps);
        this.settle(state.trial, Math.max(steps - state.startSteps, 0));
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
      this.voidTrial(this.exclude(state.trial.params));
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
    const { params, oscillations } = this.state.trial;
    if (!isStepCount(digiviceStart) || !isStepCount(digiviceEnd)) {
      return "Enter both step counts as whole numbers";
    }
    const steps = digiviceEnd - digiviceStart;
    if (steps < 0) return "The step count after the run is lower than before it";
    if (steps > oscillations) {
      return `That is ${steps} steps, but the shaker made only ${oscillations} shakes`;
    }
    this.store.insertCalibration(
      oscillations, steps, params.center, params.amplitude, params.frequency,
      Math.round(10 * oscillations / params.frequency) / 10,
    );
    this.digiviceCount = { steps: digiviceEnd, outdated: false };
    this.enter({ phase: "ready" });
    return null;
  }

  /** Drops a paused or finished trial. */
  discard() {
    const { phase } = this.state;
    if (phase === "pausing" || phase === "paused") this.leaveTrial();
    else if (phase !== "reading") return;
    this.enter({ phase: "ready" });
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

  private remainingS({ params, oscillations }: Trial): number {
    return Math.round(TRIAL_SHAKE_S - oscillations / params.frequency);
  }

  private shake(trial: Trial) {
    this.shaker.sendCommand("stop");
    this.shaker.beginTrial(trial.params);
    this.enter({ phase: "preparing", trial });
    this.confirmTimer = setTimeout(
      () => this.shakeFailed(trial, "The shaker did not confirm the trial settings, so it did not start."),
      RESPONSE_TIMEOUT_MS,
    );
  }

  /** The shaker never moved, so earlier shakes of the trial still count. */
  private shakeFailed(trial: Trial, notice: string | null) {
    if (trial.oscillations === 0) {
      this.voidTrial(notice);
      return;
    }
    this.shaker.sendCommand("stop");
    this.enter({ phase: "paused", trial }, notice);
  }

  private completeShake(trial: Trial, oscillations: number) {
    const expected = trial.params.frequency * trial.params.shakeDuration;
    if (Math.abs(oscillations - expected) > Math.max(MAX_MISCOUNT * expected, MAX_MISCOUNT_SHAKES)) {
      this.voidTrial(`The shaker made ${oscillations} of ${expected} shakes, so the trial does not count.`);
      return;
    }
    this.askForReading({ ...trial, oscillations: trial.oscillations + oscillations });
  }

  private settle(before: Trial, oscillations: number) {
    const trial = { ...before, oscillations: before.oscillations + oscillations };
    if (trial.oscillations === 0) this.voidTrial(STOPPED_EARLY);
    else if (this.remainingS(trial) < MIN_RESUME_S) this.askForReading(trial);
    else this.enter({ phase: "paused", trial }, this.notice);
  }

  private askForReading(trial: Trial) {
    this.leaveTrial();
    this.enter({ phase: "reading", trial });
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

  private voidTrial(notice: string | null) {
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
