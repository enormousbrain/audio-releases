// Four trapezoidal one-poles with feedback from pole four. Both modes share
// the same feedback loop so switching taps never restarts the resonance.
const flush = value => Math.abs(value) < 1e-20 ? 0 : value;

class LadderChannel {
  constructor() { this.reset(); }

  reset() {
    this.s1 = this.s2 = this.s3 = this.s4 = 0;
    this.previousInput = this.previousOutput = 0;
  }

  step(x, g, feedback, gain, scale, saturation, twoPole) {
    // y4 = history + g^4 * y0. Solve the instantaneous linear feedback
    // before soft-limiting the differential input inside the loop. This
    // avoids an extra feedback delay that detunes the peak at high cutoff.
    const history = (1 - g) * (this.s4 + g * (this.s3 + g * (this.s2 + g * this.s1)));
    const v = (gain * x - feedback * history) * scale;
    const y0 = v / Math.sqrt(1 + saturation * v * v);
    const d1 = g * (y0 - this.s1), y1 = this.s1 + d1;
    const d2 = g * (y1 - this.s2), y2 = this.s2 + d2;
    const d3 = g * (y2 - this.s3), y3 = this.s3 + d3;
    const d4 = g * (y3 - this.s4), y4 = this.s4 + d4;
    this.s1 = flush(y1 + d1);
    this.s2 = flush(y2 + d2);
    this.s3 = flush(y3 + d3);
    this.s4 = flush(y4 + d4);
    return y4 + twoPole * (y2 - y4);
  }

  sample(x, g, feedback, gain, scale, saturation, twoPole) {
    // Run the nonlinear loop at 2x, then low-pass before decimating.
    const mid = this.step((this.previousInput + x) * 0.5, g, feedback, gain, scale, saturation, twoPole);
    const end = this.step(x, g, feedback, gain, scale, saturation, twoPole);
    const y = (this.previousOutput + 2 * mid + end) * 0.25;
    this.previousInput = x;
    this.previousOutput = end;
    return y / Math.sqrt(1 + y * y);
  }
}

const clean = sample => Number.isFinite(sample) ? sample : 0;

export class LadderFilter {
  constructor(sampleRate) {
    this.left = new LadderChannel();
    this.right = new LadderChannel();
    this.attack = 1 - Math.exp(-1 / (0.003 * sampleRate));
    this.release = 1 - Math.exp(-1 / (0.110 * sampleRate));
    this.smoothing = 1 - Math.exp(-1 / (0.006 * sampleRate));
    this.maxCutoff = Math.min(12000, 0.425 * sampleRate);
    this.radians = Math.PI / (2 * sampleRate);
    this.active = false;
  }

  process(input, output, parameters) {
    const frames = output[0]?.length || 0;
    if (!frames) return;
    // The graph crossfades the original tone and ladder paths. A fade can
    // begin halfway through a block, so render wet if any frame needs it.
    const enabled = parameters.enabled;
    let start = 0;
    while (start < enabled.length && enabled[start] < 0.0001) start++;
    if (start === enabled.length) {
      this.active = false;
      for (let channel = 0; channel < output.length; channel++) {
        const source = input[channel] || input[0];
        for (let i = 0; i < frames; i++) output[channel][i] = clean(source?.[i]);
      }
      return;
    }

    const cutoff = parameters.cutoff[0], resonance = parameters.resonance[0];
    const saturation = parameters.saturation[0], depth = parameters.envelope[0];
    const twoPole = parameters.poles[0] < 3 ? 1 : 0;
    if (!this.active) {
      this.left.reset();
      this.right.reset();
      this.level = 0;
      this.cutoff = cutoff;
      this.resonance = resonance;
      this.saturation = saturation;
      this.depth = depth;
      this.twoPole = twoPole;
      this.active = true;
    }

    const left = input[0], right = input[1] || left;
    const smooth = this.smoothing;
    for (let i = 0; i < frames; i++) {
      const l = clean(left?.[i]), r = clean(right?.[i]);
      const peak = Math.max(Math.abs(l), Math.abs(r));
      this.level = flush(this.level + (peak - this.level) * (peak > this.level ? this.attack : this.release));
      this.cutoff += (cutoff - this.cutoff) * smooth;
      this.resonance += (resonance - this.resonance) * smooth;
      this.saturation += (saturation - this.saturation) * smooth;
      this.depth += (depth - this.depth) * smooth;
      this.twoPole += (twoPole - this.twoPole) * smooth;

      // Linked attack opens both channels by up to three octaves. Keep
      // feedback below 4 (self-oscillation) and restore part of the bass loss.
      const octaves = 3 * this.depth * Math.min(1, 2.5 * this.level);
      const frequency = Math.min(this.maxCutoff, this.cutoff * 2 ** octaves);
      const warped = Math.tan(this.radians * frequency);
      const g = warped / (1 + warped);
      const feedback = 3.55 * this.resonance;
      const gain = 1 + 0.75 * feedback;
      const scale = 1 / (1 + feedback * g * g * g * g);
      const drive = 0.25 + 4.75 * this.saturation * this.saturation;
      output[0][i] = this.left.sample(l, g, feedback, gain, scale, drive * drive, this.twoPole);
      if (output[1]) output[1][i] = this.right.sample(r, g, feedback, gain, scale, drive * drive, this.twoPole);
    }
  }
}
