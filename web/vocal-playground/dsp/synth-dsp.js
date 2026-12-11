// Monophonic guitar resynthesis, shared by the AudioWorklet and sample tests.
// The bounded, decimated difference-function detector follows YIN's cumulative
// mean normalization (de Cheveigne / Kawahara, JASA 2002, doi:10.1121/1.1458024).
// This is an original implementation, not copied library code. It estimates one
// fundamental: chords and noisy/percussive attacks are intentionally not notes.
const TAU = 2 * Math.PI;
const DEFAULT_RATE = 48000;
const MIN_FREQUENCY = 65;
const MAX_FREQUENCY = 1400;
const TRACKING_FLOOR = 0.0015;

const bound = (value, fallback, min, max) => Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
const parameter = (parameters, name, fallback, min, max) => bound(parameters[name]?.[0], fallback, min, max);
const clean = value => Number.isFinite(value) ? value : 0;

// Polynomial correction at the discontinuity of a saw/square oscillator. The
// correction reduces aliasing; it is not a claim of an ideal brick-wall spectrum.
function blep(phase, increment) {
  if (phase < increment) {
    const t = phase / increment;
    return t + t - t * t - 1;
  }
  if (phase > 1 - increment) {
    const t = (phase - 1) / increment;
    return t * t + t + t + 1;
  }
  return 0;
}

function oscillator(phase, increment, sawWeight, pulseWeight, triangleWeight, sineWeight) {
  let value = 0;
  if (sawWeight > 1e-6) value += sawWeight * (2 * phase - 1 - blep(phase, increment));
  if (pulseWeight > 1e-6) {
    const shifted = phase < 0.5 ? phase + 0.5 : phase - 0.5;
    value += pulseWeight * ((phase < 0.5 ? 1 : -1) + blep(phase, increment) - blep(shifted, increment));
  }
  if (triangleWeight > 1e-6 || sineWeight > 1e-6) {
    const theta = TAU * phase;
    const sine = Math.sin(theta);
    value += sineWeight * sine;
    // A soft triangle made from its first three odd harmonics. Exclude partials
    // above 45% of sample rate; unlike a naive triangle, no aliased corner remains.
    if (triangleWeight > 1e-6) {
      let triangle = sine;
      if (increment * 3 < 0.45) triangle -= Math.sin(theta * 3) / 9;
      if (increment * 5 < 0.45) triangle += Math.sin(theta * 5) / 25;
      value += triangleWeight * triangle * (8 / (Math.PI * Math.PI));
    }
  }
  return value;
}

export class GuitarSynth {
  constructor(sampleRate = DEFAULT_RATE, { vocal = false } = {}) {
    this.vocal = vocal === true;
    this.minHz = this.vocal ? 40 : MIN_FREQUENCY;
    this.maxHz = this.vocal ? 1600 : MAX_FREQUENCY;
    this.sampleRate = bound(sampleRate, DEFAULT_RATE, 8000, 384000);
    this.decimation = Math.max(1, Math.floor(this.sampleRate / 11025));
    this.analysisRate = this.sampleRate / this.decimation;
    this.minimumLag = Math.max(2, Math.floor(this.analysisRate / this.maxHz));
    this.maximumLag = Math.ceil(this.analysisRate / this.minHz);
    this.windowSize = 256;
    this.analysisLength = this.windowSize + this.maximumLag + 4;
    this.ringSize = 1;
    while (this.ringSize < this.analysisLength) this.ringSize *= 2;
    this.ringMask = this.ringSize - 1;
    this.ring = new Float32Array(this.ringSize);
    this.analysis = new Float32Array(this.analysisLength);
    this.difference = new Float32Array(this.maximumLag + 2);
    this.rawDifference = new Float32Array(this.maximumLag + 2);
    this.waveWeights = new Float64Array([1, 0, 0, 0]);
    this.wave2Weights = new Float64Array([0, 0, 0, 1]);
    // Three low-pass poles suppress harmonics above the detector's reduced
    // Nyquist frequency before decimation. They never filter the dry path.
    this.detectorCoefficient = 1 - Math.exp(-TAU * Math.min(2100, this.analysisRate * 0.2) / this.sampleRate);
    this.hpCoeff = Math.exp(-TAU * 45 / this.sampleRate);
    this.levelAttack = Math.exp(-1 / (0.0015 * this.sampleRate));
    this.levelRelease = Math.exp(-1 / (0.018 * this.sampleRate));
    this.waveCoefficient = Math.exp(-1 / (0.006 * this.sampleRate));
    this.transposeCoefficient = Math.exp(-1 / (0.012 * this.sampleRate));
    this.pitchTimeout = Math.round((this.vocal ? 0.018 : 0.055) * this.sampleRate);
    this.holdTime = 0;
    this._inactive = true;
    this._resetSignal();
  }

