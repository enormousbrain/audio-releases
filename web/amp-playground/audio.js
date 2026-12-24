// Browser-local sound engine. No audio, camera frames, or imported files are uploaded.
// The workshop riff is synthesized; approved recordings carry their own metadata.
import { normalizeDynamics } from './dynamics.js';
import { normalizeMode, effectiveMorph, PRESETS, effectDefaults, normalizeEffects, normalizeOrder } from './effects.js';
export { PRESETS } from './effects.js';

const DEMO_BPM = 92;
const DEMO_RATE = 44100;
const MAX_FILE_BYTES = 30 * 1024 * 1024;
const MAX_FILE_SECONDS = 120;
const BANK_FADE = 0.012;
const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, Number.isFinite(Number(value)) ? Number(value) : min));
const presetById = id => PRESETS.find(preset => preset.id === id);
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const synthWaves = ['saw', 'pulse', 'triangle', 'sine'];
const correctionActive = settings => settings.correctionEnabled && settings.correctionAmount > 0
  && settings.correctionNotes.some(Boolean);
const usesPitchTrackingReference = (settings, order) => {
  const synthIndex = order.indexOf('synth');
  // Echoes before the synth may outlive the clean note. Let the ordinary
  // detector hear those histories instead of replacing them with a live key.
  const hasEarlierTails = (settings.delay > 0 && order.indexOf('delay') < synthIndex)
    || (settings.reverb > 0 && order.indexOf('reverb') < synthIndex);
  return settings.pitchEnabled && settings.pitchMix >= 1 - 1e-6
    && order.indexOf('pitch') < synthIndex && !hasEarlierTails && !correctionActive(settings);
};
const synthParameters = (settings, order) => ({
  enabled: Number(settings.synthEnabled), mix: settings.synthMix,
  wave: synthWaves.indexOf(settings.synthWave), octave: settings.synthOctave,
  wave2: synthWaves.indexOf(settings.synthWave2), octave2: settings.synthOctave2,
  detune: settings.synthDetune, oscMix: settings.synthOscMix,
  cutoff: settings.synthCutoff, resonance: settings.synthResonance,
  attack: settings.synthAttack, release: settings.synthRelease, glide: settings.synthGlide,
  // A fully shifted voice has a known pitch relationship to the clean input.
  // Track that inaudible reference, then restore the requested transposition.
  // A dry/shifted mixture contains two fundamentals, so keep normal tracking.
  trackingReference: Number(usesPitchTrackingReference(settings, order)),
  trackingSemitones: settings.pitchSemitones + settings.pitchCents / 100,
});
const ladderParameters = settings => ({
  enabled: Number(settings.ladderEnabled), cutoff: settings.tone, resonance: settings.ladderResonance,
  saturation: settings.ladderSaturation, envelope: settings.ladderEnvelope, poles: settings.ladderPoles,
});
const pitchParameters = settings => ({
  enabled: Number(settings.pitchEnabled), semitones: settings.pitchSemitones,
  cents: settings.pitchCents, mix: settings.pitchMix,
  correctionEnabled: Number(settings.correctionEnabled),
  correctionAmount: settings.correctionAmount, correctionSpeed: settings.correctionSpeed,
  ...Object.fromEntries(settings.correctionNotes.map((enabled, note) => [`correctionNote${note}`, Number(enabled)])),
});
const cloneTone = tone => ({ ...tone, mode: normalizeMode(tone.mode), dynamics: normalizeDynamics(tone.dynamics), effects: normalizeEffects(tone.effects, tone.presetA, tone.presetB), order: normalizeOrder(tone.order) });
const demoMetadata = () => ({ id: 'workshop-riff', title: 'Workshop riff', artist: 'Synthesized demo · not a recorded song', kind: 'demo', bpm: DEMO_BPM, bars: 4, beatAnchor: { time: 0, beat: 0 }, tempoApproximate: false, spotifyUrl: null });

// Convex gain weights keep correlated A/B paths from becoming louder at the center.
export function mixGains(morph) {
  const value = clamp(morph);
  return [1 - value, value];
}

export function nextBarTime(now, origin, bpm, beatsPerBar = 4, minimumLead = 0.065) {
  if (!Number.isFinite(bpm) || bpm <= 0 || !Number.isFinite(now) || !Number.isFinite(origin)) return now;
  const barSeconds = beatsPerBar * 60 / bpm;
  return origin + Math.ceil((now + minimumLead - origin) / barSeconds) * barSeconds;
}

// Restart the cue grid at each loop, preserving a recording's pickup phase.
// downbeatOffset is the audio position of beat one, and can precede the file.
// Returning now explicitly requests immediate application when no downbeat can
// exist inside a very short anchored loop; the file seam is never invented as one.
export function nextLoopBarTime(now, origin, bpm, duration, beatsPerBar = 4, minimumLead = 0.065, downbeatOffset = 0) {
  if (!Number.isFinite(duration) || duration <= 0) return nextBarTime(now, origin, bpm, beatsPerBar, minimumLead);
  if (!Number.isFinite(bpm) || bpm <= 0) return now;
  const barSeconds = beatsPerBar * 60 / bpm;
  const offset = Number.isFinite(downbeatOffset) ? downbeatOffset : 0;
  let firstDownbeat = ((offset % barSeconds) + barSeconds) % barSeconds;
  if (firstDownbeat < 1e-9 || barSeconds - firstDownbeat < 1e-9) firstDownbeat = 0;
  if (firstDownbeat >= duration - 1e-9) return now;
  const earliest = now + minimumLead;
  const cycle = Math.max(0, Math.floor((earliest - origin) / duration));
  const loopOrigin = origin + cycle * duration;
  const barIndex = Math.max(0, Math.ceil((earliest - loopOrigin - firstDownbeat - 1e-9) / barSeconds));
  const candidate = loopOrigin + firstDownbeat + barIndex * barSeconds;
  if (candidate < loopOrigin + duration - 1e-9) return candidate;
  return loopOrigin + duration + firstDownbeat;
}

function randomGenerator(seed) {
  let value = seed >>> 0;
  return () => {
    value ^= value << 13; value ^= value >>> 17; value ^= value << 5;
    return (value >>> 0) / 4294967296;
  };
}

