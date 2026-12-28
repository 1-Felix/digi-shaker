import type { Esp32Status } from "./esp32-client";

type State = Esp32Status["state"];

export const RESET_DELAY_MS = 5000;

export interface BattleView {
  heardAt: number;
  /** Time until the encounter is saved by itself. Null once it was saved or the user kept the count. */
  resetInMs: number | null;
  savedSteps: number | null;
}

interface Battle {
  heardAt: number;
  phase: "counting" | "kept" | "saved";
  /** The countdown starts when the shaker has stopped. */
  resetAt: number | null;
  savedSteps: number | null;
}

const isRunning = (state: State | null) => state === "shaking" || state === "resting";

/** Follows a battle that an overlay heard until the encounter is marked by hand or the shaker starts again. */
export class BattleWatch {
  private battle: Battle | null = null;
  private state: State | null = null;

  get isCounting() {
    return this.battle?.phase === "counting";
  }

  heard(now: number) {
    if (isRunning(this.state)) this.battle ??= { heardAt: now, phase: "counting", resetAt: null, savedSteps: null };
  }

  /** Returns true when the countdown is over and the encounter must be saved. */
  onStatus({ state, stepCount }: Pick<Esp32Status, "state" | "stepCount">, now: number): boolean {
    if (isRunning(state) && !isRunning(this.state)) this.battle = null;
    this.state = state;

    const { battle } = this;
    if (battle?.phase !== "counting" || state !== "idle") return false;
    battle.resetAt ??= now + RESET_DELAY_MS;
    if (now < battle.resetAt) return false;
    // The ESP32 lost the count in a reboot, so there is no encounter to save.
    if (stepCount === 0) this.keepCount();
    return stepCount > 0;
  }

  keepCount() {
    if (this.battle?.phase === "counting") this.battle.phase = "kept";
  }

  saved(steps: number) {
    if (!this.battle) return;
    this.battle.phase = "saved";
    this.battle.savedSteps = steps;
  }

  clear() {
    this.battle = null;
  }

  view(now: number): BattleView | null {
    if (!this.battle) return null;
    const { heardAt, phase, resetAt, savedSteps } = this.battle;
    const remaining = resetAt === null ? RESET_DELAY_MS : Math.max(0, resetAt - now);
    return { heardAt, resetInMs: phase === "counting" ? remaining : null, savedSteps };
  }
}
