// Versioned interchange shared with the iOS NotesFile (absolute seconds).
import { validateScore } from './score.js';
export function monophonic(notes) {
 const sorted=[...notes].sort((a,b)=>a.start-b.start);
 return sorted.every((n,i)=>!i||n.start>=sorted[i-1].end-1e-6);
}
export function notesFile(notes,duration,glide=0) {
 validateScore(notes,duration);
 if(glide>0&&!monophonic(notes))throw Error('Glide requires one note at a time. Remove overlaps or disable Glide.');
 return {version:1,notes:notes.map(({pitch,start,end})=>({pitch,start,end}))};
}
export function parseNotesFile(value,duration,glide=0) {
 if(value?.version!==1||!Array.isArray(value.notes))throw Error('Choose a version 1 Vocal Playground notes file.');
 return notesFile(value.notes,duration,glide).notes;
}
export function enableRoll(settings) {
 return {...settings,vocoder:true,mix:settings.mix>0?settings.mix:100};
}
