import { createBattleDetector } from "./battle-detector";

// TypeScript's DOM library leaves out the globals of an audio worklet.
declare const sampleRate: number;
declare function registerProcessor(name: string, processor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

registerProcessor(
  "battle-listener",
  class extends AudioWorkletProcessor {
    #detector = createBattleDetector(sampleRate);

    process([[samples]]: [Float32Array[]]): boolean {
      if (samples && this.#detector.push(samples) !== null) this.port.postMessage("battle");
      return true;
    }
  },
);
