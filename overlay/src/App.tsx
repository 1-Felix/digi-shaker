import { listen } from "@tauri-apps/api/event";
import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import AddressForm from "./AddressForm";
import { openConnection, type Connection } from "./connection";
import Readout from "./Readout";
import { createUpdates } from "./updates";
import {
  initialOverlay,
  normalizeAddress,
  parseMessage,
  reduce,
  retryDelay,
  type Command,
  type OverlayEvent,
} from "./shaker";

export default function App() {
  const [address, setAddress] = createSignal(localStorage.getItem("address") ?? "");
  const [overlay, setOverlay] = createSignal(initialOverlay(normalizeAddress(address())));
  const updates = createUpdates();
  const [editing, setEditing] = createSignal(false);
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

  const sendCommand = (command: Command) => {
    connection?.send({ type: "command", action: command });
    dispatch({ type: "commandSent", command, at: Date.now() });
  };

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
        fallback={<AddressForm address={address()} onSave={save} onCancel={() => setEditing(false)} />}
      >
        {(overlay) => <Readout overlay={overlay()} update={updates.update()} onCommand={sendCommand} onUpdate={updates.install} />}
      </Show>
    </main>
  );
}
