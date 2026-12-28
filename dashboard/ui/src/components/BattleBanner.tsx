import { createEffect, Show } from "solid-js";
import { esp32Connected, resetCount, status } from "../lib/ws";

const PAGE_TITLE = document.title;

export default function BattleBanner() {
  const battle = () => status()?.battle;
  const stopped = () => status()?.state === "idle";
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
      <div class="battle-banner">
        <div role="alert">
          <div class="battle-title">Encounter detected</div>
          <div>{progress()}, heard at {time()} after {status()!.calibratedStepCount} steps</div>
        </div>
        <button onClick={resetCount}>Monster encountered</button>
      </div>
    </Show>
  );
}
