import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import { Esp32Client } from "./esp32-client";
import { BattleWatch } from "./battle";
import { getEncounterInfo } from "./encounter";
import { SmartTune } from "./smart-tune";
import {
  getHistory, insertCalibration, deleteCalibration, getCalibrationRatio, getCalibrationHistory,
  getLastConfig, getObservations, getRecentAverage,
} from "./db";
import type { ServerWebSocket } from "bun";

const PORT = Number(process.env.PORT ?? 3000);
const ESP32_HOST = process.env.ESP32_HOST ?? "digi-shaker.local";
const ESP32_PORT = Number(process.env.ESP32_PORT ?? 81);

// --- ESP32 client ---
const esp32 = new Esp32Client(ESP32_HOST, ESP32_PORT);
esp32.connect();

// --- Browser WebSocket clients ---
const browserClients = new Set<ServerWebSocket<unknown>>();

function broadcast(message: object) {
  const json = JSON.stringify(message);
  for (const client of browserClients) {
    client.send(json);
  }
}

// --- Calibration tracking per client ---
interface CalibrationState {
  shakingMs: number;
  lastShakingStart: number | null;
  lastState: string | null;
}

const calibrationTracking = new Map<ServerWebSocket<unknown>, CalibrationState>();

const battle = new BattleWatch();

// Relay ESP32 status to all browser clients with encounter enrichment
esp32.onStatus((status) => {
  // Update shaking duration for active calibration runs
  for (const [, cal] of calibrationTracking) {
    const now = Date.now();
    if (cal.lastState === "shaking" && status.state !== "shaking") {
      // Transitioned away from shaking — accumulate elapsed
      if (cal.lastShakingStart !== null) {
        cal.shakingMs += now - cal.lastShakingStart;
        cal.lastShakingStart = null;
      }
    } else if (cal.lastState !== "shaking" && status.state === "shaking") {
      // Transitioned into shaking — start timing
      cal.lastShakingStart = now;
    }
    cal.lastState = status.state;
  }

  const calibration = getCalibrationRatio(
    status.params.center, status.params.amplitude, status.params.frequency,
  );
  const calibratedStepCount = Math.round(status.stepCount * calibration.ratio);
  if (battle.onStatus(status, Date.now())) saveBattle(calibratedStepCount);
  broadcast({
    ...status,
    encounter: getEncounterInfo(calibratedStepCount),
    calibrationRatio: calibration.ratio,
    calibrationSource: calibration.source,
    calibratedStepCount,
    battle: battle.view(Date.now()),
    esp32Connected: esp32.isConnected,
  });
});

function saveBattle(steps: number) {
  esp32.sendResetCount();
  battle.saved(steps);
}

function connectionMessage() {
  return { type: "connection", esp32Connected: esp32.isConnected };
}

esp32.onConnectionChange(() => broadcast(connectionMessage()));

// db.ts creates the config row when it opens the database
const savedConfig = () => getLastConfig()!;

// --- Smart tuning ---
let trialWasRunning = false;
const smartTune = new SmartTune(
  esp32,
  { getConfig: savedConfig, getObservations, insertCalibration },
  () => {
    broadcast(smartTuneMessage());
    // The sliders showed the trial settings
    if (trialWasRunning && !smartTune.trialRunning) broadcast(savedConfigMessage());
    trialWasRunning = smartTune.trialRunning;
  },
);
let lastState: string | null = null;
esp32.onStatus((status) => {
  smartTune.onStatus(status);
  // The end of a shake changes the recent average
  if (lastState === "shaking" && status.state !== "shaking") broadcast(smartTuneMessage());
  lastState = status.state;
});

function smartTuneMessage() {
  return { type: "smartTune", recent: getRecentAverage(), ...smartTune.view() };
}

/** The sliders follow this message, except during a trial, when they follow the status. */
function savedConfigMessage() {
  return { type: "savedConfig", params: savedConfig() };
}

function calibrationMessage() {
  const { center, amplitude, frequency } = savedConfig();
  return {
    type: "calibrationUpdate",
    ...getCalibrationRatio(center, amplitude, frequency),
    history: getCalibrationHistory(),
  };
}

const ESP32_OFFLINE = "ESP32 not connected";
const STOP_WHEN_BACK = "ESP32 not connected. The shaker will be stopped when it reconnects.";
const TRIAL_RUNNING = "A tuning trial is running. Stop it first.";

function sendError(ws: ServerWebSocket<unknown>, message: string) {
  ws.send(JSON.stringify({ type: "error", message }));
}

function resumeTrial() {
  // Going on before the countdown ends must not lose the encounter
  if (battle.isCounting) {
    esp32.sendResetCount();
    battle.clear();
  }
  smartTune.resume();
}

function handleSmartTune(
  ws: ServerWebSocket<unknown>,
  data: { action?: unknown; repeat?: unknown; digiviceStart?: unknown; digiviceEnd?: unknown },
) {
  const count = (value: unknown) => (typeof value === "number" ? value : NaN);
  switch (data.action) {
    case "start": smartTune.start(); break;
    case "runTrial": {
      const refusal = esp32.isConnected
        ? smartTune.runTrial(count(data.digiviceStart), data.repeat === true ? "repeat" : "next")
        : ESP32_OFFLINE;
      if (refusal) sendError(ws, refusal);
      break;
    }
    case "tooRough": smartTune.tooRough(); break;
    case "resume":
      if (esp32.isConnected) resumeTrial();
      else sendError(ws, ESP32_OFFLINE);
      break;
    case "finishEarly": smartTune.finishEarly(); break;
    case "discard": smartTune.discard(); break;
    case "cancel": smartTune.cancel(); break;
    case "submit": {
      const refusal = smartTune.submit(count(data.digiviceStart), count(data.digiviceEnd));
      if (refusal) sendError(ws, refusal);
      else broadcast(calibrationMessage());
      break;
    }
    case "finish":
      smartTune.finish();
      broadcast(savedConfigMessage());
      broadcast(calibrationMessage());
      break;
    case "undo":
      smartTune.undo();
      broadcast(savedConfigMessage());
      broadcast(calibrationMessage());
      break;
  }
}

