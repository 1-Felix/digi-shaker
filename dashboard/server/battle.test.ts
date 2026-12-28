import { describe, expect, test } from "bun:test";
import { BattleWatch } from "./battle";

function watch(...states: Array<"idle" | "shaking" | "resting" | "tuning">) {
  const battle = new BattleWatch();
  for (const state of states) battle.onState(state);
  return battle;
}

describe("BattleWatch", () => {
  test("remembers a battle that is heard while the shaker runs", () => {
    for (const state of ["shaking", "resting"] as const) {
      const battle = watch(state);
      battle.heard(1000);
      expect(battle.current).toEqual({ heardAt: 1000 });
    }
  });

  test("ignores a battle that the shaker cannot have started", () => {
    for (const battle of [watch(), watch("idle"), watch("tuning"), watch("shaking", "idle")]) {
      battle.heard(1000);
      expect(battle.current).toBeNull();
    }
  });

  test("keeps the first time when a second overlay hears the same battle", () => {
    const battle = watch("shaking");
    battle.heard(1000);
    battle.heard(1200);
    expect(battle.current).toEqual({ heardAt: 1000 });
  });

  test("stays while the shaker stops, also when it finishes a rest first", () => {
    const battle = watch("resting");
    battle.heard(1000);
    for (const state of ["shaking", "idle", "idle"] as const) battle.onState(state);
    expect(battle.current).toEqual({ heardAt: 1000 });
  });

  test("ends when the shaker starts again", () => {
    const battle = watch("shaking");
    battle.heard(1000);
    battle.onState("idle");
    battle.onState("shaking");
    expect(battle.current).toBeNull();
  });

  test("ends when the encounter is confirmed", () => {
    const battle = watch("shaking");
    battle.heard(1000);
    battle.onState("idle");
    battle.clear();
    expect(battle.current).toBeNull();
  });
});
