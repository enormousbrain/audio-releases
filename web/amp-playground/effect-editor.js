import { PRESETS, CORRECTION_NOTES, effectDefaults, normalizeEffects } from './effects.js';

const $ = id => document.getElementById(id);
const text = (node, value) => { if (node.textContent !== String(value)) node.textContent = value; };
const percent = value => `${Math.round(value * 100)}%`;
const frequency = value => value >= 1000 ? `${Number((value / 1000).toFixed(2))} kHz` : `${Math.round(value)} Hz`;

// One inline editor follows the selected preset tab; no detached sound state.
export function createEffectEditor({ getState, onChange, onModel, onReset, onMorph, onPlay, onSave, onOrder,
  onPitchMonitor = () => {}, getPitchReading = () => null }) {
  const drawer = $('effect-editor');
  let side = 'a';
  let lastSignature = '';
  let disposed = false;
  const sides = [...drawer.querySelectorAll('[data-editor-side]')];
  const inputs = [...drawer.querySelectorAll('[data-effect]')];
  const choices = [...drawer.querySelectorAll('[data-effect-choice]')];
  const knobs = [...drawer.querySelectorAll('[data-knob]')];
  const model = state => side === 'a' ? state.presetA : state.presetB;
  const values = state => normalizeEffects(state.effects, state.presetA, state.presetB)[side];
  const whiteNotes = [0, 2, 4, 5, 7, 9, 11];
  const blackPositions = { 1: 1, 3: 2, 6: 4, 8: 5, 10: 6 };
  const noteKeys = CORRECTION_NOTES.map((name, note) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `correction-key ${whiteNotes.includes(note) ? 'white-key' : 'black-key'}`;
    button.dataset.correctionNote = String(note);
    button.style.setProperty('--key-position', String(whiteNotes.includes(note) ? whiteNotes.indexOf(note) : blackPositions[note]));
    button.textContent = name;
    button.setAttribute('aria-label', name.replace('♯', ' sharp'));
    button.setAttribute('aria-pressed', 'true');
    for (const kind of ['input', 'target']) {
      const marker = document.createElement('i');
      marker.className = `pitch-${kind}-marker`;
      marker.setAttribute('aria-hidden', 'true');
      button.append(marker);
    }
    button.addEventListener('click', () => {
      const notes = [...values(getState()).correctionNotes];
      notes[note] = !notes[note];
      onChange(side, { correctionNotes: notes });
    });
    button.addEventListener('keydown', event => {
      const next = ({ ArrowLeft: (note + 11) % 12, ArrowRight: (note + 1) % 12, Home: 0, End: 11 })[event.key];
      if (next === undefined) return;
      event.preventDefault(); event.stopPropagation(); noteKeys[next].focus();
    });
    return button;
  });
  $('correction-keyboard').replaceChildren(...noteKeys);

  $('editor-model').replaceChildren(...PRESETS.map(preset => {
    const option = document.createElement('option');
    option.value = preset.id; option.textContent = preset.name;
    return option;
  }));

  function sync(state = getState()) {
    if (state.mode === 'single') side = 'a';
    const effect = values(state);
    const signature = JSON.stringify([side, state.mode, model(state), effect, state.morph, state.bpm, state.bypass, state.order]);
    if (signature !== lastSignature) {
      lastSignature = signature;
      text($('editor-title'), state.mode === 'single' ? 'Customize your sound' : `Customize Tone ${side.toUpperCase()}`);
      drawer.querySelector('.editor-side').hidden = state.mode === 'single';
      $('editor-model').value = model(state);
      sides.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.editorSide === side)));
      for (const knob of knobs) {
        const value = Math.round(effect[knob.dataset.knob] * 100);
        knob.style.setProperty('--angle', `${-135 + 270 * value / Number(knob.dataset.max)}deg`);
        knob.setAttribute('aria-valuenow', String(value));
        knob.setAttribute('aria-valuetext', `${value} percent`);
        text($(`${knob.dataset.knob}-amount`), `${value}%`);
      }
      for (const input of inputs) {
        const key = input.dataset.effect;
        input.value = effect[key] * Number(input.dataset.scale || 1);
        const label = ['tone', 'synthCutoff'].includes(key) ? frequency(effect[key])
          : ['delayTime', 'synthAttack', 'synthRelease', 'synthGlide', 'correctionSpeed'].includes(key) ? `${Math.round(effect[key] * 1000)} ms`
          : key === 'synthResonance' ? `${effect[key].toFixed(1)} Q`
          : ['synthDetune', 'pitchCents'].includes(key) ? `${effect[key] > 0 ? '+' : ''}${Math.round(effect[key])} cents`
          : key === 'pitchSemitones' ? `${effect[key] > 0 ? '+' : ''}${effect[key]} st`
          : key === 'synthOscMix' ? `${Math.round((1 - effect[key]) * 100)} / ${Math.round(effect[key] * 100)}`
          : key === 'synthMix' ? `${percent(effect[key])} synth`
          : key === 'pitchMix' ? `${percent(effect[key])} processed` : percent(effect[key]);
        text($(`${input.id}-value`), label);
        input.setAttribute('aria-valuetext', key === 'synthOscMix' ? `${Math.round((1 - effect[key]) * 100)} percent oscillator 1, ${Math.round(effect[key] * 100)} percent oscillator 2` : label);
      }
      choices.forEach(input => { input.value = effect[input.dataset.effectChoice]; });
      $('ladder-enabled').setAttribute('aria-checked', String(effect.ladderEnabled));
      text($('ladder-enabled').querySelector('span'), effect.ladderEnabled ? 'On' : 'Off');
      $('ladder-controls').hidden = !effect.ladderEnabled;
      text($('filter-label'), effect.ladderEnabled ? 'Cutoff' : 'Tone filter');
      const position = state.order.indexOf('filter') < state.order.indexOf('drive') ? 'before' : 'after';
      text($('filter-help'), effect.ladderEnabled
        ? `Tone filter is ${position} Drive. ${effect.ladderEnvelope === 0 ? 'Pick response is off.' : effect.tone >= 12000 ? 'Lower the cutoff to leave room for pick response.' : 'Harder picking opens the filter.'}`
        : 'Turn on Ladder for a resonant, pick-sensitive filter.');
      $('pitch-enabled').setAttribute('aria-checked', String(effect.pitchEnabled));
      text($('pitch-enabled').querySelector('span'), effect.pitchEnabled ? 'On' : 'Off');
      $('pitch-controls').hidden = !effect.pitchEnabled;
      $('correction-enabled').setAttribute('aria-checked', String(effect.correctionEnabled));
      text($('correction-enabled').querySelector('span'), effect.correctionEnabled ? 'On' : 'Off');
      $('correction-controls').hidden = !effect.correctionEnabled;
      $('pitch-mix-controls').hidden = !effect.pitchEnabled && !effect.correctionEnabled;
      noteKeys.forEach((button, note) => {
        button.setAttribute('aria-pressed', String(effect.correctionNotes[note]));
        button.title = `${effect.correctionNotes[note] ? 'Exclude' : 'Allow'} ${CORRECTION_NOTES[note]} in every octave`;
      });
      const enabledNotes = effect.correctionNotes.filter(Boolean).length;
      $('correction-all-notes').disabled = enabledNotes === 12;
      text($('correction-note-status'), enabledNotes === 0 ? 'No notes enabled. Correction is bypassed.'
        : enabledNotes === 12 ? 'All 12 notes enabled.' : `${enabledNotes} ${enabledNotes === 1 ? 'note' : 'notes'} enabled.`);
      const pitchInterval = ({ '-24': 'Two octaves down.', '-12': 'One octave down.', 0: 'Original pitch, plus any fine tuning.', 12: 'One octave up.' })[effect.pitchSemitones];
      text($('pitch-interval'), pitchInterval || `${Math.abs(effect.pitchSemitones)} semitones ${effect.pitchSemitones < 0 ? 'down' : 'up'}.`);
      $('synth-enabled').setAttribute('aria-checked', String(effect.synthEnabled));
      text($('synth-enabled').querySelector('span'), effect.synthEnabled ? 'On' : 'Off');
      $('synth-controls').hidden = !effect.synthEnabled;
      $('delay-sync').setAttribute('aria-checked', String(effect.delaySync));
      text($('delay-sync').querySelector('span'), effect.delaySync ? 'On' : 'Off');
      $('delay-beats').value = effect.delayBeats;
      $('delay-beat-control').hidden = !effect.delaySync;
      $('delay-time-control').hidden = effect.delaySync && Boolean(state.bpm);
      const milliseconds = Math.round((effect.delaySync && state.bpm ? 60 / state.bpm * effect.delayBeats : effect.delayTime) * 1000);
      text($('delay-time-help'), effect.delaySync && state.bpm ? `${milliseconds} ms at ${state.bpm} BPM. This controls echo spacing.` : effect.delaySync ? 'No BPM set. Manual time is used until you add a tempo in Loop.' : `${milliseconds} ms between echoes. Free from the tempo grid.`);

    }
    text($('editor-play'), state.loadingSource ? 'Loading…' : state.playing ? 'Pause riff' : 'Play riff');
    $('editor-play').disabled = state.loadingSource || $('play-toggle').disabled;
    let visible = !disposed && !document.hidden;
    for (let parent = drawer; parent; parent = parent.parentElement) if (parent.hidden) visible = false;
    const listening = visible && state.playing && !state.bypass;
    onPitchMonitor(listening ? side : null);
    const reading = listening ? getPitchReading(side) : null;
    const input = reading && Number.isFinite(reading.frequency) && reading.frequency >= 65
      && reading.frequency <= 1400 && reading.confidence >= 0.92
      ? Math.round(69 + 12 * Math.log2(reading.frequency / 440)) : -1;
    const target = input >= 0 && Number.isInteger(reading.targetNote) && reading.targetNote >= 0
      && reading.targetNote <= 127 && effect.correctionEnabled && effect.correctionAmount > 0
      && effect.pitchMix > 0 && effect.correctionNotes[reading.targetNote % 12] ? reading.targetNote : -1;
    const noteName = note => note < 0 ? '—' : `${CORRECTION_NOTES[note % 12]}${Math.floor(note / 12) - 1}`;
    noteKeys.forEach((button, note) => {
      button.dataset.input = String(input >= 0 && input % 12 === note);
      button.dataset.target = String(target >= 0 && target % 12 === note);
    });
    text($('correction-input-note'), `Input ${noteName(input)}`);
    text($('correction-target-note'), `Target ${noteName(target)}`);
    text($('correction-monitor-state'), input >= 0 ? 'Input is the nearest note entering this Pitch stage.'
      : state.bypass ? 'Leave Clean comparison to follow the Pitch stage.'
      : listening ? 'Listening for a clear single note…' : 'Play audio to see its nearest note. Correction can stay off.');
  }

  function open(nextSide) {
    side = getState().mode === 'single' ? 'a' : nextSide === 'b' ? 'b' : 'a';
    lastSignature = ''; sync();
  }
  sides.forEach(button => button.addEventListener('click', () => open(button.dataset.editorSide)));
  $('editor-model').addEventListener('change', event => onModel(side, event.target.value));
  inputs.forEach(input => input.addEventListener('input', () => onChange(side, { [input.dataset.effect]: Number(input.value) / Number(input.dataset.scale || 1) })));
  choices.forEach(input => input.addEventListener('change', () => onChange(side, { [input.dataset.effectChoice]: input.dataset.valueType === 'number' ? Number(input.value) : input.value })));
  $('ladder-enabled').addEventListener('click', () => onChange(side, { ladderEnabled: !values(getState()).ladderEnabled }));
  $('synth-enabled').addEventListener('click', () => onChange(side, { synthEnabled: !values(getState()).synthEnabled }));
  $('pitch-enabled').addEventListener('click', () => onChange(side, { pitchEnabled: !values(getState()).pitchEnabled }));
  $('correction-enabled').addEventListener('click', () => onChange(side, { correctionEnabled: !values(getState()).correctionEnabled }));
  $('correction-all-notes').addEventListener('click', () => onChange(side, { correctionNotes: Array(12).fill(true) }));
  $('delay-sync').addEventListener('click', () => onChange(side, { delaySync: !values(getState()).delaySync }));
  $('delay-beats').addEventListener('change', event => onChange(side, { delayBeats: Number(event.target.value) }));
  $('reset-effects').addEventListener('click', () => onReset(side));
  $('editor-play').addEventListener('click', onPlay);
  $('editor-save').addEventListener('click', onSave);
  $('editor-order').addEventListener('click', onOrder);

  for (const knob of knobs) {
    const key = knob.dataset.knob, max = Number(knob.dataset.max);
    let drag = null;
    const update = value => onChange(side, { [key]: Math.max(0, Math.min(max, Math.round(value))) / 100 });
    knob.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0) return;
      knob.focus({ preventScroll: true });
      knob.setPointerCapture(event.pointerId);
      drag = { id: event.pointerId, y: event.clientY, x: event.clientX, value: values(getState())[key] * 100 };
      knob.classList.add('is-dragging');
      event.preventDefault();
    });
    knob.addEventListener('pointermove', event => {
      if (!drag || event.pointerId !== drag.id) return;
      update(drag.value + (drag.y - event.clientY + (event.clientX - drag.x) * 0.25) * max / (event.shiftKey ? 650 : 180));
    });
    const endDrag = () => { drag = null; knob.classList.remove('is-dragging'); };
    knob.addEventListener('pointerup', endDrag);
    knob.addEventListener('pointercancel', endDrag);
    knob.addEventListener('lostpointercapture', endDrag);
    knob.addEventListener('keydown', event => {
      const value = values(getState())[key] * 100;
      const step = event.shiftKey ? 5 : 1;
      const next = ({ ArrowUp: value + step, ArrowRight: value + step, ArrowDown: value - step, ArrowLeft: value - step, PageUp: value + 10, PageDown: value - 10, Home: 0, End: max })[event.key];
      if (next === undefined) return;
      event.preventDefault(); event.stopPropagation(); update(next);
    });
    knob.addEventListener('dblclick', () => onChange(side, { [key]: effectDefaults(model(getState()))[key] }));
  }
  return { open, sync, dispose() { disposed = true; onPitchMonitor(null); } };
}
