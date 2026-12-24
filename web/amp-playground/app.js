const $ = id => document.getElementById(id);
const clamp = value => Math.max(0, Math.min(1, Number(value) || 0));
const setText = (element, text) => { if (element.textContent !== String(text)) element.textContent = text; };
const timeLabel = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
// Decoding at the device rate can make a 20-second file one sample shorter.
const durationLabel = seconds => timeLabel(Math.round(seconds));
const storageKey = 'enormousbrain.amp-playground.v1';

async function boot() {
  const { AmpAudio, PRESETS } = await import('./audio.js');
  const { createGestureCamera } = await import('./camera.js');
  const { restoreLibrary, serializeLibrary, DEFAULT_SLOTS, sameTone, getSlotTone, updateSlotTone } = await import('./presets.js');
  const { DEFAULT_DYNAMICS, normalizeDynamics } = await import('./dynamics.js');
  const { FEATURED_RECORDING } = await import('./recordings.js');
  const { normalizeEffects, normalizeOrder, normalizeMode, effectiveMorph, EFFECT_STAGES, DEFAULT_ORDER } = await import('./effects.js');
  const { createEffectEditor } = await import('./effect-editor.js');
  const { parsePresetFile, writePresetFile, createPresetDocument, createBankDocument, importPresetDocument, presetDownloadName, presetFileName, presetOriginLabel, MAX_PRESET_FILE_BYTES } = await import('./preset-files.js');
  const engine = new AmpAudio();
  engine.useRecording(FEATURED_RECORDING);
  engine.setMorph(0.5);
  engine.setVolume(0.55);
  let scene = null;
  let editor = null;
  let finish = 'cream';
  let grid = true;
  let disposed = false;
  let cameraRequested = false;
  let ladderPose = null;
  let playingRequest = false;
  let loadingAudio = false;
  let lastFrame = 0;
  let frameId = 0;
  let waveformDirty = true;
  let lastProgress = -1;
  let lastSource = '';
  let lastToneSignature = '';
  let lastTimingSignature = '';
  let lastOrderSignature = '';
  let draggedStage = null;
  let lastDynamicsError = null;
  let pendingCueNotice = null;
  let library = restoreLibrary(null);
  let editingSlot = null;
  let pendingPresetImport = null;
  let presetImportRequest = 0;
  const waveform = $('waveform');
  const waveContext = waveform.getContext('2d');
  const status = $('app-status');
  const cueButtons = [...document.querySelectorAll('[data-slot]')];
  const timingButtons = [...document.querySelectorAll('[data-bar-sync]')];
  const beatLights = [...document.querySelectorAll('.beat-lights i')];
  const presets = new Map(PRESETS.map(p => [p.id, p]));
  const setStatus = text => setText(status, text);

  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (saved) {
      if (presets.has(saved.a) && presets.has(saved.b)) engine.setPair(saved.a, saved.b);
      if (Number.isFinite(saved.morph)) engine.setMorph(clamp(saved.morph));
      engine.setMode(normalizeMode(saved.mode));
      if (Number.isFinite(saved.volume)) engine.setVolume(clamp(saved.volume));
      engine.setDynamics(normalizeDynamics(saved.dynamics));
      const restoredEffects = normalizeEffects(saved.effects, engine.presetA, engine.presetB);
      engine.setEffectParameters('a', restoredEffects.a);
      engine.setEffectParameters('b', restoredEffects.b);
      engine.setEffectOrder(normalizeOrder(saved.order));
      if (['cream', 'ink', 'sage'].includes(saved.finish)) finish = saved.finish;
      if (typeof saved.grid === 'boolean') grid = saved.grid;
      library = restoreLibrary(saved.library);
      if (Number.isInteger(saved.editingSlot) && saved.editingSlot >= 1 && saved.editingSlot <= 5
        && sameTone(getSlotTone(library, saved.editingSlot - 1), engine.getState())) editingSlot = saved.editingSlot;
      if (typeof saved.bankName === 'string') {
        try { $('bank-name').value = presetFileName(saved.bankName); } catch { /* Use the default name for obsolete saves. */ }
      }
      const active = Number.isInteger(saved.activeTone?.slot) ? getSlotTone(library, saved.activeTone.slot - 1) : library.presets.find(preset => preset.id === saved.activeTone?.id);
      if (active && sameTone(active, engine.getState())) {
        const slot = saved.activeTone.slot;
        engine.queueTone({ ...active, slot: Number.isInteger(slot) && slot >= 1 && slot <= 5 && library.slots[slot - 1] === active.id ? slot : null });
      }
    }
  } catch { /* Private browsing and storage quotas must not block the instrument. */ }

  function saveSettings() {
    const state = engine.getState();
    try {
      // Bar sync is an explicit choice for this visit, not a saved tone setting.
      localStorage.setItem(storageKey, JSON.stringify({ a: state.presetA, b: state.presetB, morph: state.morph, mode: state.mode, editingSlot, dynamics: state.dynamics, effects: state.effects, order: state.order, volume: state.volume, finish, grid, activeTone: state.tone ? { id: state.tone.id, slot: state.tone.slot } : null, library: serializeLibrary(library), bankName: $('bank-name').value }));
      return true;
    } catch { return false; }
  }

  function describeMorph(value) {
    if (value <= 0.005) return 'TONE A';
    if (value >= 0.995) return 'TONE B';
    return `${Math.round((1 - value) * 100)}A / ${Math.round(value * 100)}B`;
  }

  const findPreset = id => library.presets.find(preset => preset.id === id);
  const toneSignature = state => `${state.presetA}|${state.presetB}|${state.mode}|${state.morph}|${state.bypass}|${state.volume}|${state.tone?.id}|${state.tone?.slot}|${JSON.stringify([state.dynamics, state.effects, state.order])}`;
  function currentPreset(state) {
    const edited = editingSlot && getSlotTone(library, editingSlot - 1);
    if (edited && sameTone(edited, state)) return edited;
    const selected = findPreset(state.tone?.id);
    return selected && sameTone(selected, state) ? selected : library.presets.find(preset => sameTone(preset, state));
  }
  function currentSlot(state) {
    if (state.bypass) return 0;
    if (editingSlot && sameTone(getSlotTone(library, editingSlot - 1), state)) return editingSlot;
    const selected = currentPreset(state);
    if (!selected) return null;
    const slot = state.tone?.slot;
    if (slot && library.slots[slot - 1] === selected.id) return slot;
    const index = library.slots.indexOf(selected.id);
    return index >= 0 ? index + 1 : null;
  }
  function libraryDescription() {
    const preset = findPreset($('library-preset').value);
    if (preset) {
      const dynamics = normalizeDynamics(preset.dynamics);
      setText($('library-description'), `${normalizeMode(preset.mode) === 'single' ? presets.get(preset.presetA).name + ' · Single' : presets.get(preset.presetA).name + ' + ' + presets.get(preset.presetB).name + ' · Blend ' + Math.round((1 - preset.morph) * 100) + ' / ' + Math.round(preset.morph * 100)} · Gate ${dynamics.gate.enabled ? `${dynamics.gate.threshold} dB` : 'off'} · Comp ${dynamics.compressor.enabled ? `${dynamics.compressor.ratio}:1` : 'off'}${preset.factory ? ' · Factory sound' : ' · Your saved tone'}`);
    }
  }
  function syncLibrary(selectedId = $('library-preset').value || library.slots[0]) {
    const selects = [$('library-preset'), ...document.querySelectorAll('[data-assign-slot]')];
    for (const select of selects) {
      select.replaceChildren(...library.presets.map(preset => {
        const option = document.createElement('option');
        option.value = preset.id;
        option.textContent = preset.name + (preset.factory ? '' : ' · saved');
        return option;
      }));
      select.value = select.dataset.assignSlot ? library.slots[Number(select.dataset.assignSlot) - 1] : selectedId;
    }
    setText($('preset-count'), `${library.presets.length} sounds`);
    cueButtons.forEach(button => {
      const slot = Number(button.dataset.slot);
      const preset = getSlotTone(library, slot - 1);
      setText(button.querySelector('span'), preset.name);
      button.title = `${slot} · ${preset.name}`;
      setText(button.querySelector('[data-slot-mode]'), normalizeMode(preset.mode) === 'single' ? 'Single' : 'Blend');
    });
    libraryDescription();
  }

  function syncDynamics(state) {
    const dynamics = normalizeDynamics(state.dynamics);
    for (const effect of ['gate', 'compressor']) {
      const enabled = dynamics[effect].enabled;
      $(`${effect}-enabled`).setAttribute('aria-checked', String(enabled));
      setText($(`${effect}-enabled`).querySelector('span'), enabled ? 'On' : 'Off');
      $(`${effect}-card`).dataset.enabled = String(enabled);
      for (const input of $(`${effect}-controls`).querySelectorAll('input')) {
        const parameter = input.dataset.dynamics.split('.')[1];
        const value = dynamics[effect][parameter] * (input.dataset.unit === 'ms' ? 1000 : 1);
        input.value = Number(value.toFixed(3));
        input.disabled = !enabled;
        const number = Number(value.toFixed(1));
        const label = input.dataset.unit === 'ratio' ? `${number}:1` : `${number} ${input.dataset.unit}`;
        setText($(`${input.id}-value`), label);
        input.setAttribute('aria-valuetext', input.dataset.unit === 'ratio' ? `${number} to 1` : label);
      }
    }
    setText($('dynamics-note'), state.bypass ? 'Clean comparison is on. The gate, compressor, and tone effects are bypassed.' : 'Both travel with every saved preset. Clean comparison and a closed fist bypass the whole chain.');
  }

  function syncOrder(state) {
    const order = normalizeOrder(state.order);
    const signature = order.join('|');
    if (signature !== lastOrderSignature) {
      lastOrderSignature = signature;
      $('effect-order').replaceChildren(...order.map((id, index) => {
        const stage = EFFECT_STAGES.find(item => item.id === id);
        const row = document.createElement('li');
        row.draggable = true; row.dataset.stage = id;
        const number = document.createElement('span'); number.className = 'order-number'; number.textContent = index + 1; number.setAttribute('aria-hidden', 'true');
        const name = document.createElement('strong'); name.textContent = stage.label;
        const moves = document.createElement('div'); moves.className = 'order-moves';
        for (const [offset, label] of [[-1, 'Earlier'], [1, 'Later']]) {
          const button = document.createElement('button'); button.type = 'button'; button.dataset.move = offset; button.textContent = label;
          button.setAttribute('aria-label', `Move ${stage.label.toLowerCase()} ${label.toLowerCase()}`);
          button.disabled = index + offset < 0 || index + offset >= order.length;
          moves.append(button);
        }
        row.append(number, name, moves); return row;
      }));
    }
    const afterDelay = order.indexOf('gate') > order.indexOf('delay');
    const afterReverb = order.indexOf('gate') > order.indexOf('reverb');
    setText($('order-hint'), !state.dynamics.gate.enabled ? 'The gate is off. Enable it below to hear its position in the chain.'
      : afterDelay && afterReverb ? 'Gate after delay and reverb: raise its threshold and shorten its release to chop the tails.'
      : afterDelay || afterReverb ? `Gate after ${afterDelay ? 'delay' : 'reverb'}: its threshold can cut that effect’s tail.`
      : 'Gate before delay and reverb: it cleans the input while the tails can ring out.');
  }

  function syncTiming(state) {
    const signature = `${state.quantize}|${state.playing}|${state.bpm}|${state.source.tempoApproximate}`;
    if (signature === lastTimingSignature) return;
    lastTimingSignature = signature;
    for (const button of timingButtons) {
      button.setAttribute('aria-checked', String(state.quantize));
      setText(button.querySelector('span'), state.quantize ? 'On' : 'Off');
    }
    const tempo = `${state.source.tempoApproximate ? '≈' : ''}${state.bpm} BPM`;
    const help = !state.quantize ? 'Presets change immediately. Enable to wait for beat 1.'
      : !state.bpm ? 'Set a BPM in Loop to sync. Until then, presets change immediately.'
      : state.playing ? `Changes wait for beat 1 · ${tempo}.`
      : `Syncs to beat 1 while playing · ${tempo}. Changes are immediate while paused.`;
    setText($('cue-mode'), help);
    setText($('camera-timing-help'), help);
  }

  function settleEditingSlot(state = engine.getState()) {
    // An audio-clock recall can settle between animation frames. Read its slot
    // before any user edit so a delayed cue cannot write to the previous tab.
    if (state.tone) editingSlot = state.tone.slot && library.slots[state.tone.slot - 1] === state.tone.id ? state.tone.slot : null;
  }
  function rememberEdits() {
    if (editingSlot) {
      library = updateSlotTone(library, editingSlot - 1, engine.getState());
      syncLibrary();
    }
  }
  function syncControls(state = engine.getState()) {
    settleEditingSlot(state);
    for (const side of ['a', 'b']) {
      const preset = presets.get(side === 'a' ? state.presetA : state.presetB);
      setText($(`morph-${side}-name`), preset.name);
    }
    const single = state.mode === 'single';
    $('blend-controls').hidden = single;
    document.querySelectorAll('[data-tone-mode]').forEach(button => {
      const selected = button.dataset.toneMode === state.mode;
      button.setAttribute('aria-checked', String(selected)); button.tabIndex = selected ? 0 : -1;
    });
    setText($('mode-help'), single ? 'One sound, with its own effect settings. Tone B and the blend are kept for later.' : 'Blend two sounds with the orange slider. Each side has its own effect settings.');
    const edited = editingSlot && getSlotTone(library, editingSlot - 1);
    setText($('workspace-name'), edited ? `${editingSlot} · ${edited.name}` : 'Current sound');
    setText($('workspace-status'), edited ? 'Changes are kept in this preset tab.' : 'Choose a preset tab to edit its saved sound. Your current sound stays available here.');
    $('preset-workspace').setAttribute('aria-labelledby', edited ? `preset-tab-${editingSlot}` : 'workspace-name');
    for (const button of cueButtons) {
      const selected = Number(button.dataset.slot) === editingSlot;
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected || (!editingSlot && button.dataset.slot === '1') ? 0 : -1;
      button.classList.toggle('selected', selected);
    }
    const percent = Math.round(state.morph * 100);
    $('morph').value = percent;
    $('morph').setAttribute('aria-valuetext', `${100 - percent} percent Tone A, ${percent} percent Tone B`);
    setText($('morph-value'), `${100 - percent} / ${percent}`);
    $('volume').value = Math.round(state.volume * 100);
    setText($('volume-value'), `${Math.round(state.volume * 100)}%`);
    $('bypass').setAttribute('aria-pressed', String(state.bypass));
    setText($('bypass-label'), state.bypass ? 'Effects off · dry signal' : 'Compare clean');
    syncTiming(state);
    for (const button of document.querySelectorAll('[data-finish]')) {
      const selected = button.dataset.finish === finish;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    }
    $('grid-toggle').setAttribute('aria-pressed', String(grid));
    syncDynamics(state);
    syncOrder(state);
    editor?.sync(state);
    lastToneSignature = toneSignature(state);
  }

  function morphTo(value) {
    settleEditingSlot();
    if (engine.getState().mode === 'single') return;
    if (engine.getState().bypass) engine.setBypass(false);
    engine.setMorph(clamp(value));
    rememberEdits();
    syncControls();
    saveSettings();
  }

  function cueTone(preset, slot = null) {
    if (!preset) return;
    const pending = engine.queueTone({ ...preset, slot });
    if (!pending) editingSlot = slot;
    pendingCueNotice = pending ? `${preset.name} is waiting for beat 1.` : null;
    setStatus(pendingCueNotice || `${preset.name} selected.`);
    syncControls();
    saveSettings();
  }
  function cueSlot(slot) {
    if (Number.isInteger(slot) && slot >= 1 && slot <= 5) cueTone(getSlotTone(library, slot - 1), slot);
  }
  function effectsOff() {
    engine.setBypass(true);
    syncControls();
    setStatus('Effects off. Dry signal; the loop keeps its place.');
  }

  function changeEffect(side, settings) {
    settleEditingSlot();
    engine.setEffectParameters(side, settings);
    engine.setBypass(false);
    rememberEdits(); syncControls(); saveSettings(); setStatus('');
  }
  function changeModel(side, id) {
    settleEditingSlot();
    const state = engine.getState();
    engine.setPair(side === 'a' ? id : state.presetA, side === 'b' ? id : state.presetB);
    engine.setBypass(false);
    rememberEdits(); syncControls(); saveSettings(); setStatus('');
  }
  function changeOrder(order, moved = null) {
    settleEditingSlot();
    engine.setEffectOrder(order);
    engine.setBypass(false);
    rememberEdits(); syncControls(); saveSettings();
    const name = EFFECT_STAGES.find(item => item.id === moved)?.label;
    const message = name ? `${name} is now stage ${order.indexOf(moved) + 1} of ${order.length}.` : 'Signal order reset.';
    setText($('order-status'), message); setStatus(message);
  }

  editor = createEffectEditor({
    getState: () => engine.getState(), onChange: changeEffect, onModel: changeModel,
    onPitchMonitor: side => engine.setPitchMonitorSide(side), getPitchReading: side => engine.getPitchReading(side),
    onReset: side => { settleEditingSlot(); engine.resetEffectParameters(side); engine.setBypass(false); rememberEdits(); syncControls(); saveSettings(); setStatus(`Tone ${side.toUpperCase()} restored to its starting settings.`); },
    onPlay: togglePlayback,
    onSave: () => { selectPanel($('tab-presets')); $('preset-name').focus(); },
    onOrder: () => { selectPanel($('tab-tone')); $('preset-dynamics').open = true; $('reset-order').focus(); },
  });

  const camera = createGestureCamera({
    video: $('camera-video'),
    canvas: $('camera-overlay'),
    onLadder: pose => {
      ladderPose = pose;
      engine.performLadder(pose);
    },
    onGesture: number => {
      if (number === 0) effectsOff();
      else if (number >= 1 && number <= 5) cueSlot(number);
    },
    onStatus: ({ state, message }) => {
      const active = state === 'ready' || state === 'tracking';
      if (state === 'off' || state === 'error') cameraRequested = false;
      $('camera-placeholder').hidden = active;
      $('camera-placeholder').querySelector('span').textContent = state === 'loading' ? 'Getting the camera ready…' : state === 'error' ? 'Camera unavailable' : 'Camera is off';
      $('camera-status').dataset.error = String(state === 'error');
      setText($('camera-status'), message || 'Frames stay on your device. No recording or uploads.');
      setText($('camera-toggle').querySelector('span'), state === 'loading' ? 'Cancel camera' : active ? 'Turn camera off' : 'Enable camera');
      $('camera-toggle').setAttribute('aria-pressed', String(active || state === 'loading'));
      if (!active) {
        $('gesture-badge').hidden = true;
        $('gesture-progress').style.width = '0%';
      }
    },
    onProgress: ({ gesture, progress }) => {
      $('gesture-progress').style.width = `${Math.round(clamp(progress) * 100)}%`;
      $('gesture-badge').hidden = gesture == null;
      if (gesture === 0) setText($('gesture-badge'), 'Closed fist · effects off');
      else if (gesture >= 1 && gesture <= 5) setText($('gesture-badge'), `${gesture} · ${findPreset(library.slots[gesture - 1]).name}`);
    },
  });

  function syncTrack(state) {
    const signature = `${state.source.kind}|${state.source.id}|${state.source.title}|${state.bpm}|${state.source.tempoApproximate}|${state.duration}|${state.quantize}`;
    if (signature === lastSource) return;
    lastSource = signature;
    const isDemo = state.source.kind === 'demo';
    const isRecording = state.source.kind === 'recording';
    const isFeatured = isRecording && state.source.id === FEATURED_RECORDING.id;
    setText($('track-title'), state.source.title);
    const tempoText = state.bpm ? `${state.source.tempoApproximate ? '≈' : ''}${state.bpm} BPM` : '';
    setText($('track-credit'), isDemo ? `Synthesized demo · ${tempoText} · 4 bars` : isRecording ? `${state.source.artist} · ${tempoText || 'Guitar stem'}` : `Local audio · ${tempoText || 'Set BPM for bar sync'}`);
    $('demo-loop').classList.toggle('selected', isDemo);
    $('demo-loop').setAttribute('aria-pressed', String(isDemo));
    $('recorded-loop').classList.toggle('selected', isFeatured);
    $('recorded-loop').setAttribute('aria-pressed', String(isFeatured));
    setText($('recorded-loop-credit'), `${FEATURED_RECORDING.artist} · ${FEATURED_RECORDING.duration} sec guitar stem`);
    $('recorded-timing').hidden = !isFeatured;
    setText($('recorded-timing'), `Pickup on 3 &${tempoText ? ` · ${tempoText}` : ''}. ${state.quantize && state.bpm ? 'Bar sync is on: presets wait for beat 1 while playing.' : 'Presets change immediately.'}`);
    $('local-tempo').hidden = isDemo;
    $('tempo').value = state.bpm || '';
    setText($('tempo-help'), isFeatured ? 'The first played note anchors the count at 3 &. BPM sets echo timing and optional bar sync, without changing playback speed. Enable “On the next bar” in Tone or Camera to sync presets.' : 'BPM sets echo timing and optional bar sync, without changing playback speed. Enable “On the next bar” in Tone or Camera to sync presets. Use a seamless 4/4 loop that begins on beat one.');
    $('waveform').setAttribute('aria-label', `${state.source.title}, ${durationLabel(state.duration)} loop. Orange marks playback progress.`);
    // Only verified, explicitly supplied track URLs become outbound song links.
    let songUrl = null;
    try {
      const parsed = new URL(state.source.spotifyUrl);
      if (parsed.protocol === 'https:' && parsed.hostname === 'open.spotify.com' && /^\/track\/[A-Za-z0-9]+/.test(parsed.pathname)) songUrl = parsed.href;
    } catch { /* The built-in demo and local files have no song link. */ }
    for (const id of ['spotify-link', 'track-song-link']) {
      $(id).hidden = !songUrl;
      if (songUrl) {
        $(id).href = songUrl;
        $(id).setAttribute('aria-label', `Listen to ${state.source.title} by ${state.source.artist} on Spotify`);
      } else { $(id).removeAttribute('href'); $(id).removeAttribute('aria-label'); }
    }
    waveformDirty = true;
  }

  function drawWaveform(progress) {
    if (!waveContext) return;
    const rect = waveform.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.round(rect.width * dpr), height = Math.round(rect.height * dpr);
    if (waveform.width !== width || waveform.height !== height) { waveform.width = width; waveform.height = height; }
    waveContext.clearRect(0, 0, width, height);
    const data = engine.getWaveform();
    let peak = 0.01;
    for (const value of data) peak = Math.max(peak, value);
    const spacing = width / data.length;
    const thickness = Math.max(1, spacing * 0.52);
    for (let index = 0; index < data.length; index++) {
      const barHeight = Math.max(2 * dpr, data[index] / peak * height * 0.86);
      waveContext.fillStyle = index / data.length < progress ? '#d25d31' : '#aebba0';
      waveContext.fillRect(index * spacing, (height - barHeight) / 2, thickness, barHeight);
    }
    $('waveform-playhead').style.left = `${progress * 100}%`;
    lastProgress = progress;
    waveformDirty = false;
  }

  function render(now = 0) {
    if (disposed) return;
    frameId = requestAnimationFrame(render);
    if (now - lastFrame < 30) return;
    lastFrame = now;
    const state = engine.getState();
    if (state.dynamicsError !== lastDynamicsError) {
      if (state.dynamicsError) setStatus(state.dynamicsError);
      else if (status.textContent === lastDynamicsError) setStatus('');
      lastDynamicsError = state.dynamicsError;
    }
    if (toneSignature(state) !== lastToneSignature) { syncControls(state); saveSettings(); }
    if (pendingCueNotice && !state.queued) {
      if (status.textContent === pendingCueNotice) setStatus(state.bypass ? 'Effects off.' : `${currentPreset(state)?.name || 'Updated tone'} selected.`);
      pendingCueNotice = null;
    }
    syncTrack(state);
    syncTiming(state);
    editor.sync(state);
    const slot = currentSlot(state);
    const handControl = $('camera-mode').value === 'ladder';
    const ladderOn = state.effects.a.ladderEnabled || (state.mode === 'blend' && state.effects.b.ladderEnabled);
    const gesture = handControl && ladderOn && !state.queued && state.playing && !state.bypass ? ladderPose : null;
    if (handControl) {
      const mix = state.mode === 'blend' && gesture ? ' · ' + describeMorph(gesture.morph) : '';
      setText($('ladder-live'), !ladderOn ? 'Choose Ladder Drive or enable Ladder filter in Tone.'
        : state.bypass ? 'Leave clean comparison to hear the filter.'
        : !state.playing ? 'Press Play to hear the filter.'
        : state.queued ? 'Waiting for the next sound.'
        : gesture ? Math.round(gesture.cutoff) + ' Hz · Resonance ' + Math.round(gesture.resonance * 100) + '%' + mix
        : 'Using your tone settings.');
    }
    scene?.update({ ...state, morph: gesture && state.mode === 'blend' ? gesture.morph : effectiveMorph(state), presetSlot: slot, queuedPresetSlot: state.queued?.tone?.slot ?? null, queuedMorph: state.queued?.morph ?? null });
    const isPlaying = state.playing;
    $('audio-state').dataset.playing = String(isPlaying);
    const startingAudio = playingRequest && !isPlaying;
    setText($('audio-state'), state.loadingSource ? 'Loading riff…' : isPlaying ? state.bypass ? 'Playing clean' : 'Playing' : startingAudio ? 'Starting audio…' : state.currentTime > 0 ? 'Paused' : 'Ready when you are');
    setText($('play-label'), startingAudio ? 'Loading…' : isPlaying ? 'Pause' : 'Play riff');
    $('play-toggle').setAttribute('aria-label', startingAudio ? 'Loading riff' : isPlaying ? 'Pause riff' : 'Play riff');
    $('play-toggle').setAttribute('aria-busy', String(startingAudio));
    $('play-toggle').querySelector('.play-glyph').hidden = isPlaying;
    $('play-toggle').querySelector('.pause-glyph').hidden = !isPlaying;
    setText($('position'), `${timeLabel(state.currentTime)} / ${durationLabel(state.duration)}`);
    setText($('now-tone'), state.bypass ? 'DRY' : currentPreset(state)?.name || (state.mode === 'single' ? 'SINGLE' : describeMorph(state.morph)));
    setText($('next-tone'), state.queued ? `${state.queued.tone?.name || describeMorph(state.queued.morph)} · ${state.queued.countdown.toFixed(1)}s` : '—');
    $('camera-cue').hidden = !state.queued;
    if (state.queued) setText($('camera-cue'), `Next: ${state.queued.tone?.name || describeMorph(state.queued.morph)} · in ${state.queued.countdown.toFixed(1)}s`);
    $('cancel-cue').hidden = !state.queued;
    for (const button of cueButtons) {
      const value = Number(button.dataset.slot);
      button.dataset.playing = String(!state.bypass && slot === value);
      button.dataset.queued = String(state.queued?.tone?.slot === value);
    }
    beatLights.forEach((lamp, index) => lamp.classList.toggle('active', isPlaying && state.beat === index + 1));
    if (waveformDirty || Math.abs(state.progress - lastProgress) > 0.002) drawWaveform(state.progress);
  }

  async function togglePlayback() {
    if (playingRequest || loadingAudio) return;
    if (engine.getState().playing) { engine.pause(); setStatus(''); return; }
    playingRequest = true;
    try {
      // This call resumes audio synchronously inside the user's click/key event.
      const playing = engine.play();
      $('play-toggle').disabled = true;
      const started = await playing;
      if (started) setStatus('');
    } catch (error) { setStatus(error.message || 'The audio could not start. Tap Play to try again.'); }
    finally { playingRequest = false; $('play-toggle').disabled = loadingAudio; }
  }

  $('play-toggle').addEventListener('click', togglePlayback);
  $('morph').addEventListener('input', event => morphTo(event.target.value / 100));
  $('volume').addEventListener('input', event => { engine.setVolume(event.target.value / 100); syncControls(); saveSettings(); });
  $('bypass').addEventListener('click', () => { engine.setBypass(!engine.getState().bypass); syncControls(); setStatus(''); });
  $('reset-tone').addEventListener('click', () => { settleEditingSlot(); engine.setPair('warm', 'space'); engine.resetEffectParameters('a'); engine.resetEffectParameters('b'); engine.setBypass(false); engine.setMorph(0.5); rememberEdits(); syncControls(); saveSettings(); setStatus(engine.getState().mode === 'single' ? 'Single sound reset to Warm room.' : 'Tone blend and effect settings reset to Warm room + Orbit.'); });
  function changeDynamics(settings) {
    settleEditingSlot();
    engine.setDynamics(settings);
    engine.setBypass(false);
    rememberEdits(); syncControls(); saveSettings(); setStatus('');
  }
  for (const effect of ['gate', 'compressor']) $(`${effect}-enabled`).addEventListener('click', () => {
    changeDynamics({ [effect]: { enabled: !engine.getState().dynamics[effect].enabled } });
  });
  document.querySelectorAll('[data-dynamics]').forEach(input => input.addEventListener('input', () => {
    const [effect, parameter] = input.dataset.dynamics.split('.');
    const value = Number(input.value) / (input.dataset.unit === 'ms' ? 1000 : 1);
    changeDynamics({ [effect]: { [parameter]: value } });
  }));
  $('reset-dynamics').addEventListener('click', () => { changeDynamics(DEFAULT_DYNAMICS); setStatus('Compressor and noise gate reset.'); });
  $('reset-order').addEventListener('click', () => changeOrder([...DEFAULT_ORDER]));
  $('effect-order').addEventListener('click', event => {
    const button = event.target.closest('[data-move]');
    if (!button || button.disabled) return;
    const id = button.closest('[data-stage]').dataset.stage;
    const order = normalizeOrder(engine.getState().order);
    const from = order.indexOf(id), to = from + Number(button.dataset.move);
    if (to < 0 || to >= order.length) return;
    order.splice(from, 1); order.splice(to, 0, id);
    const direction = button.dataset.move;
    changeOrder(order, id);
    const row = $('effect-order').querySelector(`[data-stage="${id}"]`);
    const next = row.querySelector(`[data-move="${direction}"]:not(:disabled)`) || row.querySelector('button:not(:disabled)');
    next?.focus({ preventScroll: true });
  });
  $('effect-order').addEventListener('dragstart', event => {
    const row = event.target.closest('[data-stage]');
    if (!row) return;
    draggedStage = row.dataset.stage;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', draggedStage);
    row.classList.add('dragging');
  });
  $('effect-order').addEventListener('dragover', event => {
    if (!draggedStage || !event.target.closest('[data-stage]')) return;
    event.preventDefault(); event.dataTransfer.dropEffect = 'move';
  });
  $('effect-order').addEventListener('drop', event => {
    const target = event.target.closest('[data-stage]');
    if (!draggedStage || !target) return;
    event.preventDefault();
    const id = draggedStage; draggedStage = null;
    const order = normalizeOrder(engine.getState().order);
    const from = order.indexOf(id), to = order.indexOf(target.dataset.stage);
    if (from === to) return;
    order.splice(from, 1); order.splice(to, 0, id); changeOrder(order, id);
  });
  $('effect-order').addEventListener('dragend', () => { draggedStage = null; $('effect-order').querySelector('.dragging')?.classList.remove('dragging'); });
  cueButtons.forEach((button, index) => {
    button.addEventListener('click', () => cueSlot(Number(button.dataset.slot)));
    button.addEventListener('keydown', event => {
      let next = index;
      if (event.key === 'ArrowRight') next = (index + 1) % 5;
      else if (event.key === 'ArrowLeft') next = (index + 4) % 5;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = 4;
      else return;
      event.preventDefault(); cueSlot(next + 1); cueButtons[next].focus({ preventScroll: true });
    });
  });
  const modeButtons = [...document.querySelectorAll('[data-tone-mode]')];
  function changeMode(mode) {
    settleEditingSlot(); engine.setMode(mode); engine.setBypass(false);
    rememberEdits(); syncControls(); saveSettings();
    setStatus(mode === 'single' ? 'Single sound. Tone B and your blend are kept for later.' : 'Blend restored. Customize either side.');
  }
  modeButtons.forEach(button => {
    button.addEventListener('click', () => changeMode(button.dataset.toneMode));
    button.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? modeButtons[0] : event.key === 'End' ? modeButtons[1] : modeButtons.find(item => item !== button);
      changeMode(next.dataset.toneMode); next.focus({ preventScroll: true });
    });
  });
  timingButtons.forEach(button => button.addEventListener('click', () => {
    const previous = engine.getState();
    engine.setQuantize(!previous.quantize);
    pendingCueNotice = null;
    const state = engine.getState();
    syncControls(state); syncTrack(state); saveSettings();
    setStatus(state.quantize
      ? state.bpm ? 'On the next bar is on. Presets will wait for beat 1 while playing.' : 'On the next bar is on. Set a BPM in Loop to start syncing presets.'
      : previous.queued ? 'Waiting sound applied. Presets now change immediately.' : 'Presets now change immediately.');
  }));
  $('library-preset').addEventListener('change', libraryDescription);
  $('load-preset').addEventListener('click', () => cueTone(findPreset($('library-preset').value)));
  $('save-preset').addEventListener('click', () => {
    let name;
    try { name = presetFileName($('preset-name').value); }
    catch (error) { setStatus(error.message); $('preset-name').focus(); return; }
    const state = engine.getState();
    if (state.bypass) { setStatus('Turn clean comparison off before saving this tone.'); return; }
    const id = `user-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
    const preset = { id, name, presetA: state.presetA, presetB: state.presetB, morph: state.morph, mode: state.mode, dynamics: normalizeDynamics(state.dynamics), effects: normalizeEffects(state.effects, state.presetA, state.presetB), order: normalizeOrder(state.order), factory: false };
    library.presets.push(preset);
    syncLibrary(id);
    $('preset-name').value = '';
    const saved = saveSettings();
    setStatus(saved ? `${preset.name} saved to your library. Assign it to any of the five slots below.` : `${preset.name} is available for this visit. This browser could not persist the library.`);
  });
  document.querySelectorAll('[data-assign-slot]').forEach(select => select.addEventListener('change', () => {
    const slot = Number(select.dataset.assignSlot);
    if (!findPreset(select.value)) return;
    if (engine.getState().queued?.tone?.slot === slot) engine.cancelQueued();
    library.slots[slot - 1] = select.value;
    library.slotEdits[slot - 1] = null;
    if (editingSlot === slot) { editingSlot = null; engine.tone = null; }
    syncLibrary(); syncControls();
    const saved = saveSettings();
    setStatus(`${findPreset(select.value).name} assigned to slot ${slot}.${saved ? '' : ' This assignment is available for this visit only.'}`);
  }));
  $('reset-slots').addEventListener('click', () => {
    engine.cancelQueued();
    library.slots = [...DEFAULT_SLOTS];
    library.slotEdits = Array(5).fill(null); editingSlot = null; engine.tone = null;
    syncLibrary(); syncControls(); saveSettings();
    setStatus('Five slots restored. Your saved sounds stay in the library.');
  });
  const fileStatus = (message, error = false) => {
    setText($('preset-file-status'), message);
    $('preset-file-status').dataset.error = String(error);
  };
  function downloadPresetFile(document) {
    const text = writePresetFile(document);
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }));
    const link = window.document.createElement('a');
    link.href = url; link.download = presetDownloadName(document);
    window.document.body.append(link);
    link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30000);
    fileStatus((document.kind === 'bank' ? 'Five-slot bank' : 'Current tone') + ' downloaded: ' + link.download);
  }
  $('export-tone').addEventListener('click', () => {
    try {
      const state = engine.getState();
      const enteredName = $('preset-name').value;
      const name = enteredName.trim() ? enteredName : currentPreset(state)?.name || 'My sound';
      downloadPresetFile(createPresetDocument(state, name));
    } catch (error) { fileStatus(error.message || 'This tone could not be exported.', true); }
  });
  $('export-bank').addEventListener('click', () => {
    try { downloadPresetFile(createBankDocument(library, $('bank-name').value)); }
    catch (error) { fileStatus(error.message || 'This bank could not be exported.', true); }
  });
  $('bank-name').addEventListener('change', () => saveSettings());
  function closeImportPreview() {
    pendingPresetImport = null;
    $('preset-import-preview').hidden = true;
    $('preset-file').value = '';
  }
  $('import-preset-file').addEventListener('click', () => $('preset-file').click());
  $('preset-file').addEventListener('change', async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    const request = ++presetImportRequest;
    closeImportPreview();
    $('import-preset-file').disabled = true;
    fileStatus('Reading ' + file.name + ' on this device…');
    try {
      if (file.size <= 0 || file.size > MAX_PRESET_FILE_BYTES) throw new Error('Choose a preset or bank file smaller than 128 KiB.');
      const bytes = await file.arrayBuffer();
      if (disposed || request !== presetImportRequest) return;
      if (bytes.byteLength > MAX_PRESET_FILE_BYTES) throw new Error('This file exceeds 128 KiB.');
      // Preserve a BOM for strict rejection; never silently repair invalid UTF-8.
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      const imported = parsePresetFile(text);
      pendingPresetImport = imported;
      setText($('preset-import-title'), imported.name);
      setText($('preset-import-summary'), (imported.kind === 'bank' ? 'Five-slot bank' : 'One sound') + ' · ' + presetOriginLabel(imported.origin));
      $('preset-import-tones').replaceChildren(...imported.tones.map((tone, index) => {
        const item = document.createElement('li');
        item.textContent = (imported.kind === 'bank' ? (index + 1) + ' · ' : '') + tone.name;
        return item;
      }));
      setText($('preset-import-detail'), imported.kind === 'bank'
        ? 'Replace the five slot assignments. Existing library sounds stay, and your current sound keeps playing.'
        : 'Add this sound to your library. Load it when you are ready to hear it.');
      setText($('apply-preset-import'), imported.kind === 'bank' ? 'Replace five slots' : 'Add tone to library');
      $('preset-import-preview').hidden = false;
      fileStatus('Ready to import. Review the file before applying.');
      $('apply-preset-import').focus();
    } catch (error) {
      if (!disposed && request === presetImportRequest) {
        closeImportPreview();
        fileStatus(error.message || 'This file could not be read as UTF-8 JSON.', true);
      }
    } finally {
      if (!disposed && request === presetImportRequest) $('import-preset-file').disabled = false;
    }
  });
  $('cancel-preset-import').addEventListener('click', () => {
    ++presetImportRequest; closeImportPreview();
    $('import-preset-file').disabled = false;
    fileStatus('Import canceled. Your sounds and slots are unchanged.');
    $('import-preset-file').focus();
  });
  $('apply-preset-import').addEventListener('click', () => {
    if (!pendingPresetImport) return;
    try {
      // Construct and validate the complete replacement before mutating state.
      const importedDocument = pendingPresetImport;
      const result = importPresetDocument(library, importedDocument);
      if (importedDocument.kind === 'bank') { engine.cancelQueued(); pendingCueNotice = null; editingSlot = null; engine.tone = null; }
      library = result.library;
      if (importedDocument.kind === 'bank') $('bank-name').value = importedDocument.name;
      syncLibrary(result.imported[0].id); syncControls();
      const saved = saveSettings();
      closeImportPreview();
      fileStatus((importedDocument.kind === 'bank' ? 'Five slots imported. ' : 'Tone added to your library. ')
        + (saved ? '' : 'This browser could not save the change for your next visit. ')
        + 'Choose a slot or Load tone when you are ready to play it.');
      $('library-preset').focus();
    } catch (error) { fileStatus(error.message || 'That file could not be imported.', true); }
  });
  $('cancel-cue').addEventListener('click', () => { engine.cancelQueued(); setStatus('Queued change canceled.'); });
  $('recorded-loop').addEventListener('click', () => { engine.useRecording(FEATURED_RECORDING); syncControls(); syncTrack(engine.getState()); setStatus(`${FEATURED_RECORDING.title} is ready. Tap Play when you are.`); });
  $('demo-loop').addEventListener('click', () => { engine.useDemo(); syncControls(); syncTrack(engine.getState()); setStatus('Demo riff ready. Tap Play when you are.'); });
  $('audio-file').addEventListener('change', async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    loadingAudio = true;
    $('play-toggle').disabled = true;
    $('demo-loop').disabled = true;
    $('recorded-loop').disabled = true;
    $('audio-file').disabled = true;
    setStatus(`Opening ${file.name} on your device…`);
    try {
      const loaded = await engine.loadFile(file);
      if (loaded) { syncTrack(engine.getState()); syncControls(); setStatus('Your loop is ready. Press Play. Set BPM and enable “On the next bar” if you want synced preset changes.'); }
    } catch (error) { setStatus(error.message || 'That audio could not be opened. Try a short WAV or MP3 loop.'); }
    finally {
      loadingAudio = false;
      $('play-toggle').disabled = playingRequest;
      $('demo-loop').disabled = false;
      $('recorded-loop').disabled = false;
      $('audio-file').disabled = false;
      event.target.value = '';
    }
  });
  $('tempo').addEventListener('change', event => {
    try {
      engine.setTempo(event.target.value === '' ? null : Number(event.target.value));
      event.target.setCustomValidity('');
      syncControls();
      setStatus(event.target.value ? engine.getState().quantize ? 'Tempo set. Presets sync to beat 1 while playing. Playback speed stays the same.' : 'Tempo set for echo timing. Presets still change immediately; enable “On the next bar” to sync them.' : 'Tempo cleared. Presets change immediately.');
    } catch (error) { event.target.setCustomValidity(error.message); event.target.reportValidity(); setStatus(error.message); }
  });
  $('camera-mode').value = 'slots';
  $('camera-mode').addEventListener('change', () => {
    const ladder = $('camera-mode').value === 'ladder';
    $('camera-slots-help').hidden = $('camera-slot-guide').hidden = ladder;
    $('camera-ladder-help').hidden = !ladder;
    camera.setLadderMode(ladder);
  });
  $('camera-toggle').addEventListener('click', async () => {
    if (cameraRequested || camera.active) { cameraRequested = false; camera.stop(); return; }
    cameraRequested = true;
    try { await camera.start(); }
    catch (error) { cameraRequested = false; camera.stop(); setText($('camera-status'), error.message || 'Camera is unavailable. The tone buttons still work.'); }
  });
  document.querySelectorAll('[data-finish]').forEach(button => button.addEventListener('click', () => { finish = button.dataset.finish; scene?.setAppearance(finish); syncControls(); saveSettings(); }));
  document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => {
    scene?.setView(button.dataset.view);
    document.querySelectorAll('[data-view]').forEach(item => { const selected = item === button; item.classList.toggle('selected', selected); item.setAttribute('aria-pressed', String(selected)); });
  }));
  $('grid-toggle').addEventListener('click', () => { grid = !grid; scene?.setGrid(grid); syncControls(); saveSettings(); });

  const tabs = [...document.querySelectorAll('[data-panel]')];
  function selectPanel(button, focus = false) {
    tabs.forEach(tab => {
      const selected = tab === button;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      $(`panel-${tab.dataset.panel}`).hidden = !selected;
    });
    document.querySelector('.panel-scroll').scrollTop = 0;
    editor.sync();
    if (focus) button.focus();
  }
  $('arrange-presets').addEventListener('click', () => selectPanel($('tab-presets'), true));
  tabs.forEach(button => {
    button.addEventListener('click', () => selectPanel(button));
    button.addEventListener('keydown', event => {
      let index = tabs.indexOf(button);
      if (event.key === 'ArrowRight') index = (index + 1) % tabs.length;
      else if (event.key === 'ArrowLeft') index = (index + tabs.length - 1) % tabs.length;
      else if (event.key === 'Home') index = 0;
      else if (event.key === 'End') index = tabs.length - 1;
      else return;
      event.preventDefault(); selectPanel(tabs[index], true);
    });
  });
  document.addEventListener('keydown', event => {
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.target.closest('input,select,textarea,[contenteditable="true"]')) return;
    if (['1', '2', '3', '4', '5'].includes(event.key)) { event.preventDefault(); cueSlot(Number(event.key)); }
    else if (event.key === '0') { event.preventDefault(); effectsOff(); }
    else if (event.key.toLowerCase() === 'c') { event.preventDefault(); engine.setBypass(!engine.getState().bypass); syncControls(); }
    else if (event.code === 'Space' && !event.target.closest('button,a,summary')) { event.preventDefault(); togglePlayback(); }
    else if (event.key === 'Escape' && engine.getState().queued) { engine.cancelQueued(); setStatus('Queued change canceled.'); }
  });

  const waveObserver = new ResizeObserver(() => { waveformDirty = true; });
  waveObserver.observe(waveform);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { engine.pause(); cameraRequested = false; camera.stop(); cancelAnimationFrame(frameId); }
    else if (!disposed) { lastFrame = 0; frameId = requestAnimationFrame(render); }
  });
  window.addEventListener('pagehide', event => {
    ++presetImportRequest; closeImportPreview(); $('import-preset-file').disabled = false;
    engine.pause(); cameraRequested = false; camera.stop();
    if (!event.persisted) { disposed = true; cancelAnimationFrame(frameId); waveObserver.disconnect(); camera.dispose(); editor.dispose(); scene?.dispose(); engine.dispose(); }
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted && !disposed) {
      engine.cancelQueued();
      engine.setQuantize(false);
      pendingCueNotice = null;
      syncControls(); syncTrack(engine.getState()); setStatus('');
      cancelAnimationFrame(frameId); lastFrame = 0; frameId = requestAnimationFrame(render);
    }
  });

  syncLibrary(); syncControls(); syncTrack(engine.getState());
  $('play-toggle').disabled = false;
  frameId = requestAnimationFrame(render);
  try {
    const { createAmpScene } = await import('./scene.js');
    const created = await createAmpScene($('amp-viewport'), {
      onMorph: morphTo,
      onVolume: value => { engine.setVolume(value); syncControls(); saveSettings(); },
      onSelectPreset: index => cueSlot(index + 1),
    });
    if (disposed) { created.dispose(); return; }
    scene = created;
    scene.setAppearance(finish);
    scene.setGrid(grid);
    $('scene-loading').hidden = true;
    if (scene.renderer === '2d') {
      setText($('scene-help'), 'Illustrated view · Sound and controls are ready');
      document.querySelector('[data-view="perspective"]').textContent = 'Illustration';
    }
  } catch (error) {
    $('scene-loading').hidden = true;
    const image = document.createElement('img');
    image.src = 'https://enormousbrain.com/lil-bot/assets/amp-family.webp';
    image.alt = 'QUAD, DUO, and SUB amp concepts. Sound controls are available beside this illustration.';
    image.style.cssText = 'width:100%;height:100%;object-fit:contain';
    $('amp-viewport').replaceChildren(image);
    setText($('scene-help'), 'The 3D view could not load. Sound controls still work.');
    for (const button of document.querySelectorAll('[data-view],[data-finish],#grid-toggle')) button.disabled = true;
    console.warn('Amp scene unavailable:', error);
  }
}

boot().catch(error => {
  $('scene-loading').hidden = true;
  $('app-status').textContent = `The playground could not start. Reload to try again. ${error.message || ''}`;
  console.error('Amp playground startup:', error);
});
