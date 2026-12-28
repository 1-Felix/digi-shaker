import type { Esp32Status } from "./esp32-client";

type State = Esp32Status["state"];

const isRunning = (state: State | null) => state === "shaking" || state === "resting";

/** Remembers a battle that an overlay heard until the count is reset or the shaker starts again. */
export class BattleWatch {
  current: { heardAt: number } | null = null;
  private state: State | null = null;

  heard(now: number) {
    if (isRunning(this.state)) this.current ??= { heardAt: now };
  }

  onState(state: State) {
    if (isRunning(state) && !isRunning(this.state)) this.current = null;
    this.state = state;
  }

  clear() {
    this.current = null;
  }
}
