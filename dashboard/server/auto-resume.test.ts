import { describe, expect, test } from "bun:test";
import { isReboot, shouldAutoResume, ResumeRateLimiter } from "./auto-resume";

describe("isReboot", () => {
  test("detects uptime reset", () => {
    expect(isReboot(500_000, 8_000)).toBe(true);
  });

  test("no reboot when uptime grows", () => {
    expect(isReboot(8_000, 8_500)).toBe(false);
  });

  test("no reboot without previous uptime", () => {
    expect(isReboot(null, 8_000)).toBe(false);
  });

  test("equal uptime is not a reboot", () => {
    expect(isReboot(8_000, 8_000)).toBe(false);
  });
});

describe("shouldAutoResume", () => {
  test("resumes when shaking was interrupted", () => {
    expect(shouldAutoResume("shaking", "idle")).toBe(true);
  });

  test("resumes when resting was interrupted", () => {
    expect(shouldAutoResume("resting", "idle")).toBe(true);
  });

  test("does not resume when device was idle", () => {
    expect(shouldAutoResume("idle", "idle")).toBe(false);
  });

  test("does not resume when device was tuning", () => {
    expect(shouldAutoResume("tuning", "idle")).toBe(false);
  });

  test("does not resume without a known previous state", () => {
    expect(shouldAutoResume(null, "idle")).toBe(false);
  });

  test("does not resume when device came back non-idle", () => {
    expect(shouldAutoResume("shaking", "shaking")).toBe(false);
  });
});

describe("ResumeRateLimiter", () => {
  test("allows up to the limit within the window", () => {
    const limiter = new ResumeRateLimiter(3, 600_000);
    expect(limiter.tryAcquire(0)).toBe(true);
    expect(limiter.tryAcquire(1_000)).toBe(true);
    expect(limiter.tryAcquire(2_000)).toBe(true);
    expect(limiter.tryAcquire(3_000)).toBe(false);
  });

  test("frees slots as the window slides", () => {
    const limiter = new ResumeRateLimiter(3, 600_000);
    limiter.tryAcquire(0);
    limiter.tryAcquire(1_000);
    limiter.tryAcquire(2_000);
    expect(limiter.tryAcquire(599_000)).toBe(false);
    expect(limiter.tryAcquire(600_001)).toBe(true);
  });

  test("failed attempts do not consume slots", () => {
    const limiter = new ResumeRateLimiter(1, 600_000);
    expect(limiter.tryAcquire(0)).toBe(true);
    expect(limiter.tryAcquire(1_000)).toBe(false);
    expect(limiter.tryAcquire(2_000)).toBe(false);
    expect(limiter.tryAcquire(600_001)).toBe(true);
  });
});