/** Original, deterministic four-bar plucked-string phrase, with circular note tails. */
export function synthesizeDemo(sampleRate = DEMO_RATE) {
  const seconds = 16 * 60 / DEMO_BPM;
  const length = Math.round(seconds * sampleRate);
  const channels = [new Float32Array(length), new Float32Array(length)];
  const secondsPerBeat = 60 / DEMO_BPM;
  const chords = [
    { bass: 40, notes: [52, 59, 64, 67, 71, 67, 64, 59] },
    { bass: 36, notes: [48, 55, 59, 64, 67, 64, 59, 55] },
    { bass: 43, notes: [55, 59, 62, 67, 69, 67, 62, 59] },
    { bass: 38, notes: [50, 57, 62, 64, 69, 64, 62, 57] },
  ];
  function pluck(midi, beat, amplitude, pan, seed) {
    const frequency = 440 * 2 ** ((midi - 69) / 12);
    const period = Math.max(8, Math.round(sampleRate / frequency - 0.5));
    const delay = new Float32Array(period);
    const random = randomGenerator(seed);
    let previous = 0;
    for (let index = 0; index < period; index++) {
      previous = (random() * 2 - 1) * 0.68 + previous * 0.32;
      delay[index] = previous;
    }
    const start = Math.round(beat * secondsPerBeat * sampleRate);
    const duration = Math.round(sampleRate * (midi < 46 ? 3.6 : 2.75));
    const left = Math.sqrt((1 - pan) / 2);
    const right = Math.sqrt((1 + pan) / 2);
    let cursor = 0;
    for (let index = 0; index < duration; index++) {
      const next = (cursor + 1) % period;
      const signal = delay[cursor];
      delay[cursor] = 0.4975 * (signal + delay[next]);
      cursor = next;
      const time = index / sampleRate;
      const attack = Math.min(1, time / 0.004);
      const release = Math.min(1, (duration - index) / (sampleRate * 0.09));
      const body = Math.sin(2 * Math.PI * frequency * time) * Math.exp(-time * 2.4) * 0.055;
      const sample = (signal + body) * attack * release * amplitude;
      const position = (start + index) % length;
      channels[0][position] += sample * left;
      channels[1][position] += sample * right;
    }
  }
  chords.forEach((chord, bar) => {
    pluck(chord.bass, bar * 4, 0.65, 0, 7907 + bar * 89);
    pluck(chord.bass + 12, bar * 4 + 2, 0.25, -0.1, 9743 + bar * 101);
    chord.notes.forEach((note, step) => {
      const humanOffset = step % 2 ? 0.025 : 0;
      pluck(note, bar * 4 + step * 0.5 + humanOffset, step % 2 ? 0.58 : 0.72, step % 2 ? 0.22 : -0.22, 1889 + bar * 1009 + step * 197);
    });
  });
  let peak = 0;
  for (const channel of channels) for (const value of channel) peak = Math.max(peak, Math.abs(value));
  const trim = peak ? 0.56 / peak : 1;
  for (const channel of channels) for (let index = 0; index < channel.length; index++) channel[index] *= trim;
  return { channels, sampleRate, duration: length / sampleRate };
}

function makeWaveform(channels, points = 160) {
  const peaks = new Float32Array(points);
  const length = channels[0].length;
  for (let point = 0; point < points; point++) {
    const start = Math.floor(point * length / points);
    const end = Math.floor((point + 1) * length / points);
    let peak = 0;
    for (let index = start; index < end; index += Math.max(1, Math.floor((end - start) / 192))) {
      for (const channel of channels) peak = Math.max(peak, Math.abs(channel[index]));
    }
    peaks[point] = peak;
  }
  return peaks;
}

function hold(parameter, time) {
  if (typeof parameter.cancelAndHoldAtTime === 'function') parameter.cancelAndHoldAtTime(time);
  else {
    const value = parameter.value;
    parameter.cancelScheduledValues(time);
    parameter.setValueAtTime(value, time);
  }
}

function smooth(parameter, value, time, seconds = 0.025) {
  hold(parameter, time);
  parameter.setTargetAtTime(value, time, seconds);
}

// Wide lookup tables keep the hard-clipping knees accurate without oversampling.
function hardFuzzCurve(kind) {
  const curve = new Float32Array(65537);
  for (let i = 0; i < curve.length; ++i) {
    const x = i * 2 / (curve.length - 1) - 1;
    curve[i] = kind === 'input' ? Math.max(-.22, Math.min(.35, x / .72 * 20)) * .72
      : Math.tanh(x * (kind === 'drive' ? 16 : 1));
  }
  return curve;
}

function saturationCurve() {
  const curve = new Float32Array(4097);
  for (let index = 0; index < curve.length; index++) {
    const x = index * 2 / (curve.length - 1) - 1;
    curve[index] = Math.tanh(x * 2.1) / Math.tanh(2.1);
  }
  return curve;
}

function safetyCurve() {
  const curve = new Float32Array(4097);
  for (let index = 0; index < curve.length; index++) {
    const x = index * 2 / (curve.length - 1) - 1;
    const absolute = Math.abs(x);
    curve[index] = Math.sign(x) * (absolute <= 0.72 ? absolute : 0.72 + 0.16 * Math.tanh((absolute - 0.72) / 0.16));
  }
  return curve;
}

export class AmpAudio {
  constructor() {
    this.context = null;
    this.playing = false;
    this.morph = 0.25;
    this.mode = 'blend';
    this.presetA = 'warm';
    this.presetB = 'space';
    this.tone = null;
    this.dynamics = normalizeDynamics();
    this.effects = normalizeEffects();
    this.order = normalizeOrder();
    this.bypass = false;
    this.quantize = false;
    this.volume = 0.6;
    this.bpm = DEMO_BPM;
    this.beatsPerBar = 4;
    this.source = demoMetadata();
    this._demo = synthesizeDemo();
    this._duration = this._demo.duration;
    this._waveform = makeWaveform(this._demo.channels);
    this._buffer = null;
    this._node = null;
    this._offset = 0;
    this._origin = 0;
    this._queued = null;
    this._disposed = false;
    this._playGeneration = 0;
    this._loadGeneration = 0;
    this._level = 0;
    this._nodes = [];
    this._banks = new Set();
    this._bank = null;
    this._queuedBank = null;
    this._workletReady = false;
    this._gate = null;
    this._dynamicsPromise = null;
    this._dynamicsError = null;
    this._recordingUrl = null;
    this._recordingCache = new Map();
    this._sourceLoad = null;
    this._sourceAbort = null;
    this._loadingSource = false;
    this._sourceError = null;
    // UI telemetry is transient; it never enters getState(), presets, or files.
    this._pitchMonitorSide = null;
    this._performingLadder = false;
  }

  // A camera performance temporarily overrides the active audio graph. No
  // writes to sound settings, saved slots, or pending bar cues on every frame.
  performLadder(pose) {
    if (!this.context || this._disposed) return;
    const { a, b } = this._bank;
    const blend = this.mode === 'blend';
    const usable = this.playing && !this.bypass && !this._queued
      && (a.settings.ladderEnabled || (blend && b.settings.ladderEnabled));
    const active = usable && pose != null && [pose.cutoff, pose.resonance, pose.morph].every(Number.isFinite);
    if (!active && !this._performingLadder) return;
    const now = this.context.currentTime;
    for (const chain of [a, b]) {
      if (!chain.ladder || !chain.settings.ladderEnabled) continue;
      smooth(chain.ladder.parameters.get('cutoff'), active ? clamp(pose.cutoff, 200, 12000) : chain.settings.tone, now, 0.035);
      smooth(chain.ladder.parameters.get('resonance'), active ? clamp(pose.resonance, 0, 0.85) : chain.settings.ladderResonance, now, 0.035);
    }
    if (this._queued?.kind !== 'morph') {
      const [left, right] = mixGains(active && blend ? clamp(pose.morph) : effectiveMorph(this));
      smooth(a.blend.gain, left, now, 0.035);
      smooth(b.blend.gain, right, now, 0.035);
    }
    this._performingLadder = active;
  }

  setPitchMonitorSide(side) {
    this._pitchMonitorSide = side === 'a' || side === 'b' ? side : null;
    this._syncPitchMonitors();
  }

