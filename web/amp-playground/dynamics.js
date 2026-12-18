export const DEFAULT_DYNAMICS = Object.freeze({
  compressor: Object.freeze({ enabled: true, threshold: -24, ratio: 3, attack: 0.01, release: 0.15, makeup: 0 }),
  gate: Object.freeze({ enabled: true, threshold: -55, attack: 0.003, hold: 0.08, release: 0.12 }),
});

const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const number = (value, fallback, min, max) => typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
const boolean = (value, fallback) => typeof value === 'boolean' ? value : fallback;

// A fresh complete snapshot makes legacy saved tones and malformed storage safe.
export function normalizeDynamics(value) {
  const source = object(value), compressor = object(source.compressor), gate = object(source.gate);
  const c = DEFAULT_DYNAMICS.compressor, g = DEFAULT_DYNAMICS.gate;
  return {
    compressor: {
      enabled: boolean(compressor.enabled, c.enabled),
      threshold: number(compressor.threshold, c.threshold, -60, 0),
      ratio: number(compressor.ratio, c.ratio, 1, 20),
      attack: number(compressor.attack, c.attack, 0.001, 0.1),
      release: number(compressor.release, c.release, 0.03, 1),
      makeup: number(compressor.makeup, c.makeup, -12, 18),
    },
    gate: {
      enabled: boolean(gate.enabled, g.enabled),
      threshold: number(gate.threshold, g.threshold, -90, -15),
      attack: number(gate.attack, g.attack, 0.001, 0.05),
      hold: number(gate.hold, g.hold, 0, 0.5),
      release: number(gate.release, g.release, 0.02, 1),
    },
  };
}
