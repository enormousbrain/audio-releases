// Streaming STFT pitch transposition of the original audio, including chords.
// Instantaneous frequencies come from frame-to-frame phase differences; moving
// fixed delay grains cannot provide accurate pitch for arbitrary source periods.
// The transposer follows phase-vocoder analysis and overlap-add synthesis.
// An optional monophonic detector steers its ratio for pitch correction.
// Background: https://blogs.zynaptiq.com/bernsee/pitch-shifting-using-the-ft/
import { PitchCorrection } from './correction-dsp.js';
const TAU = Math.PI * 2;
const correctionNoteParameters = Array.from({ length: 12 }, (_, note) => `correctionNote${note}`);
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
function parameter(parameters, name, index, fallback, low, high) {
  const values = parameters?.[name];
  const value = typeof values === 'number' ? values : values?.[values.length > 1 ? index : 0];
  return Number.isFinite(value) ? clamp(value, low, high) : fallback;
}
function sample(value) { return Number.isFinite(value) ? clamp(value, -32, 32) : 0; }

export class PitchShifter {
  constructor(sampleRate = 48000, { alignDry = false, vocal = false } = {}) {
    this.alignDry = alignDry === true;
    this.vocal = vocal === true;
    this.sampleRate = Number.isFinite(sampleRate) ? clamp(sampleRate, 8000, 192000) : 48000;
    this.size = clamp(2 ** Math.round(Math.log2(2048 * this.sampleRate / 48000)), 512, 8192);
    this.half = this.size / 2;
    this.hop = this.size / 8;
    this.latencyFrames = this.size;
    this.inputMask = this.size - 1;
    this.outputMask = this.size * 2 - 1;
    this.writeIndex = 0;
    this.readIndex = 0;
    this.hopRemaining = this.hop;
    this.ratio = 1;
    this.shiftBlend = 0;
    this.correction = new PitchCorrection(this.sampleRate, { vocal: this.vocal });
    this.processedMix = 0;
    this.ratioStep = 1 - Math.exp(-1 / (0.012 * this.sampleRate));
    this.blendStep = 1 - Math.exp(-1 / (0.008 * this.sampleRate));
    this.hardness = 0;
    this.initialized = false;
    this.active = false;
    this.warmRemaining = 0;
    this.activationBlend = 0;
    this.activationStep = 1 / Math.max(1, Math.round(this.sampleRate * 0.006));
    this.window = new Float64Array(this.size);
    this.cos = new Float64Array(this.half);
    this.sin = new Float64Array(this.half);
    this.reverse = new Uint16Array(this.size);
    const bits = Math.round(Math.log2(this.size));
    for (let i = 0; i < this.size; i++) {
      this.window[i] = 0.5 - 0.5 * Math.cos(TAU * i / this.size);
      let source = i, reversed = 0;
      for (let bit = 0; bit < bits; bit++) { reversed = reversed * 2 + (source & 1); source >>>= 1; }
      this.reverse[i] = reversed;
    }
    for (let i = 0; i < this.half; i++) { this.cos[i] = Math.cos(TAU * i / this.size); this.sin[i] = Math.sin(TAU * i / this.size); }
    this.channels = Array.from({ length: 2 }, () => ({
      input: new Float64Array(this.size), output: new Float64Array(this.size * 2),
      real: new Float64Array(this.size), imaginary: new Float64Array(this.size),
      previousPhase: new Float64Array(this.half + 1), phase: new Float64Array(this.half + 1), valid: new Uint8Array(this.half + 1),
      magnitude: new Float64Array(this.half + 1), frequency: new Float64Array(this.half + 1),
      seedMagnitude: new Float64Array(this.half + 1), seedPhase: new Float64Array(this.half + 1),
      peak: 0,
    }));
  }

  _fft(real, imaginary, inverse = false) {
    for (let i = 0; i < this.size; i++) {
      const j = this.reverse[i];
      if (j > i) {
        const r = real[i], m = imaginary[i]; real[i] = real[j]; imaginary[i] = imaginary[j]; real[j] = r; imaginary[j] = m;
      }
    }
    for (let width = 2; width <= this.size; width *= 2) {
      const half = width / 2, stride = this.size / width;
      for (let start = 0; start < this.size; start += width) {
        for (let i = 0; i < half; i++) {
          const a = start + i, b = a + half, twiddle = i * stride;
          const cosine = this.cos[twiddle], sine = inverse ? this.sin[twiddle] : -this.sin[twiddle];
          const r = real[b] * cosine - imaginary[b] * sine;
          const m = real[b] * sine + imaginary[b] * cosine;
          real[b] = real[a] - r; imaginary[b] = imaginary[a] - m;
          real[a] += r; imaginary[a] += m;
        }
      }
    }
    if (inverse) for (let i = 0; i < this.size; i++) { real[i] /= this.size; imaginary[i] /= this.size; }
  }

