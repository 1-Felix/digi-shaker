import { Show } from "solid-js";
import { availableCommands, type Command, type LinkedOverlay, type ToggleCommand } from "./shaker";
import type { AppUpdate } from "./updates";

const CERTAIN_ENCOUNTER_STEPS = 550;

const STATE_LABELS = { idle: "Idle", shaking: "Shaking", resting: "Resting", tuning: "Tuning" };
const PENDING_LABELS = { start: "Starting…", stop: "Stopping…", resetCount: "Resetting…" };

function describe(overlay: LinkedOverlay): { label: string; tone: string } {
  switch (overlay.view) {
    case "connecting":
      return overlay.link.retries ? { label: "Dashboard unreachable", tone: "danger" } : { label: "Connecting…", tone: "muted" };
    case "offline":
      return { label: "Shaker offline", tone: "warning" };
    case "live":
      switch (overlay.request?.phase) {
        case "pending":
          return { label: PENDING_LABELS[overlay.request.command], tone: "muted" };
        case "failed":
          return { label: overlay.request.reason, tone: "danger" };
        default:
          return { label: STATE_LABELS[overlay.state], tone: overlay.state };
      }
  }
}

function updateLabel({ phase, version }: AppUpdate): string {
  return phase === "failed" ? `Update to ${version} failed, try again` : `Update the overlay to ${version}`;
}

export default function Readout(props: {
  overlay: LinkedOverlay;
  update: AppUpdate | null;
  onCommand(command: Command): void;
  onUpdate(): void;
}) {
  const status = () => {
    if (props.update?.phase === "installing") return { label: "Updating…", tone: "muted" };
    return describe(props.overlay);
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
  // A double click must not undo itself: the second click would hit the button's next command.
  const send = (event: MouseEvent, command: Command | undefined) => {
    if (command && event.detail < 2) props.onCommand(command);
  };

  return (
    <div class="readout" classList={{ dimmed: props.overlay.view !== "live" }}>
      <div class="text">
        <div class={`label ${status().tone}`} role="status">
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
