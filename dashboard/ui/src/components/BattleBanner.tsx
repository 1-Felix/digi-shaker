import { createEffect, Match, Show, Switch } from "solid-js";
import { esp32Connected, keepCount, resetCount, status } from "../lib/ws";

const PAGE_TITLE = document.title;

export default function BattleBanner() {
  const battle = () => status()?.battle;
  const stopped = () => status()?.state === "idle";
  const steps = () => battle()!.savedSteps ?? status()!.calibratedStepCount;
  const time = () => new Date(battle()!.heardAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const progress = () => {
    if (stopped()) return "Shaker stopped";
    return esp32Connected() ? "Shaker not stopped yet" : "Shaker offline, it will be stopped when it reconnects";
  };

  createEffect(() => {
    document.title = battle() ? `(!) Encounter – ${PAGE_TITLE}` : PAGE_TITLE;
  });

  return (
    <Show when={battle()}>
      {(battle) => (
        <div class="battle-banner">
          <div>
            <div class="battle-title" role="alert">Encounter detected</div>
            <div>{progress()}, heard at {time()} after {steps()} steps</div>
          </div>
          <Switch fallback={<button onClick={resetCount}>Monster encountered</button>}>
            <Match when={battle().savedSteps !== null}>
              <div>Saved, count reset</div>
            </Match>
            <Match when={battle().resetInMs !== null}>
              <div class="battle-countdown">
                <span>Count resets in {Math.ceil(battle().resetInMs! / 1000)} s</span>
                <button onClick={keepCount}>Keep the count</button>
              </div>
            </Match>
          </Switch>
        </div>
      )}
    </Show>
  );
}
