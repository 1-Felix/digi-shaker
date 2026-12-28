import { describe, expect, test } from "bun:test";
import {
  availableCommands,
  initialOverlay,
  normalizeAddress,
  parseMessage,
  reduce,
  retryDelay,
  type Overlay,
  type OverlayEvent,
  type ShakerState,
} from "./shaker";

const URL_A = "ws://192.168.0.10:3982/ws";
const URL_B = "ws://192.168.0.20:3982/ws";

const run = (overlay: Overlay, ...events: OverlayEvent[]) => events.reduce(reduce, overlay);

const received = (raw: object, at: number, linkId = 1): OverlayEvent => ({
  type: "received",
  linkId,
  message: parseMessage(JSON.stringify(raw))!,
  at,
});

const status = (state: ShakerState, at: number, extra: object = {}, linkId = 1) =>
  received({ type: "status", state, stepCount: 100, calibratedStepCount: 80, calibrationSource: "global", ...extra }, at, linkId);

const opened = (at = 0, linkId = 1): OverlayEvent => ({ type: "opened", linkId, at });
const live = (state: ShakerState) => run(initialOverlay(URL_A), opened(), status(state, 0));

describe("connection", () => {
  test("asks for an address until one is saved", () => {
    expect(initialOverlay(null)).toEqual({ view: "needsAddress" });
    expect(run(initialOverlay(null), { type: "addressSaved", url: URL_A })).toMatchObject({
      view: "connecting",
      link: { url: URL_A },
    });
  });

  test("is live from the first status on", () => {
    expect(run(initialOverlay(URL_A), opened()).view).toBe("connecting");
    expect(live("resting")).toMatchObject({ view: "live", state: "resting" });
  });

  test("shows the shaker as offline when the dashboard says so on open", () => {
    const connection = (esp32Connected: boolean) =>
      run(initialOverlay(URL_A), opened(), received({ type: "connection", esp32Connected }, 0)).view;
    expect(connection(false)).toBe("offline");
    expect(connection(true)).toBe("connecting");
  });

  test("shows the shaker as offline after 3 s without a status, and live again on the next one", () => {
    const before = run(live("shaking"), { type: "tick", at: 2999 });
    expect(before.view).toBe("live");
    const silent = run(before, { type: "tick", at: 3000 });
    expect(silent).toMatchObject({ view: "offline", count: { steps: 80 } });
    expect(run(silent, status("shaking", 9000)).view).toBe("live");
  });

  test("shows the shaker as offline when no status ever follows the open", () => {
    expect(run(initialOverlay(URL_A), opened(1000), { type: "tick", at: 4000 }).view).toBe("offline");
  });

  test("keeps waiting for the dashboard while the socket is not open", () => {
    expect(run(initialOverlay(URL_A), { type: "tick", at: 60_000 }).view).toBe("connecting");
  });

  test("keeps the last count while it reconnects", () => {
    expect(run(live("shaking"), { type: "closed", linkId: 1 })).toMatchObject({
      view: "connecting",
      link: { url: URL_A },
      count: { steps: 80 },
    });
  });

  test("waits 1 s to 15 s between reconnects, and 1 s again after a successful one", () => {
    let overlay = initialOverlay(URL_A);
    const delays: number[] = [];
    const close = () => {
      if (overlay.view === "needsAddress") throw new Error("lost the address");
      overlay = run(overlay, { type: "closed", linkId: overlay.link.id });
      if (overlay.view !== "connecting") throw new Error("stopped reconnecting");
      delays.push(retryDelay(overlay.link.retries));
    };
    for (let i = 0; i < 6; i++) close();
    expect(delays).toEqual([1000, 2000, 4000, 8000, 15_000, 15_000]);

    overlay = run(overlay, opened(0, 7));
    close();
    expect(delays.at(-1)).toBe(1000);
    expect(retryDelay(0)).toBe(0);
  });

  test("a late event from the old address changes nothing on the new one", () => {
    const changed = run(live("shaking"), { type: "addressSaved", url: URL_B });
    expect(changed).toMatchObject({ view: "connecting", link: { url: URL_B }, count: null });

    expect(run(changed, status("shaking", 1))).toBe(changed);
    expect(run(changed, { type: "closed", linkId: 1 })).toBe(changed);
    expect(run(changed, opened(1, 1))).toBe(changed);
    expect(run(changed, opened(1, 2), status("idle", 2, {}, 2))).toMatchObject({ view: "live", state: "idle" });
  });
});

describe("count", () => {
  test("is the calibrated count, marked as an estimate only when calibrated", () => {
    const count = (calibrationSource: string) => {
      const overlay = run(live("idle"), status("idle", 1, { stepCount: 1000, calibratedStepCount: 412, calibrationSource }));
      return overlay.view === "live" && overlay.count;
    };
    expect(count("config")).toEqual({ steps: 412, isEstimate: true });
    expect(count("global")).toEqual({ steps: 412, isEstimate: true });
    expect(count("none")).toEqual({ steps: 412, isEstimate: false });
  });
});

