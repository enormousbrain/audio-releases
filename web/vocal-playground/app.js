import {enableRoll,monophonic,notesFile,parseNotesFile} from './workspace.js';
import {takes,packAudio,unpackAudio} from './takes.js';
import { NOTES, SCALES, CHARACTERS, ANCHOR_MODES, PRESETS, DEFAULTS, MAX_BYTES, MAX_SECONDS,
  normalizeSettings, migrateLegacySettings, tuningResponse, applyPreset, matchingPreset, noteMask, toggleNote, noteName } from './settings.js';
import { encodeWav } from './render.js';
import { DEMO, decodeDemo } from './demo.js';
import { isPlaybackShortcut } from './keyboard.js';
import { pianoRoll } from './roll.js';
import { pitchEditor } from './pitch-editor.js';
import { validatePitchEdits } from './pitch-edit.js';

const $ = id => document.getElementById(id);
const storageKey = 'enormousbrain.vocal-studio.v2';
let settings = { ...DEFAULTS };
try {
  const current = localStorage.getItem(storageKey);
  settings = current ? normalizeSettings(JSON.parse(current))
    : migrateLegacySettings(JSON.parse(localStorage.getItem('enormousbrain.vocal-studio.v1') || 'null'));
} catch { /* Storage is optional. */ }
let context, worker, source, processed, backing = null, backingName = '', backingVolume = 0.75, backingMuted = false, backingOffsetMs = 0;
let sourceId = 0, requestId = 0, importId = 0, renderTimer, demoAbort;
let loading = false, busy = false, stale = true, readings = [], peak = 0, wave = [], filename = 'vocal';
let playing = false, node, nodeGain, backingNode, backingGain, position = 0, startedAt = 0, playId = 0, looping = true;
let lastInput = -1, lastTarget = -1, workspace='takes', currentTakeId=null, recorder=null, recordStream=null, recordTimer=null, recordEpoch=0, recordingPending=false, projectBusy=false;
const noteButtons = [], presetButtons = [], characterButtons = [];
const rangeIds = ['amount', 'retune', 'anchorWindow', 'mix', 'hold', 'release', 'brightness', 'output', 'consonants'];
const roll = pianoRoll(changed, at => {
  if (playing) playAt(at).catch(playFailed);
  else { position=at; draw(); }
},()=>settings.glide);
const pitchGraph = pitchEditor(changed, at=>{if(playing)playAt(at).catch(playFailed);else{position=at;draw();}});
const usingRoll = () => settings.vocoder && $('carrier').value === 'roll';
try{$('carrier').value=localStorage.getItem(storageKey+'.carrier')==='roll'?'roll':'voice';}catch{}

const clock = seconds => `${Math.floor(Math.max(0, seconds) / 60)}:${String(Math.floor(Math.max(0, seconds) % 60)).padStart(2, '0')}`;
const sliderFill = element => element.style.setProperty('--fill', `${100 * (Number(element.value) - Number(element.min)) / (Number(element.max) - Number(element.min))}%`);

