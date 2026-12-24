// Versioned local interchange with the native Amp Playground plug-ins.
// Real parameter units; output level, Clean, recordings and camera stay local.
import { normalizeEffects, normalizeOrder, DEFAULT_ORDER, DELAY_BEATS, SYNTH_WAVES, LADDER_DEFAULTS } from './effects.js';
import { normalizeDynamics } from './dynamics.js';
import { normalizeMode } from './effects.js';
import { getSlotTone } from './presets.js';

export const PRESET_FILE_FORMAT = 'amp-playground';
export const PRESET_FILE_VERSION = 5;
export const MAX_PRESET_FILE_BYTES = 128 * 1024;
export const MAX_PRESET_FILE_DEPTH = 16;
export const PRESET_FILE_EXTENSIONS = Object.freeze({ preset: '.amp-preset.json', bank: '.amp-bank.json' });
const origins = new Set(['browser', 'native-live', 'native-studio']);
const sideFields = [
  ['drive', 'drive', 0, 1],
  ['tone.cutoff', 'tone', 200, 12000],
  ['delay.mix', 'delay', 0, 0.8],
  ['delay.feedback', 'feedback', 0, 0.8],
  ['delay.time', 'delayTime', 0.04, 1.5],
  ['delay.sync', 'delaySync', 0, 1, 'boolean'],
  ['delay.division', 'delayBeats', 0, 5, 'division'],
  ['reverb.mix', 'reverb', 0, 0.8],
  ['pitch.enabled', 'pitchEnabled', 0, 1, 'boolean'],
  ['pitch.semitones', 'pitchSemitones', -24, 12, 'integer'],
  ['pitch.cents', 'pitchCents', -100, 100],
  ['pitch.mix', 'pitchMix', 0, 1],
  ['synth.enabled', 'synthEnabled', 0, 1, 'boolean'],
  ['synth.mix', 'synthMix', 0, 1],
  ['synth.wave', 'synthWave', 0, 3, 'wave'],
  ['synth.octave', 'synthOctave', -1, 1, 'integer'],
  ['synth.wave2', 'synthWave2', 0, 3, 'wave'],
  ['synth.octave2', 'synthOctave2', -1, 1, 'integer'],
  ['synth.detune', 'synthDetune', -25, 25],
  ['synth.oscMix', 'synthOscMix', 0, 1],
  ['synth.cutoff', 'synthCutoff', 120, 8000],
  ['synth.resonance', 'synthResonance', 0.5, 6],
  ['synth.attack', 'synthAttack', 0.002, 0.4],
  ['synth.release', 'synthRelease', 0.02, 1.2],
  ['synth.glide', 'synthGlide', 0, 0.2],
];
const correctionFields = [
  ['correction.enabled', 'correctionEnabled', 0, 1, 'boolean', 0],
  ['correction.amount', 'correctionAmount', 0, 1, 'continuous', 1],
  ['correction.speed', 'correctionSpeed', 0.005, 0.3, 'continuous', 0.05],
];
const ladderFields = [
  ['ladder.enabled', 'ladderEnabled', 'boolean'],
  ['ladder.resonance', 'ladderResonance', 'continuous'],
  ['ladder.saturation', 'ladderSaturation', 'continuous'],
  ['ladder.envelope', 'ladderEnvelope', 'continuous'],
  ['ladder.poles', 'ladderPoles', 'choice'],
];
const ladderValue = (effect, field) => field === 'ladderPoles' ? Number(effect[field] === 4) : Number(effect[field]);
const correctionNotes = ['c', 'cs', 'd', 'ds', 'e', 'f', 'fs', 'g', 'gs', 'a', 'as', 'b'];
const preCorrectionParameterCount = 63;
const dynamicsFields = [
  ['gate.enabled', 0, 1, 'boolean'],
  ['gate.threshold', -90, -15],
  ['gate.attack', 0.001, 0.05],
  ['gate.hold', 0, 0.5],
  ['gate.release', 0.02, 1],
  ['compressor.enabled', 0, 1, 'boolean'],
  ['compressor.threshold', -60, 0],
  ['compressor.ratio', 1, 20],
  ['compressor.attack', 0.001, 0.1],
  ['compressor.release', 0.03, 1],
  ['compressor.makeup', -12, 18],
];
export const PORTABLE_PARAMETER_SPECS = Object.freeze([
  Object.freeze({ id: 'morph', min: 0, max: 1, kind: 'continuous' }),
  ...['a', 'b'].flatMap(side => sideFields.map(([suffix, , min, max, kind = 'continuous']) => Object.freeze({ id: side + '.' + suffix, min, max, kind }))),
  ...dynamicsFields.map(([id, min, max, kind = 'continuous']) => Object.freeze({ id, min, max, kind })),
  Object.freeze({ id: 'tone.mode', min: 0, max: 1, kind: 'choice' }),
  ...['a', 'b'].flatMap(side => [
    ...correctionFields.map(([suffix, , min, max, kind]) => Object.freeze({ id: side + '.' + suffix, min, max, kind })),
    ...correctionNotes.map(note => Object.freeze({ id: side + '.correction.note.' + note, min: 0, max: 1, kind: 'boolean' })),
  ]),
  ...['a', 'b'].map(side => Object.freeze({ id: side + '.hardfuzz.enabled', min: 0, max: 1, kind: 'boolean' })),
  ...['a', 'b'].flatMap(side => ladderFields.map(([suffix, , kind]) => Object.freeze({ id: side + '.' + suffix, min: 0, max: 1, kind }))),
]);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = message => { throw new Error(message); };

