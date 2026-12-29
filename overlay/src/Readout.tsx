import { Show } from "solid-js";
import type { Listening } from "./battle-listener";
import { availableCommands, type Command, type LinkedOverlay, type ShakerState, type ToggleCommand } from "./shaker";
import type { AppUpdate, UpdateNotice } from "./updates";

const CERTAIN_ENCOUNTER_STEPS = 550;

const STATE_LABELS = { idle: "Idle", shaking: "Shaking", resting: "Resting", tuning: "Tuning" };
const PENDING_LABELS = { start: "Starting…", stop: "Stopping…", resetCount: "Resetting…" };

function battleLabel({ state, request, battle }: Extract<LinkedOverlay, { view: "live" }>): string {
  if (request?.phase === "pending") return request.command === "stop" ? "Encounter! Stopping…" : PENDING_LABELS[request.command];
  if (battle?.saved) return "Encounter! Saved";
  return state === "idle" ? "Encounter! Stopped" : "Encounter!";
}

function describe(overlay: LinkedOverlay, listening: Listening): { label: string; tone: string } {
  switch (overlay.view) {
    case "connecting":
      return overlay.link.retries ? { label: "Dashboard unreachable", tone: "danger" } : { label: "Connecting…", tone: "muted" };
    case "offline":
      return { label: "Shaker offline", tone: "warning" };
    case "live":
      if (overlay.battle && overlay.request?.phase !== "failed") return { label: battleLabel(overlay), tone: "battle" };
      switch (overlay.request?.phase) {
        case "pending":
          return { label: PENDING_LABELS[overlay.request.command], tone: "muted" };
        case "failed":
          return { label: overlay.request.reason, tone: "danger" };
        default:
          return describeState(overlay.state, listening);
      }
  }
}

const LISTENING_TITLES: Record<Listening, (microphone: string) => string> = {
  off: () => "Not listening, so a battle will not stop the shaker. Turn on \"Listen for battles\" in the tray menu.",
  waiting: () => "Listens for battles while the shaker runs",
  checking: (microphone) => `Listening for battles with ${microphone}. Checking whether it hears the shaker.`,
  heard: (microphone) => `Listening for battles. ${microphone} hears the shaker.`,
  unheard: (microphone) =>
    `${microphone} does not hear the shaker, so a battle may go unnoticed. Check that it is not muted, is Windows' default microphone, and is close to the shaker.`,
  failed: () => "No microphone, so a battle will not stop the shaker",
};
const LISTENING_LABELS: Partial<Record<Listening, string>> = { unheard: "Shaker not heard", failed: "No microphone" };

/** What the user sees as long as nothing more important is going on. */
function describeState(state: ShakerState, listening: Listening): { label: string; tone: string } {
  const running = state === "shaking" || state === "resting";
  const problem = running && LISTENING_LABELS[listening];
  if (problem) return { label: problem, tone: "danger" };
  if (state === "shaking" && listening === "heard") return { label: "Mic hears shaking", tone: state };
  if (listening === "off" && state !== "tuning") return { label: `${STATE_LABELS[state]}, mic off`, tone: running ? "warning" : state };
  return { label: STATE_LABELS[state], tone: state };
}

function updateLabel({ phase, version }: AppUpdate): string {
  return phase === "failed" ? `Update to ${version} failed, try again` : `Update the overlay to ${version}`;
}