  _resetSignal() {
    this._resetTracking();
    this.level = 0;
    this.envelope = 0;
    this.targetFrequency = 0;
    this.oscillatorFrequency = 0;
    this.phase = 0;
    this.phase2 = 0.23;
    this.filter1 = this.filter2 = 0;
    this.filterCutoff = 2600;
    this.filterResonance = 0.8;
    this.trackingChannel = 0;
    this.referenceChannel = 0;
    this.trackingReference = false;
    this.trackingRatio = 1;
    this.analysisCount = 0;
  }

  get voiceHz() { return this.oscillatorFrequency * this.trackingRatio; }
  get voiceGate() { return Math.max(0, Math.min(1, this.envelope / 0.04)); }

  _resetTracking() {
    this.ring.fill(0);
    this.writeIndex = 0;
    this.collected = 0;
    this.decimationIndex = 0;
    this.hopRemaining = 128;
    this.low1 = this.low2 = this.low3 = this.hpPrev = this.hpOut = 0;
    this.frequency = 0;
    this.confidence = 0;
    this.voicedRemaining = 0;
    this.freshRemaining = 0;
    this.heldEnvelope = 0;
    this.candidateFrequency = 0;
    this.candidateCount = 0;
    this.hasPitchHistory = false;
  }

  _detect() {
    if (this.vocal && this.holdTime === 0) this.voicedRemaining = 0;
    this.analysisCount++;
    let energy = 0;
    const start = (this.writeIndex - this.analysisLength) & this.ringMask;
    for (let i = 0; i < this.analysisLength; i++) {
      const sample = this.ring[(start + i) & this.ringMask];
      this.analysis[i] = sample;
      energy += sample * sample;
    }
    if (energy / this.analysisLength < TRACKING_FLOOR * TRACKING_FLOOR) {
      this.confidence = 0;
      this.candidateCount = 0;
      return;
    }
    let sum = 0;
    this.difference[0] = 1;
    for (let lag = 1; lag <= this.maximumLag + 1; lag++) {
      let difference = 0;
      for (let i = 0; i < this.windowSize; i++) {
        const delta = this.analysis[i] - this.analysis[i + lag];
        difference += delta * delta;
      }
      sum += difference;
      this.rawDifference[lag] = difference;
      this.difference[lag] = sum > 1e-15 ? difference * lag / sum : 1;
    }
    let candidate = 0;
    const dipThreshold = this.vocal ? 0.14 : 0.13;
    for (let lag = this.minimumLag; lag <= this.maximumLag; lag++) {
      if (this.difference[lag] < dipThreshold) {
        while (lag < this.maximumLag && this.difference[lag + 1] < this.difference[lag]) lag++;
        candidate = lag;
        break;
      }
    }
    if (!candidate) {
      this.confidence = 0;
      this.candidateCount = 0;
      return;
    }
    // A loud second harmonic can create a shallow minimum at half the period.
    // Prefer a much stronger near-integer multiple, but not equally good minima
    // on a pure tone (which would incorrectly halve its note).
    const firstCandidate = candidate;
    for (let multiple = 2; multiple <= 3; multiple++) {
      const expected = firstCandidate * multiple;
      if (expected - 2 > this.maximumLag) break;
      let best = Math.max(this.minimumLag, expected - 2);
      for (let lag = best + 1; lag <= Math.min(this.maximumLag, expected + 2); lag++) {
        if (this.difference[lag] < this.difference[best]) best = lag;
      }
      // Compare fractional-period errors, not integer-sample minima: a high note's
      // true period can lie between samples while its triple happens to be an
      // integer. Comparing the latter would manufacture a subharmonic.
      const candidateError = this._fractionalError(candidate);
      if (this.vocal) {
        if (candidateError > 0.012 && this.difference[best] < this.difference[candidate] * 0.75 && this._fractionalError(best) < candidateError * 0.65) candidate = best;
      } else {
        if (candidateError > 0.012 && this._fractionalError(best) < candidateError * 0.35) candidate = best;
      }
    }
    if (this.vocal && Math.floor(candidate / 2) >= this.minimumLag) {
      const half = Math.floor(candidate / 2);
      let bestHalf = Math.max(this.minimumLag, half - 2);
      for (let lag = bestHalf + 1; lag <= Math.min(this.maximumLag, half + 2); lag++)
        if (this.difference[lag] < this.difference[bestHalf]) bestHalf = lag;
      if (this.difference[bestHalf] < 0.18 && this.difference[bestHalf] <= this.difference[candidate] * 1.25) candidate = bestHalf;
    }
    const refine = lag => {
      const l = this.rawDifference[lag - 1], m = this.rawDifference[lag], r = this.rawDifference[lag + 1];
      const den = l - 2 * m + r;
      const corr = Math.abs(den) > 1e-12 ? Math.max(-0.5, Math.min(0.5, 0.5 * (l - r) / den)) : 0;
      return this.analysisRate / (lag + corr);
    };
    let frequency = refine(candidate);
    let octaveLeap = false;
    if (this.vocal && this.hasPitchHistory && this.targetFrequency > 0 && Number.isFinite(frequency) && frequency > 0) {
      const oct = Math.abs(Math.log2(frequency / this.targetFrequency));
      if (Math.abs(oct - 1) < 0.18) {
        const stayCenter = Math.round(this.analysisRate / this.targetFrequency);
        const lo = Math.max(this.minimumLag, Math.floor(stayCenter * 0.88));
        const hi = Math.min(this.maximumLag, Math.ceil(stayCenter * 1.12));
        if (lo <= hi) {
          let stayBest = lo;
          for (let lag = lo + 1; lag <= hi; lag++) if (this.difference[lag] < this.difference[stayBest]) stayBest = lag;
          let stay = false;
          if (stayBest > candidate) {
            const candErr = this._fractionalError(candidate);
            stay = this.difference[stayBest] < 0.22 && candErr > 0.012 && this.difference[stayBest] < this.difference[candidate] * 0.75 && this._fractionalError(stayBest) < candErr * 0.65;
          } else {
            stay = this.difference[stayBest] < 0.18 && this.difference[stayBest] <= this.difference[candidate] * 1.2;
          }
          if (stay) { candidate = stayBest; frequency = refine(candidate); }
          else octaveLeap = true;
        }
      }
    }
    this.confidence = Math.max(0, 1 - this.difference[candidate]);
    if (!Number.isFinite(frequency) || frequency < this.minHz || frequency > this.maxHz || this.confidence < (this.vocal ? 0.85 : 0.87)) return;
    // Reject a one-window octave glitch. Nearby pitches (including bends and
    // vibrato) follow immediately; a new distant note needs agreeing frames.
    const distant = this.hasPitchHistory && this.targetFrequency > 0 && Math.abs(Math.log2(frequency / this.targetFrequency)) > 0.42;
    if (distant) {
      if (this.candidateFrequency > 0 && Math.abs(Math.log2(frequency / this.candidateFrequency)) < 0.08) this.candidateCount++;
      else this.candidateCount = 1;
      this.candidateFrequency = frequency;
      if (this.candidateCount < (octaveLeap ? 3 : 2)) return;
    } else this.candidateCount = 0;
    this.frequency = frequency;
    this.targetFrequency = frequency;
    this.hasPitchHistory = true;
    if (!this.oscillatorFrequency) this.oscillatorFrequency = frequency;
    this.voicedRemaining = this.pitchTimeout;
    this.freshRemaining = Math.round(.018 * this.sampleRate);
    this.heldEnvelope = Math.max(this.envelope, Math.min(.85, this.level * 1.15));
  }

