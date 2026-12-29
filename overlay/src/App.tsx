import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import AddressForm from "./AddressForm";
import { chime, listenForBattles, type BattleListener, type Listening } from "./battle-listener";
import { openConnection, type Connection } from "./connection";
import Readout from "./Readout";
import { createShakingCheck } from "./shaking-check";
import { createUpdates } from "./updates";
import {
  initialOverlay,
  isRunning,
  normalizeAddress,
  parseMessage,
  reduce,
  retryDelay,
  type Command,
  type OverlayEvent,
} from "./shaker";

const MICROPHONE_RETRY_MS = 5000;

export default function App() {
  const [address, setAddress] = createSignal(localStorage.getItem("address") ?? "");
  const [overlay, setOverlay] = createSignal(initialOverlay(normalizeAddress(address())));
  const updates = createUpdates();
  const [editing, setEditing] = createSignal(false);
  const [wantsListening, setWantsListening] = createSignal(localStorage.getItem("listen") === "on");
  const [wantsSound, setWantsSound] = createSignal(localStorage.getItem("sound") === "on");
  const [openMicrophone, setOpenMicrophone] = createSignal<Listening>("checking");
  const [microphoneName, setMicrophoneName] = createSignal("the microphone");
  let connection: Connection | undefined;

  const dispatch = (event: OverlayEvent) => setOverlay((current) => reduce(current, event));

  const linked = () => {
    const current = overlay();
    return current.view === "needsAddress" ? null : current;
  };
  const link = createMemo(() => linked()?.link, undefined, { equals: (a, b) => a?.id === b?.id });

  createEffect(() => {
    const current = link();
    if (!current) return;
    const { id: linkId, url, retries } = current;

    const timer = setTimeout(() => {
      connection = openConnection(url, {
        opened: () => dispatch({ type: "opened", linkId, at: Date.now() }),
        closed: () => dispatch({ type: "closed", linkId }),
        message: (text) => {
          const message = parseMessage(text);
          if (message) dispatch({ type: "received", linkId, message, at: Date.now() });
        },
      });
    }, retryDelay(retries));

    onCleanup(() => {
      clearTimeout(timer);
      connection?.close();
    });
  });

  setInterval(() => dispatch({ type: "tick", at: Date.now() }), 500);
  listen("change-address", () => setEditing(true));
  listen("check-for-updates", updates.lookNow);

  const sendCommand = (command: Command) => {
    connection?.send({ type: "command", action: command });
    dispatch({ type: "commandSent", command, at: Date.now() });
  };

  const running = createMemo(() => isRunning(overlay()));
  const listening = (): Listening => {
    if (!wantsListening()) return "off";
    return running() ? openMicrophone() : "waiting";
  };
  const shakingFrequency = () => {
    const current = overlay();
    return current.view === "live" && current.state === "shaking" ? current.frequency : null;
  };

  createEffect(() => {
    localStorage.setItem("listen", wantsListening() ? "on" : "off");
    localStorage.setItem("sound", wantsSound() ? "on" : "off");
    void invoke("show_settings", { listen: wantsListening(), sound: wantsSound() });
  });
  listen("toggle-listening", () => setWantsListening((wants) => !wants));
  listen("toggle-sound", () => setWantsSound((wants) => !wants));

  const onBattle = () => {
    if (!running()) return;
    connection?.send({ type: "battle" });
    dispatch({ type: "battleHeard" });
    sendCommand("stop");
    if (wantsSound()) chime();
    void invoke("reveal");
  };

  // The microphone is only open while the shaker runs.
  createEffect(() => {
    if (!wantsListening() || !running()) return;
    let listener: BattleListener | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let ended = false;
    let check = createShakingCheck();
    setOpenMicrophone("checking");

    const fail = () => {
      if (ended) return;
      listener = undefined;
      check = createShakingCheck();
      setOpenMicrophone("failed");
      retry = setTimeout(open, MICROPHONE_RETRY_MS);
    };
    const onLevels = (levels: Float32Array) => {
      check.push(levels, shakingFrequency());
      if (check.heard !== null) setOpenMicrophone(check.heard ? "heard" : "unheard");
    };
    const open = () =>
      listenForBattles({ battle: onBattle, levels: onLevels, lost: fail }).then((opened) => {
        if (ended) return opened.stop();
        listener = opened;
        if (opened.microphone) setMicrophoneName(opened.microphone);
        setOpenMicrophone("checking");
      }, fail);

    void open();
    onCleanup(() => {
      ended = true;
      clearTimeout(retry);
      listener?.stop();
    });
  });

  const save = (address: string, url: string) => {
    localStorage.setItem("address", address);
    setAddress(address);
    setEditing(false);
    dispatch({ type: "addressSaved", url });
  };

  return (
    <main class="panel" data-tauri-drag-region="deep">
      <Show
        when={!editing() && linked()}
        fallback={<AddressForm address={address()} notice={updates.notice()} onSave={save} onCancel={() => setEditing(false)} />}
      >
        {(overlay) => (
          <Readout
            overlay={overlay()}
            listening={listening()}
            microphone={microphoneName()}
            update={updates.update()}
            notice={updates.notice()}
            onCommand={sendCommand}
            onKeepCount={() => connection?.send({ type: "keepCount" })}
            onUpdate={updates.install}
          />
        )}
      </Show>
    </main>
  );
}