function status(message, error = false) {
  $('status').textContent = message;
  $('status').parentElement.classList.toggle('error', error);
}
function audioContext() {
  if (!context) {
    const Constructor = window.AudioContext || window.webkitAudioContext;
    if (!Constructor) throw new Error('This browser does not support Web Audio. Try a current Safari, Chrome, Firefox or Edge.');
    context = new Constructor({ sampleRate: 48000 });
  }
  return context;
}
function audioBuffer(channels, sampleRate) {
  const buffer = audioContext().createBuffer(channels.length, channels[0].length, sampleRate);
  channels.forEach((channel, index) => buffer.copyToChannel(channel, index));
  return buffer;
}
function renderWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }) => {
    if (data.sourceId !== sourceId || data.id !== requestId || !source) return;
    if (data.type === 'progress') { $('progress').value = data.value; return; }
    if (data.type === 'error') { renderFailed(data.message); return; }
    if (data.type !== 'done') return;
    try {
      processed = audioBuffer(data.channels, data.sampleRate);
      readings = data.readings; peak = data.peak; busy = false; stale = false;
      roll.analyze(readings); pitchGraph.analyze(data.pitchTrace);
      if (playing && !$('original').checked) playAt(currentPosition()).catch(playFailed);
      status(peak > 1 ? 'The output is clipping. Open Make it yours and lower Output before exporting.'
        : usingRoll() && !roll.notes().length ? 'Empty piano roll. Add notes below to hear the vocoder.'
        : 'Ready. Play your sound, or switch to the original to compare.', peak > 1);
      updateAvailability(); draw();
    } catch (error) { renderFailed(error.message); }
  };
  worker.onerror = event => {
    event.preventDefault(); worker?.terminate(); worker = null;
    renderFailed('Audio processing could not start. Retry, or reload in a current browser.');
  };
  return worker;
}
function renderFailed(message) {
  busy = false; stale = true; status(message || 'Rendering failed. Try again.', true);
  updateAvailability(); clearNotes();
}
function sendSource() {
  if (!source) return;
  const channels = Array.from({ length: source.numberOfChannels }, (_, n) => source.getChannelData(n).slice());
  renderWorker().postMessage({ type: 'load', sourceId, sampleRate: source.sampleRate, channels }, channels.map(channel => channel.buffer));
}
function beginRender() {
  clearTimeout(renderTimer);
  if (!source || loading) return;
  busy = true; stale = true; $('progress').value = 0;
  status(processed ? 'Updating sound… you can keep listening to the previous render.' : 'Rendering your sound on this device…');
  updateAvailability();
  try {
    if (!worker) sendSource();
    renderWorker().postMessage({ type: 'render', sourceId, id: requestId, settings, score: usingRoll() ? roll.notes() : null, pitchEdits:pitchGraph.edits() });
  } catch (error) { renderFailed(error.message); }
}
function changed() {
  settings = normalizeSettings(settings); requestId++; stale = true; clearTimeout(renderTimer);
  worker?.postMessage({ type: 'cancel' });
  try { localStorage.setItem(storageKey, JSON.stringify(settings));localStorage.setItem(storageKey+'.carrier',$('carrier').value); } catch { /* Private browsing can disable storage. */ }
  updateSettings(); clearNotes();
  if (source && !loading) { busy = true; status('Updating sound…'); renderTimer = setTimeout(beginRender, 350); }
  updateAvailability();
}
function updateSettings() {
  for (const id of rangeIds) {
    $(id).value = settings[id]; sliderFill($(id));
    $(`${id}-value`).textContent = `${settings[id]}${['retune', 'hold', 'release', 'anchorWindow'].includes(id) ? ' ms' : id === 'output' ? ' dB' : '%'}`;
  }
  $('tune').checked = settings.tune;
  $('vocoder').checked = settings.vocoder;
  if ($('glide-toggle')) {
    const glideOn = settings.glide > 0;
    $('glide-toggle').checked = glideOn;
    $('glide-control').hidden = !glideOn;
    if (glideOn) { $('glide').value = settings.glide; $('glide-value').textContent = `${settings.glide} ms`; }
  }
  $('plain-synth').hidden = settings.vocoder;
  $('robot').hidden = !settings.vocoder;
  $('blend-label').textContent = settings.vocoder ? 'Vocoder blend' : 'Synth blend';
  $('blend-end').textContent = settings.vocoder ? 'Pure vocoder' : 'Pure synth';
  $('brightness').disabled = settings.vocoder;
  $('octave').disabled = usingRoll();
  $('no-notes').textContent = pitchGraph.edits().length ? 'No scale notes selected. Manual pitch edits still apply.' : usingRoll() ? 'Tuning is bypassed. The vocoder still plays the piano roll.'
    : 'No notes selected. Tuning is bypassed. The synth follows your original pitch.';
  for (const id of ['root', 'scale', 'octave', 'anchor']) $(id).value = settings[id];
  const mask = noteMask(settings);
  noteButtons.forEach((button, note) => button.setAttribute('aria-pressed', String(Boolean(mask & (1 << note)))));
  $('no-notes').hidden = mask !== 0;
  const preset = matchingPreset(settings);
  presetButtons.forEach((button, n) => button.setAttribute('aria-pressed', String(n === preset)));
  characterButtons.forEach((button, n) => button.setAttribute('aria-pressed', String(n === settings.character)));
  $('preset-label').textContent = preset < 0 ? 'YOUR SOUND' : PRESETS[preset].name.toUpperCase();
  $('preset-description').textContent = preset < 0 ? 'A little of this, a little of you. Your custom sound.' : PRESETS[preset].description;
  if (settings.vocoder) {
    $('preset-label').textContent = 'VOCODER';
    $('preset-description').textContent = 'Choosing a preset switches back to the plain synth. Your piano roll stays with this take.';
  }
  const response = tuningResponse(settings), milliseconds = response.speed * 1000;
  $('retune-value').textContent = `${Number(milliseconds.toFixed(1))} ms`;
  $('retune').setAttribute('aria-valuetext', `${Number(milliseconds.toFixed(1))} milliseconds effective retune`);
  $('tune-response').textContent = !settings.tune ? 'Tuning is off.' : settings.amount >= 100
    ? 'Hard lock · fastest retune, with short gaps held.'
    : settings.amount > 25 ? 'Full correction · faster response and a firmer note lock.' : 'Natural range · 25% reaches full gentle correction.';
  $('amount').disabled = !settings.tune;
  $('retune').disabled = !settings.tune || settings.amount >= 100;
  $('anchor').disabled = !settings.tune;
  $('anchor-window-control').hidden = settings.anchor === 0;
  $('anchorWindow').disabled = !settings.tune || settings.anchor === 0;
  $('anchor-hint').textContent = settings.anchor === 0 ? 'Follow pitch throughout the take, including slides and runs.'
    : settings.anchor === 1 ? 'Choose from the opening vowel, then hold that target through scoops and fading tails. A vocal break starts a new note.'
    : 'Anchor the opening vowel, but follow a new pitch when it stays steady. Short or fading slides keep the previous target.';
}
function updateAvailability() {
  $('save-project').disabled=!source||loading||projectBusy||!!recorder||recordingPending;
  $('open-project').disabled=$('delete-project').disabled=!$('saved-takes').value||projectBusy||!!recorder||recordingPending;
  $('record-take').disabled=projectBusy||recordingPending||loading;
  $('play').disabled = !source || loading || (!processed && !$('original').checked);
  pitchGraph.sync(settings.tune,$('original').checked);
  roll.sync(usingRoll(),!stale && !busy, playing, settings.mix, $('original').checked);
  $('original').disabled = !source || loading;
  $('seek').disabled = !source || loading;
  $('download').disabled = !processed || busy || stale || peak > 1 || loading;
  if (usingRoll() && settings.mix === 100 && !roll.notes().length) $('download').disabled = true;
  if ($('download-mix')) {
    $('download-mix').hidden = !backing;
    $('download-mix').disabled = $('download').disabled || !backing;
    $('download').innerHTML = backing ? 'Download Vocal WAV <span aria-hidden="true">↧</span>' : 'Download WAV <span aria-hidden="true">↧</span>';
  }
  if ($('backing-name')) {
    $('backing-name').textContent = backing ? `${backingName} (${clock(backing.duration)})` : 'None';
    $('backing-choose').textContent = backing ? 'Replace' : 'Add file';
    $('backing-remove').hidden = !backing;
    $('backing-controls').hidden = !backing;
    $('backing-mute').checked = backingMuted;
    $('backing-volume').value = Math.round(backingVolume * 100);
    $('backing-volume-value').textContent = `${Math.round(backingVolume * 100)}%`;
    $('backing-offset').value = backingOffsetMs;
    $('backing-offset-value').textContent = `${backingOffsetMs} ms`;
  }
  $('render').hidden = !source || busy || !stale || loading;
  $('progress').hidden = !busy;
  $('play-label').textContent = playing ? 'Pause' : 'Play';
  $('play-icon').textContent = playing ? 'Ⅱ' : '▶';
  $('duration').textContent = clock(timelineDuration());
  $('seek').max = timelineDuration() || 1;
  $('export-label').textContent = peak > 1 && !stale ? 'Lower Output to avoid clipping.' : 'Take your sound with you.';
  $('export-detail').textContent = processed && !stale
    ? `${processed.numberOfChannels === 1 ? 'Mono' : 'Stereo'} WAV · ${processed.sampleRate / 1000} kHz · 16-bit PCM · ${clock(processed.duration)}`
    : 'Rendered WAV · original length · 16-bit PCM';
}
function beginImport() {
  currentTakeId=null;
  const token = ++importId;
  demoAbort?.abort(); demoAbort = null;
  pause(); clearTimeout(renderTimer); worker?.postMessage({ type: 'cancel' });
  requestId++; sourceId++; source = null; processed = null; readings = []; wave = []; peak = 0;
  position = 0; loading = true; busy = false; stale = true; $('original').checked = false;
  roll.load(0);pitchGraph.load(0);
  $('source-name').textContent = 'Opening your take…'; $('source-detail').textContent = 'Decoding audio locally';
  $('clip-label').textContent = 'OPENING AUDIO'; $('clip-info').textContent = 'LOCAL AUDIO';
  status('Opening audio on this device…'); updateAvailability(); clearNotes(); draw();
  return token;
}
function finishImport(buffer, name, kind, token) {
  if (token !== importId) return;
  if (buffer.numberOfChannels > 2 || !buffer.length || buffer.duration > MAX_SECONDS) throw new Error('Choose a mono or stereo clip no longer than 3 minutes.');
  source = buffer; filename = name.replace(/\.[^.]+$/, '') || 'vocal'; loading = false;
  $('source-name').textContent = name; $('source-detail').textContent = 'Click or drop to replace';
  $('clip-label').textContent = kind === 'demo' ? `${DEMO.title.toUpperCase()} / DRY VOCAL` : 'YOUR VOCAL';
  $('clip-info').textContent = `${buffer.numberOfChannels === 1 ? 'MONO' : 'STEREO'} / ${buffer.sampleRate / 1000} kHz`;
  wave = Array.from({ length: 640 }, (_, bin) => {
    const start = Math.floor(bin * buffer.length / 640), end = Math.floor((bin + 1) * buffer.length / 640);
    let maximum = 0;
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const samples = buffer.getChannelData(channel);
      for (let i = start; i < end; i++) maximum = Math.max(maximum, Math.abs(samples[i]) || 0);
    }
    return maximum;
  });
  roll.load(source.duration,wave);pitchGraph.load(source.duration);
  try { sendSource(); beginRender(); } catch (error) { renderFailed(error.message); }
  setWorkspace('sound');updateAvailability(); draw();
}
function importFailed(error, token) {
  if (token !== importId) return;
  loading = false; $('source-name').textContent = 'Try another audio file'; $('source-detail').textContent = 'Click or drop to choose';
  $('clip-label').textContent = 'YOUR TAKE GOES HERE';
  status(error.message || 'This file could not be decoded. Try a WAV, MP3 or M4A supported by your browser.', true);
  updateAvailability(); draw();
}
async function importFile(file) {
  if (!file||recorder||recordingPending||projectBusy) return;
  const token = beginImport();
  try {
    if (file.size > MAX_BYTES) throw new Error('Choose an audio file smaller than 64 MB.');
    const data = await file.arrayBuffer();
    if (token !== importId) return;
    let decoded;
    try { decoded = await audioContext().decodeAudioData(data); }
    catch { throw new Error('This file could not be decoded. Try a WAV, MP3 or M4A supported by your browser.'); }
    finishImport(decoded, file.name, 'local', token);
  } catch (error) { importFailed(error, token); }
}

