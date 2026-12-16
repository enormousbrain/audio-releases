// Recorded-vocal pitch edit model. Independent of the vocoder score.
// Times are absolute seconds; drawn points use local time and fractional MIDI.
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const defaults = Object.freeze({ strength:100, sustain:0, transition:45, depth:0, rate:5,
  fadeIn:20, fadeOut:20, preDelay:0, postDelay:0 });
export const ranges = Object.freeze({ strength:[0,100], sustain:[0,100], transition:[0,300],
  depth:[0,200], rate:[.5,15], fadeIn:[0,100], fadeOut:[0,100], preDelay:[0,100], postDelay:[0,100] });
export const midiFromHz = hz => Number.isFinite(hz) && hz > 0 ? 69+12*Math.log2(hz/440) : null;
const valid = (x,a,b) => Number.isFinite(x) && x>=a && x<=b;
const smooth = x => { x=clamp(x,0,1); return x*x*(3-2*x); };
export function validatePitchEdits(regions, duration) {
  if (!Array.isArray(regions) || regions.length > 4096) throw Error('Invalid pitch regions.');
  let end=0;
  for (const r of regions) {
    if (!r || !valid(r.start,end,duration) || !valid(r.end,r.start+.01999,duration+1e-6)
        || !valid(r.sourcePitch,24,96) || !Number.isInteger(r.pitch) || !valid(r.pitch,24,96)
        || typeof r.active !== 'boolean' || !Array.isArray(r.curve) || r.curve.length>2048)
      throw Error('Invalid or overlapping pitch regions.');
    for (const [key,[lo,hi]] of Object.entries(ranges))
      if (!valid(r[key],lo,hi)) throw Error('Invalid pitch control: '+key);
    let previous=-1;
    for (const p of r.curve) {
      if (!p || !valid(p.time,0,r.end-r.start+1e-6) || p.time<=previous || !valid(p.midi,24,96))
        throw Error('Invalid drawn pitch curve.');
      previous=p.time;
    }
    end=r.end;
  }
  return regions;
}
export function detectRegions(trace,duration) {
  const groups=[]; let group=null;
  const finish=()=>{if(group && group.end-group.start>=.07 && groups.length<4096) {
    const sorted=group.values.sort((a,b)=>a-b), sourcePitch=sorted[Math.floor(sorted.length/2)];
    groups.push({start:group.start,end:Math.min(duration,group.end),sourcePitch,pitch:Math.round(sourcePitch),
      active:false,curve:[],...defaults});
  }group=null;};
  for (const p of trace) {
    if (!valid(p.midi,24,96)) {finish();continue;}
    const note=Math.round(p.midi);
    if (!group || (Math.abs(p.midi-group.note)>.68 && note!==group.note) || p.time-group.end>.035) {
      finish();group={start:p.time,end:p.time,note,values:[]};
    }
    group.values.push(p.midi);group.end=Math.min(duration,p.time+.01);
  }
  finish();
  return groups.filter((r,i)=>r.end-r.start>=.02 && (!i || r.start>=groups[i-1].end-1e-8))
    .map((r,i,a)=>({...r,start:Math.max(r.start,i?a[i-1].end:0)}));
}
function lowerBound(items,time,key) {
  let lo=0,hi=items.length;
  while(lo<hi){const mid=(lo+hi)>>>1;if(items[mid][key]<time)lo=mid+1;else hi=mid;}
  return lo;
}
export function sampleTrace(trace,time) {
  const i=lowerBound(trace,time,'time'), a=trace[i-1], b=trace[i];
  if(b && Math.abs(b.time-time)<1e-8)return b.midi;
  if(!a || !b || a.midi===null || b.midi===null || b.time-a.time>.035)return null;
  return a.midi+(b.midi-a.midi)*(time-a.time)/(b.time-a.time);
}
export function regionAt(regions,time) {
  let i=lowerBound(regions,time,'end');
  if(regions[i]?.end===time)i++;
  const r=regions[i];
  return r && time>=r.start && time<r.end ? r : null;
}
export function drawnAt(curve,local) {
  if(!curve.length || local<curve[0].time || local>curve.at(-1).time)return null;
  const i=lowerBound(curve,local,'time'), a=curve[i-1],b=curve[i];
  return !a || b.time===local ? b.midi : a.midi+(b.midi-a.midi)*(local-a.time)/(b.time-a.time);
}
export function correctedMidi(region,time,input) {
  if(input===null || !Number.isFinite(input))return null;
  if(!region?.active)return input;
  const length=region.end-region.start, local=clamp(time-region.start,0,length);
  const f=local/length, transition=Math.min(length/2,region.transition/1000);
  const edge=transition ? smooth(Math.min(local,length-local)/transition) : 1;
  const drawn=drawnAt(region.curve,local);
  const target=drawn ?? (region.pitch+(input-region.sourcePitch)*(1-region.sustain/100));
  const begin=region.preDelay/100,end=1-region.postDelay/100, span=end-begin;
  const v=span>0 && f>=begin && f<=end ? (f-begin)/span : -1;
  const fade=Math.min(region.fadeIn ? smooth(v/(region.fadeIn/100)) : 1,
    region.fadeOut ? smooth((1-v)/(region.fadeOut/100)) : 1);
  const vibrato=v>=0 ? region.depth/100*fade*Math.sin(2*Math.PI*region.rate*(local-begin*length)) : 0;
  return input+clamp(edge*((target-input)*region.strength/100+vibrato),-12,12);
}
export function graphicalShift(regions,trace,time) {
  const r=regionAt(regions,time);
  if(!r?.active)return null; // Fall through to existing automatic correction.
  const input=sampleTrace(trace,time);
  return input===null ? 0 : correctedMidi(r,time,input)-input;
}
