import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "shaker-test-"));
const { default: db, recordSessionStart, recordSessionEnd, getHistory } = await import("./db");

// Bun shares ./db, and its database, between test files
beforeEach(() => db.exec("DELETE FROM sessions"));

describe("getHistory", () => {
  test("crash sessions with reset counters do not produce negative totals", () => {
    const params = { center: 60, amplitude: 15, frequency: 7, shakeDuration: 60, restDuration: 2 };

    const good = recordSessionStart(100, params);
    recordSessionEnd(good, 350, 30);

    // ESP32 rebooted mid-shake: counter reset to 0 before the session closed
    const crashed = recordSessionStart(3236, params);
    recordSessionEnd(crashed, 0, 13);

    const history = getHistory(14);
    expect(history.length).toBe(1);
    expect(history[0].totalShakes).toBe(250);
  });
});
