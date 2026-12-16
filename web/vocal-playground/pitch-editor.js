import { clamp, defaults, ranges, detectRegions, validatePitchEdits, correctedMidi, regionAt } from './pitch-edit.js';
import { noteName } from './settings.js';

const $=id=>document.getElementById(id);
const units={strength:'%',sustain:'%',transition:' ms',depth:' cents',rate:' Hz',fadeIn:'%',fadeOut:'%',preDelay:'%',postDelay:'%'};
export function pitchEditor(change,seek) {
  const canvas=$('pitch-graph'), ctx=canvas.getContext('2d');
  let duration=0,trace=[],regions=[],selected=-1, undo=[],redo=[], adapted=false;
  let start=0,span=8,low=48,high=72,at=0,stroke=null,drawMode=false;
  const viewport=()=>Math.min(span,duration||span);
  const box=()=>({w:canvas.clientWidth,h:canvas.clientHeight,left:42,top:23});
  function coordinates() {
    const {w,h,left,top}=box();
    return {w,h,left,top,x:t=>left+(t-start)/viewport()*(w-left),
      y:p=>top+(high+.5-p)/(high-low+1)*(h-top)};
  }
  function render() {
    if($('pitch-panel').hidden || !canvas.clientWidth)return;
    const {w,h,left,top,x,y}=coordinates();
    const dpr=Math.min(window.devicePixelRatio||1,2);
    if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)){canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);}
    ctx.setTransform(dpr,0,0,dpr,0,0);
    ctx.fillStyle='#f7f3e9';ctx.fillRect(0,0,w,h);
    ctx.font='10px ui-monospace,monospace';ctx.textBaseline='middle';
    for(let p=low;p<=high;p++){
      const pc=(p%12+12)%12, height=(h-top)/(high-low+1);
      ctx.fillStyle=[1,3,6,8,10].includes(pc)?'#e5e5dd':'#f5f1e8';ctx.fillRect(left,y(p)-height/2,w-left,height);
      ctx.strokeStyle='#d8d5cb';ctx.beginPath();ctx.moveTo(left,y(p)-height/2);ctx.lineTo(w,y(p)-height/2);ctx.stroke();
      if(height>13 || p%3===0){ctx.fillStyle='#62695e';ctx.fillText(noteName(p),5,y(p));}
    }
    ctx.fillStyle='#e5e1d3';ctx.fillRect(0,0,w,top);
    const tick=viewport()>20?5:viewport()>8?2:viewport()>3?1:.5;
    for(let t=Math.ceil(start/tick)*tick;t<=start+viewport();t+=tick){
      const px=x(t);ctx.strokeStyle='#c7c6b9';ctx.beginPath();ctx.moveTo(px,top);ctx.lineTo(px,h);ctx.stroke();
      ctx.fillStyle='#555b51';ctx.fillText(t.toFixed(tick<1?1:0)+'s',px+3,top/2);
    }
    ctx.save();ctx.beginPath();ctx.rect(left,top,w-left,h-top);ctx.clip();
    regions.forEach((r,i)=>{
      if(r.end<start || r.start>start+viewport())return;
      const px=x(r.start),ww=Math.max(2,x(r.end)-px),py=y(r.pitch),hh=(h-top)/(high-low+1)*.8;
      ctx.fillStyle=r.active?'#b2cbbd':'#d5ddd3';ctx.fillRect(px,py-hh/2,ww,hh);
      ctx.strokeStyle=i===selected?'#d65c32':r.active?'#497d68':'#8a9a8c';
      ctx.lineWidth=i===selected?2:1;ctx.strokeRect(px+.5,py-hh/2,Math.max(1,ww-1),hh);
    });
    const visible=trace.filter(p=>p.time>=start-.02&&p.time<=start+viewport()+.02);
    function line(color,target){
      ctx.strokeStyle=color;ctx.lineWidth=target?2:1.5;ctx.beginPath();let prev=null;
      for(const p of visible){
        const r=target?regionAt(regions,p.time):null;
        const m=target?(r?.active?correctedMidi(r,p.time,p.midi):null):p.midi;
        if(m===null){prev=null;continue;}
        const xx=x(p.time),yy=y(m);
        if(prev!==null&&p.time-prev<.04)ctx.lineTo(xx,yy);else ctx.moveTo(xx,yy);
        prev=p.time;
      }ctx.stroke();
    }
    line('#417b94',false);line('#d65c32',true);
    if(stroke){ctx.strokeStyle='#d65c32';ctx.lineWidth=2;ctx.beginPath();stroke.raw.forEach((p,i)=>i?ctx.lineTo(x(p.time),y(p.midi)):ctx.moveTo(x(p.time),y(p.midi)));ctx.stroke();}
    if(at>=start&&at<=start+viewport()){ctx.strokeStyle='#333b34';ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(x(at),top);ctx.lineTo(x(at),h);ctx.stroke();}
    ctx.restore();
  }
  function updateView(){
    start=clamp(start,0,Math.max(0,duration-viewport()));
    $('pitch-scroll').max=Math.max(0,duration-viewport());$('pitch-scroll').value=start;
    $('pitch-scroll').disabled=duration<=viewport();$('pitch-window').textContent=start.toFixed(1)+' – '+Math.min(duration,start+viewport()).toFixed(1)+' s';
    render();
  }
  function fitPitch(pitches) {
    if(!pitches.length)return;
    const a=Math.min(...pitches),b=Math.max(...pitches);
    low=clamp(Math.floor((a+b)/2)-12,24,72);high=low+24;
  }
  function syncSelection(rebuild=true){
    const r=regions[selected];
    if(rebuild){
      $('pitch-region').replaceChildren(new Option('Choose a detected note','-1'),...regions.map((n,i)=>new Option(noteName(n.pitch)+' · '+n.start.toFixed(2)+' s'+(n.active?' (edited)':''),i)));
    }
    $('pitch-region').value=r?selected:-1;
    $('pitch-inspector').hidden=!r;
    $('pitch-reset').disabled=!r?.active;$('pitch-clear-curve').disabled=!r?.curve.length;
    $('pitch-undo').disabled=!undo.length;$('pitch-redo').disabled=!redo.length;
    if(r){
      $('pitch-target').value=r.pitch;
      $('pitch-target').setAttribute('aria-valuetext',noteName(r.pitch));
      $('pitch-target-value').textContent=noteName(r.pitch);
      for(const k of Object.keys(ranges)){
        $('pitch-'+k).value=r[k];$('pitch-'+k+'-value').textContent=r[k]+units[k];
      }
    }
    $('pitch-state').textContent=duration?regions.length?regions.filter(r=>r.active).length+' edited of '+regions.length+' detected notes':'No stable notes detected yet.':'Load or record a vocal to edit its pitch.';
    $('pitch-draw-mode').disabled=!regions.length;$('pitch-region').disabled=!regions.length;
    render();
  }
  function choose(i,reveal=false){
    selected=i;
    const r=regions[i];
    if(r&&reveal){
      if(r.pitch<low||r.pitch>high)fitPitch([r.pitch]);
      if(r.start<start||r.end>start+viewport())start=r.start-.25;
      updateView();
    }
    syncSelection(false);
  }
  function commit(next){
    validatePitchEdits(next,duration);
    undo.push(regions);if(undo.length>30)undo.shift();redo=[];regions=next;
    syncSelection();change();
  }
  function updateSelected(values){
    if(!regions[selected])return;
    commit(regions.map((r,i)=>i===selected?{...r,...values,active:true}:r));
  }
  $('pitch-region').onchange=()=>choose(Number($('pitch-region').value),true);
  $('pitch-target').oninput=()=>{$('pitch-target-value').textContent=noteName(Number($('pitch-target').value));};
  $('pitch-target').onchange=()=>{
    const pitch=Number($('pitch-target').value),r=regions[selected],delta=pitch-r.pitch;
    updateSelected({pitch,curve:r.curve.map(p=>({...p,midi:clamp(p.midi+delta,24,96)}))});
    if(pitch<low||pitch>high){fitPitch([pitch]);render();}
  };
  for(const k of Object.keys(ranges)){
    const el=$('pitch-'+k);
    el.oninput=()=>{$('pitch-'+k+'-value').textContent=el.value+units[k];};
    el.onchange=()=>updateSelected({[k]:Number(el.value)});
  }
  $('pitch-reset').onclick=()=>commit(regions.map((r,i)=>i===selected?{...r,...defaults,pitch:Math.round(r.sourcePitch),curve:[],active:false}:r));
  $('pitch-clear-curve').onclick=()=>updateSelected({curve:[]});
  $('pitch-undo').onclick=()=>{if(undo.length){redo.push(regions);regions=undo.pop();syncSelection();change();}};
  $('pitch-redo').onclick=()=>{if(redo.length){undo.push(regions);regions=redo.pop();syncSelection();change();}};
  $('pitch-zoom').onchange=()=>{span=Number($('pitch-zoom').value);updateView();};
  $('pitch-scroll').oninput=()=>{start=Number($('pitch-scroll').value);updateView();};
  $('pitch-register').onchange=()=>{low=Number($('pitch-register').value);high=low+24;render();};
  $('pitch-draw-mode').onclick=()=>{
    drawMode=!drawMode;$('pitch-draw-mode').setAttribute('aria-pressed',String(drawMode));
    canvas.classList.toggle('draw-curve',drawMode);
    $('pitch-draw-hint').textContent=drawMode?'Draw across detected notes to set the target contour. Switch off Draw curve to select notes.':'Select a note in the graph or from the list to edit it.';
  };
  function point(e){
    const rect=canvas.getBoundingClientRect(),{w,h,left,top}=box();
    return {time:clamp(start+(e.clientX-rect.left-left)/(w-left)*viewport(),0,duration),
      midi:clamp(high+.5-(e.clientY-rect.top-top)/(h-top)*(high-low+1),24,96)};
  }
  canvas.onpointerdown=e=>{
    if(!duration||e.button!==0)return;
    const p=point(e);if(drawMode){
      e.preventDefault();stroke={raw:[p],id:e.pointerId};canvas.setPointerCapture(e.pointerId);render();
    }else{
      const r=regionAt(regions,p.time);
      if(r)choose(regions.indexOf(r));else seek(p.time);
    }
  };
  canvas.onpointermove=e=>{if(stroke?.id===e.pointerId){stroke.raw.push(point(e));render();}};
  canvas.onpointerup=e=>{
    if(stroke?.id!==e.pointerId)return;
    stroke.raw.push(point(e));const raw=stroke.raw;stroke=null;
    if(raw.length<2)return render();
    // Sample the gesture at 10 ms in either direction; partition by note.
    const bins=new Map();
    for(let i=1;i<raw.length;i++){
      const a=raw[i-1],b=raw[i],steps=Math.max(1,Math.ceil(Math.abs(a.time-b.time)/.01));
      for(let j=0;j<=steps;j++){
        const f=j/steps,time=a.time+(b.time-a.time)*f,r=regionAt(regions,time);
        if(!r)continue;const index=regions.indexOf(r),local=clamp(time-r.start,0,r.end-r.start);
        if(!bins.has(index))bins.set(index,new Map());
        bins.get(index).set(Math.round(local*100),{time:local,midi:a.midi+(b.midi-a.midi)*f});
      }
    }
    if(!bins.size)return render();
    let any=false;
    const next=regions.map((r,i)=>{
      const points=[...(bins.get(i)?.values()||[])].sort((a,b)=>a.time-b.time);
      if(points.length<2)return r;
      any=true;const first=points[0].time,last=points.at(-1).time;
      const curve=[...r.curve.filter(p=>p.time<first||p.time>last),...points].sort((a,b)=>a.time-b.time);
      return {...r,active:true,strength:100,curve:curve.length>2048?curve.filter((_,i)=>i%Math.ceil(curve.length/2048)===0):curve};
    });
    if(any){selected=[...bins.keys()][0];commit(next);}else render();
  };
  canvas.onpointercancel=canvas.onlostpointercapture=()=>{if(stroke){stroke=null;render();}};
  $('pitch-register').value=low;
  new ResizeObserver(render).observe(canvas);
  return {
    load(seconds){stroke=null;duration=seconds;trace=[];regions=[];undo=[];redo=[];selected=-1;adapted=false;start=0;at=0;updateView();syncSelection();},
    analyze(value){trace=value||[];if(!adapted&&trace.length){regions=detectRegions(trace,duration);adapted=true;fitPitch(regions.slice(0,24).map(r=>r.pitch));$('pitch-register').value=low;syncSelection();}render();},
    restore(value){regions=validatePitchEdits(value,duration);adapted=true;undo=[];redo=[];selected=-1;fitPitch(regions.slice(0,24).map(r=>r.pitch));$('pitch-register').value=low;syncSelection();},
    edits:()=>regions.filter(r=>r.active).length?regions:[],
    layout:render,
    playhead(time,playing){at=time;if(playing&&at>start+viewport()&&at<=duration){start=at-.1;updateView();}else render();},
    sync(tune,original){$('pitch-bypass').textContent=original?'Hearing original. Turn off Hear original to hear corrections.':!tune?'Tune is off. Enable it in Sound to hear pitch edits.':'';}
  };
}
