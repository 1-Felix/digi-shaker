// Stands in for the ESP32 so the dashboard can run without hardware.
//
//   bun scripts/fake-esp32.ts                      # port 8181, real time
//   SPEED=20 bun scripts/fake-esp32.ts             # 20 times faster
//   ESP32_HOST=localhost ESP32_PORT=8181 bun server/index.ts
//
// It follows firmware/src/main.cpp and adds a made-up Digivice that registers
// some of the oscillations. GET / returns the Digivice's step count. POST
// /reboot restarts the fake device with the reset reason "brownout".
import type { ServerWebSocket } from "bun";

const PORT = Number(process.env.PORT ?? 8181);
const SPEED = Number(process.env.SPEED ?? 1);
const TICK_MS = 5;
const STATUS_INTERVAL_MS = 500;

type State = "idle" | "shaking" | "resting" | "tuning";

const boot = () => ({
  state: "idle" as State,
  stateStartMs: 0,
  stepCount: 0,
  cycleCount: 0,
  angle: 60,
  lastSign: 0,
  shakenMs: 0,
  params: { center: 60, amplitude: 60, frequency: 4, shakeDuration: 30, restDuration: 5 },
});

let device = boot();
let resetReason = process.env.RESET_REASON ?? "poweron";
let bootedAt = performance.now();
let digiviceSteps = 0;
const clients = new Set<ServerWebSocket<unknown>>();

const uptimeMs = () => (performance.now() - bootedAt) * SPEED;

function registeredShare(amplitude: number, frequency: number): number {
  const reached = Math.min(amplitude, 420 / (4 * frequency));
  const drive = Math.log(reached) + 1.2 * Math.log(frequency);
  return 0.62 / (1 + Math.exp((4.3 - drive) / 0.3));
}

function enter(state: State) {
  device.state = state;
  device.stateStartMs = uptimeMs();
  if (state === "shaking") {
    device.lastSign = 0;
    device.shakenMs = 0;
    device.cycleCount++;
  } else if (state !== "tuning") {
    device.angle = device.params.center;
  }
}

function tick() {
  const { params } = device;
  const now = uptimeMs();
  const elapsed = now - device.stateStartMs;
  if (device.state === "resting" && elapsed >= params.restDuration * 1000) enter("shaking");
  if (device.state !== "shaking") return;

  // Replay the time since the last tick in small steps, so a high SPEED does not
  // skip oscillations
  const end = Math.min(elapsed, params.shakeDuration * 1000);
  for (; device.shakenMs <= end; device.shakenMs += TICK_MS) {
    const sin = Math.sin(2 * Math.PI * params.frequency * (device.shakenMs / 1000));
    const sign = sin >= 0 ? 1 : -1;
    if (device.lastSign < 0 && sign > 0) {
      device.stepCount++;
      if (Math.random() < registeredShare(params.amplitude, params.frequency)) digiviceSteps++;
    }
    device.lastSign = sign;
    device.angle = Math.trunc(Math.min(Math.max(params.center + params.amplitude * sin, 0), 180));
  }
  if (elapsed >= params.shakeDuration * 1000) enter("resting");
}

function handle(message: any) {
  if (message.type === "config") Object.assign(device.params, message.params);
  if (message.type === "tune" && device.state === "tuning") device.angle = message.angle;
  if (message.type !== "command") return;
  if (message.action === "start") enter("shaking");
  if (message.action === "stop") enter("idle");
  if (message.action === "tune") enter("tuning");
  if (message.action === "resetCount") device.stepCount = device.cycleCount = 0;
}

setInterval(tick, TICK_MS);
setInterval(() => {
  const { state, stepCount, cycleCount, angle, params } = device;
  const status = JSON.stringify({
    type: "status", state, stepCount, cycleCount, angle, uptimeMs: Math.round(uptimeMs()), resetReason, params,
  });
  for (const client of clients) client.send(status);
}, STATUS_INTERVAL_MS / SPEED);

Bun.serve({
  port: PORT,
  fetch(req, server) {
    if (server.upgrade(req)) return;
    if (req.method === "POST" && new URL(req.url).pathname === "/reboot") {
      device = boot();
      resetReason = "brownout";
      bootedAt = performance.now();
      for (const client of clients) client.close();
      return new Response("rebooted\n");
    }
    return Response.json({ digiviceSteps });
  },
  websocket: {
    open(ws) { clients.add(ws); },
    message(_, message) { handle(JSON.parse(String(message))); },
    close(ws) { clients.delete(ws); },
  },
});
console.log(`Fake ESP32 on ws://localhost:${PORT}, ${SPEED}x speed`);
