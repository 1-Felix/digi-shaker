import { createEffect, createMemo, createSignal, Match, on, Show, Switch } from "solid-js";
import {
  calibrationData, esp32Connected, runTrial, sendCommand, sendSmartTune, smartTune, status, submitTrial,
  type Estimate, type Setting, type SmartTuneState,
} from "../lib/ws";

const settingLabel = (s: Setting) => `${s.amplitude}°, ${s.frequency} Hz`;
const rateLabel = (e: Estimate) => `about ${Math.round(e.stepsPerMin)} steps/min`;
const rangeLabel = (e: Estimate) =>
  `${Math.round(Math.max(e.stepsPerMin - e.uncertainty, 0))} to ${Math.round(e.stepsPerMin + e.uncertainty)}`;

export default function SmartTunePanel() {
  return (
    <section class="panel" aria-labelledby="smart-tuning-title">
      <h2 class="panel-title" id="smart-tuning-title">Smart tuning</h2>
      <Show when={smartTune()} fallback={<p class="tune-label">Waiting for the dashboard server...</p>}>
        {(tune) => (
          <>
            <div class="tune-notice" role="status">{tune().notice}</div>
            <Switch>
              <Match when={tune().phase === "off"}><Off tune={tune()} /></Match>
              <Match when={tune().phase === "ready"}><Ready tune={tune()} /></Match>
              <Match when={tune().phase === "reading" && tune().trial}>
                {(trial) => <Reading trial={trial()} />}
              </Match>
              <Match when={tune().phase === "paused" && tune().trial}>
                {(trial) => <Paused trial={trial()} />}
              </Match>
              <Match when={tune().trial}>
                {(trial) => <Running trial={trial()} phase={tune().phase} />}
              </Match>
            </Switch>
          </>
        )}
      </Show>
    </section>
  );
}

function Off(props: { tune: SmartTuneState }) {
  const calibrated = () => (calibrationData()?.history.length ?? 0) > 0;
  return (
    <>
      <p class="tune-text">
        <Show when={props.tune.recent} fallback="No regular shaking in the last 7 days.">
          {(recent) => (
            <>
              Last 7 days: <strong>{Math.round(recent().shakesPerMin)} shakes/min</strong>
              <Show when={calibrated()} fallback=". The real step rate is unknown until the first trial.">
                , about <strong>{Math.round(recent().stepsPerMin)} real steps/min</strong>
              </Show>
            </>
          )}
        </Show>
      </p>
      <p class="tune-text">
        Smart tuning looks for the setting with the most real steps per minute. It shakes for
        60 seconds at a time. You enter the Digivice's total step count before the first run and
        after each run, and the difference is worked out for you.
      </p>
      <div class="btn-row">
        <button class="btn-primary" onClick={() => sendSmartTune("start")}>Start</button>
        <Show when={props.tune.previous}>
          {(previous) => (
            <button class="btn-secondary" onClick={() => sendSmartTune("undo")}>
              Go back to {settingLabel(previous())}
            </button>
          )}
        </Show>
      </div>
    </>
  );
}

/** A number field that starts with a known count and keeps what the user types over it. */
function createCount(known: () => number | null) {
  // Every server message replaces the state. The memo keeps an unchanged count
  // from overwriting the field while the user types.
  const initial = createMemo(known);
  const [count, setCount] = createSignal(initial() ?? NaN);
  createEffect(on(initial, (value) => setCount(value ?? NaN), { defer: true }));
  return { initial, count, setCount };
}

const isCount = (count: number) => Number.isSafeInteger(count) && count >= 0;

function CountField(props: {
  id: string; label: string; hint?: string; warn?: boolean; field: ReturnType<typeof createCount>;
  invalid?: boolean; errorId?: string;
}) {
  const describedBy = () =>
    [props.hint && `${props.id}-hint`, props.errorId].filter(Boolean).join(" ") || undefined;
  return (
    <div class="tune-count">
      <label for={props.id}>{props.label}</label>
      <input
        id={props.id}
        type="number"
        inputmode="numeric"
        min="0"
        step="1"
        required
        value={props.field.initial() ?? ""}
        aria-describedby={describedBy()}
        aria-invalid={props.invalid}
        onInput={(e) => props.field.setCount(e.currentTarget.valueAsNumber)}
      />
      <Show when={props.hint}>
        <span class="tune-label" classList={{ "tune-warning": props.warn }} id={`${props.id}-hint`}>{props.hint}</span>
      </Show>
    </div>
  );
}

