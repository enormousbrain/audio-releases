// Original monophonic controller shared in design with native PitchCorrection.
// Cumulative-normalized difference analysis: de Cheveigne / Kawahara, YIN,
// JASA 2002, https://doi.org/10.1121/1.1458024. It controls the existing spectral
// shifter; it never replaces the input with an oscillator or adds an audio buffer.
import { NoteAnchor } from './note-anchor.js';
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const follow = (value, target, coefficient) => target + coefficient * (value - target);

export class PitchCorrection {
  constructor(sampleRate = 48000, { vocal = false } = {}) {
    this.vocal = vocal === true;
    this.minHz = this.vocal ? 40 : 65;
    this.maxHz = this.vocal ? 1600 : 1400;
    this.sampleRate = Number.isFinite(sampleRate) ? clamp(sampleRate, 8000, 192000) : 48000;
    this.decimation = Math.max(1, Math.floor(this.sampleRate / 11025));
    this.analysisRate = this.sampleRate / this.decimation;
    this.minLag = Math.max(2, Math.floor(this.analysisRate / this.maxHz));
    this.maxLag = Math.ceil(this.analysisRate / this.minHz);
    this.analysisLength = 256 + this.maxLag + 5;
    this.analysisBase = this.maxLag + 3;
    const ringSize = 2 ** Math.ceil(Math.log2(this.analysisLength));
    this.ring = new Float64Array(ringSize);
    this.ringMask = ringSize - 1;
    this.analysis = new Float64Array(this.analysisLength);
    this.difference = new Float64Array(this.maxLag + 2);
    this.rawDifference = new Float64Array(this.maxLag + 2);
    this.detectorStep = 1 - Math.exp(-2 * Math.PI * Math.min(2100, this.analysisRate * 0.2) / this.sampleRate);
    this.hpCoeff = Math.exp(-2 * Math.PI * 45 / this.sampleRate);
    this.energyCoefficient = Math.exp(-1 / (0.018 * this.sampleRate));
    this.releaseCoefficient = Math.exp(-1 / (0.012 * this.sampleRate));
    this.retuneCoefficient = Math.exp(-1 / (0.05 * this.sampleRate));
    this.enabled = false;
    this.amount = 1;
    this.speed = 0.05;
    this.hardness = 0;
    this.heldSamples = 0;
    this.allowed = 4095;
    this.armed = false;
    this.monitorEnabled = false;
    this.tracking = false;
    this.shift = this.targetShift = this.previousTranspose = 0;
    this.anchor = new NoteAnchor();
    this._resetDetector();
  }

  _resetDetector() {
    this.ring.fill(0);
    this.write = this.collected = this.decimationIndex = 0;
    this.hopRemaining = 128;
    this.low1 = this.low2 = this.low3 = this.hpPrev = this.hpOut = 0;
    this.frequency = this.confidence = this.candidateFrequency = this.previousFrequency = this.detectedMidi = 0;
    this.candidateCount = 0;
    this.lockedNote = -1;
    this.energyLeft = this.energyRight = 0;
    this.trackingChannel = 0;
    this.targetDirty = true;
    this.heldSamples = 0;
    this.anchor.reset();
  }

  setParameters(enabled, amount, speed, allowed, hardness = 0, anchorMode = 0, anchorWindow = .1) {
    this.anchor.configure(anchorMode, anchorWindow);
    if (enabled !== this.enabled || allowed !== this.allowed || amount <= 1e-8) this.anchor.reset();
    if (enabled !== this.enabled || amount !== this.amount || allowed !== this.allowed) this.targetDirty = true;
    this.enabled = enabled;
    this.amount = amount;
    hardness = Number.isFinite(hardness) ? clamp(hardness, 0, 1) : 0;
    if (speed !== this.speed || hardness !== this.hardness) {
      this.speed = speed; this.hardness = hardness;
      const responseTime = speed * (1 - hardness) ** 2 + .0005 * hardness;
      this.retuneCoefficient = Math.exp(-1 / (responseTime * this.sampleRate));
      this.heldSamples = Math.min(this.heldSamples, Math.round(.035 * hardness * this.sampleRate));
    }
    this.allowed = allowed;
    this.armed = enabled && amount > 1e-8 && allowed !== 0;
    if (!this.armed || (this.lockedNote >= 0 && !this._allowedNote(this.lockedNote))) { this.lockedNote = -1; this.heldSamples = 0; }
  }

