import { GuitarSynth } from './synth-dsp.js';

class AmpGuitarSynthProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'enabled', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'a-rate' },
      { name: 'mix', defaultValue: 0.65, minValue: 0, maxValue: 1, automationRate: 'a-rate' },
      { name: 'wave', defaultValue: 0, minValue: 0, maxValue: 3, automationRate: 'k-rate' },
      { name: 'octave', defaultValue: 0, minValue: -1, maxValue: 1, automationRate: 'k-rate' },
      { name: 'wave2', defaultValue: 3, minValue: 0, maxValue: 3, automationRate: 'k-rate' },
      { name: 'octave2', defaultValue: 0, minValue: -1, maxValue: 1, automationRate: 'k-rate' },
      { name: 'detune', defaultValue: 0, minValue: -25, maxValue: 25, automationRate: 'k-rate' },
      { name: 'oscMix', defaultValue: 0.35, minValue: 0, maxValue: 1, automationRate: 'a-rate' },
      { name: 'cutoff', defaultValue: 2600, minValue: 120, maxValue: 8000, automationRate: 'k-rate' },
      { name: 'resonance', defaultValue: 0.8, minValue: 0.5, maxValue: 6, automationRate: 'k-rate' },
      { name: 'attack', defaultValue: 0.01, minValue: 0.002, maxValue: 0.4, automationRate: 'k-rate' },
      { name: 'release', defaultValue: 0.16, minValue: 0.02, maxValue: 1.2, automationRate: 'k-rate' },
      { name: 'glide', defaultValue: 0.035, minValue: 0, maxValue: 0.2, automationRate: 'k-rate' },
      // Internal routing parameters, not extra user-facing synthesizer controls.
      { name: 'trackingReference', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'trackingSemitones', defaultValue: 0, minValue: -25, maxValue: 13, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    this.synth = new GuitarSynth(sampleRate);
    this.empty = [];
    this.disposed = false;
    // Match PitchShifter's active STFT latency when tracking the clean reference
    // before the synth so envelope (inputs[0]) and pitch (inputs[1]) stay aligned.
    const sr = Number.isFinite(sampleRate) ? Math.max(8000, Math.min(192000, sampleRate)) : 48000;
    this.refDelayLength = Math.max(512, Math.min(8192, 2 ** Math.round(Math.log2(2048 * sr / 48000))));
    this.refDelayMask = this.refDelayLength - 1;
    this.refRing = [new Float32Array(this.refDelayLength), new Float32Array(this.refDelayLength)];
    this.refBlock = [new Float32Array(128), new Float32Array(128)];
    this.refWrite = 0;
    this.port.onmessage = event => {
      if (event.data?.type !== 'dispose' || this.disposed) return;
      this.disposed = true;
      this.port.onmessage = null;
      this.port.close();
    };
  }

  process(inputs, outputs, parameters) {
    if (this.disposed) {
      for (const bus of outputs) for (const channel of bus) channel.fill(0);
      return false;
    }
    const rawRef = inputs[1] || this.empty;
    const refLen = rawRef[0]?.length || 0;
    let reference = rawRef;
    if (refLen > 0) {
      if (this.refBlock[0].length < refLen) {
        this.refBlock = [new Float32Array(refLen), new Float32Array(refLen)];
      }
      const chCount = Math.min(2, rawRef.length);
      const mask = this.refDelayMask;
      let write = this.refWrite;
      for (let i = 0; i < refLen; i++) {
        for (let ch = 0; ch < chCount; ch++) {
          const ring = this.refRing[ch];
          this.refBlock[ch][i] = ring[write];
          const s = rawRef[ch]?.[i];
          ring[write] = Number.isFinite(s) ? s : 0;
        }
        write = (write + 1) & mask;
      }
      this.refWrite = write;
      const semitones = parameters.trackingSemitones?.[0] ?? 0;
      const useDelayed = (parameters.trackingReference?.[0] ?? 0) >= 0.5 && Math.abs(semitones) > 1e-8;
      if (useDelayed) {
        reference = chCount === 1
          ? [this.refBlock[0].subarray(0, refLen)]
          : [this.refBlock[0].subarray(0, refLen), this.refBlock[1].subarray(0, refLen)];
      }
    }
    this.synth.process(inputs[0] || this.empty, outputs[0] || this.empty, parameters, reference);
    return true;
  }
}

registerProcessor('amp-guitar-synth', AmpGuitarSynthProcessor);
