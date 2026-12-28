import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "shaker-test-"));
const { default: db, saveConfig, insertCalibration, getCalibrationHistory } = await import("./db");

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
