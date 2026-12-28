import { availableCommand, type LinkedOverlay } from "./shaker";

const CERTAIN_ENCOUNTER_STEPS = 550;

const STATE_LABELS = { idle: "Idle", shaking: "Shaking", resting: "Resting", tuning: "Tuning" };

function describe(overlay: LinkedOverlay): { label: string; tone: string } {
  switch (overlay.view) {
    case "connecting":
      return overlay.link.retries ? { label: "Dashboard unreachable", tone: "danger" } : { label: "Connecting…", tone: "muted" };
    case "offline":
      return { label: "Shaker offline", tone: "warning" };
    case "live":
      switch (overlay.request?.phase) {
        case "pending":
          return { label: overlay.request.command === "start" ? "Starting…" : "Stopping…", tone: "muted" };
        case "failed":
          return { label: overlay.request.reason, tone: "danger" };
        default:
          return { label: STATE_LABELS[overlay.state], tone: overlay.state };
      }
  }
}

export default function Readout(props: { overlay: LinkedOverlay; onToggle(): void }) {
  const status = () => describe(props.overlay);
  const steps = () => props.overlay.count?.steps ?? 0;
  const count = () => {
    const { count } = props.overlay;
    return count ? `${count.isEstimate ? "~" : ""}${count.steps}` : "–";
  };
  const running = () => props.overlay.view === "live" && props.overlay.state !== "idle";
  const pending = () => props.overlay.view === "live" && props.overlay.request?.phase === "pending";

  return (
    <div class="readout" classList={{ dimmed: props.overlay.view !== "live" }}>
      <div class="text">
        <div class={`label ${status().tone}`} role="status">
          {status().label}
        </div>
        <div class="count">{count()}</div>
      </div>
      <button
        class="toggle"
        classList={{ stop: running(), pending: pending() }}
        aria-label={running() ? "Stop shaker" : "Start shaker"}
        aria-disabled={availableCommand(props.overlay) === null}
        onClick={(event) => event.detail < 2 && props.onToggle()}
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