  setMonitorEnabled(enabled) { this.correction.setMonitorEnabled(enabled); }

  pitchReading() {
    const detector = this.correction;
    const valid = detector.monitorEnabled && detector.tracking && detector.frequency > 0 && detector.confidence >= (this.vocal ? 0.85 : 0.92);
    return {
      frequency: valid ? detector.frequency : 0,
      confidence: valid ? detector.confidence : 0,
      targetNote: valid && detector.hasPitch && this.processedMix > 1e-7 ? detector.lockedNote : -1,
    };
  }

  _addFrame(target, samples) {
    // Eight overlapping periodic Hann windows have a squared sum of three.
    for (let i = 0; i < this.size; i++) {
      target.output[(this.readIndex + i + 1) & this.outputMask] += samples[i] * this.window[i] / 3;
    }
  }

  _render(channel) {
    const { real, imaginary, previousPhase, phase, valid, magnitude, frequency, seedMagnitude, seedPhase } = channel;
    for (let i = 0; i < this.size; i++) { real[i] = channel.input[(this.writeIndex + i) & this.inputMask] * this.window[i]; imaginary[i] = 0; }
    this._fft(real, imaginary);
    magnitude.fill(0); frequency.fill(0); seedMagnitude.fill(0);
    const binAngle = TAU / this.size, expectedStep = TAU * this.hop / this.size;
    const dc = real[0];
    for (let bin = 1; bin < this.half; bin++) {
      const amplitude = Math.hypot(real[bin], imaginary[bin]);
      const angle = Math.atan2(imaginary[bin], real[bin]);
      let deviation = angle - previousPhase[bin] - bin * expectedStep;
      previousPhase[bin] = angle;
      deviation -= TAU * Math.round(deviation / TAU);
      const angularFrequency = bin * binAngle + deviation / this.hop;
      const destination = Math.max(1, Math.floor(bin * this.ratio));
      if (destination >= this.half || angularFrequency * this.ratio >= Math.PI || amplitude < 1e-12) continue;
      magnitude[destination] += amplitude;
      frequency[destination] += amplitude * angularFrequency * this.ratio;
      if (amplitude > seedMagnitude[destination]) { seedMagnitude[destination] = amplitude; seedPhase[destination] = angle; }
    }
    real.fill(0); imaginary.fill(0); real[0] = dc;
    for (let bin = 1; bin < this.half; bin++) {
      if (magnitude[bin] < 1e-9) { valid[bin] = 0; continue; }
      if (!valid[bin]) { phase[bin] = seedPhase[bin]; valid[bin] = 1; }
      else phase[bin] += this.hop * frequency[bin] / magnitude[bin];
      phase[bin] -= TAU * Math.round(phase[bin] / TAU);
      real[bin] = magnitude[bin] * Math.cos(phase[bin]);
      imaginary[bin] = magnitude[bin] * Math.sin(phase[bin]);
      real[this.size - bin] = real[bin]; imaginary[this.size - bin] = -imaginary[bin];
    }
    this._fft(real, imaginary, true);
    this._addFrame(channel, real);
  }

  _renderFrame() {
    const left = this.channels[0], right = this.channels[1];
    let mono = true;
    for (let i = 0; i < this.size; i++) if (left.input[i] !== right.input[i]) { mono = false; break; }
    this._render(left);
    if (mono) {
      this._addFrame(right, left.real);
      right.previousPhase.set(left.previousPhase); right.phase.set(left.phase); right.valid.set(left.valid);
    } else this._render(right);
  }

  _activate() {
    // Dormant pedals keep only the input ring warm. Start fresh spectral state
    // without replaying a stale tail, and leave the dry signal audible while
    // overlap-add fills. Six milliseconds then crossfades into the ready wet
    // signal. A queued, enabled bank does this while its bank output is muted.
    this.active = true;
    this.hopRemaining = this.hop;
    this.warmRemaining = this.size + this.hop;
    this.activationBlend = 0;
    for (const channel of this.channels) {
      channel.output.fill(0); channel.previousPhase.fill(0); channel.phase.fill(0); channel.valid.fill(0);
      channel.peak = 0;
      for (const value of channel.input) channel.peak = Math.max(channel.peak, Math.abs(value));
    }
  }

