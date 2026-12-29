import { createBattleDetector } from "./battle-detector";
import { createLevelMeter } from "./shaking-check";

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
    #meter = createLevelMeter(sampleRate);

    process([[samples]]: [Float32Array[]]): boolean {
      if (!samples) return true;
      if (this.#detector.push(samples) !== null) this.port.postMessage("battle");
      const levels = this.#meter.push(samples);
      if (levels) this.port.postMessage(levels, [levels.buffer]);
      return true;
    }
  },
);