  _syncPitchMonitors() {
    const running = !this._disposed && this.playing && !this.bypass && this.context?.state === 'running';
    for (const bank of this._banks) for (const side of ['a', 'b']) {
      const chain = bank[side];
      if (!chain.pitch) continue;
      const enabled = Boolean(running && bank === this._bank && !bank.disposed
        && this._pitchMonitorSide === side && (side === 'a' || this.mode !== 'single'));
      if (enabled === Boolean(chain.pitchMonitorEnabled)) continue;
      chain.pitchMonitorEnabled = enabled;
      chain.pitchReading = null;
      chain.pitchMonitorEpoch = (chain.pitchMonitorEpoch || 0) + 1;
      chain.pitch.port.postMessage({ type: 'pitch-monitor', enabled, epoch: chain.pitchMonitorEpoch });
    }
  }

  getPitchReading(side) {
    const chain = this._bank?.[side === 'b' ? 'b' : 'a'];
    const reading = chain?.pitchReading;
    if (!chain?.pitchMonitorEnabled || !reading || !this.playing || this.bypass
      || this.context?.state !== 'running' || performance.now() - reading.receivedAt > 250
      || this.context.currentTime - reading.audioTime > 0.25) return null;
    const settings = chain.settings;
    const targetNote = correctionActive(settings) && settings.pitchMix > 1e-7
      && settings.correctionNotes[reading.targetNote % 12] ? reading.targetNote : -1;
    return { frequency: reading.frequency, confidence: reading.confidence, targetNote };
  }

