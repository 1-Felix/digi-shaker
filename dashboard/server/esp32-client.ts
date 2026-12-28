import type { ShakeParams } from "./db";
import { closeInterruptedTrial, getLastConfig, saveConfig, recordSessionStart, recordSessionEnd, recordEncounter } from "./db";
import { isReboot, shouldAutoResume, ResumeRateLimiter } from "./auto-resume";

/** After a longer silence someone may have unplugged the shaker and be handling it. */
const MAX_RESUME_GAP_MS = 60_000;

type StatusHandler = (status: Esp32Status) => void;
type ConnectionHandler = (connected: boolean) => void;

// "ending" lasts from endTrial() until the shaker is seen to stand still. Until
// then its shakes still belong to the trial.
type TrialState = "none" | "running" | "ending";

export interface Esp32Status {
  type: "status";
  state: "idle" | "shaking" | "resting" | "tuning";
  stepCount: number;
  cycleCount: number;
  angle: number;
  uptimeMs: number;
  resetReason?: string;
  params: ShakeParams;
}

export class Esp32Client {
  private ws: WebSocket | null = null;
  private reconnectDelay = 1000;
  private maxReconnectDelay = 30000;
  private statusHandlers: StatusHandler[] = [];
  private connectionHandlers: ConnectionHandler[] = [];
  private connected = false;
  private lastState: string | null = null;
  private lastShakeCount = 0;
  private lastUptimeMs: number | null = null;
  private _lastParams: ShakeParams | null = null;
  private activeSessionId: number | null = null;
  private sessionStartCount = 0;
  private sessionStartTime = 0;
  private resumeLimiter = new ResumeRateLimiter();
  private trial: TrialState = "none";
  /** True from a stop until the shaker is seen to stand still, because a lost connection can lose the stop. */
  private stopPending: boolean;
  private lastStatusAtMs = 0;
  private silenceTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private host: string, private port = 81, private maxSilenceMs = 5000) {
    // A server that restarts during a trial still has to stop the shaker
    this.stopPending = closeInterruptedTrial();
  }

  get isConnected() {
    return this.connected;
  }

  get lastParams() {
    return this._lastParams;
  }

  onStatus(handler: StatusHandler) {
    this.statusHandlers.push(handler);
  }

  onConnectionChange(handler: ConnectionHandler) {
    this.connectionHandlers.push(handler);
  }

  connect() {
    const url = `ws://${this.host}:${this.port}`;
    console.log(`[ESP32] Connecting to ${url}`);

    try {
      this.ws = new WebSocket(url);
    } catch {
      console.error(`[ESP32] Failed to create WebSocket to ${url}`);
      this.scheduleReconnect();
      return;
    }

    this.ws.addEventListener("open", () => {
      console.log("[ESP32] Connected");
      this.setConnected(true);
      this.reconnectDelay = 1000;
      this.expectStatus();

      if (this.stopPending) this.sendCommand("stop");

      // Resend last-known config
      const config = getLastConfig();
      if (config) {
        this.sendConfig(config);
        console.log("[ESP32] Resent last-known config");
      }
    });

    this.ws.addEventListener("message", (event) => {
      try {
        const data = JSON.parse(String(event.data));
        if (data.type === "status") {
          this.expectStatus();
          this.handleStatusUpdate(data);
          for (const handler of this.statusHandlers) {
            handler(data);
          }
        }
      } catch {
        // ignore malformed messages
      }
    });

    this.ws.addEventListener("close", () => {
      console.log("[ESP32] Disconnected");
      clearTimeout(this.silenceTimer);
      this.setConnected(false);
      this.ws = null;
      this.scheduleReconnect();
    });

    this.ws.addEventListener("error", () => {
      // close event will fire after this
    });
  }

  send(message: Record<string, unknown>) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(message));
    return true;
  }

  sendCommand(action: string) {
    if (action === "stop") this.stopPending = true;
    if (action === "start") {
      this.stopPending = false;
      if (this.trial === "ending") this.trial = "none";
    }
    return this.send({ type: "command", action });
  }

  sendConfig(params: ShakeParams) {
    saveConfig(params);
    return this.send({ type: "config", params });
  }

  /** Sends trial settings without saving them, so any fallback restores the user's own. */
  beginTrial(params: ShakeParams) {
    this.trial = "running";
    return this.send({ type: "config", params });
  }

  endTrial() {
    this.trial = "ending";
    this.stopPending = true;
    const config = getLastConfig();
    if (config) this.sendConfig(config);
  }

  sendTuneAngle(angle: number) {
    return this.send({ type: "tune", angle });
  }

  sendResetCount() {
    recordEncounter(this.lastShakeCount);
    return this.sendCommand("resetCount");
  }

  /** A crashed ESP32 does not close its connection. It only stops sending statuses. */
  private expectStatus() {
    clearTimeout(this.silenceTimer);
    this.silenceTimer = setTimeout(() => {
      console.log(`[ESP32] No status for ${this.maxSilenceMs / 1000}s, dropping the connection`);
      this.ws?.terminate();
    }, this.maxSilenceMs);
  }

  private setConnected(connected: boolean) {
    if (connected === this.connected) return;
    this.connected = connected;
    for (const handler of this.connectionHandlers) handler(connected);
  }

  private handleStatusUpdate(status: Esp32Status) {
    // Track state transitions for session recording
    const prevState = this.lastState;
    const prevShakeCount = this.lastShakeCount;
    const prevUptimeMs = this.lastUptimeMs;
    const silentMs = Date.now() - this.lastStatusAtMs;
    this.lastState = status.state;
    this.lastShakeCount = status.stepCount;
    this.lastUptimeMs = status.uptimeMs;
    this.lastStatusAtMs = Date.now();
    this._lastParams = status.params;

    // Session started: idle/resting → shaking
    if (status.state === "shaking" && prevState !== "shaking" && prevState !== null) {
      this.sessionStartCount = status.stepCount;
      this.sessionStartTime = Date.now();
      this.activeSessionId = recordSessionStart(
        this.sessionStartCount, status.params, this.trial !== "none",
      );
    }

    // Session ended: shaking → resting/idle
    if (prevState === "shaking" && status.state !== "shaking" && this.activeSessionId !== null) {
      const durationS = Math.round((Date.now() - this.sessionStartTime) / 1000);
      // A reboot (or counter reset) mid-session reports fewer steps than we
      // already saw — keep the last count observed before the drop
      const endCount = Math.max(status.stepCount, prevShakeCount);
      recordSessionEnd(this.activeSessionId, endCount, durationS);
      this.activeSessionId = null;
    }

    // The firmware boots into idle after a crash and nothing on-device
    // resumes the shake, so the dashboard restarts it (rate-limited)
    if (isReboot(prevUptimeMs, status.uptimeMs)) {
      const reason = status.resetReason ? ` (reset reason: ${status.resetReason})` : "";
      if (!shouldAutoResume(prevState, status.state)) {
        console.log(`[ESP32] Reboot detected${reason}, no shake to resume (was ${prevState ?? "unknown"})`);
      } else if (this.trial !== "none") {
        console.log(`[ESP32] Reboot interrupted a trial${reason}, staying idle`);
      } else if (this.stopPending) {
        console.log(`[ESP32] Reboot during a stop${reason}, staying idle`);
      } else if (silentMs > MAX_RESUME_GAP_MS) {
        console.log(`[ESP32] Reboot after ${Math.round(silentMs / 1000)}s without a status${reason}, staying idle`);
      } else if (this.resumeLimiter.tryAcquire(Date.now())) {
        console.log(`[ESP32] Reboot interrupted a shake${reason} — auto-resuming`);
        const config = getLastConfig();
        if (config) this.sendConfig(config);
        this.sendCommand("start");
      } else {
        console.log(`[ESP32] Reboot interrupted a shake${reason} — auto-resume limit reached, staying idle`);
      }
    }

    if (status.state === "idle" || status.state === "tuning") {
      this.stopPending = false;
      if (this.trial === "ending") this.trial = "none";
    }
  }

  private scheduleReconnect() {
    console.log(`[ESP32] Reconnecting in ${this.reconnectDelay / 1000}s`);
    setTimeout(() => this.connect(), this.reconnectDelay);
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, this.maxReconnectDelay);
  }
}