function exactKeys(value, expected, label) {
  if (!object(value) || Object.keys(value).length !== expected.length || expected.some(key => !Object.hasOwn(value, key))) {
    fail(label + ' has missing or unsupported fields.');
  }
}
export function presetFileName(value) {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f-\u009f\uD800-\uDFFF]/u.test(value)) fail('Names must be plain text without control characters or invalid Unicode.');
  const name = value.trim();
  if (Array.from(name).length < 1 || Array.from(name).length > 40) fail('Give each sound and bank a name of 1–40 characters.');
  return name;
}
function validateTone(tone, version = PRESET_FILE_VERSION) {
  exactKeys(tone, ['name', 'parameters', 'order'], 'A sound');
  const name = presetFileName(tone.name);
  const specs = version < 3
    ? PORTABLE_PARAMETER_SPECS.slice(0, preCorrectionParameterCount - (version === 1 ? 1 : 0))
    : version === 3 ? PORTABLE_PARAMETER_SPECS.slice(0, 93)
    : version === 4 ? PORTABLE_PARAMETER_SPECS.slice(0, 95) : PORTABLE_PARAMETER_SPECS;
  exactKeys(tone.parameters, specs.map(spec => spec.id), 'The sound settings');
  const parameters = {};
  for (const { id, min, max, kind } of specs) {
    const value = tone.parameters[id];
    if (typeof value !== 'number' || !Number.isFinite(value)) fail('The setting "' + id + '" needs a finite number.');
    if (kind !== 'continuous' && !Number.isInteger(value)) fail('The setting "' + id + '" needs a whole-number choice.');
    const epsilon = Math.max(1e-7, (max - min) * 1e-7);
    if (value < min - epsilon || value > max + epsilon) fail('The setting "' + id + '" is outside the supported range.');
    parameters[id] = Math.max(min, Math.min(max, value));
  }
  if (version < 5) for (const side of ['a', 'b']) {
    for (const [suffix, field] of ladderFields) parameters[side + '.' + suffix] = ladderValue(LADDER_DEFAULTS, field);
  }
  if (version < 4) for (const side of ['a', 'b']) parameters[side + '.hardfuzz.enabled'] = 0;
  if (version === 1) parameters['tone.mode'] = 1;
  if (version < 3) for (const side of ['a', 'b']) {
    for (const [suffix, , , , , defaultValue] of correctionFields) parameters[side + '.' + suffix] = defaultValue;
    for (const note of correctionNotes) parameters[side + '.correction.note.' + note] = 1;
  }
  if (!Array.isArray(tone.order) || tone.order.length !== DEFAULT_ORDER.length || new Set(tone.order).size !== DEFAULT_ORDER.length || !DEFAULT_ORDER.every(stage => tone.order.includes(stage))) {
    fail('The effect order must contain each of the eight stages exactly once.');
  }
  return { name, parameters, order: [...tone.order] };
}
export function validatePresetDocument(value) {
  exactKeys(value, ['format', 'version', 'kind', 'name', 'origin', 'tones'], 'The preset file');
  if (value.format !== PRESET_FILE_FORMAT) fail('Choose an Amp Playground preset or bank file.');
  if (![1, 2, 3, 4, PRESET_FILE_VERSION].includes(value.version)) fail('This preset-file version is not supported. Update Amp Playground before importing it.');
  if (value.kind !== 'preset' && value.kind !== 'bank') fail('Choose a sound preset or a five-slot bank.');
  if (!origins.has(value.origin)) fail('This file has an unsupported source engine.');
  if (!Array.isArray(value.tones) || value.tones.length !== (value.kind === 'preset' ? 1 : 5)) fail(value.kind === 'preset' ? 'A preset must contain one complete sound.' : 'A bank must contain exactly five complete sounds.');
  return { format: PRESET_FILE_FORMAT, version: PRESET_FILE_VERSION, kind: value.kind, name: presetFileName(value.name), origin: value.origin, tones: value.tones.map(tone => validateTone(tone, value.version)) };
}