  _ensureContext() {
    if (this._disposed) throw new Error('This audio session has closed. Reload the playground to start again.');
    if (this.context) return this.context;
    const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!Context) throw new Error('This browser does not support Web Audio. Try a current version of Safari, Chrome, or Firefox.');
    this.context = new Context({ latencyHint: 'interactive' });
    const context = this.context;
    const node = value => { this._nodes.push(value); return value; };
    this._input = node(context.createGain());
    this._input.gain.value = 0.72;
    this._sum = node(context.createGain());
    this._wetGain = node(context.createGain());
    this._dryGain = node(context.createGain());
    this._transport = node(context.createGain());
    this._transport.gain.value = 0;
    this._limiter = node(context.createWaveShaper());
    this._limiter.curve = safetyCurve();
    this._limiter.oversample = '2x';
    this._master = node(context.createGain());
    this._master.gain.value = this.volume;
    this._analyser = node(context.createAnalyser());
    this._analyser.fftSize = 256;
    this._analyser.smoothingTimeConstant = 0.7;
    this._meterData = new Float32Array(this._analyser.fftSize);
    this._input.connect(this._dryGain);
    // Clean comparison skips tone effects and compression. The final peak guard
    // and master volume remain shared output protection.
    this._dryGain.connect(this._limiter);
    this._wetGain.connect(this._sum);
    this._sum.connect(this._limiter);
    this._limiter.connect(this._master);
    this._master.connect(this._transport);
    this._transport.connect(this._analyser);
    this._analyser.connect(context.destination);
    this._impulse = this._makeImpulse(context);
    this._bank = this._makeBank(this._soundSnapshot());
    this._bank.input.gain.value = 1;
    this._bank.output.gain.value = 1;
    this._syncBankAliases();
    this._wetGain.gain.value = this.bypass ? 0 : 1;
    this._dryGain.gain.value = this.bypass ? 1 : 0;
    this._ensureBuffer();
    return context;
  }

  async _prepareDynamics() {
    if (this._disposed) return false;
    const context = this._ensureContext();
    if (this._workletReady) return true;
    if (this._dynamicsPromise) return this._dynamicsPromise;
    if (!context.audioWorklet?.addModule || !globalThis.AudioWorkletNode) {
      this._dynamicsError = 'This browser cannot run the noise gate, ladder filter, pitch pedal, or guitar synth. Open the playground over HTTPS in a current Safari, Chrome, or Firefox.';
      throw new Error(this._dynamicsError);
    }
    this._dynamicsPromise = (async () => {
      // One module graph registers all custom processors before playback. Its
      // relative imports work on both the direct site and the /lil-bot/ route.
      await context.audioWorklet.addModule(new URL('./gate-worklet.js', import.meta.url).href);
      if (this._disposed || context.state === 'closed') return false;
      this._workletReady = true;
      for (const bank of this._banks) this._attachBankWorklets(bank);
      this._syncBankAliases();
      this._dynamicsError = null;
      return true;
    })().catch(error => {
      this._dynamicsPromise = null;
      this._workletReady = false;
      this._dynamicsError = `The noise gate, ladder filter, pitch pedal, and guitar synth could not load. Check your connection and tap Play again. ${error.message || ''}`;
      throw new Error(this._dynamicsError);
    });
    return this._dynamicsPromise;
  }

  _attachBankWorklets(bank) {
    for (const chain of [bank.a, bank.b]) {
      const settings = bank.dynamics.gate;
      const processors = [
        { id: 'gate', name: 'amp-linked-noise-gate', label: 'noise gate', data: { ...settings, enabled: Number(settings.enabled) } },
        { id: 'ladder', name: 'amp-ladder-filter', label: 'ladder filter', data: ladderParameters(chain.settings) },
        { id: 'pitch', name: 'amp-pitch-shift', label: 'pitch pedal', data: pitchParameters(chain.settings) },
        { id: 'synth', name: 'amp-guitar-synth', label: 'guitar synth', data: synthParameters(chain.settings, chain.order) },
      ];
      for (const { id, name, label, data } of processors) {
        if (chain[id]) continue;
        const processor = new AudioWorkletNode(this.context, name, {
          numberOfInputs: id === 'synth' ? 2 : 1, numberOfOutputs: 1, outputChannelCount: [2],
          channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers',
          parameterData: data,
        });
        processor.onprocessorerror = () => {
          if (bank.disposed) return;
          this._dynamicsError = `The ${label} stopped. Reload the playground to restart audio.`;
          this.pause();
        };
        bank.nodes.push(processor);
        for (const parameter of processor.parameters.values()) bank.parameters.add(parameter);
        chain[id] = processor;
        if (id === 'pitch') processor.port.onmessage = event => {
          const value = event.data;
          if (bank.disposed || bank !== this._bank || !chain.pitchMonitorEnabled
            || value?.type !== 'pitch-reading' || value.epoch !== chain.pitchMonitorEpoch) return;
          const valid = Number.isFinite(value.frequency) && value.frequency >= 40 && value.frequency <= 1600
            && Number.isFinite(value.confidence) && value.confidence >= 0.92 && value.confidence <= 1
            && Number.isFinite(value.audioTime);
          chain.pitchReading = valid ? {
            frequency: value.frequency, confidence: value.confidence, audioTime: value.audioTime,
            targetNote: Number.isInteger(value.targetNote) && value.targetNote >= 0 && value.targetNote <= 127 ? value.targetNote : -1,
            receivedAt: performance.now(),
          } : null;
        };
        if (id === 'ladder') {
          chain.highpass.connect(processor);
          processor.connect(chain.ladderWet);
          continue;
        }
        chain.stages[id].input.connect(processor);
        // A separate analysis-only input never rejoins the audible signal path.
        // Taking it at the bank input also avoids a feedback cycle on reorders.
        if (id === 'synth') bank.input.connect(processor, 0, 1);
        processor.connect(chain.stages[id].output);
      }
    }
  }

  _applyDynamics(settings, at = this.context.currentTime, bank = this._bank, initial = false) {
    if (!bank) return;
    const values = normalizeDynamics(settings);
    bank.dynamics = values;
    const now = this.context.currentTime;
    const apply = (parameter, value, seconds = 0.012) => {
      if (initial) parameter.value = value;
      else if (at > now) parameter.setTargetAtTime(value, at, seconds);
      else smooth(parameter, value, now, seconds);
    };
    const c = values.compressor;
    for (const chain of [bank.a, bank.b]) {
      apply(chain.compressor.threshold, c.threshold);
      apply(chain.compressor.ratio, c.ratio);
      apply(chain.compressor.attack, c.attack);
      apply(chain.compressor.release, c.release);
      apply(chain.compressorMakeup.gain, 10 ** (c.makeup / 20));
      apply(chain.compressorWet.gain, c.enabled ? 1 : 0);
      apply(chain.compressorDry.gain, c.enabled ? 0 : 1);
      if (chain.gate) {
        for (const [key, value] of Object.entries(values.gate)) {
          apply(chain.gate.parameters.get(key), key === 'enabled' ? Number(value) : value);
        }
      }
    }
  }

  setDynamics(settings) {
    this.cancelQueued();
    const update = object(settings);
    this.dynamics = normalizeDynamics({
      compressor: { ...this.dynamics.compressor, ...object(update.compressor) },
      gate: { ...this.dynamics.gate, ...object(update.gate) },
    });
    this.tone = null;
    if (this.context) this._applyDynamics(this.dynamics);
  }

  _makeImpulse(context) {
    const length = Math.floor(context.sampleRate * 1.8);
    const impulse = context.createBuffer(2, length, context.sampleRate);
    for (let channel = 0; channel < 2; channel++) {
      const data = impulse.getChannelData(channel);
      const random = randomGenerator(12011 + channel * 941);
      let lowpassed = 0;
      for (let index = 0; index < length; index++) {
        lowpassed = lowpassed * 0.55 + (random() * 2 - 1) * 0.45;
        data[index] = lowpassed * (1 - index / length) ** 3;
      }
    }
    return impulse;
  }

  _soundSnapshot() {
    return { presetA: this.presetA, presetB: this.presetB, mode: this.mode, morph: this.morph, effects: this.effects, dynamics: this.dynamics, order: this.order };
  }

  _makeBank(sound) {
    const context = this.context;
    const bank = { nodes: [], parameters: new Set(), order: normalizeOrder(sound.order), dynamics: normalizeDynamics(sound.dynamics), activationAt: context.currentTime, fadeInEnd: context.currentTime, retireAt: null, previous: null, disposed: false };
    const node = value => {
      bank.nodes.push(value);
      for (const key of ['gain', 'frequency', 'Q', 'delayTime', 'threshold', 'knee', 'ratio', 'attack', 'release']) {
        if (value[key]?.cancelScheduledValues) bank.parameters.add(value[key]);
      }
      return value;
    };
    bank.input = node(context.createGain());
    bank.output = node(context.createGain());
    bank.input.gain.value = 0;
    bank.output.gain.value = 0;
    bank.a = this._makeChain(context, node, bank);
    bank.b = this._makeChain(context, node, bank);
    const settings = normalizeEffects(sound.effects, sound.presetA, sound.presetB);
    this._applyParameters(bank.a, settings.a, context.currentTime, true);
    this._applyParameters(bank.b, settings.b, context.currentTime, true);
    this._applyDynamics(sound.dynamics, context.currentTime, bank, true);
    const [a, b] = mixGains(effectiveMorph(sound));
    bank.a.blend.gain.value = a;
    bank.b.blend.gain.value = b;
    this._banks.add(bank);
    this._input.connect(bank.input);
    bank.output.connect(this._wetGain);
    if (this._workletReady) this._attachBankWorklets(bank);
    return bank;
  }

  _syncBankAliases() {
    if (!this._bank) return;
    this._chainA = this._bank.a;
    this._chainB = this._bank.b;
    // Keep metering and the render harness pointed at the audible target bank.
    this._gate = this._chainA.gate;
    this._compressor = this._chainA.compressor;
    this._compressorMakeup = this._chainA.compressorMakeup;
    this._syncPitchMonitors();
  }

  _discardBank(bank) {
    if (!bank || bank.disposed) return;
    bank.disposed = true;
    for (const parameter of bank.parameters) parameter.cancelScheduledValues(this.context.currentTime);
    try { this._input.disconnect(bank.input); } catch { /* Already detached. */ }
    for (const node of bank.nodes) {
      if ('onprocessorerror' in node) node.onprocessorerror = null;
      // Returning true keeps an AudioWorklet alive even after disconnect. Tell
      // each retired processor to terminate before releasing its message port.
      node.port?.postMessage({ type: 'dispose' });
      if (node.port) node.port.onmessage = null;
      node.port?.close();
      try { node.disconnect(); } catch { /* Already detached. */ }
    }
    this._banks.delete(bank);
    for (const other of this._banks) if (other.previous === bank) other.previous = null;
    bank.previous = null;
  }

  _cleanupBanks() {
    if (!this.context) return;
    for (const bank of this._banks) {
      if (bank !== this._bank && bank !== this._queuedBank && bank.retireAt !== null && bank.retireAt <= this.context.currentTime) this._discardBank(bank);
    }
  }

  _restoreBankOutput(bank) {
    const now = this.context.currentTime;
    hold(bank.output.gain, now);
    if (bank.activationAt > now) bank.output.gain.setValueAtTime(0, bank.activationAt);
    if (bank.fadeInEnd > now) bank.output.gain.linearRampToValueAtTime(1, bank.fadeInEnd);
    else bank.output.gain.setValueAtTime(1, now);
    bank.retireAt = null;
  }

  _prepareBankSwap(sound, requestedAt, queued = false) {
    const now = this.context.currentTime;
    this._cleanupBanks();
    // Coalesce repeated reorders inside an anti-click transition. At most the
    // fading old bank, its successor, and one waiting replacement stay alive
    // (plus one explicitly queued bar cue). No timer decides audible routing.
    if (!queued && this._bank.activationAt > now && this._bank.previous) {
      const waiting = this._bank;
      this._bank = waiting.previous;
      this._restoreBankOutput(this._bank);
      this._discardBank(waiting);
    }
    const outgoing = this._bank;
    const at = queued ? requestedAt : Math.max(requestedAt, outgoing.fadeInEnd);
    const incoming = this._makeBank(sound);
    incoming.previous = outgoing;
    incoming.activationAt = at;
    incoming.fadeInEnd = at + BANK_FADE;
    this._restoreBankOutput(outgoing);
    outgoing.output.gain.setValueAtTime(1, at);
    outgoing.output.gain.linearRampToValueAtTime(0, at + BANK_FADE);
    outgoing.retireAt = at + BANK_FADE;
    // A queued synth/pitch bank needs real input history before beat one. Feed
    // its otherwise-muted graph while waiting, so tracking and delay grains do
    // not start cold at the cue. Immediate changes still start immediately.
    const prewarm = queued && [incoming.a, incoming.b].some(chain =>
      (chain.settings.synthEnabled && chain.settings.synthMix > 0)
      || ((chain.settings.pitchEnabled || correctionActive(chain.settings)) && chain.settings.pitchMix > 0));
    incoming.input.gain.setValueAtTime(prewarm ? 1 : 0, now);
    incoming.input.gain.setValueAtTime(1, at);
    incoming.output.gain.setValueAtTime(0, now);
    incoming.output.gain.setValueAtTime(0, at);
    incoming.output.gain.linearRampToValueAtTime(1, at + BANK_FADE);
    if (queued) this._queuedBank = incoming;
    else { this._bank = incoming; this._syncBankAliases(); }
    return incoming;
  }

  _makeChain(context, node, bank) {
    const gateInput = node(context.createGain());
    const gateOutput = node(context.createGain());
    const pitchInput = node(context.createGain());
    const pitchOutput = node(context.createGain());
    const synthInput = node(context.createGain());
    const synthOutput = node(context.createGain());
    const compressorInput = node(context.createGain());
    const compressorOutput = node(context.createGain());
    const compressor = node(context.createDynamicsCompressor());
    compressor.knee.value = 6;
    const compressorMakeup = node(context.createGain());
    const compressorWet = node(context.createGain());
    const compressorDry = node(context.createGain());
    compressorInput.connect(compressor); compressor.connect(compressorMakeup); compressorMakeup.connect(compressorWet); compressorWet.connect(compressorOutput);
    compressorInput.connect(compressorDry); compressorDry.connect(compressorOutput);
    const driveInput = node(context.createGain());
    const driveOutput = node(context.createGain());
    const drive = node(context.createGain());
    const shaper = node(context.createWaveShaper());
    shaper.curve = saturationCurve();
    shaper.oversample = '2x';
    const driveTrim = node(context.createGain());
    const linear = node(context.createGain());
    const saturated = node(context.createGain());
    const tone = node(context.createBiquadFilter());
    tone.type = 'lowpass';
    tone.Q.value = 0.55;
    // The two tone paths share the same high-pass and stage position. Keep
    // the original biquad intact so a saved tone with Ladder off is unchanged.
    const toneWet = node(context.createGain());
    const ladderWet = node(context.createGain());
    const filterOutput = node(context.createGain());
    tone.connect(toneWet); toneWet.connect(filterOutput);
    ladderWet.connect(filterOutput);
    const highpass = node(context.createBiquadFilter());
    highpass.type = 'highpass';
    highpass.frequency.value = 45;
    const delayInput = node(context.createGain());
    const delayOutput = node(context.createGain());
    // Two beats at the minimum supported 40 BPM is three seconds.
    const delay = node(context.createDelay(3.1));
    const feedback = node(context.createGain());
    const echoTone = node(context.createBiquadFilter());
    echoTone.type = 'lowpass'; echoTone.frequency.value = 3400;
    const delayWet = node(context.createGain());
    const reverbInput = node(context.createGain());
    const reverbOutput = node(context.createGain());
    const reverb = node(context.createConvolver());
    reverb.buffer = this._impulse;
    const reverbWet = node(context.createGain());
    const blend = node(context.createGain());
    const pathTrim = node(context.createGain());
    pathTrim.gain.value = 0.82;
    driveInput.connect(linear);
    driveInput.connect(drive);
    drive.connect(shaper); shaper.connect(driveTrim); driveTrim.connect(saturated);
    linear.connect(driveOutput); saturated.connect(driveOutput); highpass.connect(tone);
    delayInput.connect(delayOutput);
    delayInput.connect(delay); delay.connect(echoTone); echoTone.connect(feedback); feedback.connect(delay);
    echoTone.connect(delayWet); delayWet.connect(delayOutput);
    reverbInput.connect(reverbOutput);
    reverbInput.connect(reverb); reverb.connect(reverbWet); reverbWet.connect(reverbOutput);
    const stages = {
      gate: { input: gateInput, output: gateOutput },
      compressor: { input: compressorInput, output: compressorOutput },
      pitch: { input: pitchInput, output: pitchOutput },
      synth: { input: synthInput, output: synthOutput },
      drive: { input: driveInput, output: driveOutput },
      filter: { input: highpass, output: filterOutput },
      delay: { input: delayInput, output: delayOutput },
      reverb: { input: reverbInput, output: reverbOutput },
    };
    const hardInput = node(context.createWaveShaper());
    const hardGuard = node(context.createWaveShaper());
    const hardLevel = node(context.createGain());
    bank.input.connect(hardInput);
    let previous = hardInput;
    for (const id of bank.order) { previous.connect(stages[id].input); previous = stages[id].output; }
    previous.connect(pathTrim);
    pathTrim.connect(hardGuard); hardGuard.connect(hardLevel); hardLevel.connect(blend); blend.connect(bank.output);
    return { highpass, toneWet, ladderWet, ladder: null, hardInput, hardGuard, hardLevel, shaper, stages, order: bank.order, gate: null, pitch: null, synth: null, settings: null, compressor, compressorMakeup, compressorWet, compressorDry, drive, driveTrim, linear, saturated, tone, delay, feedback, delayWet, reverbWet, blend, pathTrim };
  }

  _applyParameters(chain, preset, at = this.context.currentTime, initial = false) {
    // Retain current validated settings even while worklet modules are loading.
    // A late startup must attach the latest edits, never the original defaults.
    const wasHard = chain.settings?.hardFuzz;
    chain.settings = { ...preset };
    if (initial || wasHard !== preset.hardFuzz) {
      chain.hardInput.curve = preset.hardFuzz ? hardFuzzCurve('input') : null;
      chain.hardGuard.curve = preset.hardFuzz ? hardFuzzCurve('guard') : null;
      chain.shaper.curve = preset.hardFuzz ? hardFuzzCurve('drive') : saturationCurve();
      chain.shaper.oversample = preset.hardFuzz ? 'none' : '2x';
      chain.highpass.Q.value = preset.hardFuzz ? .707 : 1;
    }
    chain.hardLevel.gain.value = preset.hardFuzz ? 0.5780960474057181 : 1;
    const now = this.context.currentTime;
    const distortionMix = Math.min(1, preset.drive * 3.4);
    const apply = (parameter, value, seconds = 0.025) => {
      if (initial) parameter.value = value;
      else if (at > now) parameter.setTargetAtTime(value, at, seconds);
      else smooth(parameter, value, now, seconds);
    };
    apply(chain.drive.gain, (1 + preset.drive * 13) / (preset.hardFuzz ? 16 : 1));
    apply(chain.driveTrim.gain, 0.60 / Math.sqrt(1 + preset.drive * 3));
    apply(chain.linear.gain, 1 - distortionMix);
    apply(chain.saturated.gain, distortionMix);
    apply(chain.tone.frequency, preset.tone);
    apply(chain.toneWet.gain, preset.ladderEnabled ? 0 : 1, 0.012);
    apply(chain.ladderWet.gain, preset.ladderEnabled ? 1 : 0, 0.012);
    apply(chain.delayWet.gain, preset.delay);
    apply(chain.feedback.gain, preset.feedback);
    apply(chain.reverbWet.gain, preset.reverb);
    apply(chain.delay.delayTime, this._delaySeconds(preset), 0.06);
    for (const [processor, parameters] of [[chain.ladder, ladderParameters(preset)], [chain.pitch, pitchParameters(preset)], [chain.synth, synthParameters(preset, chain.order)]]) {
      if (!processor) continue;
      for (const [key, value] of Object.entries(parameters)) {
        const parameter = processor.parameters.get(key);
        // The ladder smooths its own controls at sample rate. Only its enable
        // follows the graph crossfade. Synth and pitch smooth enum changes.
        if ((processor === chain.ladder && key !== 'enabled') || ['wave', 'wave2', 'octave', 'octave2', 'semitones', 'trackingReference', 'trackingSemitones', 'correctionEnabled'].includes(key) || key.startsWith('correctionNote')) {
          if (initial) parameter.value = value;
          else { hold(parameter, at); parameter.setValueAtTime(value, at); }
        } else apply(parameter, value, key === 'enabled' ? 0.012 : 0.025);
      }
    }
    // Keep the sum of dry and returning wet signal within useful headroom.
    apply(chain.pathTrim.gain, 0.82 / (1 + preset.delay * 0.5 + preset.reverb * 0.3));
  }

  _applyBypass(bypass, at = this.context.currentTime) {
    const now = this.context.currentTime;
    const wet = this._wetGain.gain, dry = this._dryGain.gain;
    if (at > now) {
      wet.setValueAtTime(this.bypass ? 0 : 1, at);
      dry.setValueAtTime(this.bypass ? 1 : 0, at);
    } else {
      hold(wet, now); hold(dry, now);
    }
    // A short exact ramp avoids clicks and reaches zero, fully suppressing tails.
    wet.linearRampToValueAtTime(bypass ? 0 : 1, at + 0.012);
    dry.linearRampToValueAtTime(bypass ? 1 : 0, at + 0.012);
  }

  _delaySeconds(parameters) {
    return parameters.delaySync && this.bpm ? Math.max(0.04, Math.min(3, 60 / this.bpm * parameters.delayBeats)) : parameters.delayTime;
  }

  _refreshEffects() {
    if (!this.context) return;
    this._applyParameters(this._chainA, this.effects.a);
    this._applyParameters(this._chainB, this.effects.b);
  }

  setEffectParameters(side, patch) {
    if (side !== 'a' && side !== 'b') throw new Error('Choose tone A or B to edit its effects.');
    this.cancelQueued();
    this.effects = normalizeEffects({ ...this.effects, [side]: { ...this.effects[side], ...object(patch) } }, this.presetA, this.presetB);
    this.tone = null;
    if (this.context) this._applyParameters(side === 'a' ? this._chainA : this._chainB, this.effects[side]);
  }

  resetEffectParameters(side) {
    if (side !== 'a' && side !== 'b') throw new Error('Choose tone A or B to reset its effects.');
    this.setEffectParameters(side, effectDefaults(side === 'a' ? this.presetA : this.presetB));
  }

  setEffectOrder(value) {
    this.cancelQueued();
    const order = normalizeOrder(value);
    if (order.every((id, index) => id === this.order[index])) return;
    this.order = order;
    this.tone = null;
    if (this.context) this._prepareBankSwap(this._soundSnapshot(), this.context.currentTime);
  }

  _downbeatOffset() {
    const anchor = this.source.beatAnchor || { time: 0, beat: 0 };
    return this.bpm ? anchor.time - anchor.beat * 60 / this.bpm : 0;
  }

  _ensureBuffer() {
    if (!this._buffer && this.source.kind === 'demo') {
      this._buffer = this.context.createBuffer(2, this._demo.channels[0].length, this._demo.sampleRate);
      this._demo.channels.forEach((channel, index) => this._buffer.copyToChannel(channel, index));
    }
  }

  _invalidateSourceLoad() {
    ++this._loadGeneration;
    this._sourceAbort?.abort();
    this._sourceAbort = null;
    this._sourceLoad = null;
    this._loadingSource = false;
    this._sourceError = null;
  }

  useRecording(recording) {
    if (this._disposed) throw new Error('This audio session has closed. Reload the playground to start again.');
    if (!recording || typeof recording.url !== 'string' || !recording.url || typeof recording.title !== 'string') throw new Error('Choose a recording from the riff collection.');
    const base = new URL(import.meta.url);
    const url = new URL(recording.url, base);
    if (url.origin !== base.origin || url.protocol !== base.protocol || url.username || url.password) throw new Error('Riff recordings must come from this site.');
    const duration = Number(recording.duration);
    if (!Number.isFinite(duration) || duration <= 0 || duration > MAX_FILE_SECONDS) throw new Error('This recording needs a valid duration of up to two minutes.');
    const waveform = recording.waveform;
    if ((!Array.isArray(waveform) && !ArrayBuffer.isView(waveform)) || waveform.length !== 160 || !Array.from(waveform).every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0)) throw new Error('This recording needs its preview waveform.');
    const anchor = recording.beatAnchor || { time: 0, beat: 0 };
    if (typeof anchor !== 'object' || !Number.isFinite(anchor.time) || anchor.time < 0 || anchor.time >= duration || !Number.isFinite(anchor.beat) || anchor.beat < 0 || anchor.beat >= this.beatsPerBar) throw new Error('This recording needs a valid beat anchor within the clip and its 4/4 bar.');
    this.pause();
    this._invalidateSourceLoad();
    const bpm = typeof recording.bpm === 'number' && Number.isFinite(recording.bpm) && recording.bpm >= 40 && recording.bpm <= 240 ? recording.bpm : null;
    this.source = {
      id: String(recording.id || url.pathname), kind: 'recording', title: recording.title,
      artist: String(recording.artist || ''), url: recording.url,
      bpm, bars: Number.isInteger(recording.bars) && recording.bars > 0 ? recording.bars : null,
      beatAnchor: { time: anchor.time, beat: anchor.beat }, tempoApproximate: recording.tempoApproximate === true,
      duration, spotifyUrl: typeof recording.spotifyUrl === 'string' ? recording.spotifyUrl : null,
    };
    this.bpm = bpm;
    this._recordingUrl = url.href;
    this._buffer = this._recordingCache.get(url.href) || null;
    this._duration = this._buffer?.duration || duration;
    this._offset = 0;
    this._waveform = Float32Array.from(waveform);
    this._refreshEffects();
  }

  async _loadRecordingBuffer() {
    if (this.source.kind !== 'recording' || this._buffer) return true;
    if (this._sourceLoad) return this._sourceLoad;
    const generation = this._loadGeneration;
    const url = this._recordingUrl;
    const title = this.source.title;
    const context = this._ensureContext();
    const controller = new AbortController();
    this._sourceAbort = controller;
    this._loadingSource = true;
    this._sourceError = null;
    const current = () => !this._disposed && generation === this._loadGeneration && this.source.kind === 'recording' && this._recordingUrl === url;
    this._sourceLoad = (async () => {
      try {
        // Install the in-flight promise before even a synchronous fetch failure.
        await Promise.resolve();
        if (!current()) return false;
        const response = await fetch(url, { signal: controller.signal, credentials: 'same-origin', mode: 'same-origin' });
        if (!current()) return false;
        if (!response.ok) throw new Error(`The audio request returned ${response.status}.`);
        const announcedSize = Number(response.headers?.get('content-length'));
        if (Number.isFinite(announcedSize) && announcedSize > MAX_FILE_BYTES) throw new Error('The recording is larger than the 30 MB playback limit.');
        const bytes = await response.arrayBuffer();
        if (!current()) return false;
        if (!bytes.byteLength || bytes.byteLength > MAX_FILE_BYTES) throw new Error('The recording is empty or larger than the 30 MB playback limit.');
        const buffer = await context.decodeAudioData(bytes);
        if (!current()) return false;
        if (!buffer.duration || buffer.duration > MAX_FILE_SECONDS) throw new Error('The recording must be no longer than two minutes.');
        this._buffer = buffer;
        this._duration = buffer.duration;
        this.source = { ...this.source, duration: buffer.duration };
        this._recordingCache.set(url, buffer);
        if (this._recordingCache.size > 3) this._recordingCache.delete(this._recordingCache.keys().next().value);
        return true;
      } catch (error) {
        if (!current() || error.name === 'AbortError') return false;
        this._sourceError = `${title} could not load. Check your connection and tap Play to retry. ${error.message || ''}`;
        throw new Error(this._sourceError);
      } finally {
        if (current()) {
          this._loadingSource = false;
          this._sourceLoad = null;
          this._sourceAbort = null;
        }
      }
    })();
    return this._sourceLoad;
  }

  async play() {
    // The context and resume request happen before any await, preserving user activation.
    const context = this._ensureContext();
    const generation = ++this._playGeneration;
    const unlock = context.state !== 'running' ? context.resume() : Promise.resolve();
    await Promise.all([unlock, this._prepareDynamics(), this._loadRecordingBuffer()]);
    if (this._disposed || generation !== this._playGeneration) return false;
    if (this._dynamicsError) throw new Error(this._dynamicsError);
    if (context.state !== 'running') throw new Error('Audio is paused by your browser. Tap Play again to enable sound.');
    if (this.playing) return true;
    this._ensureBuffer();
    if (!this._buffer) throw new Error('Choose a playable audio file or return to the demo riff.');
    const now = context.currentTime;
    const source = context.createBufferSource();
    const gate = context.createGain();
    source.buffer = this._buffer;
    source.loop = true;
    source.loopStart = 0;
    source.loopEnd = this._buffer.duration;
    gate.gain.setValueAtTime(0, now);
    gate.gain.linearRampToValueAtTime(1, now + 0.018);
    source.connect(gate); gate.connect(this._input);
    source.onended = () => { source.disconnect(); gate.disconnect(); };
    this._offset %= this._buffer.duration;
    this._origin = now - this._offset;
    source.start(now, this._offset);
    this._node = { source, gate };
    this.playing = true;
    this._syncPitchMonitors();
    smooth(this._transport.gain, 1, now, 0.012);
    return true;
  }

  _position() {
    if (!this.playing || !this.context) return this._offset;
    return ((this.context.currentTime - this._origin) % this._duration + this._duration) % this._duration;
  }

  pause() {
    ++this._playGeneration;
    this.cancelQueued();
    if (!this.context) return;
    const now = this.context.currentTime;
    if (this.playing) this._offset = this._position();
    this.playing = false;
    this._syncPitchMonitors();
    if (this._node) {
      const { source, gate } = this._node;
      hold(gate.gain, now);
      gate.gain.linearRampToValueAtTime(0, now + 0.02);
      try { source.stop(now + 0.022); } catch { /* An already-ended source needs no further cleanup. */ }
      this._node = null;
    }
    smooth(this._transport.gain, 0, now, 0.008);
    this._level = 0;
  }

  async loadFile(file) {
    if (!file || typeof file.arrayBuffer !== 'function') throw new Error('Choose an audio file from your device.');
    if (file.size > MAX_FILE_BYTES) throw new Error('Choose an audio file smaller than 30 MB. A short dry guitar loop works best.');
    if (file.size === 0) throw new Error('That file is empty. Choose an audio recording.');
    this.pause();
    this._invalidateSourceLoad();
    const generation = this._loadGeneration;
    // Decoding may create a suspended context; importing never starts playback.
    const context = this._ensureContext();
    let buffer;
    try {
      buffer = await context.decodeAudioData(await file.arrayBuffer());
    } catch {
      if (generation !== this._loadGeneration || this._disposed) return false;
      throw new Error('This browser could not read that audio. Try a WAV, MP3, or M4A file.');
    }
    if (generation !== this._loadGeneration || this._disposed) return false;
    if (!buffer.duration || buffer.duration > MAX_FILE_SECONDS) throw new Error('Use a loop up to two minutes long. Trim the stem and try again.');
    this.pause();
    this._buffer = buffer;
    this._recordingUrl = null;
    this._duration = buffer.duration;
    this._offset = 0;
    this.bpm = null;
    this.source = { id: 'local-file', title: file.name || 'Your audio', artist: 'Local audio · stays on this device', kind: 'local', bpm: null, bars: null, beatAnchor: { time: 0, beat: 0 }, tempoApproximate: false, spotifyUrl: null };
    this._waveform = makeWaveform(Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, index) => buffer.getChannelData(index)));
    this._refreshEffects();
    return true;
  }

  useDemo() {
    this._invalidateSourceLoad();
    this.pause();
    this._recordingUrl = null;
    this.source = demoMetadata();
    this.bpm = DEMO_BPM;
    this._buffer = null;
    this._duration = this._demo.duration;
    this._offset = 0;
    this._waveform = makeWaveform(this._demo.channels);
    if (this.context) {
      this._ensureBuffer();
      this._refreshEffects();
    }
  }

  _settleQueue() {
    if (this._queued && this.context && this.context.currentTime >= this._queued.at) {
      this.morph = this._queued.morph;
      if (this._queued.kind === 'tone') {
        const tone = cloneTone(this._queued.tone);
        this.mode = tone.mode;
        this.presetA = tone.presetA;
        this.presetB = tone.presetB;
        this.bypass = false;
        this.dynamics = normalizeDynamics(tone.dynamics);
        this.effects = normalizeEffects(tone.effects, tone.presetA, tone.presetB);
        this.order = normalizeOrder(tone.order);
        this.tone = tone;
        this._bank = this._queuedBank;
        this._queuedBank = null;
        this._syncBankAliases();
      } else this.tone = null;
      this._queued = null;
    }
    this._cleanupBanks();
  }

  cancelQueued() {
    this._settleQueue();
    this.performLadder(null);
    if (!this._queued) return;
    const hadTone = this._queued.kind === 'tone';
    this._queued = null;
    if (this.context) {
      const now = this.context.currentTime;
      if (hadTone) {
        // The incoming graph has never been audible. Disconnect it and cancel
        // both bank ramps as well as the global bypass event on the audio clock.
        this._discardBank(this._queuedBank);
        this._queuedBank = null;
        this._restoreBankOutput(this._bank);
        this._applyBypass(this.bypass);
      }
      const [a, b] = mixGains(effectiveMorph(this));
      smooth(this._chainA.blend.gain, a, now, 0.012);
      smooth(this._chainB.blend.gain, b, now, 0.012);
    }
  }

  setQuantize(enabled) {
    this._settleQueue();
    this.quantize = enabled === true;
    if (this.quantize || !this._queued) return;
    // Turning bar sync off honors the user's pending selection now, rather than
    // dropping it or leaving scheduled automation that could fire afterward.
    const pending = this._queued;
    this.cancelQueued();
    if (pending.kind === 'tone') this.queueTone(pending.tone);
    else this.setMorph(pending.morph);
  }

  setMorph(value) {
    this.cancelQueued();
    this.morph = clamp(value);
    this.tone = null;
    if (this.context) {
      const now = this.context.currentTime;
      const [a, b] = mixGains(effectiveMorph(this));
      smooth(this._chainA.blend.gain, a, now, 0.018);
      smooth(this._chainB.blend.gain, b, now, 0.018);
    }
  }

  setMode(value) {
    this.cancelQueued();
    this.mode = normalizeMode(value);
    this.tone = null;
    if (this.context) {
      const [a, b] = mixGains(effectiveMorph(this));
      smooth(this._chainA.blend.gain, a, this.context.currentTime, 0.018);
      smooth(this._chainB.blend.gain, b, this.context.currentTime, 0.018);
    }
  }

  queueMorph(value) {
    const morph = clamp(value);
    this.cancelQueued();
    if (!this.quantize || !this.context || !this.playing || !this.bpm) {
      this.setMorph(morph);
      return null;
    }
    if (Math.abs(this.morph - morph) < 0.001) return null;
    const now = this.context.currentTime;
    const at = nextLoopBarTime(now, this._origin, this.bpm, this._duration, this.beatsPerBar, 0.065, this._downbeatOffset());
    if (at <= now) { this.setMorph(morph); return null; }
    const [a, b] = mixGains(effectiveMorph({ mode: this.mode, morph }));
    // These events run on the audio clock, even if rendering is delayed.
    this._chainA.blend.gain.setTargetAtTime(a, at, 0.012);
    this._chainB.blend.gain.setTargetAtTime(b, at, 0.012);
    this._queued = { kind: 'morph', morph, at };
    return { kind: 'morph', morph, at, countdown: at - now };
  }

  queueTone(value) {
    if (!value || !presetById(value.presetA) || !presetById(value.presetB)) throw new Error('Choose a tone with two valid effect presets.');
    if (value.slot != null && (!Number.isInteger(value.slot) || value.slot < 1 || value.slot > 5)) throw new Error('Choose gesture slot 1 through 5.');
    if (!Number.isFinite(value.morph)) throw new Error('This tone needs a valid A/B blend.');
    const tone = {
      id: String(value.id || `${value.presetA}-${value.presetB}`),
      name: String(value.name || 'Custom tone'),
      slot: value.slot ?? null,
      presetA: value.presetA, presetB: value.presetB, morph: clamp(value.morph), mode: normalizeMode(value.mode),
      dynamics: normalizeDynamics(value.dynamics),
      effects: normalizeEffects(value.effects, value.presetA, value.presetB),
      order: normalizeOrder(value.order),
    };
    this.cancelQueued();
    const applyImmediately = () => {
      if (this.context) this._prepareBankSwap(tone, this.context.currentTime);
      this.presetA = tone.presetA;
      this.presetB = tone.presetB;
      this.morph = tone.morph;
      this.mode = tone.mode;
      this.dynamics = normalizeDynamics(tone.dynamics);
      this.effects = normalizeEffects(tone.effects, tone.presetA, tone.presetB);
      this.order = normalizeOrder(tone.order);
      this.bypass = false;
      if (this.context) this._applyBypass(false);
      this.tone = cloneTone(tone);
      return null;
    };
    if (!this.quantize || !this.context || !this.playing || !this.bpm) return applyImmediately();
    const now = this.context.currentTime;
    const at = nextLoopBarTime(now, this._origin, this.bpm, this._duration, this.beatsPerBar, 0.065, this._downbeatOffset());
    if (at <= now) return applyImmediately();
    this._prepareBankSwap(tone, at, true);
    this._applyBypass(false, at);
    this._queued = { kind: 'tone', tone, morph: tone.morph, at };
    return { ...this._queued, tone: cloneTone(tone), countdown: at - now };
  }

  setPair(aId, bId) {
    if (!presetById(aId) || !presetById(bId)) throw new Error('Choose one of the available tone presets.');
    this.cancelQueued();
    this.effects = normalizeEffects({ a: aId === this.presetA ? this.effects.a : effectDefaults(aId), b: bId === this.presetB ? this.effects.b : effectDefaults(bId) }, aId, bId);
    this.presetA = aId;
    this.presetB = bId;
    this.tone = null;
    this._refreshEffects();
  }

  setBypass(value) {
    this.cancelQueued();
    this.bypass = Boolean(value);
    if (this.context) this._applyBypass(this.bypass);
    this._syncPitchMonitors();
  }

  setVolume(value) {
    this.volume = clamp(value);
    if (this.context) smooth(this._master.gain, this.volume, this.context.currentTime, 0.018);
  }

  setTempo(value) {
    const bpm = value === null || value === '' ? null : Number(value);
    if (bpm !== null && (!Number.isFinite(bpm) || bpm < 40 || bpm > 240)) throw new Error('Enter a tempo between 40 and 240 BPM.');
    this.cancelQueued();
    this.bpm = bpm;
    this.source = { ...this.source, bpm, tempoApproximate: false };
    if (this.context) {
      const now = this.context.currentTime;
      smooth(this._chainA.delay.delayTime, this._delaySeconds(this.effects.a), now, 0.06);
      smooth(this._chainB.delay.delayTime, this._delaySeconds(this.effects.b), now, 0.06);
    }
  }

  getState() {
    this._settleQueue();
    // Browsers can suspend audio on interruptions independently of UI state.
    const running = this.playing && this.context?.state === 'running';
    if (running && this._analyser) {
      this._analyser.getFloatTimeDomainData(this._meterData);
      let energy = 0;
      for (const value of this._meterData) energy += value * value;
      const rms = Math.sqrt(energy / this._meterData.length);
      this._level = Math.min(1, rms * 5.5) * 0.6 + this._level * 0.4;
    } else this._level *= 0.78;
    const currentTime = this._position();
    const anchor = this.source.beatAnchor || { time: 0, beat: 0 };
    const beatPosition = this.bpm ? (currentTime - anchor.time) * this.bpm / 60 + anchor.beat : 0;
    const wholeBeat = Math.floor(beatPosition + 1e-9);
    return {
      playing: Boolean(running), mode: this.mode, morph: this.morph, presetA: this.presetA, presetB: this.presetB,
      bypass: this.bypass, quantize: this.quantize, volume: this.volume, bpm: this.bpm, beatsPerBar: this.beatsPerBar,
      beat: this.bpm ? ((wholeBeat % this.beatsPerBar) + this.beatsPerBar) % this.beatsPerBar + 1 : 0,
      bar: this.bpm ? Math.floor((beatPosition + 1e-9) / this.beatsPerBar) + 1 : 0,
      beatPosition,
      progress: this._duration ? currentTime / this._duration : 0,
      duration: this._duration, currentTime, level: this._level,
      queued: this._queued ? { ...this._queued, ...(this._queued.tone ? { tone: cloneTone(this._queued.tone) } : {}), countdown: Math.max(0, this._queued.at - this.context.currentTime) } : null,
      tone: this.tone ? cloneTone(this.tone) : null,
      dynamics: normalizeDynamics(this.dynamics),
      effects: normalizeEffects(this.effects, this.presetA, this.presetB),
      order: normalizeOrder(this.order),
      dynamicsError: this._dynamicsError,
      compressionReduction: Math.min(this._chainA?.compressor.reduction || 0, this._chainB?.compressor.reduction || 0),
      loadingSource: this._loadingSource,
      sourceError: this._sourceError,
      source: { ...this.source, beatAnchor: { ...anchor } },
    };
  }

  getWaveform() { return this._waveform; }

  dispose() {
    if (this._disposed) return;
    this._invalidateSourceLoad();
    this.pause();
    this._disposed = true;
    for (const bank of this._banks) this._discardBank(bank);
    this._bank = null;
    this._queuedBank = null;
    for (const node of this._nodes) { try { node.disconnect(); } catch { /* Already disconnected. */ } }
    this._nodes = [];
    if (this.context && this.context.state !== 'closed') this.context.close().catch(() => {});
    this._buffer = null;
    this._recordingCache.clear();
  }
}
