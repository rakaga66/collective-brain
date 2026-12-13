// Shortcut buttons on the start screen: the owner's links to his other local tools. They are his settings, kept in
// links.json beside the data, and no part of this project. A link may carry the command that starts its tool, so a
// press on its button while the tool is down starts it first. The command is read from that file only: a request
// names the button it means (its number and its address, as the page shows them) and nothing else.
//   [{"title":"…","url":"http://127.0.0.1:4000/","start":{"command":"node","args":["D:/tools/other/server.mjs"]}}]
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {home} from './brain.mjs';

const file=path.join(home,'links.json');
function read() {
  let list;
  try { list=JSON.parse(fs.readFileSync(file,'utf8')); } catch { return []; }
  if(!Array.isArray(list)) return [];
  return list.filter(l=>l && typeof l.title==='string' && l.title.trim() && typeof l.url==='string' && /^https?:\/\/\S+$/i.test(l.url)).slice(0,6);
}
const titled=link=>'«'+link.title.trim().slice(0,40)+'»';
export const links=()=>read().map((l,id)=>({id,title:l.title.trim().slice(0,40),url:l.url}));
// any answer at all means the tool runs
async function up(url) {
  try {
    await fetch(url,{signal:AbortSignal.timeout(1500),redirect:'manual'});
    return true;
  } catch { return false; }
}
// What a press started, for as long as its process lives: a slow tool is waited for again, never started twice.
const started=new Map();
function launch(link) {
  const s=link.start;
  if(s===undefined || s===null) throw Error(titled(link)+' ما يرد على '+link.url+'، وما له أمر تشغيل في links.json');
  if(typeof s!=='object' || typeof s.command!=='string' || !s.command.trim() || (s.args!==undefined && (!Array.isArray(s.args) || s.args.some(a=>typeof a!=='string')))
    || (s.cwd!==undefined && typeof s.cwd!=='string'))
    throw Error('أمر تشغيل '+titled(link)+' في links.json مكتوب غلط: command نص، و args قائمة نصوص، و cwd نص');
  const run={ended:null};
  const child=spawn(s.command,s.args||[],{detached:true,stdio:'ignore',windowsHide:true,...(s.cwd && {cwd:s.cwd})});
  started.set(link.url,run);
  child.once('error',e=>{
    run.ended='ما قدرت أشغّل '+titled(link)+': '+e.message;
    started.delete(link.url);
  });
  // a command that hands over to a background process ends with 0 and the tool comes up after it
  child.once('exit',code=>{
    if(code) run.ended??=titled(link)+' انطفى أول ما اشتغل (رمز الخروج '+code+')';
    started.delete(link.url);
  });
  child.unref();
  return run;
}
async function bring(link) {
  const run=started.get(link.url) || launch(link);
  for(let n=0;n<40;n++) {
    await new Promise(r=>setTimeout(r,200));
    if(await up(link.url)) return;
    if(run.ended) throw Error(run.ended);
  }
  throw Error('شغّلت '+titled(link)+' وما رد على '+link.url+' خلال 8 ثوانٍ. لو هو بطيء اضغط مرة ثانية: ما ينشغّل مرتين');
}
const waiting=new Map();
export async function openLink(id,url) {
  const link=Number.isInteger(id) ? read()[id] : null;
  // the page names the button as it shows it; when the file changed since, its numbers mean other buttons
  if(!link || link.url!==url) throw Object.assign(Error('الاختصارات تغيّرت. حدّث الصفحة'),{status:409});
  if(await up(link.url)) return {url:link.url,started:false};
  // presses that arrive together share one start
  if(!waiting.has(link.url)) waiting.set(link.url,bring(link).finally(()=>waiting.delete(link.url)));
  await waiting.get(link.url);
  return {url:link.url,started:true};
}
