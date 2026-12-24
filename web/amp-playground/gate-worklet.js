import { LinkedNoiseGate } from './gate-dsp.js';
// Register the complete processor family with one awaited module load.
import './pitch-worklet.js';
import './synth-worklet.js';
import './ladder-worklet.js';

class AmpNoiseGateProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'enabled', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'a-rate' },
      { name: 'threshold', defaultValue: -55, minValue: -90, maxValue: -15, automationRate: 'k-rate' },
      { name: 'attack', defaultValue: 0.003, minValue: 0.001, maxValue: 0.05, automationRate: 'k-rate' },
      { name: 'hold', defaultValue: 0.08, minValue: 0, maxValue: 0.5, automationRate: 'k-rate' },
      { name: 'release', defaultValue: 0.12, minValue: 0.02, maxValue: 1, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    this.gate = new LinkedNoiseGate(sampleRate);
    this.empty = [];
    this.disposed = false;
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
    this.gate.process(inputs[0] || this.empty, outputs[0] || this.empty, parameters);
    return true;
  }
}

registerProcessor('amp-linked-noise-gate', AmpNoiseGateProcessor);