  _fractionalError(lag) {
    const left = this.rawDifference[lag - 1], middle = this.rawDifference[lag], right = this.rawDifference[lag + 1];
    const curvature = left - 2 * middle + right;
    const offset = curvature > 1e-12 ? Math.max(-0.5, Math.min(0.5, 0.5 * (left - right) / curvature)) : 0;
    const period = lag + offset;
    const integer = Math.floor(period);
    const fraction = period - integer;
    let error = 0, energy = 0;
    for (let i = 0; i < this.windowSize; i++) {
      const p0 = this.analysis[i + integer - 1], p1 = this.analysis[i + integer];
      const p2 = this.analysis[i + integer + 1], p3 = this.analysis[i + integer + 2];
      const delayed = p1 + 0.5 * fraction * (p2 - p0 + fraction * (2 * p0 - 5 * p1 + 4 * p2 - p3 + fraction * (3 * (p1 - p2) + p3 - p0)));
      const original = this.analysis[i];
      error += (original - delayed) ** 2;
      energy += original * original + delayed * delayed;
    }
    return energy > 1e-15 ? error / energy : 1;
  }

  _strongestChannel(input, current, length) {
    let strongest = current < input.length ? current : 0;
    let strongestEnergy = 0, currentEnergy = 0;
    for (let channel = 0; channel < input.length; channel++) {
      let energy = 0;
      for (let frame = 0; frame < length; frame++) {
        const sample = bound(input[channel]?.[frame], 0, -4, 4);
        energy += sample * sample;
      }
      if (channel === current) currentEnergy = energy;
      if (energy > strongestEnergy) { strongestEnergy = energy; strongest = channel; }
    }
    return strongestEnergy > currentEnergy * 1.5 ? strongest : current;
  }