const availableCommand = (overlay: Overlay) =>
  availableCommands(overlay).find((command) => command !== "resetCount") ?? null;

describe("button", () => {
  const send = (overlay: Overlay, at: number) =>
    run(overlay, { type: "commandSent", command: availableCommand(overlay)!, at });

  test("starts only an idle shaker and stops every other state", () => {
    expect(availableCommand(live("idle"))).toBe("start");
    expect(availableCommand(live("shaking"))).toBe("stop");
    expect(availableCommand(live("resting"))).toBe("stop");
    expect(availableCommand(live("tuning"))).toBe("stop");
  });

  test("does nothing without a live shaker", () => {
    expect(availableCommand(initialOverlay(null))).toBeNull();
    expect(availableCommand(initialOverlay(URL_A))).toBeNull();
    expect(availableCommand(run(live("idle"), { type: "tick", at: 3000 }))).toBeNull();
  });

  test("ignores clicks after a start until the shaker runs", () => {
    const sent = run(send(live("idle"), 100), status("idle", 500));
    expect(availableCommand(sent)).toBeNull();
    expect(availableCommand(run(sent, status("shaking", 1000)))).toBe("stop");
  });

  test("ignores clicks after a stop until the shaker is idle, even if a rest begins meanwhile", () => {
    const sent = run(send(live("shaking"), 100), status("resting", 500));
    expect(availableCommand(sent)).toBeNull();
    expect(availableCommand(run(sent, status("idle", 1000)))).toBe("start");
  });

  test("is usable again after 3 s without a response, and says so for a while", () => {
    const sent = run(send(live("idle"), 1000), status("idle", 3900), { type: "tick", at: 3999 });
    expect(availableCommand(sent)).toBeNull();

    const unanswered = run(sent, { type: "tick", at: 4000 });
    expect(availableCommand(unanswered)).toBe("start");
    expect(unanswered).toMatchObject({ request: { phase: "failed", reason: "Shaker did not respond" } });
    expect(send(unanswered, 4100)).toMatchObject({ request: { phase: "pending" } });

    const later = run(unanswered, status("idle", 8900), { type: "tick", at: 9000 });
    expect(later).toMatchObject({ view: "live", request: null });
  });

  test("says so when the connection drops before a stop took effect", () => {
    const sent = send(live("shaking"), 100);
    const reconnected = [{ type: "closed", linkId: 1 } as const, opened(2000, 2)];
    const silent = [{ type: "tick", at: 3000 } as const];

    for (const [gap, linkId] of [[reconnected, 2], [silent, 1]] as const) {
      const back = run(sent, ...gap, status("shaking", 6000, {}, linkId), { type: "tick", at: 6100 });
      expect(back).toMatchObject({ view: "live", request: { phase: "failed", reason: "Shaker did not respond" } });
      expect(availableCommand(back)).toBe("stop");
      expect(run(sent, ...gap, status("idle", 6000, {}, linkId))).toMatchObject({ state: "idle", request: null });
    }
  });

  test("drops the failure when the shaker responds late", () => {
    const unanswered = run(send(live("idle"), 1000), status("idle", 3900), { type: "tick", at: 4000 });
    expect(run(unanswered, status("shaking", 4400))).toMatchObject({ state: "shaking", request: null });
  });

  test("is usable again when the dashboard reports an error", () => {
    const failed = run(send(live("idle"), 100), received({ type: "error", message: "ESP32 not connected" }, 200));
    expect(availableCommand(failed)).toBe("start");
    expect(failed).toMatchObject({ request: { phase: "failed", reason: "ESP32 not connected" } });
  });
});

