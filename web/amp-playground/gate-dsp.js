// Shared verbatim by the AudioWorklet and sample-level DSP tests. The detector is
// linked across channels, so gating never pulls a stereo image to one side.
export class LinkedNoiseGate {
  constructor(sampleRate) {
    this.sampleRate = sampleRate;
    this.envelope = 0;
    this.gain = 0;
    this.open = false;
    this.holdRemaining = 0;
    this.detectorAttack = Math.exp(-1 / (0.001 * sampleRate));
    this.detectorRelease = Math.exp(-1 / (0.02 * sampleRate));
  }

  process(input, output, parameters) {
    const length = output[0]?.length || 0;
    const at = (name, frame = 0) => {
      const values = parameters[name];
      return values.length > 1 ? values[frame] : values[0];
    };
    const threshold = 10 ** (at('threshold') / 20);
    const closingThreshold = threshold * 0.6309573445; // 4 dB of hysteresis.
    const attack = Math.exp(-1 / (Math.max(0.001, at('attack')) * this.sampleRate));
    const release = Math.exp(-1 / (Math.max(0.02, at('release')) * this.sampleRate));
    const holdFrames = Math.round(Math.max(0, at('hold')) * this.sampleRate);
    for (let frame = 0; frame < length; frame++) {
      let peak = 0;
      for (const channel of input) {
        const sample = channel[frame] || 0;
        if (Number.isFinite(sample)) peak = Math.max(peak, Math.abs(sample));
      }
      const detector = peak > this.envelope ? this.detectorAttack : this.detectorRelease;
      this.envelope = peak + detector * (this.envelope - peak);
      if (this.envelope >= threshold) {
        this.open = true;
        this.holdRemaining = holdFrames;
      } else if (this.open && this.envelope >= closingThreshold) {
        this.holdRemaining = holdFrames;
      } else if (this.holdRemaining > 0) this.holdRemaining--;
      else this.open = false;
      const target = this.open ? 1 : 0;
      const coefficient = this.open ? attack : release;
      this.gain = target + coefficient * (this.gain - target);
      if (this.gain < 1e-7) this.gain = 0;
      else if (this.gain > 1 - 1e-7) this.gain = 1;
      const enabled = Math.max(0, Math.min(1, at('enabled', frame)));
      const gain = (1 - enabled) + enabled * this.gain;
      for (let channel = 0; channel < output.length; channel++) {
        const source = input[channel] || input[0];
        const value = source?.[frame] || 0;
        output[channel][frame] = Number.isFinite(value) ? value * gain : 0;
      }
    }
  }
}
