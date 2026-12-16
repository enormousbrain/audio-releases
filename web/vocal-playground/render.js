import { PitchCorrection } from './dsp/correction-dsp.js';
import { midiFromHz, validatePitchEdits, graphicalShift } from './pitch-edit.js';
import { PitchShifter } from './dsp/pitch-dsp.js';
import { GuitarSynth } from './dsp/synth-dsp.js';
import { dspSettings, normalizeSettings, MAX_SECONDS } from './settings.js';
import { validateScore } from './score.js';
import { vocode } from './vocoder.js';

// The worker renders a whole recorded phrase. Buffering is removed from the
// result, so preview, original comparison and exported WAV share the timeline.
export async function renderVocal(channels, sampleRate, settings, { score = null, pitchEdits = [], cancelled = () => false,
  progress = () => {}, yieldControl = () => new Promise(resolve => setTimeout(resolve, 0)) } = {}) {
  if (!Array.isArray(channels) || channels.length < 1 || channels.length > 2
      || !channels.every(c => c instanceof Float32Array && c.length === channels[0].length)
      || !Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 96000
      || !channels[0].length || channels[0].length / sampleRate > MAX_SECONDS) throw new Error('Use a mono or stereo clip up to 3 minutes.');
  const pitch = new PitchShifter(sampleRate, { alignDry: true, vocal: true });
  pitch.setMonitorEnabled(true);
  const synth = new GuitarSynth(sampleRate, { vocal: true });
  const params = dspSettings(settings);
  const length = channels[0].length, latency = pitch.latencyFrames, quantum = 128;
  settings = normalizeSettings(settings);
  validatePitchEdits(pitchEdits,length/sampleRate);
  const editing = settings.tune && pitchEdits.some(r=>r.active);
  const pitchTrace = [];
  const traceTime = frame => Math.max(0, (frame - 1)/sampleRate - .013);
  if (editing) {
    // Offline lookahead keeps the raw contour aligned to the analysis-window centre.
    const detector = new PitchCorrection(sampleRate,{vocal:true});
    detector.setMonitorEnabled(true);
    const hop=Math.max(1,Math.round(sampleRate/100));
    for(let i=0;i<length;i++) {
      detector.process(channels[0][i],(channels[1]||channels[0])[i],0);
      if((i+1)%hop===0 && i/sampleRate>=.013)
        pitchTrace.push({time:traceTime(i+1),midi:midiFromHz(detector.frequency)});
      if(i%16384===0){if(cancelled())return null;await yieldControl();}
    }
  }
  let nextTrace=0;
  const robot = settings.vocoder && params.blend > 0;
  if (robot && score !== null) validateScore(score, length/sampleRate);
  const frequencies = robot && !score ? new Float32Array(Math.ceil(length/quantum)) : null;
  const gates = robot && !score ? new Float32Array(Math.ceil(length/quantum)) : null;
  const input = channels.map(() => new Float32Array(quantum));
  const dryRef = channels.map(() => new Float32Array(quantum));
  const tuned = channels.map(() => new Float32Array(quantum));
  const generated = channels.map(() => new Float32Array(quantum));
  const rawRatios = new Float32Array(quantum);
  const delayedRatios = new Float32Array(quantum);
  const ratioRing = new Float32Array(latency).fill(1);
  const dryRing = channels.map(() => new Float32Array(latency));
  let ringPos = 0;
  const result = channels.map(() => new Float32Array(length));
  const readings = [];
  let peak = 0, nextReading = 0;
  for (let offset = 0; offset < length + latency; offset += quantum) {
    if (cancelled()) return null;
    input.forEach((ch, n) => { ch.fill(0); if (offset < length) ch.set(channels[n].subarray(offset, Math.min(length, offset + quantum))); });
    const time=Math.max(0,(offset+quantum/2-latency/2)/sampleRate);
    const shift=editing ? graphicalShift(pitchEdits,pitchTrace,time) : null;
    pitch.process(input, tuned, shift===null ? params.pitch : {...params.pitch,graphicalShift:shift}, rawRatios);
    if(!editing && offset>=nextTrace && offset<length) {
      if(offset/sampleRate>=.013) pitchTrace.push({time:traceTime(offset+quantum),midi:midiFromHz(pitch.pitchReading().frequency)});
      nextTrace+=sampleRate/100;
    }
    for (let i = 0; i < quantum; i++) {
      delayedRatios[i] = ratioRing[ringPos];
      ratioRing[ringPos] = rawRatios[i];
      for (let ch = 0; ch < channels.length; ch++) {
        dryRef[ch][i] = dryRing[ch][ringPos];
        dryRing[ch][ringPos] = input[ch][i];
      }
      ringPos = (ringPos + 1) % latency;
    }
    // The audible vocal and synth envelope come from the corrected buffer,
    // while the inaudible clean dry reference + delayed pitch ratio keep the
    // synth locked to the corrected note in its original octave.
    if (!robot || frequencies) synth.process(tuned, generated, params.synth, dryRef, delayedRatios);
    if (frequencies && offset >= latency) {
      const idx = (offset - latency) / quantum;
      frequencies[idx] = synth.voiceHz;
      gates[idx] = synth.voiceGate;
    }
    for (let i = 0; i < quantum; i++) {
      const destination = offset + i - latency;
      for (let ch = 0; ch < result.length; ch++) {
        if (destination >= 0 && destination < length) {
          const value = robot ? tuned[ch][i] : (tuned[ch][i] * (1 - params.blend) + generated[ch][i] * params.blend) * params.gain;
          result[ch][destination] = Number.isFinite(value) ? value : 0;
          peak = Math.max(peak, Math.abs(result[ch][destination]));
        }
      }
    }
    if (offset >= nextReading && offset < length) {
      const r = pitch.pitchReading();
      readings.push({ time: Math.min(length, offset + quantum) / sampleRate, frequency: r.frequency, target: r.targetNote });
      nextReading += sampleRate / 20;
    }
    if (offset % 16384 === 0) { progress(offset / (length + latency) * (robot ? .6 : 1)); await yieldControl(); }
  }
  if (robot) {
    const wet = await vocode(result, sampleRate, pitch, frequencies, score, settings,
      { cancelled, yieldControl, progress: p => progress(.6 + .39*p), gates });
    if (!wet || cancelled()) return null;
    peak = 0;
    for (const voice of result) for (let i=0;i<length;i++) {
      voice[i] = (voice[i]*(1-params.blend) + wet[i]*params.blend)*params.gain;
      peak = Math.max(peak, Math.abs(voice[i]));
    }
  }
  if (cancelled()) return null;
  progress(1);
  return { channels: result, sampleRate, peak, readings, pitchTrace, latencyFrames: latency };
}

