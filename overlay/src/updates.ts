import { StateFlags, saveWindowState } from "@tauri-apps/plugin-window-state";
import { check } from "@tauri-apps/plugin-updater";
import { createSignal, onCleanup } from "solid-js";

export interface AppUpdate {
  version: string;
  phase: "available" | "installing" | "failed";
}

const CHECK_MS = 60 * 60 * 1000;

export function createUpdates() {
  const [update, setUpdate] = createSignal<AppUpdate | null>(null);

  const look = async () => {
    if (update()) return;
    const found = await check().catch((error) => console.warn("Update check failed:", error));
    if (found) setUpdate({ version: found.version, phase: "available" });
  };

  const install = async () => {
    const current = update();
    if (!current || current.phase === "installing") return;
    setUpdate({ ...current, phase: "installing" });
    try {
      // The installer ends the app without the exit event that normally saves the position.
      await saveWindowState(StateFlags.POSITION | StateFlags.SIZE);
      const latest = await check();
      if (!latest) return setUpdate(null);
      await latest.downloadAndInstall();
    } catch (error) {
      console.error("Update failed:", error);
      setUpdate({ ...current, phase: "failed" });
    }
  };

  look();
  const timer = setInterval(look, CHECK_MS);
  onCleanup(() => clearInterval(timer));

  return { update, install };
}
