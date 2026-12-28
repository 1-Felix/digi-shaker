import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "shaker-test-"));
const {
  default: db, saveConfig, insertCalibration, getCalibrationHistory,
  recordSessionStart, recordSessionEnd, getRecentAverage, getObservations,
} = await import("./db");

const saved = { center: 60, amplitude: 10, frequency: 8, shakeDuration: 30, restDuration: 10 };

beforeEach(() => {
  db.exec("DELETE FROM sessions; DELETE FROM calibrations");
  saveConfig(saved);
});

describe("getCalibrationHistory", () => {
  test("measured and computed settings with the same ratio have the same throughput", () => {
    insertCalibration(480, 240, 60, 10, 8, 60);
    insertCalibration(480, 240, 60, 12, 8);

    const history = getCalibrationHistory();

    // 240 steps per minute of shaking, and 30 of every 40 seconds are shaking
    expect(history.map((c) => [c.amplitude, c.throughputMeasured, c.throughput]).sort()).toEqual([
      [10, true, 180],
      [12, false, 180],
    ]);
  });
});

describe("getRecentAverage", () => {
  function session(shakes: number, durationS: number, params = saved, isTrial = false) {
    const id = recordSessionStart(1000, params, isTrial);
    recordSessionEnd(id, 1000 + shakes, durationS);
    return id;
  }

  test("is null before anything has run", () => {
    expect(getRecentAverage()).toBeNull();
  });

  test("counts rest time and weights each setting's own ratio", () => {
    insertCalibration(480, 240, 60, 10, 8, 60);
    insertCalibration(200, 50, 60, 20, 5, 40);

    // One minute with rest: 45 s of shaking plus 15 s of rest
    session(360, 45);
    // Two minutes with rest: 60 s of shaking plus 60 s of rest
    session(300, 60, { ...saved, amplitude: 20, frequency: 5, shakeDuration: 30, restDuration: 30 });

    // 660 shakes and 360 x 0.5 + 300 x 0.25 steps in three minutes
    expect(getRecentAverage()).toEqual({ shakesPerMin: 220, stepsPerMin: 85 });
  });

  test("leaves out trials, unfinished and empty sessions, and old sessions", () => {
    session(360, 45);
    session(480, 60, saved, true);
    recordSessionStart(1000, saved);
    session(0, 30);
    session(-1000, 30);
    session(100, 0);
    const old = session(900, 30);
    db.query("UPDATE sessions SET started_at = datetime('now', '-8 days') WHERE id = ?").run(old);

    expect(getRecentAverage()?.shakesPerMin).toBe(360);
  });
});

describe("getObservations", () => {
  test("returns every calibration of one center angle", () => {
    insertCalibration(480, 240, 60, 10, 8, 60);
    insertCalibration(330, 86, 60, 12, 5.5);
    insertCalibration(480, 100, 90, 10, 8, 60);

    expect(getObservations(60)).toEqual([
      { amplitude: 10, frequency: 8, oscillations: 480, steps: 240 },
      { amplitude: 12, frequency: 5.5, oscillations: 330, steps: 86 },
    ]);
  });
});
