export const DEMO = Object.freeze({
  title: 'The First Part',
  artist: 'Jesse from the Future',
  file: './audio/the-first-part-dry-vocal.wav',
  spotify: 'https://open.spotify.com/track/5faPVvDqpZP1p2FJg2kgNv',
  seconds: 30.260854166666668,
});

// Keep network/decode work separate from the UI so a local file can replace a
// demo that's still loading. The caller owns cancellation and source identity.
export async function decodeDemo({ signal, decode, fetchAudio = fetch } = {}) {
  const response = await fetchAudio(new URL(DEMO.file, import.meta.url), { signal });
  if (!response.ok) throw new Error('The demo could not be loaded. Try again or choose your own audio file.');
  const bytes = await response.arrayBuffer();
  signal?.throwIfAborted();
  const buffer = await decode(bytes);
  signal?.throwIfAborted();
  return buffer;
}
