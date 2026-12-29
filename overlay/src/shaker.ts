export type ShakerState = "idle" | "shaking" | "resting" | "tuning";
export type ToggleCommand = "start" | "stop";
export type Command = ToggleCommand | "resetCount";

export interface Count {
  steps: number;
  isEstimate: boolean;
}

export interface Link {
  url: string;
  id: number;
  retries: number;
}

export interface Battle {
  /** Seconds until the dashboard saves the encounter and resets the count, unless it is cancelled. */
  resetIn: number | null;
  saved: boolean;
}

export type Request =
  | { phase: "pending"; command: Command; sentAt: number }
  | { phase: "failed"; command: Command; failedAt: number; reason: string };

export type Overlay =
  | { view: "needsAddress" }
  | { view: "connecting"; link: Link; count: Count | null; request: Request | null; battle: Battle | null; openedAt: number | null }
  | { view: "offline"; link: Link; count: Count | null; request: Request | null; battle: Battle | null }
  | { view: "live"; link: Link; count: Count; state: ShakerState; frequency: number | null; statusAt: number; request: Request | null; battle: Battle | null };

export type ServerMessage =
  | { type: "connection"; shakerConnected: boolean }
  /** `battle` is undefined when the dashboard is too old to know about battles. */
  | { type: "status"; state: ShakerState; frequency: number | null; count: Count; battle?: Battle | null }
  | { type: "error"; reason: string };

export type OverlayEvent =
  | { type: "addressSaved"; url: string }
  | { type: "opened"; linkId: number; at: number }
  | { type: "closed"; linkId: number }
  | { type: "received"; linkId: number; message: ServerMessage; at: number }
  | { type: "commandSent"; command: Command; at: number }
  | { type: "battleHeard" }
  | { type: "tick"; at: number };

export type LinkedOverlay = Exclude<Overlay, { view: "needsAddress" }>;

const SILENCE_MS = 3000;
const RESPONSE_MS = 3000;
const FAILURE_SHOWN_MS = 5000;

const COMMANDS: Record<ShakerState, ToggleCommand> = {
  idle: "start",
  shaking: "stop",
  resting: "stop",
  tuning: "stop",
};

export function initialOverlay(url: string | null): Overlay {
  return url ? connect({ url, id: 1, retries: 0 }) : { view: "needsAddress" };
}

export function reduce(overlay: Overlay, event: OverlayEvent): Overlay {
  if (event.type === "addressSaved") {
    const id = overlay.view === "needsAddress" ? 1 : overlay.link.id + 1;
    return connect({ url: event.url, id, retries: 0 });
  }
  if (overlay.view === "needsAddress") return overlay;
  if ("linkId" in event && event.linkId !== overlay.link.id) return overlay;

  switch (event.type) {
    case "opened":
      return { ...connect({ ...overlay.link, retries: 0 }, overlay), openedAt: event.at };
    case "closed": {
      const { url, id, retries } = overlay.link;
      return connect({ url, id: id + 1, retries: retries + 1 }, overlay);
    }
    case "received":
      return receive(overlay, event.message, event.at);
    case "commandSent":
      if (overlay.view !== "live" || !availableCommands(overlay).includes(event.command)) return overlay;
      return { ...overlay, request: { phase: "pending", command: event.command, sentAt: event.at } };
    case "battleHeard":
      return isRunning(overlay) ? { ...overlay, battle: { resetIn: null, saved: false } } : overlay;
    case "tick":
      return tick(overlay, event.at);
  }
}

export function availableCommands(overlay: Overlay): Command[] {
  if (overlay.view !== "live") return [];
  const pending = overlay.request?.phase === "pending" ? overlay.request.command : null;
  const commands: Command[] = [];
  // A reset on its way must never hold up a stop.
  if (pending === null || pending === "resetCount") commands.push(COMMANDS[overlay.state]);
  if (pending === null && overlay.count.steps > 0) commands.push("resetCount");
  return commands;
}

export function isRunning(overlay: Overlay): boolean {
  return overlay.view === "live" && (overlay.state === "shaking" || overlay.state === "resting");
}

export function retryDelay(retries: number): number {
  return retries === 0 ? 0 : Math.min(1000 * 2 ** (retries - 1), 15_000);
}

export function parseMessage(raw: string): ServerMessage | null {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  switch (data?.type) {
    case "connection":
      return { type: "connection", shakerConnected: data.esp32Connected === true };
    case "status":
      if (!Object.hasOwn(COMMANDS, data.state) || typeof data.calibratedStepCount !== "number") return null;
      return {
        type: "status",
        state: data.state,
        frequency: data.params?.frequency > 0 ? data.params.frequency : null,
        count: { steps: data.calibratedStepCount, isEstimate: data.calibrationSource !== "none" },
        battle: data.battle && {
          resetIn: data.battle.resetInMs === null ? null : Math.ceil(data.battle.resetInMs / 1000),
          saved: data.battle.savedSteps !== null,
        },
      };
    case "error":
      return { type: "error", reason: String(data.message) };
    default:
      return null;
  }
}

export function normalizeAddress(input: string): string | null {
  const match = /^(?:(https?):\/\/)?([\p{L}\p{N}.:_\-[\]]+)\/?$/iu.exec(input.trim());
  if (!match) return null;
  const [, scheme = "http", host] = match;
  const url = URL.parse(`${scheme}://${host}`);
  return url && `${url.protocol === "https:" ? "wss" : "ws"}://${url.host}/ws`;
}

function connect(link: Link, previous?: LinkedOverlay): Extract<Overlay, { view: "connecting" }> {
  return {
    view: "connecting",
    link,
    count: previous?.count ?? null,
    request: previous?.request ?? null,
    battle: previous?.battle ?? null,
    openedAt: null,
  };
}

function offline({ link, count, request, battle }: LinkedOverlay): Overlay {
  return { view: "offline", link, count, request, battle };
}

function receive(overlay: LinkedOverlay, message: ServerMessage, at: number): Overlay {
  const { request } = overlay;
  switch (message.type) {
    case "connection":
      return message.shakerConnected ? overlay : offline(overlay);
    case "status": {
      const { state, frequency, count } = message;
      const wasReset = overlay.count !== null && count.steps < overlay.count.steps;
      const settled = request?.command === "resetCount" ? wasReset : request?.command !== COMMANDS[state];
      const restarted = overlay.view === "live" && overlay.state === "idle" && state !== "idle";
      return {
        view: "live",
        link: overlay.link,
        count,
        state,
        frequency,
        statusAt: at,
        request: settled ? null : request,
        battle: message.battle !== undefined ? message.battle : wasReset || restarted ? null : overlay.battle,
      };
    }
    case "error":
      if (overlay.view !== "live" || request?.phase !== "pending") return overlay;
      return { ...overlay, request: { phase: "failed", command: request.command, failedAt: at, reason: message.reason } };
  }
}

function tick(overlay: LinkedOverlay, now: number): Overlay {
  const heardAt = overlay.view === "live" ? overlay.statusAt : overlay.view === "connecting" ? overlay.openedAt : null;
  if (heardAt !== null && now - heardAt >= SILENCE_MS) return offline(overlay);
  if (overlay.view !== "live" || !overlay.request) return overlay;

  const { request } = overlay;
  if (request.phase === "pending" && now - request.sentAt >= RESPONSE_MS) {
    const reason = "Shaker did not respond";
    return { ...overlay, request: { phase: "failed", command: request.command, failedAt: now, reason } };
  }
  if (request.phase === "failed" && now - request.failedAt >= FAILURE_SHOWN_MS) return { ...overlay, request: null };
  return overlay;
}
