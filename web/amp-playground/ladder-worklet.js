import { LadderFilter } from './ladder-dsp.js';

class AmpLadderFilterProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'enabled', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'a-rate' },
      { name: 'cutoff', defaultValue: 1800, minValue: 200, maxValue: 12000, automationRate: 'k-rate' },
      { name: 'resonance', defaultValue: 0.46, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'saturation', defaultValue: 0.24, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'envelope', defaultValue: 0.5, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'poles', defaultValue: 4, minValue: 2, maxValue: 4, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    this.ladder = new LadderFilter(sampleRate);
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
    this.ladder.process(inputs[0] || this.empty, outputs[0] || this.empty, parameters);
    return true;
  }
}

registerProcessor('amp-ladder-filter', AmpLadderFilterProcessor);
