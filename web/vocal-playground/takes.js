// Local takes are stored on this origin; no audio is uploaded.
const DB='enormousbrain.vocal-takes.v1', STORE='takes';
let opening;
function open(){
 if(!opening)opening=new Promise((resolve,reject)=>{
   const req=indexedDB.open(DB,1);
   req.onupgradeneeded=()=>req.result.createObjectStore(STORE,{keyPath:'id'});
   req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
   req.onblocked=()=>reject(Error('Close other studio tabs and retry.'));
 }).catch(e=>{opening=null;throw e});
 return opening;
}
async function transaction(mode,operation){
 const db=await open();
 return new Promise((resolve,reject)=>{
   const tx=db.transaction(STORE,mode),req=operation(tx.objectStore(STORE));
   tx.oncomplete=()=>resolve(req.result);
   tx.onerror=tx.onabort=()=>reject(tx.error||req.error||Error('Local storage failed.'));
 });
}
export const takes={list:()=>transaction('readonly',s=>s.getAll()),get:id=>transaction('readonly',s=>s.get(id)),save:value=>transaction('readwrite',s=>s.put(value)),remove:id=>transaction('readwrite',s=>s.delete(id))};
export function packAudio(buffer){
 if(!buffer)return null;
 return {rate:buffer.sampleRate,channels:Array.from({length:buffer.numberOfChannels},(_,n)=>buffer.getChannelData(n).slice())};
}
export function unpackAudio(context,data,maxSeconds){
 if(!data||!Number.isFinite(data.rate)||data.rate<8000||data.rate>96000||!Array.isArray(data.channels)||data.channels.length<1||data.channels.length>2||!data.channels[0]?.length||data.channels[0].length/data.rate>maxSeconds||!data.channels.every(x=>x instanceof Float32Array&&x.length===data.channels[0].length))throw Error('Saved audio is incomplete or outside the supported range.');
 const b=context.createBuffer(data.channels.length,data.channels[0].length,data.rate);
 data.channels.forEach((x,n)=>b.copyToChannel(x,n));return b;
}