  _fractionalError(lag) {
    const left = this.rawDifference[lag - 1], mid = this.rawDifference[lag], right = this.rawDifference[lag + 1];
    const curvature = left - 2 * mid + right;
    const offset = curvature > 1e-12 ? clamp(0.5 * (left - right) / curvature, -0.5, 0.5) : 0;
    const period = lag + offset, integer = Math.floor(period), f = period - integer;
    let error = 0, energy = 0;
    for (let i = 0; i < 256; i++) {
      const idx = this.analysisBase + i - integer;
      const p0 = this.analysis[idx + 1], p1 = this.analysis[idx];
      const p2 = this.analysis[idx - 1], p3 = this.analysis[idx - 2];
      const delayed = p1 + 0.5 * f * (p2 - p0 + f * (2 * p0 - 5 * p1 + 4 * p2 - p3 + f * (3 * (p1 - p2) + p3 - p0)));
      const original = this.analysis[this.analysisBase + i], delta = original - delayed;
      error += delta * delta;
      energy += original * original + delayed * delayed;
    }
    return energy > 1e-15 ? error / energy : 1;
  }

  _detect() {
    let energy = 0;
    const start = (this.write - this.analysisLength) & this.ringMask;
    for (let i = 0; i < this.analysisLength; i++) {
      const value = this.ring[(start + i) & this.ringMask];
      this.analysis[i] = value;
      energy += value * value;
    }
    this.frequency = this.confidence = 0;
    this.targetDirty = true;
    if (energy / this.analysisLength < 0.0015 ** 2) { this.candidateCount = 0; return; }
    let sum = 0;
    this.difference[0] = 1;
    for (let lag = 1; lag <= this.maxLag + 1; lag++) {
      let difference = 0;
      for (let i = 0; i < 256; i++) { const delta = this.analysis[this.analysisBase + i] - this.analysis[this.analysisBase + i - lag]; difference += delta * delta; }
      sum += difference;
      this.rawDifference[lag] = difference;
      this.difference[lag] = sum > 1e-15 ? difference * lag / sum : 1;
    }
    let candidate = 0;
    const dipThreshold = this.vocal ? 0.14 : 0.08;
    for (let lag = this.minLag; lag <= this.maxLag; lag++) {
      if (this.difference[lag] < dipThreshold) {
        while (lag < this.maxLag && this.difference[lag + 1] < this.difference[lag]) lag++;
        candidate = lag;
        break;
      }
    }
    if (!candidate) { this.candidateCount = 0; return; }
    const firstCandidate = candidate;
    for (let multiple = 2; multiple <= 3; multiple++) {
      const expected = firstCandidate * multiple;
      if (expected - 2 > this.maxLag) break;
      let best = Math.max(this.minLag, expected - 2);
      for (let lag = best + 1; lag <= Math.min(this.maxLag, expected + 2); lag++) if (this.difference[lag] < this.difference[best]) best = lag;
      const error = this._fractionalError(candidate);
      if (this.vocal) {
        if (error > 0.012 && this.difference[best] < this.difference[candidate] * 0.75 && this._fractionalError(best) < error * 0.65) candidate = best;
      } else {
        if (error > 0.012 && this._fractionalError(best) < error * 0.35) candidate = best;
      }
    }
    if (this.vocal && Math.floor(candidate / 2) >= this.minLag) {
      const half = Math.floor(candidate / 2);
      let bestHalf = Math.max(this.minLag, half - 2);
      for (let lag = bestHalf + 1; lag <= Math.min(this.maxLag, half + 2); lag++)
        if (this.difference[lag] < this.difference[bestHalf]) bestHalf = lag;
      if (this.difference[bestHalf] < 0.18 && this.difference[bestHalf] <= this.difference[candidate] * 1.25) candidate = bestHalf;
    }
    const refine = lag => {
      const l = this.rawDifference[lag - 1], m = this.rawDifference[lag], r = this.rawDifference[lag + 1];
      const den = l - 2 * m + r;
      const off = Math.abs(den) > 1e-12 ? clamp(0.5 * (l - r) / den, -0.5, 0.5) : 0;
      return this.analysisRate / (lag + off);
    };
    let next = refine(candidate);
    let octaveLeap = false;
    if (this.vocal && this.previousFrequency > 0 && Number.isFinite(next) && next > 0) {
      const oct = Math.abs(Math.log2(next / this.previousFrequency));
      if (Math.abs(oct - 1) < 0.18) {
        const stayCenter = Math.round(this.analysisRate / this.previousFrequency);
        const lo = Math.max(this.minLag, Math.floor(stayCenter * 0.88));
        const hi = Math.min(this.maxLag, Math.ceil(stayCenter * 1.12));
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
          if (stay) { candidate = stayBest; next = refine(candidate); }
          else octaveLeap = true;
        }
      }
    }
    const certainty = Math.max(0, 1 - this.difference[candidate]);
    if (!Number.isFinite(next) || next < this.minHz || next > this.maxHz || certainty < (this.vocal ? 0.85 : 0.92)) return;
    if (this.previousFrequency > 0 && Math.abs(Math.log2(next / this.previousFrequency)) > 0.42) {
      this.candidateCount = this.candidateFrequency > 0 && Math.abs(Math.log2(next / this.candidateFrequency)) < 0.08 ? this.candidateCount + 1 : 1;
      this.candidateFrequency = next;
      if (this.candidateCount < (octaveLeap ? 3 : 2)) return;
    } else this.candidateCount = 0;
    this.frequency = this.previousFrequency = next;
    this.confidence = certainty;
    this.detectedMidi = 69 + 12 * Math.log2(next / 440);
  }

  _allowedNote(note) { return (this.allowed & (1 << (((note % 12) + 12) % 12))) !== 0; }

  _nearestNote(midi) {
    const base = Math.floor(midi);
    let best = base, distance = Infinity;
    // Lower note wins exact ties; 8 cents of target preference avoids chatter.
    for (let note = base - 12; note <= base + 12; note++) {
      if (!this._allowedNote(note)) continue;
      const candidate = Math.abs(midi - note);
      if (candidate < distance - 1e-9) { best = note; distance = candidate; }
    }
    if (this.lockedNote >= 0 && this._allowedNote(this.lockedNote) && Math.abs(midi - this.lockedNote) <= distance + 0.08 + .32 * this.hardness) return this.lockedNote;
    return best;
  }

  get hasPitch() { return this.armed && this.frequency > 0 && this.confidence >= (this.vocal ? 0.85 : 0.92); }
  get hasCorrection() { return this.hasPitch || (this.armed && this.heldSamples > 0 && this.lockedNote >= 0); }

  setMonitorEnabled(enabled) {
    enabled = Boolean(enabled);
    if (enabled === this.monitorEnabled) return;
    this.monitorEnabled = enabled;
    if (!enabled && !this.armed) { this.tracking = false; this._resetDetector(); }
  }

  process(left, right, transposeSemitones) {
    // An open note keyboard can observe the input without enabling correction,
    // changing its mix, or waking the spectral shifter.
    const analyze = this.armed || this.monitorEnabled;
    if (this.previousTranspose !== transposeSemitones) this.anchor.reset();
    if (analyze && !this.tracking) this._resetDetector();
    this.tracking = analyze;
    if (!this.tracking) {
      this.frequency = this.confidence = this.targetShift = 0;
      this.lockedNote = -1;
      this.shift = follow(this.shift, 0, this.releaseCoefficient);
      if (Math.abs(this.shift) < 1e-9) this.shift = 0;
      return this.shift;
    }
    this.energyLeft = follow(this.energyLeft, left * left, this.energyCoefficient);
    this.energyRight = follow(this.energyRight, right * right, this.energyCoefficient);
    if (this.trackingChannel === 0 ? this.energyRight > 1.5 * this.energyLeft : this.energyLeft > 1.5 * this.energyRight) this.trackingChannel = 1 - this.trackingChannel;
    let value = this.trackingChannel === 0 ? left : right;
    if (this.vocal) { this.hpOut = this.hpCoeff * (this.hpOut + value - this.hpPrev); this.hpPrev = value; value = this.hpOut; }
    this.low1 += this.detectorStep * (value - this.low1);
    this.low2 += this.detectorStep * (this.low1 - this.low2);
    this.low3 += this.detectorStep * (this.low2 - this.low3);
    if (++this.decimationIndex >= this.decimation) {
      this.decimationIndex = 0;
      this.ring[this.write] = this.low3;
      this.write = (this.write + 1) & this.ringMask;
      this.collected = Math.min(this.analysisLength, this.collected + 1);
      if (--this.hopRemaining <= 0 && this.collected >= this.analysisLength) {
        this.hopRemaining = 128; this._detect();
        if (this.armed && this.anchor.mode) this.anchor.observe(this.hasPitch ? this.detectedMidi + transposeSemitones : NaN,
          this.allowed, Math.sqrt(Math.max(this.energyLeft, this.energyRight)), 128 / this.analysisRate);
      }
    }
    if (this.hasPitch) this.heldSamples = Math.round(.035 * this.hardness * this.sampleRate);
    else if (this.heldSamples > 0) this.heldSamples--;
    if (this.targetDirty || this.previousTranspose !== transposeSemitones || (!this.hasPitch && this.heldSamples === 0 && this.lockedNote >= 0)) {
      this.targetDirty = false;
      if (this.previousTranspose !== transposeSemitones) this.heldSamples = 0;
      this.previousTranspose = transposeSemitones;
      if (this.hasPitch) {
        const midi = this.detectedMidi + transposeSemitones;
        this.lockedNote = this.anchor.mode && this.anchor.note >= 0 ? this.anchor.note : this._nearestNote(midi);
        this.targetShift = clamp(this.lockedNote - midi, -6.08 - .32 * this.hardness, 6.08 + .32 * this.hardness) * this.amount;
      } else if (!this.hasCorrection) { this.lockedNote = -1; this.targetShift = 0; }
    }
    this.shift = follow(this.shift, this.targetShift, this.hasCorrection ? this.retuneCoefficient : this.releaseCoefficient);
    if (Math.abs(this.shift - this.targetShift) < 1e-9) this.shift = this.targetShift;
    return this.shift;
  }
}
