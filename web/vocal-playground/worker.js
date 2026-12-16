import { renderVocal } from './render.js';
let source = null, sourceId = 0, generation = 0;
self.onmessage = async ({ data }) => {
  if (data.type === 'cancel') { generation++; return; }
  if (data.type === 'load') {
    generation++; sourceId = data.sourceId;
    source = { channels: data.channels, sampleRate: data.sampleRate };
    return;
  }
  if (data.type !== 'render' || data.sourceId !== sourceId || !source) return;
  const token = ++generation, current = source;
  const identity = { id: data.id, sourceId: data.sourceId };
  try {
    const result = await renderVocal(current.channels, current.sampleRate, data.settings, {
      score: data.score, pitchEdits: data.pitchEdits,
      cancelled: () => generation !== token,
      progress: value => { if (generation === token) self.postMessage({ type: 'progress', ...identity, value }); },
    });
    if (result && generation === token) self.postMessage({ type: 'done', ...identity, ...result }, result.channels.map(c => c.buffer));
  } catch (error) {
    if (generation === token) self.postMessage({ type: 'error', ...identity, message: error.message || 'Rendering failed.' });
  }
};
