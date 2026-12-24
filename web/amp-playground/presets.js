// The library owns sounds. The performance bank contains exactly five library IDs.
// Saved presets remain browser-local and never contain imported audio or camera data.
import { normalizeDynamics, DEFAULT_DYNAMICS } from './dynamics.js';
import { PRESETS, normalizeEffects, normalizeOrder, normalizeMode } from './effects.js';

const tone = (id, name, presetA, presetB, morph) => {
  const dynamics = normalizeDynamics(DEFAULT_DYNAMICS);
  if (presetA === 'hard-fuzz') { dynamics.compressor.ratio = 1; dynamics.compressor.makeup = 12; }
  Object.freeze(dynamics.compressor);
  Object.freeze(dynamics.gate);
  Object.freeze(dynamics);
  const effects = normalizeEffects(null, presetA, presetB);
  Object.freeze(effects.a.correctionNotes);
  Object.freeze(effects.b.correctionNotes);
  Object.freeze(effects.a);
  Object.freeze(effects.b);
  Object.freeze(effects);
  const order = Object.freeze(normalizeOrder());
  return Object.freeze({ id, name, presetA, presetB, morph, mode: ['hard-fuzz', 'ladder-drive'].includes(presetA) ? 'single' : 'blend', dynamics, effects, order, factory: true });
};
export const FACTORY_PRESETS = Object.freeze([
  tone('warm-room', 'Warm room', 'warm', 'clean', 0),
  tone('velvet-fuzz', 'Velvet fuzz', 'fuzz', 'warm', 0),
  tone('orbit', 'Orbit', 'space', 'clean', 0),
  tone('fuzz-in-space', 'Fuzz in space', 'fuzz', 'space', 0.6),
  tone('glass-house', 'Glass house', 'clean', 'space', 0.15),
  tone('warm-orbit', 'Warm orbit', 'warm', 'space', 0.5),
  tone('soft-focus', 'Soft focus', 'clean', 'warm', 0.35),
  tone('distant-sparks', 'Distant sparks', 'clean', 'space', 0.75),
  tone('octave-down', 'Octave down', 'octave-down', 'clean', 0),
  tone('pocket-lead', 'Pocket lead', 'synth-lead', 'clean', 0),
  tone('sub-circuit', 'Sub circuit', 'synth-bass', 'warm', 0),
  tone('soft-current', 'Soft current', 'synth-pad', 'clean', 0),
  tone('guitar-to-synth', 'Guitar to synth', 'clean', 'synth-lead', 0.55),
  tone('hard-fuzz', 'Hard Fuzz', 'hard-fuzz', 'warm', 0),
  tone('ladder-drive', 'Ladder Drive', 'ladder-drive', 'clean', 0),
]);
export const DEFAULT_SLOTS = Object.freeze(['warm-room', 'velvet-fuzz', 'orbit', 'fuzz-in-space', 'glass-house']);
const models = new Set(PRESETS.map(preset => preset.id));

export function validTone(value) {
  // Optional settings normalize at the persistence boundary so older saves stay
  // valid; malformed model selection or blend values still reject the entry.
  return value && typeof value === 'object' && !Array.isArray(value) && models.has(value.presetA) && models.has(value.presetB)
    && typeof value.morph === 'number' && Number.isFinite(value.morph) && value.morph >= 0 && value.morph <= 1;
}

export function sameTone(a, b) {
  if (!validTone(a) || !validTone(b) || normalizeMode(a.mode) !== normalizeMode(b.mode) || a.presetA !== b.presetA || a.presetB !== b.presetB || Math.abs(a.morph - b.morph) >= 0.005) return false;
  const left = normalizeDynamics(a.dynamics), right = normalizeDynamics(b.dynamics);
  // The tolerance absorbs floating-point serialization noise but is smaller
  // than a useful threshold, ratio, gain, or envelope-control adjustment.
  for (const section of ['compressor', 'gate']) {
    for (const key of Object.keys(DEFAULT_DYNAMICS[section])) {
      const x = left[section][key], y = right[section][key];
      if (typeof x === 'number' ? Math.abs(x - y) > 1e-6 : x !== y) return false;
    }
  }
  const leftEffects = normalizeEffects(a.effects, a.presetA, a.presetB);
  const rightEffects = normalizeEffects(b.effects, b.presetA, b.presetB);
  for (const side of ['a', 'b']) {
    for (const key of Object.keys(leftEffects[side])) {
      const x = leftEffects[side][key], y = rightEffects[side][key];
      if (Array.isArray(x)) {
        if (!Array.isArray(y) || x.length !== y.length || x.some((value, index) => value !== y[index])) return false;
      } else if (typeof x === 'number' ? Math.abs(x - y) > 1e-6 : x !== y) return false;
    }
  }
  const leftOrder = normalizeOrder(a.order), rightOrder = normalizeOrder(b.order);
  if (leftOrder.some((stage, index) => stage !== rightOrder[index])) return false;
  return true;
}

