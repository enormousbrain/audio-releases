export const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const SCALES = ['Chromatic', 'Major', 'Minor', 'Major pentatonic', 'Minor pentatonic', 'Custom'];
export const CHARACTERS = ['Soft', 'Reed', 'Glass', 'Deep'];
export const ANCHOR_MODES = ['Follow pitch', 'Anchor early note', 'Anchor + allow runs'];
export const MAX_SECONDS = 180;
export const MAX_BYTES = 64 * 1024 * 1024;
export const DEFAULTS = Object.freeze({ tune: true, amount: 16.25, retune: 90, mix: 0, character: 0, vocoder: false, consonants: 70,
  brightness: 45, octave: 0, hold: 80, release: 160, output: 0, root: 0, scale: 0, notes: 4095, anchor: 0, anchorWindow: 100, glide: 0 });
export const PRESETS = [
  { name: 'Soft focus', description: 'Gentle correction. Your voice stays in front.', tone: [true, 16.25, 90, 0, 0, 45, 0, 80, 160] },
  { name: 'Hard line', description: 'Hard note lock for deliberate, stepped tuning.', tone: [true, 100, 5, 0, 1, 65, 0, 80, 160] },
  { name: 'Velvet circuit', description: 'A soft synth tucked under your tuned voice.', tone: [true, 50, 65, 28, 0, 35, 0, 120, 240] },
  { name: 'Neon lead', description: 'Hard tuning and a sustained, voice-driven synth.', tone: [true, 100, 5, 72, 1, 75, 0, 100, 180] },
  { name: 'Low orbit', description: 'A rounded synth one octave below your voice.', tone: [true, 65, 40, 48, 3, 38, -1, 180, 320] },
];
const keys = ['tune', 'amount', 'retune', 'mix', 'character', 'brightness', 'octave', 'hold', 'release'];
const ranges = { consonants: [0,100], amount: [0, 100], retune: [5, 300], mix: [0, 100], character: [0, 3], brightness: [0, 100],
  octave: [-1, 1], hold: [0, 1000], release: [20, 1200], output: [-24, 6], root: [0, 11], scale: [0, 5], notes: [0, 4095], anchor: [0, 2], anchorWindow: [40, 300], glide: [0, 500] };
export function normalizeSettings(source = {}) {
  const s = { ...DEFAULTS };
  if (!source || typeof source !== 'object') return s;
  s.tune = source.tune === undefined ? DEFAULTS.tune : source.tune === true;
  s.vocoder = source.vocoder === true;
  for (const [key, [low, high]] of Object.entries(ranges)) {
    if (typeof source[key] !== 'number' || !Number.isFinite(source[key])) continue;
    s[key] = Math.max(low, Math.min(high, source[key]));
    if (['character', 'octave', 'root', 'scale', 'notes', 'anchor'].includes(key)) s[key] = Math.round(s[key]);
  }
  return s;
}
export function applyPreset(settings, index) {
  const next = normalizeSettings(settings), preset = PRESETS[index];
  if (preset) keys.forEach((key, i) => { next[key] = preset.tone[i]; });
  if (preset) next.vocoder = false;
  return next;
}
export function migrateLegacySettings(source) {
  if (!source || typeof source !== 'object') return normalizeSettings();
  const previousAmount = typeof source.amount === 'number' && Number.isFinite(source.amount) ? Math.max(0, Math.min(100, source.amount)) : 65;
  return normalizeSettings({ ...source, amount: previousAmount / 4, hold: 0, release: 45 });
}
export function tuningResponse(settings) {
  const s = normalizeSettings(settings), hardness = Math.max(0, (s.amount - 25) / 75);
  return { depth: Math.min(1, s.amount / 25), hardness,
    speed: s.retune / 1000 * (1 - hardness) ** 2 + .0005 * hardness };
}
export function matchingPreset(settings) {
  if (settings.vocoder) return -1;
  return PRESETS.findIndex(preset => keys.every((key, i) => settings[key] === preset.tone[i]));
}
export function noteMask(settings) {
  const s = normalizeSettings(settings);
  if (s.scale === 0) return 4095;
  if (s.scale === 5) return s.notes;
  const mask = [4095, 0xAB5, 0x5AD, 0x295, 0x4A9][s.scale];
  return ((mask << s.root) | (mask >> (12 - s.root))) & 4095;
}
export function toggleNote(settings, note) {
  const s = normalizeSettings(settings);
  if (Number.isInteger(note) && note >= 0 && note < 12) { s.notes = noteMask(s) ^ (1 << note); s.scale = 5; }
  return s;
}
export function dspSettings(settings) {
  const s = normalizeSettings(settings), mask = noteMask(s), response = tuningResponse(s);
  const pitch = { enabled: 0, semitones: 0, cents: 0, mix: 1,
    correctionEnabled: Number(s.tune), correctionAmount: response.depth, correctionSpeed: s.retune / 1000,
    correctionHardness: response.hardness,
    correctionAnchor: s.anchor, correctionAnchorWindow: s.anchorWindow / 1000,
    ...Object.fromEntries(NOTES.map((_, n) => [`correctionNote${n}`, Number(Boolean(mask & (1 << n)))])) };
  const synth = { enabled: 1, mix: 1, wave: [2, 0, 3, 3][s.character], wave2: [3, 1, 2, 2][s.character],
    octave: s.octave, octave2: s.octave, detune: [4, 6, 9, 0][s.character], oscMix: [.35, .3, .25, .2][s.character],
    cutoff: 300 * (8000 / 300) ** (s.brightness / 100), resonance: .7, attack: .008, hold: s.hold / 1000, release: s.release / 1000, glide: .005,
    trackingReference: 1, trackingSemitones: 0 };
  return { pitch, synth: Object.fromEntries(Object.entries(synth).map(([key, value]) => [key, Float32Array.of(value)])),
    blend: s.mix / 100, gain: 10 ** (s.output / 20) };
}
export function noteName(midi) { return `${NOTES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`; }
