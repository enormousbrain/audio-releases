import {cp,mkdir,rm,readFile,writeFile,access,readdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
const out=resolve('dist');
await rm(out,{recursive:true,force:true});
await mkdir(out,{recursive:true});
await cp('web',out,{recursive:true});
const allowed=new Set(['vocal-playground','amp-playground','organism']);
for(const dir of await readdir(out,{withFileTypes:true})){
 if(!dir.isDirectory())continue;
 if(!allowed.has(dir.name))throw Error('Unexpected release directory: '+dir.name);
 const root=join(out,dir.name),manifest=JSON.parse(await readFile(join(root,'release.json'),'utf8'));
 if(manifest.product!==dir.name||!/^[0-9a-f]{40}$/.test(manifest.sourceCommit))throw Error('Invalid release provenance');
 if(manifest.publicDemo){
  const a=manifest.publicDemo;
  if(a.path!=='audio/the-first-part-dry-vocal.wav'||a.sha256!=='28b95253b25427d4289923587ca9aa69759c7188231da03a2811bdb3fe03d30b'||a.bytes!==5810128||a.url!=='https://raw.githubusercontent.com/jessebarrueta/lil-bot/6e65efc2f820aaa6767178c459f41e4e393b349e/dist/amps/vocals/audio/the-first-part-dry-vocal.wav')throw Error('Unexpected public asset');
  const target=join(root,a.path);let data;
  try{data=await readFile(target);}catch(e){if(e.code!=='ENOENT')throw e;const r=await fetch(a.url,{signal:AbortSignal.timeout(30000)});if(!r.ok)throw Error('Public demo download failed: '+r.status);data=Buffer.from(await r.arrayBuffer());}
  if(data.length!==a.bytes||createHash('sha256').update(data).digest('hex')!==a.sha256)throw Error('Demo integrity check failed');
  await mkdir(join(root,'audio'),{recursive:true});await writeFile(target,data);
 }
 for(const file of manifest.requiredFiles){if(typeof file!=='string'||file.startsWith('/')||file.split('/').includes('..'))throw Error('Invalid asset path');await access(join(root,file));const expected=manifest.sha256?.[file];if(expected&&createHash('sha256').update(await readFile(join(root,file))).digest('hex')!==expected)throw Error('Runtime integrity check failed: '+file);}
 console.log('Verified '+dir.name+' from '+manifest.sourceCommit);
}