function Ready(props: { tune: SmartTuneState }) {
  const start = createCount(() => props.tune.digiviceCount?.steps ?? null);
  const hint = () => {
    const last = props.tune.digiviceCount;
    if (!last) return "Enter this before you run the trial.";
    return last.outdated
      ? "This is the last count you entered. The shaker has moved since, so update it."
      : "This is the last count you entered. Change it if the Digivice shows something else.";
  };

  const ready = () => esp32Connected() && isCount(start.count());
  /** The best setting, unless the proposal is to measure it again anyway. */
  const repeat = () => {
    const { repeat, next, worthwhile } = props.tune;
    if (!repeat || worthwhile) return null;
    return next && settingLabel(next) === settingLabel(repeat) ? null : repeat;
  };

  function run(event: SubmitEvent) {
    event.preventDefault();
    if (props.tune.next && ready()) runTrial(start.count(), false);
  }

  return (
    <form onSubmit={run}>
      <Show when={!props.tune.worthwhile}>
        <p class="tune-text">
          <Show
            when={props.tune.next}
            fallback={props.tune.best
              ? "No other setting is left to try."
              : "No setting is left to try. Lower the amplitude or the frequency in the Tuning panel."}
          >
            Another trial is unlikely to find a better setting. You can use the best one now, or keep testing.
          </Show>
        </p>
      </Show>
      <Show when={props.tune.next}>
        {(next) => (
          <>
            <div class="tune-label">
              {props.tune.worthwhile ? "Next setting to try" : "Most promising setting to test"}
            </div>
            <div class="tune-setting">{settingLabel(next())}</div>
            <p class="tune-text">Expected: {rateLabel(next())} ({rangeLabel(next())})</p>
          </>
        )}
      </Show>
      <Show when={props.tune.next || repeat()}>
        <CountField
          id="tune-start"
          label="Total steps on the Digivice now"
          hint={hint()}
          warn={props.tune.digiviceCount?.outdated}
          field={start}
        />
      </Show>

      <Show when={props.tune.current}>
        {(current) => (
          <dl class="tune-rates">
            <Show when={props.tune.best}>
              {(best) => <Rate name="Best so far" estimate={best()} />}
            </Show>
            <Rate name="Current setting" estimate={current()} />
          </dl>
        )}
      </Show>

      <Show when={(props.tune.next || repeat()) && !esp32Connected()}>
        <p class="tune-error" id="tune-offline">The ESP32 is offline, so you cannot run a trial.</p>
      </Show>
      <div class="btn-row">
        <Show when={props.tune.next}>
          <button
            class={props.tune.worthwhile ? "btn-primary" : "btn-secondary"}
            type="submit"
            disabled={!ready()}
            aria-describedby={esp32Connected() ? undefined : "tune-offline"}
          >
            Run trial
          </button>
        </Show>
        <Show when={repeat()}>
          {(best) => (
            <button
              class="btn-secondary"
              type="button"
              disabled={!ready()}
              aria-describedby={esp32Connected() ? undefined : "tune-offline"}
              onClick={() => runTrial(start.count(), true)}
            >
              Repeat {settingLabel(best())}
            </button>
          )}
        </Show>
        <Show when={props.tune.next}>
          <button class="btn-secondary" type="button" onClick={() => sendSmartTune("tooRough")}>Too rough</button>
        </Show>
        <Show when={props.tune.best}>
          <button
            type="button"
            class={props.tune.worthwhile ? "btn-secondary" : "btn-primary"}
            onClick={() => sendSmartTune("finish")}
          >
            Use best
          </button>
        </Show>
        <button class="btn-secondary" type="button" onClick={() => sendSmartTune("cancel")}>Cancel</button>
      </div>
    </form>
  );
}

function Rate(props: { name: string; estimate: Estimate }) {
  return (
    <div class="tune-rate">
      <dt>{props.name}</dt>
      <dd>{settingLabel(props.estimate)}, {rateLabel(props.estimate)}</dd>
    </div>
  );
}

type Trial = NonNullable<SmartTuneState["trial"]>;

