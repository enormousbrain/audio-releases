// Complete, bounded sound settings shared by the editor, engine, and library.
// The models provide starting points; each A/B side keeps its own settings.
export const normalizeMode = value => value === 'single' ? 'single' : 'blend';
export const effectiveMorph = sound => normalizeMode(sound.mode) === 'single' ? 0 : sound.morph;
export const LADDER_DEFAULTS = Object.freeze({
  ladderEnabled: false, ladderResonance: 0.46, ladderSaturation: 0.24, ladderEnvelope: 0.5, ladderPoles: 4,
});
export const SYNTH_DEFAULTS = Object.freeze({
  synthEnabled: false,
  synthMix: 0.65,
  synthWave: 'saw',
  synthOctave: 0,
  synthWave2: 'sine',
  synthOctave2: 0,
  synthDetune: 0,
  synthOscMix: 0.35,
  synthCutoff: 2600,
  synthResonance: 0.8,
  synthAttack: 0.01,
  synthRelease: 0.16,
  synthGlide: 0.035,
});
export const SYNTH_WAVES = Object.freeze(['saw', 'pulse', 'triangle', 'sine']);
export const SYNTH_OCTAVES = Object.freeze([-1, 0, 1]);
export const PITCH_DEFAULTS = Object.freeze({ pitchEnabled: false, pitchSemitones: -12, pitchCents: 0, pitchMix: 1 });
export const CORRECTION_NOTES = Object.freeze(['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B']);
export const CORRECTION_DEFAULTS = Object.freeze({
  correctionEnabled: false,
  correctionAmount: 1,
  correctionSpeed: 0.05,
  correctionNotes: Object.freeze(Array(12).fill(true)),
});
export const PRESETS = Object.freeze([
  Object.freeze({ id: 'clean', name: 'Glass', description: 'Clear, bright, and close.', drive: 0, tone: 8800, delay: 0, feedback: 0, reverb: 0.06 }),
  Object.freeze({ id: 'warm', name: 'Warm room', description: 'Soft overdrive and a little room.', drive: 0.24, tone: 3900, delay: 0.08, feedback: 0.19, reverb: 0.15 }),
  Object.freeze({ id: 'fuzz', name: 'Velvet fuzz', description: 'Thick fuzz with a rounded edge.', drive: 0.86, tone: 2700, delay: 0.07, feedback: 0.16, reverb: 0.10 }),
  Object.freeze({ id: 'space', name: 'Orbit', description: 'Dotted-eighth echoes and a wide tail.', drive: 0.08, tone: 6700, delay: 0.39, feedback: 0.47, reverb: 0.40 }),
  Object.freeze({ id: 'octave-down', name: 'Octave down', description: 'Your guitar shifted down an octave, with its own character.', drive: 0.06, tone: 6400, delay: 0.05, feedback: 0.14, reverb: 0.08, pitchEnabled: true }),
  Object.freeze({ id: 'synth-lead', name: 'Pocket lead', description: 'A singing saw voice that follows single notes.', drive: 0.07, tone: 7200, delay: 0.18, feedback: 0.28, reverb: 0.13, synthEnabled: true, synthMix: 0.85, synthCutoff: 3200, synthResonance: 1.4, synthAttack: 0.008, synthRelease: 0.18, synthGlide: 0.025 }),
  Object.freeze({ id: 'synth-bass', name: 'Sub circuit', description: 'Triangle and sine, one octave below your guitar.', drive: 0.12, tone: 3100, delay: 0, feedback: 0, reverb: 0.04, synthEnabled: true, synthMix: 1, synthWave: 'triangle', synthOctave: -1, synthOctave2: -1, synthCutoff: 950, synthResonance: 1, synthAttack: 0.006, synthRelease: 0.14, synthGlide: 0.04 }),
  Object.freeze({ id: 'synth-pad', name: 'Soft current', description: 'Two gently detuned saws with a soft single-note swell.', drive: 0, tone: 6600, delay: 0.25, feedback: 0.36, reverb: 0.38, synthEnabled: true, synthMix: 0.8, synthWave: 'saw', synthWave2: 'saw', synthDetune: 7, synthOscMix: 0.5, synthCutoff: 2400, synthResonance: 0.7, synthAttack: 0.16, synthRelease: 0.55, synthGlide: 0.08 }),
  Object.freeze({ id: 'hard-fuzz', name: 'Hard Fuzz', description: 'Asymmetric hard clipping with a raw, ragged edge.', drive: 1, tone: 5000, delay: 0, feedback: 0, reverb: 0, hardFuzz: true }),
  Object.freeze({ id: 'ladder-drive', name: 'Ladder Drive', description: 'A resonant growl that opens as you dig in.',
    drive: 0.42, tone: 1150, delay: 0, feedback: 0, reverb: 0.06,
    ladderEnabled: true, ladderResonance: 0.58, ladderSaturation: 0.32, ladderEnvelope: 0.66 }),
]);