async function importDemo() {
  if(recorder||recordingPending||projectBusy)return;
  const token = beginImport(), controller = new AbortController();
  demoAbort = controller;
  $('source-name').textContent = `Loading ${DEMO.title}…`;
  $('source-detail').textContent = 'Fetching the featured vocal';
  status('Loading the demo. Processing will happen on this device.');
  try {
    const buffer = await decodeDemo({ signal: controller.signal, decode: bytes => audioContext().decodeAudioData(bytes) });
    finishImport(buffer, `${DEMO.title} — dry vocal`, 'demo', token);
  } catch (error) {
    if (token === importId && !controller.signal.aborted) {
      importFailed(error, token);
    }
  } finally { if (demoAbort === controller) demoAbort = null; }
}

function timelineDuration() {
  if (!source) return 0;
  return backing ? Math.max(source.duration, backing.duration) : source.duration;
}
function currentPosition() {
  if (!playing || !context || !source) return position;
  const total = timelineDuration();
  const elapsed = position + context.currentTime - startedAt;
  return looping ? elapsed % total : Math.min(elapsed, total);
}
function stopNode() {
  const now = context?.currentTime ?? 0;
  if (node) {
    const old = node, gain = nodeGain;
    node = null; nodeGain = null;
    old.onended = () => { old.disconnect(); gain.disconnect(); };
    gain.gain.cancelScheduledValues(now); gain.gain.setValueAtTime(gain.gain.value, now); gain.gain.linearRampToValueAtTime(0, now + .012);
    try { old.stop(now + .015); } catch { old.disconnect(); gain.disconnect(); }
  }
  if (backingNode) {
    const oldB = backingNode, gainB = backingGain;
    backingNode = null; backingGain = null;
    oldB.onended = () => { oldB.disconnect(); gainB.disconnect(); };
    gainB.gain.cancelScheduledValues(now); gainB.gain.setValueAtTime(gainB.gain.value, now); gainB.gain.linearRampToValueAtTime(0, now + .012);
    try { oldB.stop(now + .015); } catch { oldB.disconnect(); gainB.disconnect(); }
  }
}
async function playAt(offset = position) {
  const token = ++playId, ctx = audioContext();
  await ctx.resume();
  if (token !== playId || !source || loading) return;
  const buffer = $('original').checked ? source : processed;
  if (!buffer) return;
  const total = timelineDuration();
  const startPos = offset >= total ? 0 : Math.max(0, offset);
  const now = ctx.currentTime + 0.02;
  stopNode();
  const offsetSec = backing ? backingOffsetMs / 1000 : 0;
  const vocalPos = startPos + offsetSec;
  if (vocalPos < buffer.duration) {
    const next = ctx.createBufferSource(), gain = ctx.createGain();
    next.buffer = buffer; next.loop = looping && !backing;
    gain.gain.setValueAtTime(0, now); gain.gain.linearRampToValueAtTime(1, now + .015);
    next.connect(gain); gain.connect(ctx.destination);
    node = next; nodeGain = gain;
    if (!backing) {
      next.onended = () => { if (node !== next) return; next.disconnect(); gain.disconnect(); node = nodeGain = null; playing = false; position = 0; updateAvailability(); clearNotes(); draw(); };
    }
    if (vocalPos < 0) next.start(now - vocalPos, 0);
    else next.start(now, vocalPos);
  }
  if (backing && startPos < backing.duration) {
    const bSrc = ctx.createBufferSource(), bGain = ctx.createGain();
    bSrc.buffer = backing; bSrc.loop = false;
    const targetGain = backingMuted ? 0 : backingVolume;
    bGain.gain.setValueAtTime(0, now); bGain.gain.linearRampToValueAtTime(targetGain, now + .015);
    bSrc.connect(bGain); bGain.connect(ctx.destination);
    backingNode = bSrc; backingGain = bGain;
    bSrc.start(now, startPos);
  }
  position = startPos; startedAt = now; playing = true;
  updateAvailability();
}
function playFailed(error) { pause(); status(error.message || 'Playback could not start. Press Play to try again.', true); }
function pause() { position = currentPosition(); playing = false; playId++; stopNode(); updateAvailability(); clearNotes(); draw(); }
function clearNotes() { showNotes(-1, -1); }
function showNotes(input, target) {
  if (input === lastInput && target === lastTarget) return;
  lastInput = input; lastTarget = target;
  noteButtons.forEach((button, n) => { button.classList.toggle('input', input >= 0 && input % 12 === n); button.classList.toggle('target', target >= 0 && target % 12 === n); });
  $('input-note').textContent = input < 0 ? '—' : noteName(input);
  $('target-note').textContent = target < 0 ? '—' : noteName(target);
}
function displayNotes(at) {
  if (!playing || stale || !readings.length) { clearNotes(); return; }
  let low = 0, high = readings.length - 1, index = -1;
  while (low <= high) { const mid = (low + high) >>> 1; if (readings[mid].time <= at) { index = mid; low = mid + 1; } else high = mid - 1; }
  const reading = readings[index];
  const input = reading?.frequency > 0 ? Math.round(69 + 12 * Math.log2(reading.frequency / 440)) : -1;
  showNotes(input, input >= 0 && !$('original').checked ? reading.target : -1);
}
function draw() {
  const canvas = $('waveform'), ctx = canvas.getContext('2d');
  if (!ctx) return;
  const rect = canvas.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.max(1, Math.round(rect.width * dpr)), height = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
  ctx.clearRect(0, 0, width, height);
  const total = timelineDuration();
  const at = currentPosition(), fraction = total ? at / total : 0;
  if (playing && backing && context && (position + context.currentTime - startedAt) >= total) {
    if (looping) playAt(0).catch(playFailed);
    else { pause(); position = 0; }
  }
  if (wave.length) {
    const count = Math.floor(width / (3 * dpr)), maximum = Math.max(.01, ...wave);
    for (let i = 0; i < count; i++) {
      const amplitude = wave[Math.min(wave.length - 1, Math.floor(i * wave.length / count))] / maximum;
      const barHeight = Math.max(1, amplitude * height * .78);
      ctx.fillStyle = i / count <= fraction ? '#d65c32' : '#9a9d87';
      ctx.fillRect(i * width / count, (height - barHeight) / 2, Math.max(1, 1.8 * dpr), barHeight);
    }
    ctx.fillStyle = '#d65c32'; ctx.fillRect(fraction * (width - dpr), 0, dpr, height);
  }
  $('waveform-empty').hidden = Boolean(wave.length);
  $('seek').value = at; sliderFill($('seek'));
  $('position').textContent = clock(at); $('seek').setAttribute('aria-valuetext', `${clock(at)} of ${clock(source?.duration || 0)}`);
  displayNotes(at);
  roll.playhead(at,playing);pitchGraph.playhead(at,playing);
}
function animate() { if (playing) draw(); requestAnimationFrame(animate); }

