import { createSignal, onMount } from "solid-js";
import { normalizeAddress } from "./shaker";
import type { UpdateNotice } from "./updates";

export default function AddressForm(props: {
  address: string;
  notice: UpdateNotice | null;
  onSave(address: string, url: string): void;
  onCancel(): void;
}) {
  const [invalid, setInvalid] = createSignal(false);
  let input!: HTMLInputElement;

  onMount(() => {
    input.focus();
    input.select();
  });

  const save = (event: SubmitEvent) => {
    event.preventDefault();
    const url = normalizeAddress(input.value);
    if (url) props.onSave(input.value.trim(), url);
    else setInvalid(true);
  };

  const status = () => {
    if (invalid()) return { label: "Try an address like host:3982", tone: "danger" };
    return props.notice ?? { label: "Dashboard address", tone: "muted" };
  };

  return (
    <form class="address" onSubmit={save} onKeyDown={(event) => event.key === "Escape" && props.onCancel()}>
      <div class={`label ${status().tone}`} role="status">
        {status().label}
      </div>
      <input
        ref={input}
        value={props.address}
        placeholder="192.168.0.10:3982"
        aria-label="Dashboard address, Enter to save"
        aria-invalid={invalid()}
        autocomplete="off"
        spellcheck={false}
        onInput={() => setInvalid(false)}
      />
    </form>
  );
}
