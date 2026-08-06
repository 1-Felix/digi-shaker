// Decides when the dashboard should restart the shaker after an
// unexpected ESP32 reboot (the firmware boots into idle and stays there).

export function isReboot(prevUptimeMs: number | null, uptimeMs: number): boolean {
  return prevUptimeMs !== null && uptimeMs < prevUptimeMs;
}

export function shouldAutoResume(prevState: string | null, state: string): boolean {
  return (prevState === "shaking" || prevState === "resting") && state === "idle";
}

// Sliding-window cap so a brownout loop can't turn into a crash-restart loop.
export class ResumeRateLimiter {
  private timestamps: number[] = [];

  constructor(
    private maxResumes = 3,
    private windowMs = 10 * 60 * 1000,
  ) {}

  tryAcquire(nowMs: number): boolean {
    this.timestamps = this.timestamps.filter((t) => nowMs - t < this.windowMs);
    if (this.timestamps.length >= this.maxResumes) return false;
    this.timestamps.push(nowMs);
    return true;
  }
}