export default function Readout(props: {
  overlay: LinkedOverlay;
  listening: Listening;
  microphone: string;
  update: AppUpdate | null;
  notice: UpdateNotice | null;
  onCommand(command: Command): void;
  onKeepCount(): void;
  onUpdate(): void;
}) {
  const status = () => {
    if (props.update?.phase === "installing") return { label: "Updating…", tone: "muted" };
    return props.notice ?? describe(props.overlay, props.listening);
  };
  const steps = () => props.overlay.count?.steps ?? 0;
  const count = () => {
    const { count } = props.overlay;
    return count ? `${count.isEstimate ? "~" : ""}${count.steps}` : "–";
  };
  const running = () => props.overlay.view === "live" && props.overlay.state !== "idle";
  const available = () => availableCommands(props.overlay);
  const toggle = () => available().find((command): command is ToggleCommand => command !== "resetCount");
  const togglePending = () => props.overlay.view === "live" && props.overlay.request?.phase === "pending" && !toggle();
  const resetIn = () => (props.overlay.view === "live" ? props.overlay.battle?.resetIn : null) ?? null;
  // A double click must not undo itself: the second click would hit the button's next command.
  const send = (event: MouseEvent, command: Command | undefined) => {
    if (command && event.detail < 2) props.onCommand(command);
  };

  return (
    <div class="readout" classList={{ dimmed: props.overlay.view !== "live", battle: props.overlay.battle !== null }}>
      <div class="text">
        <div class={`label ${status().tone}`} role="status">
          <Show when={props.overlay.view === "live" && !props.overlay.battle && LISTENING_TITLES[props.listening](props.microphone)}>
            {(title) => (
              <svg class={`microphone ${props.listening}`} viewBox="0 0 16 16" role="img" aria-label={title()}>
                <title>{title()}</title>
                <path d="M8 1a2.5 2.5 0 0 1 2.5 2.5v4a2.5 2.5 0 0 1-5 0v-4A2.5 2.5 0 0 1 8 1zM3.5 7H5a3 3 0 0 0 6 0h1.5a4.5 4.5 0 0 1-3.75 4.44V15h-1.5v-3.56A4.5 4.5 0 0 1 3.5 7z" />
                <Show when={props.listening === "off"}>
                  <path class="strike" d="M2 2l12 12" />
                </Show>
              </svg>
            )}
          </Show>
          {status().label}
        </div>
        <div class="count">
          {count()}
          <Show when={props.update}>
            {(update) => (
              <button
                class="update"
                classList={{ failed: update().phase === "failed" }}
                title={updateLabel(update())}
                aria-label={updateLabel(update())}
                aria-disabled={update().phase === "installing"}
                onClick={() => props.onUpdate()}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M7 2h2v6h3l-4 4.5L4 8h3zM3.5 13h9v1.5h-9z" />
                </svg>
              </button>
            )}
          </Show>
        </div>
      </div>
      <Show
        when={resetIn() !== null}
        fallback={
          <button
            class="encounter"
            title="Monster encountered: count from 0 again"
            aria-label="Monster encountered"
            aria-disabled={!available().includes("resetCount")}
            onClick={(event) => send(event, available().find((command) => command === "resetCount"))}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M6.8 2.5h2.4l-.4 7.2H7.2zM8 11.2a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4z" />
            </svg>
          </button>
        }
      >
        <button
          class="encounter countdown"
          title="The count resets by itself. Click to keep it."
          aria-label="Keep the count"
          onClick={() => props.onKeepCount()}
        >
          {resetIn()}
        </button>
      </Show>
      <button
        class="toggle"
        classList={{ stop: running(), pending: togglePending() }}
        aria-label={running() ? "Stop shaker" : "Start shaker"}
        aria-disabled={!toggle()}
        onClick={(event) => send(event, toggle())}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d={running() ? "M4 4h8v8H4z" : "M5 3l8 5-8 5z"} />
        </svg>
      </button>
      <div
        class="progress"
        role="meter"
        aria-label="Shakes towards a certain encounter"
        aria-valuemin={0}
        aria-valuemax={CERTAIN_ENCOUNTER_STEPS}
        aria-valuenow={Math.min(steps(), CERTAIN_ENCOUNTER_STEPS)}
        aria-valuetext={`${count()} of ${CERTAIN_ENCOUNTER_STEPS}`}
      >
        <div style={{ transform: `scaleX(${Math.min(steps() / CERTAIN_ENCOUNTER_STEPS, 1)})` }} />
      </div>
    </div>
  );
}
