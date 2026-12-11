import {notesFile,parseNotesFile,monophonic} from './workspace.js';
import { LOW, HIGH, validateScore, melody } from './score.js';
import { noteName } from './settings.js';

const $ = id => document.getElementById(id);
const clamp = (x,a,b) => Math.max(a, Math.min(b,x));
const row = 24, gutter = 48, header = 46;
const round = n => Number(n.toFixed(6));

const TOOL_HINTS = {
  pencil: 'Draw: drag to write notes, drag either end to resize, double-click a note to delete.',
  hand: 'Move: grab a note to move in time & pitch, drag either end to resize, drag empty space to pan.',
  scissors: 'Cut: click or slide over a note to split it into two pieces you can move separately.',
};

export function pianoRoll(change, seek, glide=()=>0) {
  const scroll = $('roll-scroll'), world = $('roll-world'), blocks = $('blocks');
  const minimap = $('roll-minimap'), minimapWrap = $('roll-minimap-wrap'), cutGuide = $('cut-guide');
  let duration=0, notes=[], selected=-1, undo=[], guide=[], wave=[], at=0, drag, revision=0;
  let speed=100, step=.25, center=true, tool='pencil', lastTapIdx=-1, lastTapAt=0, miniDrag=false;
  const message = s => { $('roll-message').textContent=s; };
  const snap = t => clamp(step ? Math.round(t/step)*step : t,0,duration);
  const rowTop = pitch => (HIGH-pitch)*row;
  const option = (name,value) => new Option(name,String(value));
  for (let pitch=HIGH; pitch>=LOW; pitch--) {
    const lane=document.createElement('div'), label=document.createElement('span');
    label.textContent=noteName(pitch);
    if (label.textContent.includes('#')) lane.className='accidental';
    lane.append(label); $('lanes').append(lane);
    $('roll-pitch').add(option(label.textContent,pitch));
  }

  function setTool(next) {
    tool = next;
    lastTapIdx = -1;
    blocks.classList.toggle('tool-hand', tool === 'hand');
    blocks.classList.toggle('tool-scissors', tool === 'scissors');
    document.querySelectorAll('.tool-btn').forEach(btn => {
      const active = btn.dataset.tool === tool;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    if ($('roll-tool-hint')) $('roll-tool-hint').textContent = TOOL_HINTS[tool];
  }
  document.querySelectorAll('.tool-btn').forEach(btn => {
    btn.onclick = () => setTool(btn.dataset.tool);
  });

  function drawMinimap() {
    if (!minimap || !duration || $('roll').hidden) return;
    const ctx = minimap.getContext('2d');
    if (!ctx) return;
    const rect = minimapWrap.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(rect.width * dpr)), h = Math.max(1, Math.round(rect.height * dpr));
    if (minimap.width !== w || minimap.height !== h) { minimap.width = w; minimap.height = h; }
    ctx.clearRect(0, 0, w, h);
    if (wave.length) {
      const bars = Math.max(1, Math.floor(w / (3 * dpr)));
      ctx.fillStyle = 'rgba(58, 105, 100, 0.24)';
      for (let i = 0; i < bars; i++) {
        const amp = wave[Math.min(wave.length - 1, Math.floor(i * wave.length / bars))] || 0;
        const bh = Math.max(2 * dpr, amp * (h - 6 * dpr));
        ctx.fillRect(i * w / bars, (h - bh) / 2, Math.max(1, 1.8 * dpr), bh);
      }
    }
    if (notes.length) {
      const minP = Math.min(...notes.map(n => n.pitch)), maxP = Math.max(minP + 12, ...notes.map(n => n.pitch));
      const pSpan = Math.max(12, maxP - minP);
      ctx.fillStyle = 'rgba(58, 105, 100, 0.88)';
      for (const n of notes) {
        const x0 = (n.start / duration) * w, x1 = (n.end / duration) * w;
        const y = 3 * dpr + (1 - (n.pitch - minP) / pSpan) * (h - 9 * dpr);
        ctx.fillRect(x0, y, Math.max(2.5 * dpr, x1 - x0), 3.5 * dpr);
      }
    }
    // Visible viewport highlight
    const viewTime = Math.min(duration, Math.max(0.05, (scroll.clientWidth - gutter) / speed));
    const viewStart = clamp(scroll.scrollLeft / speed, 0, Math.max(0, duration - viewTime));
    const vpX = (viewStart / duration) * w;
    const vpW = Math.max(14 * dpr, (viewTime / duration) * w);
    ctx.fillStyle = 'rgba(214, 92, 50, 0.16)';
    ctx.fillRect(vpX, 1 * dpr, Math.min(w - vpX, vpW), h - 2 * dpr);
    ctx.strokeStyle = '#d65c32';
    ctx.lineWidth = 2 * dpr;
    ctx.strokeRect(vpX + dpr, 1 * dpr, Math.max(4 * dpr, Math.min(w - vpX, vpW) - 2 * dpr), h - 2 * dpr);
    // Playhead
    const phX = clamp(at / duration, 0, 1) * w;
    ctx.fillStyle = '#d65c32';
    ctx.fillRect(phX - dpr, 0, 2 * dpr, h);
  }

  function scrubMinimap(clientX) {
    if (!duration) return;
    const rect = minimapWrap.getBoundingClientRect();
    const frac = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    const viewW = Math.max(1, scroll.clientWidth - gutter);
    const targetLeft = frac * duration * speed - viewW * 0.5;
    scroll.scrollLeft = clamp(targetLeft, 0, Math.max(0, duration * speed - viewW));
    ruler(); drawMinimap();
  }
  if (minimapWrap) {
    minimapWrap.onpointerdown = e => {
      if (e.button !== 0 || !duration) return;
      miniDrag = true;
      minimapWrap.setPointerCapture(e.pointerId);
      scrubMinimap(e.clientX);
    };
    minimapWrap.onpointermove = e => { if (miniDrag) scrubMinimap(e.clientX); };
    minimapWrap.onpointerup = e => { miniDrag = false; };
    minimapWrap.onlostpointercapture = () => { miniDrag = false; };
  }

  function playhead(time,playing) {
    at=time;
    if (!scroll.clientWidth) return;
    const x=at*speed;
    $('cursor').style.left=(gutter+x)+'px';
    if (playing && !drag && !miniDrag && (x<scroll.scrollLeft || x>scroll.scrollLeft+scroll.clientWidth-gutter-4))
      scroll.scrollLeft=Math.max(0,x-20);
    drawMinimap();
  }

  function ruler() {
    if (!duration || $('roll').hidden) return;
    const canvas=$('ruler').querySelector('canvas'), ctx=canvas.getContext('2d');
    const offset=scroll.scrollLeft, w=Math.ceil(Math.min(scroll.clientWidth-gutter,duration*speed));
    if (w<=0) return;
    canvas.style.left=(offset+gutter)+'px';
    canvas.width=w*2; canvas.height=header*2;
    ctx.scale(2,2); ctx.font='11px monospace';
    ctx.fillStyle='#95ada4';
    for(let x=0;x<w;x+=2) {
      const amplitude=wave[Math.floor((offset+x)*wave.length/(duration*speed))] || 0;
      ctx.fillRect(x,32-12*amplitude,1.6,Math.max(1,24*amplitude));
    }
    const tick=speed>120?.5:1;
    ctx.fillStyle='#fbf5e8';
    for(let t=Math.ceil(offset/speed/tick)*tick;t*speed<offset+w;t+=tick)
      ctx.fillText(String(t),t*speed-offset+3,14);
  }

  function place(el,n) {
    el.style.left=(n.start*speed)+'px'; el.style.top=rowTop(n.pitch)+'px';
    el.style.width=Math.max(4, (n.end-n.start)*speed)+'px'; el.textContent=noteName(n.pitch);
  }
  function select(index,reveal=false) {
    selected=index; $('selected').value=index;
    const n=notes[index];
    $('apply-note').textContent=n?'Update note':'Add note';
    $('delete-note').disabled=!n;for(const id of ['roll-left','roll-right','roll-up','roll-down'])$(id).disabled=!n;
    $('roll-pitch').value=n?.pitch ?? 60;
    $('roll-start').value=round(n?.start ?? snap(at));
    $('roll-length').value=round(n ? n.end-n.start : Math.min(.5,duration));
    blocks.querySelector('.chosen')?.classList.remove('chosen');
    blocks.children[index]?.classList.add('chosen');
    if (n && reveal) {
      scroll.scrollLeft=Math.max(0, n.start*speed-32);
      const chord = notes.filter(other => other.start === n.start && Math.abs(other.pitch-n.pitch)<=9);
      const pitches = chord.map(other=>other.pitch);
      scroll.scrollTop=rowTop((Math.min(...pitches)+Math.max(...pitches))/2)-140;
    }
  }
  function layout() {
    const old=speed;
    speed=Number($('zoom').value);
    const beat=60/Number($('bpm').value);
    step=Number($('snap').value) ? beat/Number($('snap').value) : 0;
    const x=scroll.scrollLeft/old;
    world.style.width=(gutter+duration*speed)+'px';
    world.style.setProperty('--beat',beat*speed+'px');
    world.style.setProperty('--division',(step || beat)*speed+'px');
    blocks.replaceChildren();
    notes.forEach((n,i)=>{
      const el=document.createElement('div');
      el.dataset.index=i; place(el,n); blocks.append(el);
    });
    scroll.scrollLeft=x*speed;
    if (center && scroll.clientHeight && duration) {
      scroll.scrollTop=rowTop(notes[0]?.pitch ?? 60)-120; center=false;
    }
    select(selected); ruler(); playhead(at,false);
  }
  function refresh(index=-1) {
    selected=index;
    $('selected').replaceChildren(option('+ New',-1));
    notes.forEach((n,i)=>$('selected').add(option(noteName(n.pitch)+' · '+n.start.toFixed(2)+'s',i)));
    $('undo').disabled=!undo.length;
    $('clear-roll').disabled=$('save-roll').disabled=!notes.length;
    layout();
  }
  function commit(next,index=-1,remember=true) {
    try { notesFile(next,duration,glide()); }
    catch(e) { message(e.message); layout(); return false; }
    if (remember) { undo.push(notes); if (undo.length>30) undo.shift(); }
    revision++; notes=next; refresh(index);
    message(notes.length ? notes.length+' notes' : 'The roll is empty. Draw a note, trace the melody or try a chord.');
    change(); return true;
  }
  function edit(n,index) {
    const next=notes.slice();
    if (index<0) index=next.length;
    next[index]=n;
    return commit(next,index);
  }
  function replace(next) {
    if (commit(next) && notes.length) select(0,true);
  }
  function nudge(dt,dp){const n=notes[selected];if(!n)return;const start=clamp(n.start+dt,0,duration-(n.end-n.start));edit({...n,start,end:start+n.end-n.start,pitch:clamp(n.pitch+dp,LOW,HIGH)},selected);}
  $('roll-left').onclick=()=>nudge(-(step||.02),0);$('roll-right').onclick=()=>nudge(step||.02,0);
  $('roll-up').onclick=()=>nudge(0,1);$('roll-down').onclick=()=>nudge(0,-1);
  $('selected').onchange=()=>select(Number($('selected').value),true);
  $('apply-note').onclick=()=>{
    let start=$('roll-start').valueAsNumber, len=$('roll-length').valueAsNumber;
    const original=notes[selected];
    if (original && start===round(original.start)) start=original.start;
    const end=original && start===original.start && len===round(original.end-original.start)
      ? original.end : start+len;
    if(edit({start,end,pitch:Number($('roll-pitch').value)},selected)) select(selected,true);
  };
  $('delete-note').onclick=()=>commit(notes.filter((_,i)=>i!==selected));
  $('clear-roll').onclick=()=>commit([]);
  $('undo').onclick=()=>{if(undo.length&&commit(undo.at(-1),-1,false))undo.pop();$('undo').disabled=!undo.length;};
  $('trace').onclick=()=>replace(guide.map(n=>({...n})));
  $('chord').onclick=()=>replace([48,52,55].map(pitch=>({pitch,start:0,end:duration})));
  $('save-roll').onclick=()=>{
    const link=document.createElement('a');
    link.href=URL.createObjectURL(new Blob([JSON.stringify(notesFile(notes,duration,glide()))],{type:'application/json'}));
    link.download='vocal-playground-notes.json'; link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),60000);
  };
  $('open-roll').onclick=()=>$('score-file').click();
  $('score-file').onchange=async e=>{
    const file=e.target.files[0], when=revision;
    e.target.value='';
    if(!file) return;
    try {
      if(file.size>512000) throw new Error();
      const data=JSON.parse(await file.text());
      if(when!==revision) return;
      replace(parseNotesFile(data,duration,glide()));
    } catch(e) { message(e.message || 'Choose a notes file saved by Vocal Playground.'); }
  };
  for (const id of ['zoom','snap','bpm']) $(id).onchange=()=>{
    $('bpm').value=clamp(Number($('bpm').value)||120,30,300);
    layout();
  };
  $('pan').onchange=()=>blocks.classList.toggle('pan',$('pan').checked);
  scroll.onscroll=()=>{ ruler(); drawMinimap(); };
  new ResizeObserver(()=>{ ruler(); drawMinimap(); }).observe(scroll);
  $('ruler').onclick=e=>seek(clamp((e.clientX-world.getBoundingClientRect().left-gutter)/speed,0,duration));
  $('roll-play').onclick=()=>$('play').click();

  function point(e) {
    const rect=blocks.getBoundingClientRect();
    return {time:clamp((e.clientX-rect.left)/speed,0,duration),
      pitch:clamp(HIGH-Math.floor((e.clientY-rect.top)/row),LOW,HIGH)};
  }
  blocks.onpointerdown=e=>{
    if(e.button!==0 || drag || duration<.02 || (e.pointerType==='touch' && $('pan').checked)) return;
    e.preventDefault();
    scroll.focus({preventScroll:true});
    const p=point(e), index=e.target===blocks?-1:Number(e.target.dataset.index);
    const original=notes[index];
    if (tool === 'scissors') {
      if (!original) return;
      select(index);
      const cutTime = clamp(p.time, original.start + 0.025, original.end - 0.025);
      drag = { id: e.pointerId, mode: 'cut', index, original, cutTime, revision, startX: e.clientX, startY: e.clientY };
      blocks.setPointerCapture(e.pointerId);
      if (cutGuide) { cutGuide.hidden = false; cutGuide.style.left = (gutter + cutTime * speed) + 'px'; cutGuide.style.top = (header + rowTop(original.pitch)) + 'px'; }
      return;
    }
    if (tool === 'hand' && !original) {
      drag = { id: e.pointerId, mode: 'pan', startX: e.clientX,startY:e.clientY, startScroll: scroll.scrollLeft,startTop:scroll.scrollTop, revision };
      blocks.setPointerCapture(e.pointerId);
      return;
    }
    select(index);
    const el=original?e.target:document.createElement('div');
    let mode = 'draw';
    if (original) {
      const pxWidth = (original.end - original.start) * speed;
      const edgePx = Math.min(12, pxWidth * 0.3);
      if (pxWidth >= 18 && (p.time - original.start) * speed <= edgePx) mode = 'resizeLeft';
      else if (pxWidth >= 18 && (original.end - p.time) * speed <= edgePx) mode = 'resizeRight';
      else mode = tool === 'pencil' ? 'tapNote' : 'move';
    } else {
      el.className='chosen'; blocks.append(el);
    }
    drag={id:e.pointerId,mode,index,original,el,p,revision,startX:e.clientX,startY:e.clientY};
    blocks.setPointerCapture(e.pointerId);
    updateDrag(e);
  };
  function updateDrag(e) {
    if(drag?.id!==e.pointerId) return;
    if (drag.mode === 'pan') {
      scroll.scrollLeft = Math.max(0, drag.startScroll - (e.clientX - drag.startX));scroll.scrollTop=Math.max(0,drag.startTop-(e.clientY-drag.startY));
      ruler(); drawMinimap(); return;
    }
    const p=point(e), {original:n,p:origin}=drag;
    if (drag.mode === 'cut') {
      drag.cutTime = clamp(p.time, n.start + 0.025, n.end - 0.025);
      if (cutGuide) cutGuide.style.left = (gutter + drag.cutTime * speed) + 'px';
      return;
    }
    const delta=p.time-origin.time, moved=Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) >= 4;
    if(drag.mode === 'draw'){
      const a=snap(origin.time), b=snap(p.time);
      const start=Math.min(a,b,duration-.02);
      let defEnd = Math.min(duration, start + (step || .5));
      for (const other of notes) if (other.pitch === origin.pitch && other.start > start + .02) defEnd = Math.min(defEnd, other.start);
      drag.note={pitch:origin.pitch,start,end:moved?Math.min(duration,Math.max(start+.02,Math.max(a,b))):Math.max(start+.02,defEnd)};
    } else if(drag.mode === 'resizeLeft'){
      drag.note=moved?{...n,start:clamp(snap(n.start+delta),0,n.end-.02)}:n;
    } else if(drag.mode === 'resizeRight'){
      drag.note=moved?{...n,end:clamp(snap(n.end+delta),n.start+.02,duration)}:n;
    } else if(drag.mode === 'move'){
      const length=n.end-n.start;
      if(moved&&!drag.axis)drag.axis=e.pointerType==='touch'?(Math.abs(e.clientX-drag.startX)>=Math.abs(e.clientY-drag.startY)?'time':'pitch'):'both';
      const start=moved&&drag.axis!=='pitch'?clamp(snap(n.start+delta),0,duration-length):n.start;
      drag.note={start,end:moved&&drag.axis!=='pitch'?start+length:n.end,pitch:moved&&drag.axis!=='time'?p.pitch:n.pitch};
    } else {
      drag.note = n;
    }
    place(drag.el,drag.note);
  }
  blocks.onpointermove=updateDrag;
  blocks.onpointerup=e=>{
    if(drag?.id!==e.pointerId) return;
    updateDrag(e);
    const active = drag;
    drag=null;
    if (cutGuide) cutGuide.hidden = true;
    if (active.revision!==revision) return layout();
    if (active.mode === 'pan') return;
    if (active.mode === 'cut') {
      const n = active.original;
      if (n.end - n.start < 0.06) { message('That note is too short to split.'); return; }
      const cut = clamp(active.cutTime, n.start + 0.025, n.end - 0.025);
      const next = notes.slice();
      next.splice(active.index, 1, { start: n.start, end: cut, pitch: n.pitch }, { start: cut, end: n.end, pitch: n.pitch });
      commit(next, active.index + 1);
      return;
    }
    const isTap = Math.hypot(e.clientX - active.startX, e.clientY - active.startY) < 6;
    if (isTap && active.original) {
      const now = performance.now();
      if (tool !== 'scissors' && lastTapIdx === active.index && now - lastTapAt < 350) {
        lastTapIdx = -1;
        commit(notes.filter((_, i) => i !== active.index));
        return;
      }
      lastTapIdx = active.index;
      lastTapAt = now;
      return;
    }
    lastTapIdx = -1;
    const {note,index,original} = active;
    if (!original || ['start','end','pitch'].some(k=>note[k]!==original[k])) edit(note,index);
  };
  blocks.onpointercancel=blocks.onlostpointercapture=e=>{ if(drag?.id===e.pointerId){drag=null; if(cutGuide) cutGuide.hidden=true; layout();} };
  scroll.onkeydown=e=>{
    if(selected>=0 && ['Delete','Backspace'].includes(e.key)){e.preventDefault();$('delete-note').click();}
  };
  if(matchMedia('(pointer:coarse)').matches){setTool('hand');$('zoom').value='240';}
  return {
    notes:()=>notes, playhead, layout,restore:(data)=>replace(parseNotesFile(data,duration,glide())),
    load(seconds,peaks=[]) {
      revision++; drag=null; duration=seconds; notes=[]; undo=[]; guide=[]; center=true; at=0;
      const max=Math.max(.001,...peaks);
      wave=peaks.map(x=>x/max);
      scroll.scrollLeft=0; $('score-editor').hidden=!seconds;
      refresh(); message('Draw a note, trace the melody or try a C major chord.');
    },
    sync(using,ready,playing,blend,original) {
      $('chord').disabled=!!glide()||!duration;
      $('roll-mode-status').textContent=using?'Notes control the vocoder.':'Notes are editable; current sound follows the voice.';
      $('use-roll').disabled=using;
      $('use-roll').textContent=using?'Using piano roll':'Use notes for vocoder';
      $('trace').disabled=!ready || !guide.length;
      $('roll-play').disabled=$('play').disabled;
      $('roll-play').textContent=playing?'Pause':'Play take';
      $('roll-intro').textContent=!duration?'Load a vocal to start writing notes.'
        :!using?'Edit your notes, then choose Use notes for vocoder to hear them.'
        :original?'Hearing original. Switch off Hear original to hear your notes.'
        :!blend?'Raise Vocoder blend to hear your notes.'
        :!ready?'Rendering changes. Playback uses the previous sound until ready.'
        :!notes.length?'Empty roll. The vocoder is silent until you add notes.'
        :'Only the vocoder plays these pitches, even outside the scale. It rests between notes and needs a vocal to sound.';
    },
    analyze(readings){guide=melody(readings,duration);}
  };
}