export const EFFECT_STAGES = Object.freeze([
  Object.freeze({ id: 'gate', label: 'Noise gate' }),
  Object.freeze({ id: 'compressor', label: 'Compressor' }),
  Object.freeze({ id: 'synth', label: 'Guitar synth' }),
  Object.freeze({ id: 'pitch', label: 'Pitch / tune' }),
  Object.freeze({ id: 'drive', label: 'Drive / fuzz' }),
  Object.freeze({ id: 'filter', label: 'Tone filter' }),
  Object.freeze({ id: 'delay', label: 'Delay' }),
  Object.freeze({ id: 'reverb', label: 'Reverb' }),
]);
export const DEFAULT_ORDER = Object.freeze(EFFECT_STAGES.map(stage => stage.id));
export const DELAY_BEATS = Object.freeze([0.25, 0.5, 0.75, 1, 1.5, 2]);

const models = new Map(PRESETS.map(preset => [preset.id, preset]));
const sevenStageOrder = DEFAULT_ORDER.filter(stage => stage !== 'pitch');
const sixStageOrder = DEFAULT_ORDER.filter(stage => !['pitch', 'synth'].includes(stage));
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const number = (value, fallback, min, max) => typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;

export function effectDefaults(presetId = 'warm') {
  const preset = models.get(presetId) || models.get('warm');
  return {
    hardFuzz: preset.hardFuzz === true,
    drive: preset.drive,
    tone: preset.tone,
    delay: preset.delay,
    feedback: preset.feedback,
    reverb: preset.reverb,
    delayTime: 0.31,
    delaySync: true,
    delayBeats: 0.75,
    ...Object.fromEntries(Object.entries(LADDER_DEFAULTS).map(([key, value]) => [key, preset[key] ?? value])),
    ...Object.fromEntries(Object.entries(SYNTH_DEFAULTS).map(([key, value]) => [key, preset[key] ?? value])),
    ...Object.fromEntries(Object.entries(PITCH_DEFAULTS).map(([key, value]) => [key, preset[key] ?? value])),
    ...CORRECTION_DEFAULTS,
    correctionNotes: [...CORRECTION_DEFAULTS.correctionNotes],
  };
}

