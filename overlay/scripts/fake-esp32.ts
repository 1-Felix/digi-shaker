// Stands in for the ESP32: same WebSocket messages, state changes and step rate as firmware/src/main.cpp.
type State = "idle" | "shaking" | "resting" | "tuning";

const port = Number(process.env.PORT ?? 8181);
const params = { center: 60, amplitude: 60, frequency: 4, shakeDuration: 30, restDuration: 5 };
const bootedAt = Date.now();
let state: State = "idle";
let stateSince = Date.now();
let stepCount = 0;
let cycleCount = 0;
let stepsAtCycleStart = 0;

function enter(next: State) {
  state = next;
  stateSince = Date.now();
  if (next === "shaking") {
    cycleCount++;
    stepsAtCycleStart = stepCount;
  }
}

function tick() {
  const elapsedS = (Date.now() - stateSince) / 1000;
  if (state === "shaking") {
    stepCount = stepsAtCycleStart + Math.floor(Math.min(elapsedS, params.shakeDuration) * params.frequency);
    if (elapsedS >= params.shakeDuration) enter("resting");
  } else if (state === "resting" && elapsedS >= params.restDuration) {
    enter("shaking");
  }
}

const server = Bun.serve({
  port,
  fetch: (req, server) => (server.upgrade(req) ? undefined : new Response("WebSocket only", { status: 426 })),
  websocket: {
    open: (ws) => ws.subscribe("status"),
    message(_, raw) {
      const message = JSON.parse(String(raw));
      console.log(JSON.stringify(message));
      if (message.type === "config") Object.assign(params, message.params);
      if (message.type !== "command") return;
      tick();
      if (message.action === "start") enter("shaking");
      if (message.action === "stop") enter("idle");
      if (message.action === "tune") enter("tuning");
      if (message.action === "resetCount") stepCount = stepsAtCycleStart = cycleCount = 0;
    },
  },
});

setInterval(() => {
  tick();
  const uptimeMs = Date.now() - bootedAt;
  server.publish("status", JSON.stringify({
    type: "status", state, stepCount, cycleCount, angle: params.center, uptimeMs, resetReason: "poweron", params,
  }));
}, 500);

console.log(`Fake ESP32 on ws://localhost:${server.port}`);
