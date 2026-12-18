import { PitchShifter } from './pitch-dsp.js';

class AmpPitchShiftProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'enabled', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'a-rate' },
      { name: 'semitones', defaultValue: -12, minValue: -24, maxValue: 12, automationRate: 'k-rate' },
      { name: 'cents', defaultValue: 0, minValue: -100, maxValue: 100, automationRate: 'k-rate' },
      { name: 'mix', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'a-rate' },
      { name: 'correctionEnabled', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'correctionAmount', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'correctionSpeed', defaultValue: 0.05, minValue: 0.005, maxValue: 0.3, automationRate: 'k-rate' },
      ...Array.from({ length: 12 }, (_, note) => ({ name: `correctionNote${note}`, defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'k-rate' })),
    ];
  }

  constructor() {
    super();
    this.shifter = new PitchShifter(sampleRate);
    this.empty = [];
    this.disposed = false;
    this.monitorEnabled = false;
    this.monitorEpoch = 0;
    this.monitorFrames = 0;
    this.port.onmessage = event => {
      if (this.disposed) return;
      if (event.data?.type === 'pitch-monitor') {
        this.monitorEnabled = event.data.enabled === true;
        this.monitorEpoch = event.data.epoch;
        this.monitorFrames = 0;
        this.shifter.setMonitorEnabled(this.monitorEnabled);
        return;
      }
      if (event.data?.type !== 'dispose') return;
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
    this.shifter.process(inputs[0] || this.empty, outputs[0] || this.empty, parameters);
    if (this.monitorEnabled) {
      const frames = outputs[0]?.[0]?.length || 0;
      this.monitorFrames += frames;
      // Read-only telemetry stays outside the per-sample loop, at most 20 Hz.
      if (this.monitorFrames >= sampleRate / 20) {
        this.monitorFrames %= sampleRate / 20;
        this.port.postMessage({ type: 'pitch-reading', epoch: this.monitorEpoch,
          audioTime: currentTime + frames / sampleRate, ...this.shifter.pitchReading() });
      }
    }
    return true;
  }
}

registerProcessor('amp-pitch-shift', AmpPitchShiftProcessor);
