import { createSignal } from "solid-js";

export interface ShakeParams {
  center: number;
  amplitude: number;
  frequency: number;
  shakeDuration: number;
  restDuration: number;
}

export interface EncounterInfo {
  probability: number;
  estimatedShakesRemaining: number | null;
}

export interface ShakerStatus {
  type: "status";
  state: "idle" | "shaking" | "resting" | "tuning";
  stepCount: number;
  cycleCount: number;
  angle: number;
  uptimeMs: number;
  resetReason?: string;
  params: ShakeParams;
  encounter: EncounterInfo;
  calibrationRatio: number;
  calibrationSource: "config" | "global" | "none";
  calibratedStepCount: number;
  battle: { heardAt: number; resetInMs: number | null; savedSteps: number | null } | null;
  esp32Connected: boolean;
}

export interface DailyHistory {
  date: string;
  sessionCount: number;
  totalShakes: number;
  encounters: Array<{ occurredAt: string; shakeCount: number }>;
}

export interface CalibrationSample {
  id: number;
  createdAt: string;
  oscillationCount: number;
  actualSteps: number;
  ratio: number;
  centerAngle: number;
  amplitude: number;
  frequency: number;
  shakingDurationS: number | null;
}

export interface ConfigEfficiency {
  centerAngle: number;
  amplitude: number;
  frequency: number;
  avgRatio: number;
  throughput: number;
  throughputMeasured: boolean;
  sampleCount: number;
  samples: CalibrationSample[];
}

export interface CalibrationData {
  ratio: number;
  source: "config" | "global" | "none";
  sampleCount: number;
  history: ConfigEfficiency[];
}

export interface Setting {
  amplitude: number;
  frequency: number;
}

export interface Estimate extends Setting {
  stepsPerMin: number;
  uncertainty: number;
}

export interface SmartTuneState {
  phase: "off" | "ready" | "preparing" | "shaking" | "pausing" | "paused" | "reading";
  recent: { shakesPerMin: number; stepsPerMin: number } | null;
  current: Estimate | null;
  best: Estimate | null;
  next: Estimate | null;
  worthwhile: boolean;
  repeat: Estimate | null;
  trial: Setting & {
    digiviceStart: number;
    startSteps: number | null;
    expectedOscillations: number;
    oscillations: number;
    usable: boolean;
  } | null;
  digiviceCount: { steps: number; outdated: boolean } | null;
  previous: Setting | null;
  notice: string | null;
}

// --- Signals ---
const [status, setStatus] = createSignal<ShakerStatus | null>(null);
const [backendConnected, setBackendConnected] = createSignal(false);
const [esp32Connected, setEsp32Connected] = createSignal(false);
const [history, setHistory] = createSignal<DailyHistory[]>([]);
const [calibrationData, setCalibrationData] = createSignal<CalibrationData | null>(null);
const [savedConfig, setSavedConfig] = createSignal<ShakeParams | null>(null);
const [smartTune, setSmartTune] = createSignal<SmartTuneState | null>(null);
const [trackedShakingDuration, setTrackedShakingDuration] = createSignal<number | null>(null);

export interface Toast {
  id: number;
  message: string;
  type: "success" | "error" | "info";
}
const [toasts, setToasts] = createSignal<Toast[]>([]);
let toastId = 0;

export function addToast(message: string, type: Toast["type"] = "info") {
  const id = ++toastId;
  setToasts((prev) => [...prev, { id, message, type }]);
  setTimeout(() => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, 3000);
}

export function dismissToast(id: number) {
  setToasts((prev) => prev.filter((t) => t.id !== id));
}

let socket: WebSocket | null = null;