function Progress(props: { trial: Trial }) {
  const expected = () => props.trial.expectedOscillations;
  const done = () => {
    const { startSteps, oscillations } = props.trial;
    const current = startSteps === null ? 0 : Math.max((status()?.stepCount ?? 0) - startSteps, 0);
    return Math.min(oscillations + current, expected());
  };
  const progress = () => `${done()} of ${expected()} shakes`;
  return (
    <>
      <div
        class="tune-progress"
        role="progressbar"
        aria-label="Trial progress"
        aria-valuemin={0}
        aria-valuemax={expected()}
        aria-valuenow={done()}
        aria-valuetext={progress()}
      >
        <div class="tune-progress-bar" style={{ width: `${(done() / expected()) * 100}%` }} />
      </div>
      <p class="tune-text">
        <Show when={esp32Connected()} fallback="The ESP32 is offline. Waiting for it to reconnect.">
          {progress()}
        </Show>
      </p>
    </>
  );
}

const RUNNING_LABELS: Partial<Record<SmartTuneState["phase"], string>> = {
  preparing: "Preparing the trial",
  shaking: "Trial is running",
  pausing: "Pausing the trial",
};

function Running(props: { trial: Trial; phase: SmartTuneState["phase"] }) {
  return (
    <>
      <div class="tune-label">{RUNNING_LABELS[props.phase]}</div>
      <div class="tune-setting">{settingLabel(props.trial)}</div>
      <Progress trial={props.trial} />
      <Show when={props.phase === "shaking"}>
        <p class="tune-text">
          Pause as soon as a battle starts. The Digivice stops counting then, so every second of extra
          shaking makes this setting look about 2% worse.
        </p>
      </Show>
      <div class="btn-row">
        <Show
          when={props.phase !== "pausing"}
          fallback={<button class="btn-secondary" onClick={() => sendSmartTune("discard")}>Discard</button>}
        >
          <button class="btn-danger" onClick={() => sendCommand("stop")}>
            {props.phase === "shaking" ? "Pause" : "Stop"}
          </button>
          <button class="btn-secondary" onClick={() => sendSmartTune("tooRough")}>Too rough</button>
        </Show>
      </div>
    </>
  );
}

function Paused(props: { trial: Trial }) {
  return (
    <>
      <div class="tune-label">Trial is paused</div>
      <div class="tune-setting">{settingLabel(props.trial)}</div>
      <Progress trial={props.trial} />
      <p class="tune-text">
        After a battle, put the Digivice back and resume. Move it gently, because steps it counts while
        you handle it count for this trial too.
      </p>
      <div class="btn-row">
        <button class="btn-primary" disabled={!esp32Connected()} onClick={() => sendSmartTune("resume")}>
          Resume
        </button>
        <Show when={props.trial.usable}>
          <button class="btn-secondary" onClick={() => sendSmartTune("finishEarly")}>Finish now</button>
        </Show>
        <button class="btn-secondary" onClick={() => sendSmartTune("discard")}>Discard</button>
      </div>
    </>
  );
}

function Reading(props: { trial: Trial }) {
  const start = createCount(() => props.trial.digiviceStart);
  const end = createCount(() => null);
  const shakes = () => props.trial.oscillations;
  const steps = () => end.count() - start.count();
  const entered = () => isCount(start.count()) && isCount(end.count());
  const error = () => {
    if (!entered()) return "";
    if (steps() < 0) return "The total after the run is lower than before it. Check both numbers.";
    if (steps() > shakes()) {
      return `That would be ${steps()} steps, but the shaker made only ${shakes()} shakes. Check both numbers.`;
    }
    return "";
  };
  const valid = () => entered() && !error();

  function save(event: SubmitEvent) {
    event.preventDefault();
    if (valid()) submitTrial(start.count(), end.count());
  }

  return (
    <form onSubmit={save}>
      <div class="tune-label">Trial finished</div>
      <div class="tune-setting">{settingLabel(props.trial)}</div>
      <CountField
        id="tune-end" label="Total steps on the Digivice now" field={end}
        invalid={!!error()} errorId="tune-count-error"
      />
      <CountField
        id="tune-start" label="Total steps before the run" field={start}
        invalid={!!error()} errorId="tune-count-error"
      />
      <p class="tune-text" role="status">
        {valid() ? `The Digivice counted ${steps()} steps from ${shakes()} shakes.` : ""}
      </p>
      <p class="tune-error" id="tune-count-error" role="alert">{error()}</p>
      <p class="tune-text">
        Did a battle start during the run without a pause? Then the count is too low, so discard it.
      </p>
      <div class="btn-row">
        <button class="btn-primary" type="submit" disabled={!valid()}>Save</button>
        <button class="btn-secondary" type="button" onClick={() => sendSmartTune("discard")}>Discard</button>
      </div>
    </form>
  );
}