describe("monster encountered", () => {
  const steps = (calibratedStepCount: number) => ({ calibratedStepCount });
  const reset = (overlay: Overlay, at: number) => run(overlay, { type: "commandSent", command: "resetCount", at });

  test("is offered whether or not the shaker runs, but only when there is a count to reset", () => {
    expect(availableCommands(live("idle"))).toContain("resetCount");
    expect(availableCommands(live("shaking"))).toContain("resetCount");
    expect(availableCommands(run(live("idle"), status("idle", 1, steps(0))))).toEqual(["start"]);
    expect(availableCommands(run(live("idle"), { type: "tick", at: 3000 }))).toEqual([]);
  });

  test("waits for the count to drop, then the shaker can start again", () => {
    const sent = run(reset(live("idle"), 100), status("idle", 500));
    expect(sent).toMatchObject({ request: { phase: "pending" } });
    expect(availableCommands(sent)).not.toContain("resetCount");
    const done = run(sent, status("idle", 1000, steps(0)));
    expect(done).toMatchObject({ count: { steps: 0 }, request: null });
    expect(availableCommands(done)).toEqual(["start"]);
  });

  test("never holds up a stop", () => {
    const sent = reset(live("shaking"), 100);
    expect(availableCommands(sent)).toEqual(["stop"]);
    expect(run(sent, { type: "commandSent", command: "stop", at: 200 })).toMatchObject({ request: { command: "stop" } });
  });

  test("says so when the count does not drop", () => {
    const sent = run(reset(live("shaking"), 100), status("shaking", 3000, steps(92)), { type: "tick", at: 3100 });
    expect(sent).toMatchObject({ request: { phase: "failed", reason: "Shaker did not respond" } });
    expect(availableCommands(sent)).toContain("resetCount");
  });
});

describe("messages", () => {
  test("ignores what the overlay does not use or cannot read", () => {
    expect(parseMessage(`{"type":"history","data":[]}`)).toBeNull();
    expect(parseMessage(`{"type":"status","state":"exploding","calibratedStepCount":1}`)).toBeNull();
    expect(parseMessage(`{"type":"status","state":"idle"}`)).toBeNull();
    expect(parseMessage("null")).toBeNull();
    expect(parseMessage("not json")).toBeNull();
  });
});

describe("address", () => {
  test.each([
    ["192.168.0.10:3982", "ws://192.168.0.10:3982/ws"],
    ["http://host:3982", "ws://host:3982/ws"],
    ["https://shaker.example.com/", "wss://shaker.example.com/ws"],
    ["localhost:3982", "ws://localhost:3982/ws"],
    ["digi-shaker.local", "ws://digi-shaker.local/ws"],
    ["  HTTP://Host:3982/  ", "ws://host:3982/ws"],
  ])("%s becomes %s", (input, url) => {
    expect(normalizeAddress(input)).toBe(url);
  });

  test.each(["", "   ", "http://", "hello world", "ftp://host", "host:port", "host:99999", "http:/host", "host/a/b"])(
    "rejects %p",
    (input) => {
      expect(normalizeAddress(input)).toBeNull();
    },
  );
});

describe("battle", () => {
  const heard: OverlayEvent = { type: "battleHeard" };
  const battle = run(live("shaking"), heard, { type: "commandSent", command: "stop", at: 100 }, status("idle", 500));

  test("counts only while the shaker runs", () => {
    expect(run(live("shaking"), heard)).toMatchObject({ battle: { saved: false } });
    expect(run(live("resting"), heard)).toMatchObject({ battle: { saved: false } });
    expect(run(live("idle"), heard)).toMatchObject({ battle: null });
    expect(run(live("tuning"), heard)).toMatchObject({ battle: null });
  });

  test("stays visible after the shaker stopped, and through a lost connection", () => {
    expect(battle).toMatchObject({ view: "live", state: "idle", battle: { saved: false }, request: null });
    const reconnected = run(battle, { type: "closed", linkId: 1 }, opened(600, 2), status("idle", 700, {}, 2));
    expect(reconnected).toMatchObject({ view: "live", battle: { saved: false } });
  });

  test("ends when the count is reset, here or in the dashboard", () => {
    expect(run(battle, status("idle", 1000, { calibratedStepCount: 0 }))).toMatchObject({ battle: null });
  });

  test("ends when the shaker starts again", () => {
    expect(run(battle, status("shaking", 1000))).toMatchObject({ battle: null });
  });

  test("follows the dashboard when it knows about battles", () => {
    const reported = (resetInMs: number | null, savedSteps: number | null, steps = 80) =>
      status("idle", 1000, { battle: { heardAt: 0, resetInMs, savedSteps }, calibratedStepCount: steps });
    expect(run(live("shaking"), reported(5000, null))).toMatchObject({ battle: { resetIn: 5, saved: false } });
    expect(run(battle, reported(3400, null))).toMatchObject({ battle: { resetIn: 4 } });
    expect(run(battle, reported(null, null))).toMatchObject({ battle: { resetIn: null, saved: false } });
    expect(run(battle, reported(null, 80, 0))).toMatchObject({ count: { steps: 0 }, battle: { resetIn: null, saved: true } });
    expect(run(battle, status("idle", 1000, { battle: null }))).toMatchObject({ battle: null });
  });

  test("stays while a stop that did not arrive is reported", () => {
    const ignored = run(live("shaking"), heard, { type: "commandSent", command: "stop", at: 0 }, status("shaking", 2900), { type: "tick", at: 3000 });
    expect(ignored).toMatchObject({ battle: { saved: false }, request: { phase: "failed", command: "stop" } });
  });
});
