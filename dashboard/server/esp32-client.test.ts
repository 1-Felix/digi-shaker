import { beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import type { ServerWebSocket } from "bun";
import type { Esp32Status } from "./esp32-client";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "shaker-test-"));
const { default: db, saveConfig, getLastConfig, getRecentAverage } = await import("./db");
const { Esp32Client } = await import("./esp32-client");

const saved = { center: 60, amplitude: 10, frequency: 8, shakeDuration: 30, restDuration: 10 };
const trial = { ...saved, amplitude: 15, frequency: 7, shakeDuration: 60, restDuration: 30 };
const start = { type: "command", action: "start" };
const stop = { type: "command", action: "stop" };

beforeEach(() => {
  db.exec("DELETE FROM sessions; DELETE FROM calibrations");
  saveConfig(saved);
  setSystemTime();
});

async function until(condition: () => boolean) {
  for (let i = 0; i < 400; i++) {
    if (condition()) return;
    await Bun.sleep(5);
  }
  throw new Error("timed out");
}

/** A WebSocket server in place of the ESP32, and a client connected to it. */
async function connect(maxSilenceMs?: number) {
  const received: Array<Record<string, unknown>> = [];
  let socket: ServerWebSocket<unknown> | null = null;
  const server = Bun.serve({
    port: 0,
    fetch: (req, s) => (s.upgrade(req) ? undefined : new Response(null, { status: 400 })),
    websocket: {
      open(ws) { socket = ws; },
      message(_, message) { received.push(JSON.parse(String(message))); },
      close() { socket = null; },
    },
  });
  const client = new Esp32Client("localhost", server.port, maxSilenceMs);
  let statuses = 0;
  client.onStatus(() => statuses++);
  client.connect();
  await until(() => client.isConnected && received.some((m) => m.type === "config"));
  const greeting = received.splice(0);

  return {
    client,
    received,
    /** What the ESP32 received when the client connected. */
    greeting,
    async report(state: Esp32Status["state"], uptimeMs: number, stepCount = 0) {
      const before = statuses;
      const status: Esp32Status = {
        type: "status", state, stepCount, cycleCount: 0, angle: 60, uptimeMs, params: saved,
      };
      socket!.send(JSON.stringify(status));
      await until(() => statuses > before);
    },
    async drop() {
      socket!.close();
      await until(() => !client.isConnected);
    },
  };
}

test("reports each connection change once", async () => {
  const { client, drop } = await connect();
  const changes: boolean[] = [];
  client.onConnectionChange((connected) => changes.push(connected));
  await drop();
  await until(() => client.isConnected);
  expect(changes).toEqual([false, true]);
});

test("reconnects when the ESP32 goes silent without closing the connection", async () => {
  const { client, report } = await connect(300);
  const changes: boolean[] = [];
  client.onConnectionChange((connected) => changes.push(connected));

  for (let i = 0; i < 4; i++) {
    await Bun.sleep(100);
    await report("idle", 1000 + i);
  }
  expect(changes).toEqual([]);

  await until(() => changes.length === 2);
  expect(changes).toEqual([false, true]);
});

test("resumes a shake after a short reboot, but not after the shaker was gone for minutes", async () => {
  const { client, received, report } = await connect();
  const settle = async () => {
    client.sendTuneAngle(1);
    await until(() => received.some((m) => m.type === "tune"));
    return received.splice(0);
  };

  await report("shaking", 9000);
  setSystemTime(new Date(Date.now() + 40_000));
  await report("idle", 100);
  expect(await settle()).toContainEqual(start);

  await report("shaking", 9000);
  setSystemTime(new Date(Date.now() + 90_000));
  await report("idle", 100);
  expect(await settle()).not.toContainEqual(start);
});

test("a stop that gets lost with the connection is sent again and prevents a resume", async () => {
  const { client, received, report, drop } = await connect();
  await report("shaking", 9000);
  await drop();
  client.sendCommand("stop");
  await until(() => received.length >= 2);
  expect(received.splice(0)).toEqual([stop, { type: "config", params: saved }]);

  await report("idle", 100);
  client.sendTuneAngle(1);
  await until(() => received.some((m) => m.type === "tune"));
  expect(received).not.toContainEqual(start);

  await drop();
  received.length = 0;
  await until(() => received.length >= 1);
  expect(received).toEqual([{ type: "config", params: saved }]);
});

describe("a trial", () => {
  test("sends its settings without saving them, and ends with the saved ones", async () => {
    const { client, received } = await connect();

    client.beginTrial(trial);
    await until(() => received.length === 1);
    expect(received).toEqual([{ type: "config", params: trial }]);
    expect(getLastConfig()).toEqual(saved);

    client.endTrial();
    await until(() => received.length === 2);
    expect(received[1]).toEqual({ type: "config", params: saved });
  });

  test("stays idle after a reboot, unlike a normal shake", async () => {
    const { client, received, report } = await connect();

    await report("shaking", 9000);
    await report("idle", 100);
    await until(() => received.length === 2);
    expect(received).toEqual([{ type: "config", params: saved }, start]);

    received.length = 0;
    client.beginTrial(trial);
    await report("shaking", 9000);
    await report("idle", 100);
    client.sendTuneAngle(1);
    await until(() => received.some((m) => m.type === "tune"));
    expect(received).not.toContainEqual(start);
  });

  test("does not count in the recent average", async () => {
    const { client, report } = await connect();
    const minuteLater = () => setSystemTime(new Date(Date.now() + 60_000));

    client.beginTrial(trial);
    await report("idle", 1000, 0);
    await report("shaking", 1500, 0);
    minuteLater();
    await report("resting", 61_500, 420);
    client.endTrial();
    await report("idle", 62_000, 420);
    expect(getRecentAverage()).toBeNull();

    await report("shaking", 62_500, 420);
    minuteLater();
    await report("resting", 122_500, 900);
    expect(getRecentAverage()?.shakesPerMin).toBeCloseTo(360);
  });

  test("that ends while the ESP32 is offline is stopped on reconnect", async () => {
    const { client, received, report, drop } = await connect();

    client.beginTrial(trial);
    await report("shaking", 9000);
    await drop();
    client.endTrial();
    received.length = 0;
    await until(() => received.length >= 2);
    expect(received).toEqual([stop, { type: "config", params: saved }]);

    await report("idle", 100);
    client.sendTuneAngle(1);
    await until(() => received.some((m) => m.type === "tune"));
    expect(received).not.toContainEqual(start);

    await report("shaking", 9000);
    await report("idle", 100);
    await until(() => received.some((m) => m.action === "start"));
  });

  test("that a server restart interrupted is stopped on connect, once", async () => {
    const { client, report } = await connect();
    client.beginTrial(trial);
    await report("idle", 1000);
    await report("shaking", 1500);

    const restarted = await connect();
    expect(restarted.greeting).toEqual([stop, { type: "config", params: saved }]);

    const restartedAgain = await connect();
    expect(restartedAgain.greeting).toEqual([{ type: "config", params: saved }]);
  });
});