function normalizeSide(value, presetId) {
  const source = object(value), defaults = effectDefaults(presetId);
  return {
    hardFuzz: typeof source.hardFuzz === 'boolean' ? source.hardFuzz : defaults.hardFuzz,
    drive: number(source.drive, defaults.drive, 0, 1),
    tone: number(source.tone, defaults.tone, 200, 12000),
    ladderEnabled: typeof source.ladderEnabled === 'boolean' ? source.ladderEnabled : defaults.ladderEnabled,
    ladderResonance: number(source.ladderResonance, defaults.ladderResonance, 0, 1),
    ladderSaturation: number(source.ladderSaturation, defaults.ladderSaturation, 0, 1),
    ladderEnvelope: number(source.ladderEnvelope, defaults.ladderEnvelope, 0, 1),
    ladderPoles: [2, 4].includes(source.ladderPoles) ? source.ladderPoles : defaults.ladderPoles,
    delay: number(source.delay, defaults.delay, 0, 0.8),
    feedback: number(source.feedback, defaults.feedback, 0, 0.8),
    reverb: number(source.reverb, defaults.reverb, 0, 0.8),
    delayTime: number(source.delayTime, defaults.delayTime, 0.04, 1.5),
    delaySync: typeof source.delaySync === 'boolean' ? source.delaySync : defaults.delaySync,
    delayBeats: DELAY_BEATS.includes(source.delayBeats) ? source.delayBeats : defaults.delayBeats,
    synthEnabled: typeof source.synthEnabled === 'boolean' ? source.synthEnabled : defaults.synthEnabled,
    synthMix: number(source.synthMix, defaults.synthMix, 0, 1),
    synthWave: SYNTH_WAVES.includes(source.synthWave) ? source.synthWave : defaults.synthWave,
    synthOctave: SYNTH_OCTAVES.includes(source.synthOctave) ? source.synthOctave : defaults.synthOctave,
    synthWave2: SYNTH_WAVES.includes(source.synthWave2) ? source.synthWave2 : defaults.synthWave2,
    synthOctave2: SYNTH_OCTAVES.includes(source.synthOctave2) ? source.synthOctave2 : defaults.synthOctave2,
    synthDetune: number(source.synthDetune, defaults.synthDetune, -25, 25),
    synthOscMix: number(source.synthOscMix, defaults.synthOscMix, 0, 1),
    synthCutoff: number(source.synthCutoff, defaults.synthCutoff, 120, 8000),
    synthResonance: number(source.synthResonance, defaults.synthResonance, 0.5, 6),
    synthAttack: number(source.synthAttack, defaults.synthAttack, 0.002, 0.4),
    synthRelease: number(source.synthRelease, defaults.synthRelease, 0.02, 1.2),
    synthGlide: number(source.synthGlide, defaults.synthGlide, 0, 0.2),
    pitchEnabled: typeof source.pitchEnabled === 'boolean' ? source.pitchEnabled : defaults.pitchEnabled,
    pitchSemitones: Math.round(number(source.pitchSemitones, defaults.pitchSemitones, -24, 12)),
    pitchCents: number(source.pitchCents, defaults.pitchCents, -100, 100),
    pitchMix: number(source.pitchMix, defaults.pitchMix, 0, 1),
    correctionEnabled: typeof source.correctionEnabled === 'boolean' ? source.correctionEnabled : defaults.correctionEnabled,
    correctionAmount: number(source.correctionAmount, defaults.correctionAmount, 0, 1),
    correctionSpeed: number(source.correctionSpeed, defaults.correctionSpeed, 0.005, 0.3),
    correctionNotes: Array.isArray(source.correctionNotes) && source.correctionNotes.length === 12
      && [...source.correctionNotes].every(note => typeof note === 'boolean')
      ? [...source.correctionNotes] : [...defaults.correctionNotes],
  };
}

// Older saved tones inherit the defaults of their selected models, not a new
// generic sound. Unknown fields never enter the engine or persisted snapshot.
export function normalizeEffects(value, presetA = 'warm', presetB = 'space') {
  const source = object(value);
  return { a: normalizeSide(source.a, presetA), b: normalizeSide(source.b, presetB) };
}

// A permutation describes one serial path. Never accept arbitrary graph edges,
// repeated stages, or partial chains from imported/obsolete browser settings.
export function normalizeOrder(value) {
  const complete = stages => Array.isArray(value) && value.length === stages.length
    && new Set(value).size === stages.length && stages.every(stage => value.includes(stage));
  if (complete(DEFAULT_ORDER)) return [...value];
  // Preserve every existing relative position when upgrading saved sounds.
  // Disabled pitch/synth stages are transparent, including a post-FX gate.
  if (complete(sevenStageOrder)) {
    const migrated = [...value];
    migrated.splice(migrated.indexOf('synth') + 1, 0, 'pitch');
    return migrated;
  }
  if (complete(sixStageOrder)) {
    const migrated = [...value];
    migrated.splice(migrated.indexOf('drive'), 0, 'synth', 'pitch');
    return migrated;
  }
  return [...DEFAULT_ORDER];
}
