import { StateFlags, saveWindowState } from "@tauri-apps/plugin-window-state";
import { check } from "@tauri-apps/plugin-updater";
import { createSignal, onCleanup } from "solid-js";

export interface AppUpdate {
  version: string;
  phase: "available" | "installing" | "failed";
}

/** The answer to a check that the user asked for. */
export interface UpdateNotice {
  label: string;
  tone: "muted" | "success" | "danger";
}

const CHECK_MS = 60 * 60 * 1000;
const CHECK_TIMEOUT_MS = 15_000;
const NOTICE_SHOWN_MS = 5000;
const CHECKING: UpdateNotice = { label: "Checking for updates…", tone: "muted" };

export function createUpdates() {
  const [update, setUpdate] = createSignal<AppUpdate | null>(null);
  const [notice, setNotice] = createSignal<UpdateNotice | null>(null);
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;

  const look = async () => {
    const found = await check({ timeout: CHECK_TIMEOUT_MS });
    if (update()?.phase !== "installing") setUpdate(found && { version: found.version, phase: "available" });
    return found;
  };

  const lookQuietly = () => {
    if (!update()) look().catch((error) => console.warn("Update check failed:", error));
  };

  const lookNow = async () => {
    if (update()?.phase === "installing" || notice() === CHECKING) return;
    clearTimeout(noticeTimer);
    setNotice(CHECKING);
    try {
      const found = await look();
      setNotice(found ? { label: `${found.version} available`, tone: "success" } : { label: "Up to date", tone: "success" });
    } catch (error) {
      console.warn("Update check failed:", error);
      setNotice({ label: "Update check failed", tone: "danger" });
    }
    noticeTimer = setTimeout(() => setNotice(null), NOTICE_SHOWN_MS);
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

  lookQuietly();
  const timer = setInterval(lookQuietly, CHECK_MS);
  onCleanup(() => {
    clearInterval(timer);
    clearTimeout(noticeTimer);
  });

  return { update, notice, lookNow, install };
}
