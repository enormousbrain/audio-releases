import { hz } from './score.js';

// Band-limited saw. Its harmonics give the vowel bands something to shape.
function saw(t, step) {
  let x = 2*t - 1;
  if (t < step) x += (1 - t/step)**2;
  if (t > 1-step) x -= (1 + (t-1)/step)**2;
  return x;
}

function isMonophonic(notes) {
  const sorted = [...notes].sort((a, b) => a.start - b.start);
  for (let i = 1; i < sorted.length; i++) if (sorted[i].start < sorted[i - 1].end - 1e-6) return false;
  return true;
}

function makeCarrier(notes, frequencies, gates, rate, octave, glideMs = 0) {
  if (!notes) {
    let phase = 0, lastHz = 0, smoothGate = 0;
    const attackStep = 1 / Math.max(1, 0.008 * rate);
    const releaseStep = 1 / Math.max(1, 0.024 * rate);
    return i => {
      // Compensate for the follower's trailing analysis window in this offline pass.
      const index = Math.min(frequencies.length - 1, Math.floor((i + .025 * rate) / 128));
      const f = frequencies[index] || 0;
      if (f > 0) lastHz = f;
      const rawGate = gates ? (gates[index] || 0) : (lastHz > 0 ? 1 : 0);
      const targetGate = lastHz > 0 ? Math.max(0, Math.min(1, rawGate)) : 0;
      smoothGate = targetGate > smoothGate ? Math.min(targetGate, smoothGate + attackStep) : Math.max(targetGate, smoothGate - releaseStep);
      const step = Math.min(.39, (lastHz > 0 ? lastHz : 165) * 2 ** octave / rate);
      phase = (phase + step) % 1;
      return smoothGate > 1e-5 ? saw(phase, step) * smoothGate : 0;
    };
  }
  const useGlide = glideMs > 0 && isMonophonic(notes);
  const glideSamples = glideMs / 1000 * rate;
  const queue = notes.map(n => ({
    start: Math.round(n.start * rate), end: Math.round(n.end * rate), pitch: n.pitch, step: hz(n.pitch) / rate
  })).sort((a, b) => a.start - b.start);
  if (useGlide) {
    let idx = 0, phase = 0;
    return i => {
      while (idx < queue.length && i >= queue[idx].end) idx++;
      if (idx >= queue.length || i < queue[idx].start) return 0;
      const n = queue[idx];
      const joinedBefore = idx > 0 && Math.abs(queue[idx - 1].end - n.start) <= 2;
      const joinedAfter = idx + 1 < queue.length && Math.abs(n.end - queue[idx + 1].start) <= 2;
      let step = n.step;
      const ramp = Math.min(n.end - n.start, glideSamples);
      if (joinedAfter && ramp > 0 && i > n.end - ramp) {
        const fraction = 1 - (n.end - i) / ramp;
        step *= 2 ** ((queue[idx + 1].pitch - n.pitch) * fraction / 12);
      }
      if (!joinedBefore && i === n.start) phase = 0;
      const env = Math.min(1, joinedBefore ? 1 : (i - n.start) / (.006 * rate), joinedAfter ? 1 : (n.end - i) / (.01 * rate));
      phase = (phase + step) % 1;
      return saw(phase, step) * env;
    };
  }
  const active = [];
  let next = 0;
  return i => {
    while (next < queue.length && queue[next].start <= i) active.push(queue[next++]);
    let value = 0;
    for (let j = active.length - 1; j >= 0; j--) {
      const n = active[j];
      if (i >= n.end) { active.splice(j, 1); continue; }
      const age = i - n.start;
      value += saw((age * n.step) % 1, n.step) * Math.min(1, age / (.006 * rate), (n.end - i) / (.01 * rate));
    }
    return value;
  };
}

