import { createSignal, Match, Show, Switch } from "solid-js";
import {
  calibrationData, esp32Connected, sendCommand, sendSmartTune, smartTune, status, submitTrialSteps,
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
              <Match when={tune().trial}>
                {(trial) => <Running trial={trial()} preparing={tune().phase === "preparing"} />}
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
        60 seconds at a time, and after each run you enter how many steps the Digivice counted.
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

function Ready(props: { tune: SmartTuneState }) {
  return (
    <>
      <Show
        when={props.tune.next}
        fallback={
          <p class="tune-text">
            {props.tune.best
              ? "Another trial is unlikely to find a better setting."
              : "No setting is left to try. Lower the amplitude or the frequency in the Tuning panel."}
          </p>
        }
      >
        {(next) => (
          <>
            <div class="tune-label">Next setting to try</div>
            <div class="tune-setting">{settingLabel(next())}</div>
            <p class="tune-text">Expected: {rateLabel(next())} ({rangeLabel(next())})</p>
            <p class="tune-text">
              Write down the Digivice's step count before you run the trial. You need it afterwards.
            </p>
          </>
        )}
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

      <Show when={props.tune.next && !esp32Connected()}>
        <p class="tune-error" id="tune-offline">The ESP32 is offline, so you cannot run a trial.</p>
      </Show>
      <div class="btn-row">
        <Show when={props.tune.next}>
          <button
            class="btn-primary"
            disabled={!esp32Connected()}
            aria-describedby={esp32Connected() ? undefined : "tune-offline"}
            onClick={() => sendSmartTune("runTrial")}
          >
            Run trial
          </button>
          <button class="btn-secondary" onClick={() => sendSmartTune("tooRough")}>Too rough</button>
        </Show>
        <Show when={props.tune.best}>
          <button
            class={props.tune.next ? "btn-secondary" : "btn-primary"}
            onClick={() => sendSmartTune("finish")}
          >
            Use best
          </button>
        </Show>
        <button class="btn-secondary" onClick={() => sendSmartTune("cancel")}>Cancel</button>
      </div>
    </>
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

function Running(props: { trial: Trial; preparing: boolean }) {
  const expected = () => props.trial.expectedOscillations;
  const done = () => {
    const { startSteps } = props.trial;
    if (startSteps === null) return 0;
    return Math.min(Math.max((status()?.stepCount ?? 0) - startSteps, 0), expected());
  };
  const progress = () => `${done()} of ${expected()} shakes`;
  return (
    <>
      <div class="tune-label">{props.preparing ? "Preparing the trial" : "Trial is running"}</div>
      <div class="tune-setting">{settingLabel(props.trial)}</div>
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
      <div class="btn-row">
        <button class="btn-danger" onClick={() => sendCommand("stop")}>Stop</button>
        <button class="btn-secondary" onClick={() => sendSmartTune("tooRough")}>Too rough</button>
      </div>
    </>
  );
}

function Reading(props: { trial: Trial }) {
  const [steps, setSteps] = createSignal(NaN);
  const max = () => props.trial.oscillations ?? 0;
  const valid = () => Number.isInteger(steps()) && steps() >= 0 && steps() <= max();
  const invalid = () => !Number.isNaN(steps()) && !valid();

  function save(event: SubmitEvent) {
    event.preventDefault();
    if (valid()) submitTrialSteps(steps());
  }

  return (
    <form onSubmit={save}>
      <div class="tune-label">Trial finished</div>
      <div class="tune-setting">{settingLabel(props.trial)}</div>
      <p class="tune-text">
        <label for="tune-steps">Steps the Digivice counted during the run</label>
        <br />
        <span class="tune-label" id="tune-steps-hint">
          The count it shows now, minus the count you wrote down.
        </span>
      </p>
      <div class="tune-entry">
        <input
          id="tune-steps"
          type="number"
          inputmode="numeric"
          min="0"
          max={max()}
          step="1"
          aria-describedby="tune-steps-hint tune-steps-error"
          aria-invalid={invalid()}
          onInput={(e) => setSteps(e.currentTarget.valueAsNumber)}
        />
        <button class="btn-primary" type="submit" disabled={!valid()}>Save</button>
      </div>
      <p class="tune-error" id="tune-steps-error" role="alert">
        {invalid() ? `Enter a whole number from 0 to ${max()}.` : ""}
      </p>
      <p class="tune-text">
        Did a battle interrupt the run? Then the count is too low, so discard it.
      </p>
      <button class="btn-secondary" type="button" onClick={() => sendSmartTune("discard")}>Discard</button>
    </form>
  );
}