PRESETS.forEach((preset, n) => {
  const button = document.createElement('button'); button.type = 'button'; button.className = 'preset';
  const number = document.createElement('span'); number.className = 'number'; number.textContent = `0${n + 1}`; number.setAttribute('aria-hidden', 'true');
  const name = document.createElement('span'); name.textContent = preset.name; button.append(number, name);
  button.addEventListener('click', () => { settings = applyPreset(settings, n); changed(); });
  $('presets').append(button); presetButtons.push(button);
});
CHARACTERS.forEach((name, n) => {
  const button = document.createElement('button'); button.type = 'button'; button.className = 'character'; button.textContent = name;
  button.addEventListener('click', () => { settings.character = n; changed(); });
  $('characters').append(button); characterButtons.push(button);
});
for (const [id, options] of [['root', NOTES], ['scale', SCALES], ['anchor', ANCHOR_MODES]]) options.forEach((name, n) => { const option = document.createElement('option'); option.value = n; option.textContent = name; $(id).append(option); });
NOTES.forEach((name, note) => {
  const button = document.createElement('button'); button.type = 'button'; button.className = `note${name.includes('#') ? ' black' : ''}`; button.textContent = name;
  button.setAttribute('aria-label', `Allow ${name.replace('#', ' sharp')}`);
  button.addEventListener('click', () => { settings = toggleNote(settings, note); changed(); });
  $('keyboard').append(button); noteButtons.push(button);
});
rangeIds.forEach(id => $(id).addEventListener('input', () => { settings[id] = Number($(id).value); changed(); }));
['root', 'scale', 'octave', 'anchor'].forEach(id => $(id).addEventListener('change', () => {
  if (id === 'scale' && Number($('scale').value) === 5 && settings.scale !== 5) settings.notes = noteMask(settings);
  settings[id] = Number($(id).value); changed();
}));
$('tune').addEventListener('change', () => { settings.tune = $('tune').checked; changed(); });
$('carrier').addEventListener('change', changed);
$('vocoder').addEventListener('change', () => {
  settings.vocoder = $('vocoder').checked;
  if (settings.vocoder && settings.mix === 0) settings.mix = 100;
  changed();
});
$('audio-file').addEventListener('change', event => { importFile(event.target.files[0]); event.target.value = ''; });
const drop = $('drop-zone');
drop.addEventListener('dragover', event => { event.preventDefault(); drop.classList.add('dragover'); });
drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
drop.addEventListener('drop', event => { event.preventDefault(); drop.classList.remove('dragover'); importFile(event.dataTransfer.files[0]); });
// Prevent a missed drop from navigating away and discarding the current studio.
window.addEventListener('dragover', event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); });
window.addEventListener('drop', event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); });
$('demo').addEventListener('click', importDemo);
$('render').addEventListener('click', () => { requestId++; beginRender(); });
$('play').addEventListener('click', () => playing ? pause() : playAt().catch(playFailed));
document.addEventListener('keydown', event => {
  if (!isPlaybackShortcut(event) || $('play').disabled) return;
  event.preventDefault();
  if (!event.repeat) playing ? pause() : playAt().catch(playFailed);
});
$('original').addEventListener('change', () => { if (playing) playAt(currentPosition()).catch(playFailed); updateAvailability(); clearNotes(); });
$('loop').addEventListener('change', () => { const at = currentPosition(); looping = $('loop').checked; if (playing) playAt(at).catch(playFailed); });
$('seek').addEventListener('input', () => { const at = Number($('seek').value); if (playing) playAt(at).catch(playFailed); else { position = at; draw(); } });
$('download').addEventListener('click', () => {
  if (!processed || stale || busy || peak > 1) return;
  try {
    const channels = Array.from({ length: processed.numberOfChannels }, (_, n) => processed.getChannelData(n));
    const url = URL.createObjectURL(new Blob([encodeWav(channels, processed.sampleRate)], { type: 'audio/wav' }));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = `${filename.replace(/[^a-z0-9._-]+/gi, '-').slice(0, 90)}-vocal-studio.wav`;
    document.body.append(anchor); anchor.click(); anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    status('WAV download started. It has the same length and start position as your take.');
  } catch (error) { status(error.message || 'Could not export this WAV.', true); }
});
$('download-mix')?.addEventListener('click', async () => {
  if (!processed || !backing || stale || busy || peak > 1) return;
  try {
    const rate = processed.sampleRate;
    const offsetFrames = Math.round((backingOffsetMs / 1000) * rate);
    const backingLen = Math.round(backing.duration * rate);
    const totalFrames = Math.max(backingLen, Math.max(0, processed.length - offsetFrames));
    const offline = new OfflineAudioContext(2, totalFrames, rate);
    const vSrc = offline.createBufferSource(); vSrc.buffer = processed; vSrc.connect(offline.destination);
    if (offsetFrames >= 0) vSrc.start(0, offsetFrames / rate);
    else vSrc.start(-offsetFrames / rate, 0);
    if (!backingMuted && backingVolume > 0) {
      const bSrc = offline.createBufferSource(), bGain = offline.createGain();
      bSrc.buffer = backing; bGain.gain.value = backingVolume;
      bSrc.connect(bGain); bGain.connect(offline.destination);
      bSrc.start(0);
    }
    const mixed = await offline.startRendering();
    const channels = [mixed.getChannelData(0), mixed.getChannelData(1)];
    const url = URL.createObjectURL(new Blob([encodeWav(channels, rate)], { type: 'audio/wav' }));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = `${filename.replace(/[^a-z0-9._-]+/gi, '-').slice(0, 90)}-full-mix.wav`;
    document.body.append(anchor); anchor.click(); anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    status('Full mix WAV download started.');
  } catch (error) { status(error.message || 'Could not export the full mix WAV.', true); }
});
$('glide-toggle')?.addEventListener('change', () => {
  if($('glide-toggle').checked&&!monophonic(roll.notes())){$('glide-toggle').checked=false;status('Glide requires one note at a time. Remove overlapping notes first.',true);return;}
  settings.glide = $('glide-toggle').checked ? Math.max(10, Number($('glide').value) || 120) : 0;
  changed();
});
$('glide')?.addEventListener('input', () => {
  settings.glide = Number($('glide').value);
  changed();
});
$('backing-choose')?.addEventListener('click', () => $('backing-file').click());
$('backing-file')?.addEventListener('change', async event => {
  const file = event.target.files[0]; event.target.value = '';
  if (!file) return;
  try {
    if (file.size > 128 * 1024 * 1024) throw new Error('Choose a backing track smaller than 128 MB.');
    const decoded = await audioContext().decodeAudioData(await file.arrayBuffer());
    if (decoded.duration > 600) throw new Error('Choose a backing track up to 10 minutes long.');
    backing = decoded; backingName = file.name.replace(/\.[^.]+$/, '') || 'Backing'; backingMuted = false;
    updateAvailability(); draw();
    if (playing) playAt(currentPosition()).catch(playFailed);
    status(`Backing track loaded: ${backingName}`);
  } catch (error) { status(error.message || 'Could not decode that backing track.', true); }
});
$('backing-remove')?.addEventListener('click', () => {
  const wasPlaying = playing, at = currentPosition();
  backing = null; backingName = '';
  updateAvailability(); draw();
  if (wasPlaying) playAt(Math.min(at, source?.duration || 0)).catch(playFailed);
});
$('backing-mute')?.addEventListener('change', () => {
  backingMuted = $('backing-mute').checked;
  if (backingGain && context) backingGain.gain.setTargetAtTime(backingMuted ? 0 : backingVolume, context.currentTime, 0.01);
  updateAvailability();
});
$('backing-volume')?.addEventListener('input', () => {
  backingVolume = Number($('backing-volume').value) / 100;
  if (backingGain && context && !backingMuted) backingGain.gain.setTargetAtTime(backingVolume, context.currentTime, 0.01);
  updateAvailability();
});
$('backing-offset')?.addEventListener('input', () => {
  backingOffsetMs = Number($('backing-offset').value);
  updateAvailability();
  if (playing) playAt(currentPosition()).catch(playFailed);
});
// Workspace selection is independent of the carrier. Entering Notes never silently changes the sound.
function setWorkspace(value){
 workspace=['takes','sound','pitch','notes'].includes(value)?value:'takes';
 $('take-library').hidden=workspace!=='takes';$('takes-panel').classList.toggle('player-only',workspace!=='takes');
 $('sound-panel').hidden=workspace!=='sound';$('notes-panel').hidden=workspace!=='notes';$('pitch-panel').hidden=workspace!=='pitch';
 for(const b of document.querySelectorAll('[data-workspace]'))b.setAttribute('aria-pressed',String(b.dataset.workspace===workspace));
 if(workspace==='notes')roll.layout();if(workspace==='pitch')pitchGraph.layout();
 draw();
}
for(const b of document.querySelectorAll('[data-workspace]'))b.onclick=()=>setWorkspace(b.dataset.workspace);
$('workspace-share').onclick=()=>$('export-panel').scrollIntoView({behavior:'smooth',block:'nearest'});
$('use-roll').onclick=()=>{settings=enableRoll(settings);$('carrier').value='roll';$('original').checked=false;changed();};
const takeMessage=m=>$('take-message').textContent=m;
async function refreshTakes(selected=''){
 try{
 const rows=(await takes.list()).sort((a,b)=>b.saved-a.saved);
 $('saved-takes').replaceChildren(new Option('Choose a saved take',''),...rows.map(r=>new Option(r.name+' · '+new Date(r.saved).toLocaleDateString(),r.id)));
 $('saved-takes').value=selected;updateAvailability();
 }catch(e){takeMessage('Local take storage unavailable: '+e.message);}
}
$('saved-takes').onchange=updateAvailability;
$('save-project').onclick=async()=>{
 if(!source||projectBusy)return;
 projectBusy=true;updateAvailability();
 try{
 const id=currentTakeId||crypto.randomUUID();
 await takes.save({version:1,id,name:filename,saved:Date.now(),source:packAudio(source),backing:packAudio(backing),backingName,backingVolume,backingMuted,backingOffsetMs,settings:normalizeSettings(settings),carrier:$('carrier').value,score:notesFile(roll.notes(),source.duration,settings.glide),pitchEdits:pitchGraph.edits()});
 currentTakeId=id;takeMessage('Saved '+filename+' on this device. Export WAV and notes for a portable copy.');await refreshTakes(id);
 }catch(e){takeMessage('Could not save take: '+e.message);}finally{projectBusy=false;updateAvailability();}
};
$('open-project').onclick=async()=>{
 const id=$('saved-takes').value;if(!id||projectBusy)return;projectBusy=true;updateAvailability();
 try{
 const saved=await takes.get(id);if(!saved||saved.version!==1)throw Error('Saved take not found.');
 const next=unpackAudio(audioContext(),saved.source,MAX_SECONDS),nextBacking=saved.backing?unpackAudio(audioContext(),saved.backing,600):null;
 const nextSettings=normalizeSettings(saved.settings),nextNotes=parseNotesFile(saved.score,next.duration,nextSettings.glide), nextPitch=validatePitchEdits(saved.pitchEdits||[],next.duration);
 const token=beginImport();settings=nextSettings;$('carrier').value=saved.carrier==='roll'?'roll':'voice';
 backing=nextBacking;backingName=saved.backingName||'';backingVolume=Math.max(0,Math.min(1,Number(saved.backingVolume??.75)));backingMuted=!!saved.backingMuted;backingOffsetMs=Math.max(-250,Math.min(250,Number(saved.backingOffsetMs||0)));
 finishImport(next,saved.name,'local',token);roll.restore({version:1,notes:nextNotes});if(nextPitch.length)pitchGraph.restore(nextPitch);currentTakeId=id;changed();takeMessage('Opened '+saved.name+'.');
 }catch(e){takeMessage('Could not open take: '+e.message);}finally{projectBusy=false;updateAvailability();}
};
$('delete-project').onclick=async()=>{
 const id=$('saved-takes').value;if(!id||projectBusy||!confirm('Remove this saved local take? The current open audio is not deleted.'))return;
 try{await takes.remove(id);if(currentTakeId===id)currentTakeId=null;await refreshTakes();takeMessage('Saved copy removed.');}catch(e){takeMessage(e.message);}
};
function releaseRecording(){clearTimeout(recordTimer);recordTimer=null;recordStream?.getTracks().forEach(t=>t.stop());recordStream=null;recorder=null;$('record-take').textContent='● Record';updateAvailability();}
$('record-take').onclick=async()=>{
 if(recorder){if(recorder.state!=='inactive')recorder.stop();return;}
 if(recordingPending||projectBusy||loading)return;
 const epoch=++recordEpoch;recordingPending=true;updateAvailability();
 try{
 if(!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==='undefined')throw Error('Microphone recording is unavailable in this browser. Use Files or the iPhone app.');
 pause();recordStream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:false,noiseSuppression:false,autoGainControl:false}});
 if(epoch!==recordEpoch){releaseRecording();return;}
 const chunks=[];recorder=new MediaRecorder(recordStream);const active=recorder;
 active.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
 active.onerror=()=>{++recordEpoch;releaseRecording();takeMessage('Recording failed. Try a file instead.');};
 active.onstop=async()=>{
 const blob=new Blob(chunks,{type:active.mimeType||'audio/webm'}),valid=epoch===recordEpoch;releaseRecording();
 if(!valid)return;
 const ext=blob.type.includes('mp4')?'m4a':blob.type.includes('ogg')?'ogg':'webm';
 await importFile(new File([blob],'Vocal-'+new Date().toISOString().replace(/[:.]/g,'-')+'.'+ext,{type:blob.type}));
 takeMessage('Recording opened. Save take to keep it locally.');
 };
 active.start(500);recordTimer=setTimeout(()=>{if(active.state!=='inactive')active.stop();},179000);$('record-take').textContent='■ Stop & open';takeMessage('Recording dry vocal. Stop when ready (3 minute limit).');
 }catch(e){releaseRecording();takeMessage(e.message||'Microphone permission denied.');}
 finally{recordingPending=false;updateAvailability();}
};
window.addEventListener('pagehide',()=>{++recordEpoch;if(recorder?.state==='recording')recorder.stop();releaseRecording();pause();});

new ResizeObserver(draw).observe($('waveform'));
updateSettings(); updateAvailability(); setWorkspace('takes'); refreshTakes(); requestAnimationFrame(animate);