function connect() {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  const url = `${protocol}//${window.location.host}/ws`;
  socket = new WebSocket(url);

  socket.addEventListener("open", () => {
    setBackendConnected(true);
    addToast("Connected to dashboard", "success");
    socket?.send(JSON.stringify({ type: "history", days: 14 }));
    socket?.send(JSON.stringify({ type: "getCalibration" }));
  });

  socket.addEventListener("message", (event) => {
    try {
      const data = JSON.parse(event.data);

      if (data.type === "status") {
        setStatus(data);
        setEsp32Connected(data.esp32Connected);
      } else if (data.type === "connection") {
        setEsp32Connected(data.esp32Connected);
        if (!data.esp32Connected) {
          addToast("ESP32 disconnected", "error");
        }
      } else if (data.type === "history") {
        setHistory(data.data);
      } else if (data.type === "calibrationUpdate") {
        setCalibrationData(data);
      } else if (data.type === "calibrationStopped") {
        setTrackedShakingDuration(data.shakingDurationS);
      } else if (data.type === "savedConfig") {
        setSavedConfig(data.params);
      } else if (data.type === "smartTune") {
        setSmartTune(data);
      } else if (data.type === "error") {
        addToast(data.message, "error");
      }
    } catch {
      // ignore
    }
  });

  socket.addEventListener("close", () => {
    setBackendConnected(false);
    setEsp32Connected(false);
    addToast("Disconnected from dashboard", "error");
    socket = null;
    setTimeout(connect, 2000);
  });

  socket.addEventListener("error", () => {
    // close will fire
  });
}

// --- Send helpers ---

function send(data: Record<string, unknown>): boolean {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(data));
    return true;
  }
  addToast("Not connected", "error");
  return false;
}

export function sendCommand(action: string) {
  if (send({ type: "command", action })) {
    const labels: Record<string, string> = {
      start: "Starting shaker",
      stop: "Stopping shaker",
      tune: "Entering tuning mode",
      resetCount: "Counter reset",
    };
    addToast(labels[action] ?? `Command: ${action}`, "success");
  }
}

export function sendConfig(params: ShakeParams) {
  send({ type: "config", params });
}

export function sendTuneAngle(angle: number) {
  send({ type: "tune", angle });
}

export function resetCount() {
  sendCommand("resetCount");
}

/** Stops the countdown that would save a detected encounter and reset the count. */
export function keepCount() {
  if (send({ type: "keepCount" })) addToast("The count stays", "info");
}

export function requestHistory(days = 14) {
  send({ type: "history", days });
}

export function startCalibrationTracking() {
  send({ type: "startCalibration" });
  setTrackedShakingDuration(null);
}

export function stopCalibrationTracking() {
  send({ type: "stopCalibration" });
}

export function submitCalibration(oscillationCount: number, actualSteps: number, shakingDurationS?: number) {
  if (send({ type: "calibration", oscillationCount, actualSteps, shakingDurationS })) {
    addToast("Calibration saved", "success");
  }
}

export function requestCalibration() {
  send({ type: "getCalibration" });
}

export function deleteCalibrationSample(id: number) {
  if (send({ type: "deleteCalibration", id })) {
    addToast("Sample deleted", "info");
  }
}

type SmartTuneAction = "start" | "tooRough" | "resume" | "finishEarly" | "discard" | "finish" | "cancel" | "undo";

export function sendSmartTune(action: SmartTuneAction) {
  if (!send({ type: "smartTune", action })) return;
  if (action === "finish") addToast("Best setting saved", "success");
  if (action === "undo") addToast("Previous setting restored", "success");
}

export function runTrial(digiviceStart: number, repeat: boolean) {
  send({ type: "smartTune", action: "runTrial", digiviceStart, repeat });
}

export function submitTrial(digiviceStart: number, digiviceEnd: number) {
  if (send({ type: "smartTune", action: "submit", digiviceStart, digiviceEnd })) {
    addToast("Step count saved", "success");
  }
}

/** True from the start of a trial until its shaking is over, pauses included. */
export function trialRunning() {
  return ["preparing", "shaking", "pausing", "paused"].includes(smartTune()?.phase ?? "off");
}

// Initialize on import
connect();

export {
  status, backendConnected, esp32Connected, history, toasts, calibrationData, trackedShakingDuration,
  savedConfig, smartTune,
};
