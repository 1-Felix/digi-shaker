import workletUrl from "./battle-listener.worklet?worker&url";

export interface BattleListener {
  stop(): void;
}

export async function listenForBattles(on: { battle(): void; lost(): void }): Promise<BattleListener> {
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
    node.port.onmessage = on.battle;
    context.createMediaStreamSource(stream).connect(node);
  } catch (error) {
    stop();
    throw error;
  }

  track!.onended = () => {
    stop();
    on.lost();
  };
  return { stop };
}