export function encodeWav(channels, rate) {
  if (!channels.length || channels.length > 2 || !channels.every(c => c.length === channels[0].length)) throw new Error('Invalid WAV channels.');
  const bytes = channels[0].length * channels.length * 2;
  const buffer = new ArrayBuffer(44 + bytes), view = new DataView(buffer);
  const tag = (offset, value) => [...value].forEach((c, n) => view.setUint8(offset + n, c.charCodeAt(0)));
  tag(0, 'RIFF'); view.setUint32(4, 36 + bytes, true); tag(8, 'WAVE'); tag(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels.length, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * channels.length * 2, true);
  view.setUint16(32, channels.length * 2, true); view.setUint16(34, 16, true); tag(36, 'data'); view.setUint32(40, bytes, true);
  let at = 44;
  for (let i = 0; i < channels[0].length; i++) for (const channel of channels) {
    const sample = Number.isFinite(channel[i]) ? Math.max(-1, Math.min(1, channel[i])) : 0;
    view.setInt16(at, Math.round(sample * (sample < 0 ? 32768 : 32767)), true); at += 2;
  }
  return buffer;
}

// Original synthetic vowel-like tones, never presented as a singer's recording.
export function testPhrase(sampleRate = 48000) {
  const output = new Float32Array(sampleRate * 8);
  const notes = [57, 60, 62, 64, 67, 64, 62, 60];
  let phase = 0, seed = 91;
  for (let i = 0; i < output.length; i++) {
    const t = i / sampleRate, local = t % 1, midi = notes[Math.floor(t)] + .22 * Math.sin(t * 2.1) + .08 * Math.sin(t * 31);
    const hz = 440 * 2 ** ((midi - 69) / 12); phase += 2 * Math.PI * hz / sampleRate;
    let sound = 0;
    for (let h = 1; h <= 10; h++) {
      const f = hz * h;
      const vowel = .35 + Math.exp(-(((f - 750) / 280) ** 2)) + .7 * Math.exp(-(((f - 1200) / 230) ** 2));
      sound += Math.sin(phase * h) * vowel / (h * 1.7);
    }
    const envelope = Math.min(1, local / .035) * Math.max(0, Math.min(1, (.83 - local) / .1));
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const breath = local > .86 && local < .95 ? (seed / 4294967296 - .5) * .018 : 0;
    output[i] = sound * envelope * .22 + breath;
  }
  return { channels: [output], sampleRate };
}