export function restoreLibrary(saved) {
  const presets = FACTORY_PRESETS.map(p => ({ ...p, dynamics: normalizeDynamics(p.dynamics), effects: normalizeEffects(p.effects, p.presetA, p.presetB), order: normalizeOrder(p.order) }));
  const ids = new Set(presets.map(p => p.id));
  for (const candidate of Array.isArray(saved?.custom) ? saved.custom : []) {
    if (!validTone(candidate) || typeof candidate.id !== 'string' || !/^user-[A-Za-z0-9-]{1,90}$/.test(candidate.id)
      || ids.has(candidate.id) || typeof candidate.name !== 'string' || !candidate.name.trim()) continue;
    presets.push({ id: candidate.id, mode: normalizeMode(candidate.mode), name: Array.from(candidate.name.trim()).slice(0, 40).join(''), presetA: candidate.presetA, presetB: candidate.presetB, morph: candidate.morph, dynamics: normalizeDynamics(candidate.dynamics), effects: normalizeEffects(candidate.effects, candidate.presetA, candidate.presetB), order: normalizeOrder(candidate.order), factory: false });
    ids.add(candidate.id);
  }
  const slots = DEFAULT_SLOTS.map((fallback, index) => ids.has(saved?.slots?.[index]) ? saved.slots[index] : fallback);
  const slotEdits = slots.map((id, index) => {
    const candidate = saved?.slotEdits?.[index];
    const assigned = presets.find(preset => preset.id === id);
    return candidate?.id === id && validTone(candidate) ? copySlotTone(candidate, assigned) : null;
  });
  return { presets, slots, slotEdits };
}

export function serializeLibrary(library) {
  // Use the same validation for writes and reads: persist complete sound state,
  // repair stale slots, and omit audio, camera data, and unknown properties.
  const candidates = Array.isArray(library?.presets) ? library.presets.filter(p => p && !p.factory) : [];
  const normalized = restoreLibrary({ custom: candidates, slots: library?.slots, slotEdits: library?.slotEdits });
  return {
    custom: normalized.presets.filter(p => !p.factory).map(({ id, name, presetA, presetB, morph, mode, dynamics, effects, order }) => ({ id, name, presetA, presetB, morph, mode, dynamics, effects, order })),
    slots: normalized.slots,
    ...(normalized.slotEdits.some(Boolean) ? { slotEdits: normalized.slotEdits } : {}),
  };
}

// A tab owns an independent edit snapshot, even when two tabs start from the
// same library sound. Library and factory presets never change through a knob.
function copySlotTone(tone, assigned) {
  return {
    id: assigned.id, name: assigned.name, factory: false,
    presetA: tone.presetA, presetB: tone.presetB, morph: tone.morph,
    mode: normalizeMode(tone.mode), dynamics: normalizeDynamics(tone.dynamics),
    effects: normalizeEffects(tone.effects, tone.presetA, tone.presetB), order: normalizeOrder(tone.order),
  };
}
export function getSlotTone(library, index) {
  if (!Number.isInteger(index) || index < 0 || index > 4) return null;
  const assigned = library.presets.find(preset => preset.id === library.slots[index]);
  if (!assigned) return null;
  const edited = library.slotEdits?.[index];
  return edited?.id === assigned.id && validTone(edited) ? edited : assigned;
}
export function updateSlotTone(library, index, tone) {
  const assigned = getSlotTone(library, index);
  if (!assigned || !validTone(tone)) throw new Error('Choose a preset tab before saving its sound.');
  const slotEdits = Array.from({ length: 5 }, (_, i) => library.slotEdits?.[i] || null);
  slotEdits[index] = copySlotTone(tone, assigned);
  return { ...library, slotEdits };
}