// Reject ambiguous JSON before schema validation. A decoded NUL is never valid
// in this format and can terminate strings prematurely in native readers.
function readJSON(text) {
  let position = 0;
  const whitespace = () => { while (/^[\x20\x09\x0a\x0d]$/.test(text[position] || '')) position++; };
  function string() {
    const start = position++;
    while (position < text.length) {
      const char = text[position++];
      if (char === '\\') { position++; continue; }
      if (char === '"') {
        let result;
        try { result = JSON.parse(text.slice(start, position)); } catch { fail('This file contains invalid JSON text.'); }
        if (/[\u0000\uD800-\uDFFF]/u.test(result)) fail('This file contains invalid Unicode or a NUL character.');
        return result;
      }
    }
    fail('This file contains an unfinished JSON string.');
  }
  function value(depth) {
    whitespace();
    const char = text[position];
    if ((char === '{' || char === '[') && depth >= MAX_PRESET_FILE_DEPTH) fail('This file is nested too deeply.');
    if (char === '"') return string();
    if (char === '{') {
      position++; whitespace();
      const result = Object.create(null), keys = new Set();
      if (text[position] === '}') { position++; return result; }
      while (position < text.length) {
        if (text[position] !== '"') fail('This file contains invalid JSON fields.');
        const key = string();
        if (keys.has(key)) fail('This file repeats a JSON field. Export a fresh copy.');
        keys.add(key); whitespace();
        if (text[position++] !== ':') fail('This file contains invalid JSON fields.');
        result[key] = value(depth + 1); whitespace();
        const next = text[position++];
        if (next === '}') return result;
        if (next !== ',') fail('This file contains invalid JSON fields.');
        whitespace();
      }
    } else if (char === '[') {
      position++; whitespace();
      const result = [];
      if (text[position] === ']') { position++; return result; }
      while (position < text.length) {
        result.push(value(depth + 1)); whitespace();
        const next = text[position++];
        if (next === ']') return result;
        if (next !== ',') fail('This file contains an invalid JSON list.');
        whitespace();
      }
    } else {
      const token = text.slice(position).match(/^(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)/)?.[0];
      if (token) {
        // JUCE accumulates the integer portion before switching to a double.
        // Keep its intermediate int64 safe, including exponent-form numbers.
        const integer = token.match(/^-?([0-9]+)/)?.[1];
        if (integer && integer.length > 18) fail('A JSON number has too many integer digits.');
        const exponent = token.match(/[eE][+-]?([0-9]+)$/)?.[1];
        if (exponent && exponent.length > 3) fail('A JSON number has too many exponent digits.');
        position += token.length; return JSON.parse(token);
      }
    }
    fail('This file is not complete JSON.');
  }
  const result = value(0); whitespace();
  if (position !== text.length) fail('This file has extra data after the JSON document.');
  return result;
}
export function parsePresetFile(text) {
  if (typeof text !== 'string' || new TextEncoder().encode(text).length > MAX_PRESET_FILE_BYTES) fail('Choose a preset or bank file smaller than 128 KiB.');
  return validatePresetDocument(readJSON(text));
}
export function writePresetFile(document) {
  const text = JSON.stringify(validatePresetDocument(document), null, 2) + '\n';
  if (new TextEncoder().encode(text).length > MAX_PRESET_FILE_BYTES) fail('This preset file exceeds 128 KiB.');
  return text;
}
export function browserToneToPortable(tone, name = tone?.name || 'Untitled tone') {
  if (!object(tone) || typeof tone.morph !== 'number') fail('Choose a complete sound to export.');
  const effects = normalizeEffects(tone.effects, tone.presetA, tone.presetB), dynamics = normalizeDynamics(tone.dynamics);
  const parameters = { morph: tone.morph };
  for (const side of ['a', 'b']) {
    for (const [suffix, field] of ladderFields) parameters[side + '.' + suffix] = ladderValue(effects[side], field);
    parameters[side + '.hardfuzz.enabled'] = Number(effects[side].hardFuzz);
    for (const [suffix, field, , , kind] of sideFields) {
      const value = effects[side][field];
      parameters[side + '.' + suffix] = kind === 'boolean' ? Number(value) : kind === 'wave' ? SYNTH_WAVES.indexOf(value) : kind === 'division' ? DELAY_BEATS.indexOf(value) : value;
    }
    for (const [suffix, field, , , kind] of correctionFields) {
      const value = effects[side][field];
      parameters[side + '.' + suffix] = kind === 'boolean' ? Number(value) : value;
    }
    correctionNotes.forEach((note, pitchClass) => {
      parameters[side + '.correction.note.' + note] = Number(effects[side].correctionNotes[pitchClass]);
    });
  }
  for (const [id, , , kind] of dynamicsFields) {
    const [section, field] = id.split('.');
    parameters[id] = kind === 'boolean' ? Number(dynamics[section][field]) : dynamics[section][field];
  }
  parameters['tone.mode'] = normalizeMode(tone.mode) === 'single' ? 0 : 1;
  return validateTone({ name, parameters, order: normalizeOrder(tone.order) });
}
export function portableToneToBrowser(value, id = 'user-imported') {
  const tone = validateTone(value), effects = { a: {}, b: {} }, dynamics = { gate: {}, compressor: {} };
  for (const side of ['a', 'b']) {
    for (const [suffix, field, kind] of ladderFields) {
      const value = tone.parameters[side + '.' + suffix];
      effects[side][field] = kind === 'boolean' ? value === 1 : kind === 'choice' ? (value ? 4 : 2) : value;
    }
    effects[side].hardFuzz = tone.parameters[side + '.hardfuzz.enabled'] === 1;
    for (const [suffix, field, , , kind] of sideFields) {
      const value = tone.parameters[side + '.' + suffix];
      effects[side][field] = kind === 'boolean' ? value === 1 : kind === 'wave' ? SYNTH_WAVES[value] : kind === 'division' ? DELAY_BEATS[value] : value;
    }
    for (const [suffix, field, , , kind] of correctionFields) {
      const value = tone.parameters[side + '.' + suffix];
      effects[side][field] = kind === 'boolean' ? value === 1 : value;
    }
    effects[side].correctionNotes = correctionNotes.map(note => tone.parameters[side + '.correction.note.' + note] === 1);
  }
  for (const [key, , , kind] of dynamicsFields) {
    const [section, field] = key.split('.'), value = tone.parameters[key];
    dynamics[section][field] = kind === 'boolean' ? value === 1 : value;
  }
  return { id, name: tone.name, presetA: 'warm', presetB: 'space', morph: tone.parameters.morph, mode: tone.parameters['tone.mode'] === 0 ? 'single' : 'blend', dynamics, effects, order: [...tone.order], factory: false };
}
export function createPresetDocument(tone, name = tone?.name || 'Untitled tone') {
  return validatePresetDocument({ format: PRESET_FILE_FORMAT, version: PRESET_FILE_VERSION, kind: 'preset', name, origin: 'browser', tones: [browserToneToPortable(tone, name)] });
}
export function createBankDocument(library, name = 'My performance bank') {
  if (!Array.isArray(library?.slots) || library.slots.length !== 5 || !Array.isArray(library?.presets)) fail('Assign a sound to each of the five slots before exporting.');
  const tones = library.slots.map((id, index) => {
    const tone = getSlotTone(library, index);
    if (!tone) fail('One of the five slots is missing its sound. Assign it before exporting.');
    return browserToneToPortable(tone);
  });
  return validatePresetDocument({ format: PRESET_FILE_FORMAT, version: PRESET_FILE_VERSION, kind: 'bank', name, origin: 'browser', tones });
}
export function importPresetDocument(library, value, makeId = () => 'user-' + (globalThis.crypto?.randomUUID?.() || Date.now() + '-' + Math.random().toString(36).slice(2))) {
  const document = validatePresetDocument(value);
  const ids = new Set(library.presets.map(tone => tone.id));
  const imported = document.tones.map(tone => {
    let id;
    for (let attempt = 0; attempt < 10; attempt++) {
      const candidate = makeId();
      if (typeof candidate === 'string' && /^user-[A-Za-z0-9-]{1,90}$/.test(candidate) && !ids.has(candidate)) { id = candidate; break; }
    }
    if (!id) fail('Could not create a unique saved-sound ID. Try importing again.');
    ids.add(id);
    return portableToneToBrowser(tone, id);
  });
  return {
    library: { presets: [...library.presets, ...imported], slots: document.kind === 'bank' ? imported.map(tone => tone.id) : [...library.slots], slotEdits: document.kind === 'bank' ? Array(5).fill(null) : [...(library.slotEdits || Array(5).fill(null))] },
    imported,
  };
}
export function presetDownloadName(document) {
  const name = presetFileName(document.name).replace(/[<>:"/\\|?*]/g, '-').replace(/^\.+|\.+$/g, '').trim() || 'Amp Playground';
  return name + PRESET_FILE_EXTENSIONS[document.kind];
}
export function presetOriginLabel(origin) {
  return ({ browser: 'Amp Playground browser', 'native-live': 'Amp Playground Live', 'native-studio': 'Amp Playground Studio' })[origin] || 'Amp Playground';
}
