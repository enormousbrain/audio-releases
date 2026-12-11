export const LOW = 24, HIGH = 96, MAX_NOTES = 2048;
export const hz = midi => 440 * 2 ** ((midi - 69) / 12);

// Absolute seconds keep a take aligned when changing the editing grid.
export function validateScore(notes, duration) {
  if (!Array.isArray(notes) || notes.length > MAX_NOTES) throw new Error('Use up to 2,048 notes.');
  const events = [];
  for (const n of notes) {
    if (!Number.isInteger(n?.pitch) || n.pitch < LOW || n.pitch > HIGH ||
        !Number.isFinite(n.start) || !Number.isFinite(n.end) ||
        n.start < 0 || n.end > duration + 1e-6 || n.end - n.start < .01999)
      throw new Error('Notes must fit inside the take, span at least 20 ms and be between C1 and C7.');
    events.push([n.start, 1, n.pitch], [n.end, -1, n.pitch]);
  }
  const active = new Set();
  for (const [, direction, pitch] of events.sort((a,b) => a[0]-b[0] || a[1]-b[1])) {
    if (direction < 0) active.delete(pitch);
    else {
      if (active.has(pitch)) throw new Error('Two notes on the same key overlap.');
      if (active.size >= 8) throw new Error('Use up to eight notes at once.');
      active.add(pitch);
    }
  }
}

export function melody(readings, duration) {
  const notes = [];
  for (const r of readings) {
    if (!(r.frequency > 0)) continue;
    const pitch = r.target >= 0 ? r.target : Math.round(69 + 12 * Math.log2(r.frequency / 440));
    if (pitch < LOW || pitch > HIGH) continue;
    const start = Math.max(0, r.time - .05), end = Math.min(duration, start + .05);
    const last = notes.at(-1);
    if (last && last.pitch === pitch && start - last.end < .11) last.end = end;
    else {
      if (last) last.end = Math.min(start, last.end);
      notes.push({pitch, start, end});
    }
  }
  // Ignore isolated detector glitches. Cover consonants without crossing the next note.
  const stable = notes.filter(n => n.end - n.start >= .09);
  stable.forEach((n,i) => {
    n.start = Math.max(i ? stable[i-1].end : 0, n.start - .06);
    n.end = Math.min(stable[i+1]?.start ?? duration, n.end + .1);
  });
  return stable;
}
