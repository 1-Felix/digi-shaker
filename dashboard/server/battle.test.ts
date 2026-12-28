import { describe, expect, test } from "bun:test";
import { BattleWatch } from "./battle";

type State = "idle" | "shaking" | "resting" | "tuning";

function watch(...states: State[]) {
  const battle = new BattleWatch();
  for (const state of states) battle.onStatus({ state, stepCount: 400 }, 0);
  return battle;
}

/** A battle heard at 1000 and stopped at 1500. */
function stopped() {
  const battle = watch("shaking");
  battle.heard(1000);
  battle.onStatus({ state: "idle", stepCount: 400 }, 1500);
  return battle;
}

const idle = { state: "idle", stepCount: 400 } as const;

describe("a battle", () => {
  test("is remembered when it is heard while the shaker runs", () => {
    for (const state of ["shaking", "resting"] as const) {
      const battle = watch(state);
      battle.heard(1000);
      expect(battle.view(1000)).toEqual({ heardAt: 1000, resetInMs: 5000, savedSteps: null });
    }
  });

  test("is ignored when the shaker cannot have started it", () => {
    for (const battle of [watch(), watch("idle"), watch("tuning"), watch("shaking", "idle")]) {
      battle.heard(1000);
      expect(battle.view(1000)).toBeNull();
    }
  });

  test("keeps its first time when a second overlay hears it too", () => {
    const battle = watch("shaking");
    battle.heard(1000);
    battle.heard(1200);
    expect(battle.view(1200)).toMatchObject({ heardAt: 1000 });
  });

  test("ends when the shaker starts again or the encounter is marked by hand", () => {
    const restarted = stopped();
    restarted.onStatus({ state: "shaking", stepCount: 400 }, 2000);
    expect(restarted.view(2000)).toBeNull();

    const marked = stopped();
    marked.clear();
    expect(marked.onStatus(idle, 9000)).toBe(false);
    expect(marked.view(9000)).toBeNull();
  });
});

describe("the countdown", () => {
  test("waits for the shaker to stop", () => {
    const battle = watch("shaking");
    battle.heard(1000);
    expect(battle.onStatus({ state: "shaking", stepCount: 420 }, 20_000)).toBe(false);
    expect(battle.view(20_000)).toMatchObject({ resetInMs: 5000 });
  });

  test("saves the encounter once, 5 seconds after the stop", () => {
    const battle = stopped();
    expect(battle.view(3500)).toMatchObject({ resetInMs: 3000 });
    expect(battle.onStatus(idle, 6499)).toBe(false);
    expect(battle.onStatus(idle, 6500)).toBe(true);
    battle.saved(380);
    expect(battle.onStatus({ state: "idle", stepCount: 0 }, 7000)).toBe(false);
    expect(battle.view(7000)).toEqual({ heardAt: 1000, resetInMs: null, savedSteps: 380 });
  });

  test("does not save after the user kept the count", () => {
    const battle = stopped();
    battle.keepCount();
    expect(battle.onStatus(idle, 9000)).toBe(false);
    expect(battle.view(9000)).toEqual({ heardAt: 1000, resetInMs: null, savedSteps: null });
  });

  test("cannot be cancelled after the encounter was saved", () => {
    const battle = stopped();
    battle.saved(380);
    battle.keepCount();
    expect(battle.view(9000)).toMatchObject({ savedSteps: 380 });
  });

  test("does not save an encounter at 0 steps after an ESP32 reboot", () => {
    const battle = stopped();
    expect(battle.onStatus({ state: "idle", stepCount: 0 }, 6500)).toBe(false);
    expect(battle.view(6500)).toMatchObject({ resetInMs: null, savedSteps: null });
  });
});