  process(inputChannels, outputChannels, parameters = {}, outputRatios = null) {
    const length = outputChannels[0]?.length || 0;
    const semitones = parameter(parameters, 'semitones', 0, -12, -24, 12);
    const cents = parameter(parameters, 'cents', 0, 0, -100, 100);
    const interval = semitones + cents / 100;
    const neutral = Math.abs(interval) < 1e-8;
    const manualRatio = neutral ? 1 : 2 ** (interval / 12);
    let allowed = 0;
    for (let note = 0; note < 12; note++) if (parameter(parameters, correctionNoteParameters[note], 0, 1, 0, 1) >= 0.5) allowed |= 1 << note;
    const hardness = parameter(parameters, 'correctionHardness', 0, 0, 0, 1);
    if (hardness !== this.hardness) {
      this.hardness = hardness;
      this.ratioStep = 1 - Math.exp(-1 / ((.012 * (1 - hardness) ** 2 + .0005 * hardness) * this.sampleRate));
      this.blendStep = 1 - Math.exp(-1 / ((.008 * (1 - hardness) + .002 * hardness) * this.sampleRate));
    }
    this.correction.setParameters(parameter(parameters, 'correctionEnabled', 0, 0, 0, 1) >= 0.5,
      parameter(parameters, 'correctionAmount', 0, 1, 0, 1), parameter(parameters, 'correctionSpeed', 0, 0.05, 0.005, 0.3), allowed, hardness,
      parameter(parameters, 'correctionAnchor', 0, 0, 0, 2), parameter(parameters, 'correctionAnchorWindow', 0, .1, .04, .3));
    if (!this.initialized) {
      const enabled = parameter(parameters, 'enabled', 0, 0, 0, 1) >= 0.5;
      this.ratio = enabled ? manualRatio : 1;
      this.shiftBlend = enabled && !neutral ? 1 : 0;
      this.initialized = true;
    }
    for (let frame = 0; frame < length; frame++) {
      const left = sample(inputChannels[0]?.[frame]);
      const right = sample((inputChannels[1] || inputChannels[0])?.[frame]);
      const delayedLeft = this.channels[0].input[this.writeIndex];
      const delayedRight = this.channels[1].input[this.writeIndex];
      this.channels[0].input[this.writeIndex] = left; this.channels[1].input[this.writeIndex] = right;
      this.channels[0].peak = Math.max(this.channels[0].peak, Math.abs(left));
      this.channels[1].peak = Math.max(this.channels[1].peak, Math.abs(right));
      const enabled = parameter(parameters, 'enabled', frame, 0, 0, 1) >= 0.5;
      const manualInterval = enabled ? interval : 0;
      const automatic = this.correction.process(left, right, manualInterval);
      const graphical = Number.isFinite(parameters.graphicalShift);
      const correction = graphical ? clamp(parameters.graphicalShift, -12, 12) : automatic;
      const targetRatio = correction === 0 ? (enabled ? manualRatio : 1) : 2 ** ((manualInterval + correction) / 12);
      const targetBlend = (enabled && !neutral) || (graphical ? Math.abs(correction)>1e-7 : this.correction.hasCorrection) ? 1 : 0;
      this.ratio += this.ratioStep * (targetRatio - this.ratio);
      if (Math.abs(this.ratio - targetRatio) < 1e-12) this.ratio = targetRatio;
      if (outputRatios && frame < outputRatios.length) outputRatios[frame] = this.ratio;
      this.shiftBlend += this.blendStep * (targetBlend - this.shiftBlend);
      if (Math.abs(this.shiftBlend - targetBlend) < 1e-6) this.shiftBlend = targetBlend;
      const processedMix = parameter(parameters, 'mix', frame, 1, 0, 1);
      this.processedMix = processedMix;
      const requestedAmount = (enabled || this.correction.armed || graphical) ? processedMix * this.shiftBlend : 0;
      // Warm the existing spectral window while acquiring the first note.
      // No second audio buffer is needed for correction.
      if (requestedAmount > 1e-7 || ((this.correction.armed || graphical) && processedMix > 1e-7)) {
        if (!this.active) this._activate();
        if (this.warmRemaining > 0) this.warmRemaining--;
        else this.activationBlend = Math.min(1, this.activationBlend + this.activationStep);
      } else if (this.active) {
        this.active = false; this.activationBlend = 0; this.warmRemaining = 0;
      }
      const amount = this.active ? requestedAmount * this.activationBlend : 0;
      for (let channel = 0; channel < outputChannels.length; channel++) {
        const dry = channel === 0 ? (this.alignDry ? delayedLeft : left)
          : channel === 1 ? (this.alignDry ? delayedRight : right) : sample(inputChannels[channel]?.[frame]);
        if (channel > 1) { outputChannels[channel][frame] = dry; continue; }
        const state = this.channels[channel];
        // Bound occasional phase-vocoder transient overshoots to source
        // headroom. The outer graph retains its normal peak protection too.
        const wet = clamp(state.output[this.readIndex], -state.peak, state.peak);
        outputChannels[channel][frame] = amount === 0 ? dry : dry * (1 - amount) + wet * amount;
      }
      this.channels[0].output[this.readIndex] = 0; this.channels[1].output[this.readIndex] = 0;
      this.writeIndex = (this.writeIndex + 1) & this.inputMask;
      if (this.active) {
        this.hopRemaining--;
        if (this.hopRemaining === 0) { this.hopRemaining = this.hop; this._renderFrame(); }
      }
      this.readIndex = (this.readIndex + 1) & this.outputMask;
    }
  }
}