// Centered STFT channel vocoder. Power envelopes in overlapping triangular bands
// retain vowel resonances without copying the modulator's phase or raw signal.
export async function vocode(channels, rate, fft, frequencies, notes, settings, task) {
  const {size, half, window} = fft, hop = size/4, length = channels[0].length;
  const wet = new Float32Array(length);
  const carrier = makeCarrier(notes, frequencies, task.gates, rate, settings.octave, settings.glide || 0);
  const frame = () => new Float64Array(size);
  const history = frame(), mr = frame(), mi = frame(), cr = frame(), ci = frame();
  // About 200 Hz spacing in the vowel range, widening in the treble.
  const band = Float64Array.from({length:half+1}, (_,k) => 16*Math.log1p(k*rate/size/3200));
  const bands = Math.floor(band[half])+2;
  const mod = new Float64Array(bands), car = new Float64Array(bands), gain = new Float64Array(bands);
  const left = channels[0], right = channels[1] || left;
  let seed = 127, useRight = false;
  for (let start = hop-size; start < length; start += hop) {
    if (task.cancelled()) return null;
    if ((start+size-hop) % (hop*32) === 0) {
      task.progress(Math.max(0,start/length)); await task.yieldControl();
    }
    history.copyWithin(0, hop);
    for (let j=size-hop; j<size; j++) history[j] = start+j < length ? carrier(start+j) : 0;
    const first = Math.max(0,-start), stop = Math.min(size,length-start);
    let l = 0, r = 0, energy = 0;
    for (let j=first; j<stop; j++) {
      l += left[start+j]**2; r += right[start+j]**2; energy += history[j]**2;
    }
    if (energy < 1e-12 || Math.max(l,r) < 1e-12) continue;
    if (useRight ? l > 1.5*r : r > 1.5*l) useRight = !useRight;
    const voice = useRight ? right : left;
    mr.fill(0); mi.fill(0); ci.fill(0);
    for (let j=first; j<stop; j++) mr[j] = voice[start+j]*window[j];
    for (let j=0; j<size; j++) cr[j] = history[j]*window[j];
    fft._fft(mr,mi); fft._fft(cr,ci);
    mod.fill(0); car.fill(0);
    let total = 0, treble = 0;
    for (let k=1; k<half; k++) {
      const b = Math.floor(band[k]), f = band[k]-b;
      const m = mr[k]**2+mi[k]**2, c = cr[k]**2+ci[k]**2;
      mod[b] += m*(1-f); mod[b+1] += m*f;
      car[b] += c*(1-f); car[b+1] += c*f;
      total += m;
      if (k*rate/size > 2500) treble += m;
    }
    // Limit gain in nearly empty carrier bands, especially around note edges.
    for (let b=0; b<bands; b++) gain[b] = Math.sqrt(mod[b]/(car[b]+size*size*.000008));
    const air = settings.consonants/100 * Math.min(1, 4*treble/(total+1e-12));
    cr[0] = ci[0] = cr[half] = ci[half] = 0;
    for (let k=1; k<half; k++) {
      const b = Math.floor(band[k]), f = band[k]-b;
      const noise = k*rate/size > 2000 ? air : 0;
      const g = (gain[b]*(1-f)+gain[b+1]*f)*(1-noise);
      cr[k] *= g; ci[k] *= g;
      if (noise > .001) {
        // Random phase resynthesizes fricatives without mixing in dry audio.
        seed = (Math.imul(seed,1664525)+1013904223) >>> 0;
        const angle = seed * (2*Math.PI/4294967296);
        const amplitude = Math.hypot(mr[k],mi[k])*noise*1.8;
        cr[k] += amplitude*Math.cos(angle); ci[k] += amplitude*Math.sin(angle);
      }
      cr[size-k] = cr[k]; ci[size-k] = -ci[k];
    }
    fft._fft(cr,ci,true);
    // Four overlapping squared Hann windows sum to 1.5.
    for (let j=first; j<stop; j++) wet[start+j] += cr[j]*window[j]/1.5;
  }
  if (notes) {
    // Trim spectral smearing at rests and gently gate the resynthesized noise.
    const spans = [];
    for (const n of [...notes].sort((a,b)=>a.start-b.start)) {
      const a=Math.round(n.start*rate), b=Math.round(n.end*rate), last=spans.at(-1);
      if (last && a<=last.end) last.end=Math.max(last.end,b);
      else spans.push({start:a,end:b});
    }
    let cursor=0;
    for (const {start,end} of spans) {
      wet.fill(0,cursor,start);
      for (let i=0;i<.005*rate;i++) {
        wet[start+i]*=i/(.005*rate); wet[end-1-i]*=i/(.005*rate);
      }
      cursor=end;
    }
    wet.fill(0,cursor);
  }
  // Tame coincident harmonic peaks before the user's blend and output gain.
  for (let i=0;i<length;i++) {
    const a = Math.abs(wet[i]);
    if (a > .8) wet[i] = Math.sign(wet[i]) * (.8 + .19*Math.tanh((a-.8)/.19));
  }
  return wet;
}