  // A clean optional reference is an inaudible detector input only. The engine
  // enables it for a fully wet known pitch shift before the synth, then supplies
  // that exact semitone/cents offset. This lets an 82 Hz guitar drive a 41 Hz
  // synth without asking the detector to estimate the shifted 41 Hz signal.
  process(input, output, parameters = {}, referenceInput = null, referenceRatios = null) {
    const length = output[0]?.length || 0;
    if (!length) return;
    const enabledValues = parameters.enabled;
    const enabledConstant = parameter(parameters, 'enabled', 0, 0, 1);
    if ((!enabledValues || enabledValues.length <= 1) && enabledConstant === 0) {
      if (!this._inactive) this._resetSignal();
      this._inactive = true;
      for (let channel = 0; channel < output.length; channel++) {
        const source = input[channel] || input[0];
        for (let frame = 0; frame < length; frame++) output[channel][frame] = clean(source?.[frame] ?? 0);
      }
      return;
    }
    this._inactive = false;
    if (this.vocal) {
      this.holdTime = parameter(parameters, 'hold', 0, 0, 1);
      this.pitchTimeout = Math.round((.018 + this.holdTime) * this.sampleRate);
      this.voicedRemaining = Math.min(this.voicedRemaining, this.pitchTimeout);
    }
    const reference = parameter(parameters, 'trackingReference', 0, 0, 1) >= 0.5 && Boolean(referenceInput?.[0]?.length);
    const trackingSemitones = reference ? parameter(parameters, 'trackingSemitones', 0, -25, 13) : 0;
    const trackingRatio = 2 ** (trackingSemitones / 12);
    if (reference !== this.trackingReference) {
      // Change the detector's frequency domain without changing either phase or
      // the instantaneous audible frequency. Old windows must not be mixed with
      // a new reference; the current voice releases while the new one acquires.
      const audibleFrequency = this.oscillatorFrequency * this.trackingRatio;
      this._resetTracking();
      this.trackingReference = reference;
      this.trackingRatio = trackingRatio;
      this.oscillatorFrequency = audibleFrequency / trackingRatio;
      this.targetFrequency = this.oscillatorFrequency;
      this.referenceChannel = 0;
    }
    const mixValues = parameters.mix;
    const mixConstant = parameter(parameters, 'mix', 0.65, 0, 1);
    const oscillatorMixValues = parameters.oscMix;
    const oscillatorMixConstant = parameter(parameters, 'oscMix', 0.35, 0, 1);
    const wave = Math.round(parameter(parameters, 'wave', 0, 0, 3));
    const wave2 = Math.round(parameter(parameters, 'wave2', 3, 0, 3));
    const octave = Math.round(parameter(parameters, 'octave', 0, -1, 1));
    const octave2 = Math.round(parameter(parameters, 'octave2', 0, -1, 1));
    const detune = parameter(parameters, 'detune', 0, -25, 25);
    const ratio = 2 ** octave;
    const ratio2 = 2 ** (octave2 + detune / 1200);
    const glide = parameter(parameters, 'glide', 0.035, 0, 0.2);
    const glideCoefficient = Math.exp(-1 / (Math.max(0.001, glide) * this.sampleRate));
    const attack = Math.exp(-1 / (parameter(parameters, 'attack', 0.01, 0.002, 0.4) * this.sampleRate));
    const release = Math.exp(-1 / (parameter(parameters, 'release', 0.16, 0.02, 1.2) * this.sampleRate));
    const requestedCutoff = parameter(parameters, 'cutoff', 2600, 120, Math.min(8000, this.sampleRate * 0.4));
    const requestedResonance = parameter(parameters, 'resonance', 0.8, 0.5, 6);
    const blockSmoothing = Math.exp(-length / (0.012 * this.sampleRate));
    this.filterCutoff = requestedCutoff + blockSmoothing * (this.filterCutoff - requestedCutoff);
    this.filterResonance = requestedResonance + blockSmoothing * (this.filterResonance - requestedResonance);
    // Topology-preserving state-variable low pass. Its two integrator states
    // remain continuous when cutoff/resonance change.
    const g = Math.tan(Math.PI * this.filterCutoff / this.sampleRate);
    const a1 = 1 / (1 + g * (g + 1 / this.filterResonance));
    const a2 = g * a1;
    const a3 = g * a2;

    // Follow the strongest channel instead of summing stereo to zero when a
    // guitar is out of phase. Hysteresis avoids needless channel switching.
    this.trackingChannel = this._strongestChannel(input, this.trackingChannel, length);
    const trackingInput = input[this.trackingChannel] || input[0];
    if (reference) this.referenceChannel = this._strongestChannel(referenceInput, this.referenceChannel, length);
    const detectorInput = reference ? referenceInput[this.referenceChannel] || referenceInput[0] : trackingInput;

    for (let frame = 0; frame < length; frame++) {
      const sample = bound(trackingInput?.[frame], 0, -4, 4);
      const peak = Math.abs(sample);
      const levelCoefficient = peak > this.level ? this.levelAttack : this.levelRelease;
      this.level = peak + levelCoefficient * (this.level - peak);
      const detector = this.detectorCoefficient;
      let detectorSample = reference ? bound(detectorInput?.[frame], 0, -4, 4) : sample;
      if (this.vocal) { this.hpOut = this.hpCoeff * (this.hpOut + detectorSample - this.hpPrev); this.hpPrev = detectorSample; detectorSample = this.hpOut; }
      this.low1 += detector * (detectorSample - this.low1);
      this.low2 += detector * (this.low1 - this.low2);
      this.low3 += detector * (this.low2 - this.low3);
      this.decimationIndex++;
      if (this.decimationIndex >= this.decimation) {
        this.decimationIndex = 0;
        this.ring[this.writeIndex] = this.low3;
        this.writeIndex = (this.writeIndex + 1) & this.ringMask;
        if (this.collected < this.analysisLength) this.collected++;
        this.hopRemaining--;
        if (this.hopRemaining <= 0 && this.collected >= this.analysisLength) {
          this.hopRemaining = 128;
          this._detect();
        }
      }
      if (this.voicedRemaining > 0) this.voicedRemaining--;
      else this.frequency = 0;
      if (this.freshRemaining > 0) this.freshRemaining--;
      const held = this.vocal && this.holdTime > 0 && this.voicedRemaining > 0 && this.freshRemaining === 0;
      const voiced = this.voicedRemaining > 0 && this.level > TRACKING_FLOOR;
      const targetEnvelope = held ? this.heldEnvelope : voiced ? Math.min(0.85, this.level * 1.15) : 0;
      const envelopeCoefficient = targetEnvelope > this.envelope ? attack : release;
      this.envelope = targetEnvelope + envelopeCoefficient * (this.envelope - targetEnvelope);
      if (this.envelope < 1e-7) this.envelope = 0;
      this.oscillatorFrequency = this.targetFrequency + glideCoefficient * (this.oscillatorFrequency - this.targetFrequency);
      const targetRatio = reference ? bound(referenceRatios?.[frame], trackingRatio, 0.25, 4) : trackingRatio;
      this.trackingRatio = targetRatio + this.transposeCoefficient * (this.trackingRatio - targetRatio);
      const soundingFrequency = this.oscillatorFrequency * this.trackingRatio;
      const increment = Math.max(1e-8, Math.min(0.4, soundingFrequency * ratio / this.sampleRate));
      const increment2 = Math.max(1e-8, Math.min(0.4, soundingFrequency * ratio2 / this.sampleRate));
      for (let index = 0; index < 4; index++) {
        const target = index === wave ? 1 : 0;
        const target2 = index === wave2 ? 1 : 0;
        this.waveWeights[index] = target + this.waveCoefficient * (this.waveWeights[index] - target);
        this.wave2Weights[index] = target2 + this.waveCoefficient * (this.wave2Weights[index] - target2);
      }
      const oscillatorMix = oscillatorMixValues?.length > 1 ? bound(oscillatorMixValues[frame], oscillatorMixConstant, 0, 1) : oscillatorMixConstant;
      const first = oscillator(this.phase, increment, this.waveWeights[0], this.waveWeights[1], this.waveWeights[2], this.waveWeights[3]);
      const second = oscillator(this.phase2, increment2, this.wave2Weights[0], this.wave2Weights[1], this.wave2Weights[2], this.wave2Weights[3]);
      this.phase += increment;
      this.phase2 += increment2;
      if (this.phase >= 1) this.phase--;
      if (this.phase2 >= 1) this.phase2--;
      const excitation = (first * (1 - oscillatorMix) + second * oscillatorMix) * this.envelope;
      const v3 = excitation - this.filter2;
      const v1 = a1 * this.filter1 + a2 * v3;
      const v2 = this.filter2 + a2 * this.filter1 + a3 * v3;
      this.filter1 = bound(2 * v1 - this.filter1, 0, -32, 32);
      this.filter2 = bound(2 * v2 - this.filter2, 0, -32, 32);
      const wet = Math.tanh(clean(v2));
      const enabled = enabledValues?.length > 1 ? bound(enabledValues[frame], 0, 0, 1) : enabledConstant;
      const mix = mixValues?.length > 1 ? bound(mixValues[frame], mixConstant, 0, 1) : mixConstant;
      const wetGain = enabled * mix;
      for (let channel = 0; channel < output.length; channel++) {
        const dry = clean((input[channel] || input[0])?.[frame] ?? 0);
        output[channel][frame] = dry * (1 - wetGain) + wet * wetGain;
      }
    }
  }
}
