import workletUrl from "./battle-listener.worklet?worker&url";

/**
 * - `waiting`: listens as soon as the shaker runs
 * - `checking`: open, but there was not enough shaking yet to tell whether it hears the shaker
 */
export type Listening = "off" | "waiting" | "checking" | "heard" | "unheard" | "failed";

export interface BattleListener {
  microphone: string;
  stop(): void;
}

export async function listenForBattles(on: {
  battle(): void;
  levels(levels: Float32Array): void;
  lost(): void;
}): Promise<BattleListener> {
  const stream = await navigator.mediaDevices.getUserMedia({
    // Speech clean-up would remove the melody together with the shaking.
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
  });
  const [track] = stream.getAudioTracks();
  const context = new AudioContext();
  const stop = () => {
    track!.onended = null;
    track!.stop();
    void context.close();
  };

  try {
    await context.audioWorklet.addModule(workletUrl);
    const node = new AudioWorkletNode(context, "battle-listener", { numberOfOutputs: 0 });
    node.port.onmessage = ({ data }: MessageEvent<"battle" | Float32Array>) =>
      data === "battle" ? on.battle() : on.levels(data);
    context.createMediaStreamSource(stream).connect(node);
  } catch (error) {
    stop();
    throw error;
  }

  track!.onended = () => {
    stop();
    on.lost();
  };
  return { microphone: track!.label, stop };
}

export function chime() {
  const context = new AudioContext();
  const notes = [660, 880, 1320].map((frequency, i) => {
    const at = context.currentTime + i * 0.25;
    const note = new OscillatorNode(context, { frequency });
    const volume = new GainNode(context, { gain: 0 });
    volume.gain.setValueAtTime(0.4, at);
    volume.gain.exponentialRampToValueAtTime(0.001, at + 0.24);
    note.connect(volume).connect(context.destination);
    note.start(at);
    note.stop(at + 0.25);
    return note;
  });
  notes.at(-1)!.onended = () => void context.close();
}