// --- Hono app ---
const app = new Hono();

// REST endpoint for history
app.get("/api/history", (c) => {
  const days = Number(c.req.query("days") ?? 14);
  return c.json(getHistory(days));
});

// Serve static SolidJS build
app.use("/*", serveStatic({ root: "./dist/public" }));

// SPA fallback
app.get("*", serveStatic({ path: "./dist/public/index.html" }));

// --- Start server with WebSocket upgrade ---
const server = Bun.serve({
  port: PORT,
  fetch(req, server) {
    const url = new URL(req.url);

    // WebSocket upgrade for /ws
    if (url.pathname === "/ws") {
      if (server.upgrade(req)) return;
      return new Response("WebSocket upgrade failed", { status: 400 });
    }

    // Delegate to Hono
    return app.fetch(req);
  },
  websocket: {
    open(ws) {
      browserClients.add(ws);
      console.log(`[WS] Browser connected (${browserClients.size} total)`);

      // Send current connection status
      ws.send(JSON.stringify(connectionMessage()));
      ws.send(JSON.stringify(savedConfigMessage()));
      ws.send(JSON.stringify(smartTuneMessage()));
    },
    message(ws, message) {
      try {
        const data = JSON.parse(String(message));

        switch (data.type) {
          case "command":
            if (data.action === "start" && smartTune.trialRunning && !smartTune.trialPaused) {
              sendError(ws, TRIAL_RUNNING);
              return;
            }
            if (data.action === "tune") smartTune.abortTrial();
            // An encounter marked by hand is a battle that interrupts the trial
            if (data.action === "stop" || data.action === "resetCount") smartTune.pause();
            if (!esp32.isConnected) {
              if (data.action === "stop") esp32.sendCommand("stop");
              sendError(ws, data.action === "stop" ? STOP_WHEN_BACK : ESP32_OFFLINE);
              return;
            }
            if (data.action === "resetCount") {
              esp32.sendResetCount();
              battle.clear();
            } else if (data.action === "start" && smartTune.trialPaused) {
              resumeTrial();
            } else {
              // Starting again before the countdown ends must not carry the old count over.
              if (data.action === "start" && battle.isCounting) esp32.sendResetCount();
              esp32.sendCommand(data.action);
            }
            break;
          case "battle":
            battle.heard(Date.now());
            smartTune.battleHeard();
            break;
          case "keepCount":
            battle.keepCount();
            break;
          case "config":
            if (smartTune.trialRunning) {
              sendError(ws, TRIAL_RUNNING);
              ws.send(JSON.stringify(savedConfigMessage()));
              return;
            }
            if (!esp32.isConnected) {
              sendError(ws, ESP32_OFFLINE);
              return;
            }
            esp32.sendConfig(data.params);
            broadcast(calibrationMessage());
            broadcast(smartTuneMessage());
            break;
          case "smartTune":
            handleSmartTune(ws, data);
            break;
          case "tune":
            if (smartTune.trialRunning) {
              sendError(ws, TRIAL_RUNNING);
              return;
            }
            if (!esp32.isConnected) {
              sendError(ws, ESP32_OFFLINE);
              return;
            }
            esp32.sendTuneAngle(data.angle);
            break;
          case "history":
            ws.send(JSON.stringify({
              type: "history",
              data: getHistory(data.days ?? 14),
            }));
            break;
          case "startCalibration": {
            calibrationTracking.set(ws, {
              shakingMs: 0,
              lastShakingStart: null,
              lastState: null,
            });
            break;
          }
          case "stopCalibration": {
            const cal = calibrationTracking.get(ws);
            let shakingDurationS = 0;
            if (cal) {
              // Finalize any in-progress shaking interval
              if (cal.lastShakingStart !== null) {
                cal.shakingMs += Date.now() - cal.lastShakingStart;
              }
              shakingDurationS = Math.round(cal.shakingMs / 1000 * 10) / 10;
              calibrationTracking.delete(ws);
            }
            ws.send(JSON.stringify({
              type: "calibrationStopped",
              shakingDurationS,
            }));
            break;
          }
          case "calibration": {
            const params = esp32.lastParams;
            if (!params) {
              sendError(ws, "No ESP32 params available");
              return;
            }
            insertCalibration(
              data.oscillationCount, data.actualSteps,
              params.center, params.amplitude, params.frequency,
              data.shakingDurationS,
            );
            ws.send(JSON.stringify(calibrationMessage()));
            broadcast(smartTuneMessage());
            break;
          }
          case "getCalibration":
            ws.send(JSON.stringify(calibrationMessage()));
            break;
          case "deleteCalibration":
            deleteCalibration(data.id);
            ws.send(JSON.stringify(calibrationMessage()));
            broadcast(smartTuneMessage());
            break;
        }
      } catch {
        // ignore malformed messages
      }
    },
    close(ws) {
      browserClients.delete(ws);
      calibrationTracking.delete(ws);
      console.log(`[WS] Browser disconnected (${browserClients.size} total)`);
    },
  },
});

console.log(`[SERVER] Dashboard running on http://localhost:${server.port}`);
console.log(`[SERVER] ESP32 target: ws://${ESP32_HOST}:${ESP32_PORT}`);
