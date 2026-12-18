const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

function nearestAllowed(midi, mask) {
  let best = -1, distance = Infinity;
  for (let note = Math.floor(midi) - 12; note <= Math.floor(midi) + 12; note++) {
    if (!(mask & (1 << (((note % 12) + 12) % 12)))) continue;
    const next = Math.abs(note - midi);
    if (next < distance - 1e-9) { best = note; distance = next; }
  }
  return best;
}

// Optional vocal target selection. This holds the DESTINATION note, never the
// measured input pitch or the correction ratio. No word recognition is implied.
// The first voiced observations form a robust median; a 60 ms unvoiced break
// starts a new capture. Mode 2 also accepts a stable new pitch for melodic runs.
export class NoteAnchor {
  constructor() {
    this.mode = 0; this.window = .1;
    this.opening = new Float64Array(32);
    this.reset();
  }

  reset() {
    this.note = -1; this.count = 0; this.elapsed = this.gap = this.peak = 0;
    this.candidate = -1; this.candidateTime = 0;
    this.candidateMin = this.candidateMax = 0;
  }

  configure(mode = 0, window = .1) {
    mode = Number.isFinite(mode) ? Math.round(clamp(mode, 0, 2)) : 0;
    window = Number.isFinite(window) ? clamp(window, .04, .3) : .1;
    if (mode !== this.mode || window !== this.window) this.reset();
    this.mode = mode; this.window = window;
  }

  observe(midi, mask, level, seconds) {
    if (!this.mode || !mask) { this.reset(); return -1; }
    if (!Number.isFinite(midi)) {
      this.gap += seconds;
      this.candidate = -1; this.candidateTime = 0;
      if (this.gap >= .06) this.reset();
      return this.note;
    }
    this.gap = 0;
    // An octave/tracker jump must not pin the voice outside the shifter's safe
    // correction range. Reacquire instead of forcing a different register.
    if (this.note >= 0 && Math.abs(midi - this.note) > 6) this.reset();
    this.peak = Math.max(this.peak, level);
    if (this.elapsed < this.window) {
      // Insertion into a bounded sorted buffer avoids per-observation allocation.
      let index = Math.min(this.count, this.opening.length - 1);
      while (index > 0 && this.opening[index - 1] > midi) {
        this.opening[index] = this.opening[index - 1]; index--;
      }
      this.opening[index] = midi;
      this.count = Math.min(this.opening.length, this.count + 1);
      this.elapsed += seconds;
      const middle = Math.floor(this.count / 2);
      const median = this.count % 2 ? this.opening[middle] : (this.opening[middle - 1] + this.opening[middle]) / 2;
      this.note = nearestAllowed(median, mask);
      return this.note;
    }
    if (this.mode === 1) return this.note;
    const candidate = nearestAllowed(midi, mask);
    // Runs need a sustained new pitch, not a boundary crossing or fading tail.
    // Intent is necessarily heuristic; strict mode is available for long scoops.
    if (candidate === this.note || Math.abs(midi - this.note) < .75
        || Math.abs(midi - candidate) > .35 || level < this.peak * .4) {
      this.candidate = -1; this.candidateTime = 0;
      return this.note;
    }
    if (candidate !== this.candidate || midi < this.candidateMax - .45 || midi > this.candidateMin + .45) {
      this.candidate = candidate; this.candidateTime = 0;
      this.candidateMin = this.candidateMax = midi;
    }
    this.candidateMin = Math.min(this.candidateMin, midi);
    this.candidateMax = Math.max(this.candidateMax, midi);
    this.candidateTime += seconds;
    if (this.candidateTime >= .18) {
      this.note = candidate; this.candidate = -1; this.candidateTime = 0;
    }
    return this.note;
  }
}
