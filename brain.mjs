import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {publish,brief,checkpoint,recall,documents} from './memory.mjs';
const portable=path.join(import.meta.dirname,'portable.flag');
const bundled=fs.existsSync(portable);
const base=path.dirname(path.dirname(portable));

// A project is stored under the key «room», its first name: clients written then still send that word, and data
// from then is read as it is. So every field added since is optional and nothing already written is renamed.
const OWNER='راكان الزهراني', SYSTEM='النظام';
const hash = value => createHash('sha256').update(value).digest('hex');
// The workspace is the folder an agent works in: its client starts this process there. The files an agent names (a
// preview, a stylesheet, a page) are read from it and its handoffs are written in it. A session opened in a
// sub-folder sees its whole project: the nearest folder with .git above it is the workspace.
function workspace() {
  if(process.env.BRAIN_ROOT) {
    try { return fs.realpathSync(process.env.BRAIN_ROOT); } catch {
      // said in one line, for the client's log, instead of a stack
      console.error('collective-brain: BRAIN_ROOT is not an existing folder: '+process.env.BRAIN_ROOT);
      process.exit(1);
    }
  }
  const start=fs.realpathSync(process.cwd());
  for(let dir=start;;) {
    if(fs.existsSync(path.join(dir,'.git'))) return dir;
    const up=path.dirname(dir);
    if(up===dir) return start;
    dir=up;
  }
}
export const root = workspace();
// One place for the data, wherever the code sits and whichever folder a session starts in.
export const home = path.resolve(process.env.BRAIN_HOME || (bundled?path.join(base,'Data'):path.join(os.homedir(),'.collective-brain')));
fs.mkdirSync(home,{recursive:true,mode:0o700});
const db = new DatabaseSync(path.join(home,'board.db'));
db.exec('PRAGMA busy_timeout=8000; CREATE TABLE IF NOT EXISTS rooms(name TEXT PRIMARY KEY, state TEXT); CREATE TABLE IF NOT EXISTS previews(id TEXT PRIMARY KEY, data BLOB, mime TEXT); CREATE TABLE IF NOT EXISTS presence(room TEXT, name TEXT, at TEXT, PRIMARY KEY(room,name))');
const get = db.prepare('SELECT state FROM rooms WHERE name=?');
const save = db.prepare('INSERT OR REPLACE INTO rooms VALUES (?,?)');
const date = () => new Date().toISOString();
const check = (value,reason) => { if(!value) throw Error(reason); return value; };
function str(value,limit=120) {
  check(typeof value==='string' && value.trim() && value.length<=limit && !value.includes('\0'),'نص مفقود أو أطول من '+limit);
  return value.trim();
}
function key(x) {
  check(str(x)===x && /^[a-z][a-z0-9_-]{0,47}$/.test(x) && !/^(constructor|prototype|aux|prn|nul|con|com[1-9]|lpt[1-9])$/.test(x),'استخدم معرّفًا إنجليزيًا صغيرًا يبدأ بحرف');
  return x;
}
// A name is what the owner and the other agents read: no hidden characters, one written form. «fold» is the name
// without marks, tatweel or letter case, so nobody joins as a look-alike of the owner, the system or another agent.
const TATWEEL=String.fromCharCode(0x640);
function clean(value) {
  const name=str(value,60).normalize('NFKC').replace(/\s+/g,' ');
  check(!/[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}]/u.test(name),'الاسم فيه حروف مخفية. اكتبه بحروف ظاهرة فقط');
  return name;
}
const fold = name => name.normalize('NFKD').replace(/\p{Mn}/gu,'').replaceAll(TATWEEL,'').toLowerCase();
const reserved = name => [OWNER,SYSTEM,'راكان'].some(x=>fold(x)===fold(name));
function load(room) {
  const row=get.get(key(room));
  if(!row)return {room,version:0,agents:[],tasks:[],links:[],designs:[],events:[]};
  const s=JSON.parse(row.state);
  for(const e of s.events){
    if(e.from==='راكان')e.from=OWNER;
    if(e.to==='راكان')e.to=OWNER;
  }
  return s;
}
// Serialize read-modify-write across independent stdio servers and the local owner's board.
function change(room,fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const s=load(room);
    const result=fn(s);
    s.version++;
    save.run(room,JSON.stringify(s));
    publish(home,s);
    db.exec('COMMIT');
    return result;
  } catch(e) { db.exec('ROLLBACK'); throw e; }
}
// kind: join | task | say | design | link | system. The board reads it to draw the log; agents can ignore it.
function event(s,from,text,to=null,kind='system') {
  s.events.push({at:date(),from,to,text,kind,version:s.version+1});
}
function agent(s,name) { return check(s.agents.find(a=>a.name===name),'الوكيل غير موجود'); }
function task(s,id) { return check(s.tasks.find(t=>t.key===id),'المهمة غير موجودة'); }
function active(s,id,who) {
  const t=task(s,id);
  check(t.status==='working' && (!who || t.owner===who),'المهمة منتهية أو تخص وكيلًا آخر');
  return t;
}
const seats = s => s.invites || [];
// another member or seat whose name reads the same
const alike = (s,name) => [...s.agents,...seats(s)].some(x=>x.name!==name && fold(x.name)===fold(name));
// Events written before «kind» existed: the server's own wording is an event, anything else was a message.
const worded=/^(انضم للفريق|بدأ |أنهى |قدّم تصميم|يقترح ربط|قبل ربط|رفض ربط|استلم مدخلات|أسند |نقل مهمة|اعتمد «|أُلغي اقتراح)/;
const kindOf = e => e.kind || (worded.test(e.text) ? 'system' : 'say');
// What agents asked the owner and he has not answered: the newest question of each agent, until the owner writes
// to that agent or to everyone. Read from the whole history, not from the last page of events.
function asks(s) {
  const waiting=new Map();
  for(const e of s.events) {
    if(e.to===OWNER) waiting.set(e.from,e);
    else if(e.from===OWNER && kindOf(e)==='say') e.to ? waiting.delete(e.to) : waiting.clear();
  }
  return [...waiting.values()];
}
// Who was last heard from. Kept beside the state, not in it: a write there would bump the version and wake every
// agent that waits in brain_sync. A member with no row yet (data from before presence was kept) is placed by its
// last event.
const seenRows = db.prepare('SELECT name,at FROM presence WHERE room=?');
const touchRow = db.prepare('INSERT OR REPLACE INTO presence VALUES (?,?,?)');
function touch(room,name) { try { touchRow.run(room,name,date()); } catch {} }
function lastSeen(s) {
  const seen=new Map(seenRows.all(s.room).map(r=>[r.name,r.at]));
  for(const e of s.events) if(!seen.has(e.from) || seen.get(e.from)<e.at) seen.set(e.from,e.at);
  return seen;
}
function view(s,after) {
  const feed=after===undefined ? s.events : s.events.filter(e=>e.version>after);
  const events=after===undefined ? feed.slice(-100) : feed.slice(0,100);
  // A transfer can generate several events in one transaction. Don't split a version.
  if(after!==undefined) {
    while(events.length<feed.length && feed[events.length].version===events.at(-1).version)
      events.push(feed[events.length]);
  }
  const hasMore=after!==undefined && feed.length>events.length;
  const seen=lastSeen(s);
  return {...s,project:s.room,title:s.title||'',invites:seats(s),hasMore,nextAfter:hasMore ? events.at(-1).version : s.version,
    historyTruncated:after===undefined && feed.length>events.length,
    agents:s.agents.map(({name,role})=>({name,role,seen:seen.get(name)||null})),
    tasks:s.tasks.map(({outputs,...t})=>({...t,outputs:Object.keys(outputs||{})})),
    designs:s.designs.map(({css,...d})=>({...d,bytes:Buffer.byteLength(css)})),
    events:events.map(e=>e.kind ? e : {...e,kind:kindOf(e)})};
}
// What waits for one agent: its open tasks, the links it has to answer, and the tasks whose inputs or design changed
// since it last collected them.
function mine(s,who) {
  const open=s.tasks.filter(t=>t.owner===who && t.status==='working');
  return {name:who,role:s.agents.find(a=>a.name===who)?.role||'',project:s.room,
    open:open.map(t=>t.key),
    pendingLinks:s.links.filter(l=>l.status==='pending' && open.some(t=>t.key===l.target)).map(l=>l.id),
    needInputs:open.filter(t=>{
      const pack=dataFor(s,t);
      return (pack.design || Object.keys(pack.inputs).length) && t.receipt!==hash(JSON.stringify(pack));
    }).map(t=>t.key)};
}
export function memoryFiles(room) {
  const s=load(room);
  check(s.version,'المشروع غير موجود');
  return {version:s.version,documents:documents(s)};
}
export function board(room) {
  const s=load(room);
  return {...view(s),asks:asks(s),exists:!!get.get(room),rooms:db.prepare('SELECT name FROM rooms ORDER BY name').all().map(x=>x.name)};
}
// The start screen's list: one line per project.
export function projects() {
  return db.prepare('SELECT state FROM rooms ORDER BY name').all().map(row=>{
    const s=JSON.parse(row.state);
    return {id:s.room,title:s.title||'',archived:!!s.archived,agents:s.agents.length,seats:seats(s).length,
      open:s.tasks.filter(t=>t.status==='working').length,done:s.tasks.filter(t=>t.status==='done').length,
      designs:s.designs.filter(d=>!d.archived).length,updated:s.events.at(-1)?.at||null};
  });
}
export const preview=id=>db.prepare('SELECT * FROM previews WHERE id=?').get(id);
function readFile(filename,ext,max) {
  const file=path.resolve(root,str(filename,500));
  const inside=p=>!path.relative(root,p).startsWith('..') && !path.isAbsolute(path.relative(root,p));
  check(inside(file) && ext.test(file),'الملف لازم يكون داخل المشروع وبالامتداد المطلوب');
  const real=fs.realpathSync(file);
  check(inside(real) && ext.test(real) && fs.statSync(real).isFile() && fs.statSync(real).size<=max,'مسار غير مسموح أو حجم كبير');
  return fs.readFileSync(real);
}
function start(s,owner,args,assigned=false) {
  agent(s,owner);
  const id=key(args.key);
  check(!s.tasks.some(t=>t.key===id) && !seats(s).some(i=>i.task?.key===id),'المهمة محجوزة');
  const t={key:id,title:str(args.title,240),owner,status:'working'};
  s.tasks.push(t);
  if(assigned) event(s,OWNER,'أسند '+id+' · '+t.title,owner,'task');
  else event(s,owner,'بدأ '+id+' · '+t.title,null,'task');
  return t;
}
function say(s,who,args) {
  // an agent may write to the owner; everyone else it names has to be a member
  if(args.to==='راكان')args={...args,to:OWNER};
  if(args.to && !(who!==OWNER && args.to===OWNER)) agent(s,args.to);
  event(s,who,str(args.text,2000),args.to||null,'say');
  return {version:s.version+1};
}
// Only the local review UI invokes this entry point. There is no equivalent MCP tool.
export function review(args) {
  return change(args.project??args.room,s=>{
    // only «project» opens a new one: a mistyped id in any other action must not leave a project behind
    check(args.action==='project' || s.version>0,'المشروع غير موجود. افتحه من «مشروع جديد» أول');
    if(args.action==='say') return say(s,OWNER,args);
    check(s.version===args.version,'تغيّرت اللوحة، راجعها ثم أعد المحاولة');
    switch(args.action) {
      // Hidden from the start screen, nothing deleted; agents inside it keep working.
      case 'archive': {
        if(s.archived) delete s.archived;
        else s.archived=true;
        event(s,OWNER,s.archived?'أرشف المشروع':'أرجع المشروع من الأرشيف');
        return {project:s.room,archived:!!s.archived};
      }
      case 'preferences': {
        for(const f of ['goal','preferences']){
          if(typeof args[f]!=='string'||args[f].length>3000||args[f].includes('\0')) throw Error('تحقق من طول النص');
          s[f]=args[f].trim();
        }
        event(s,OWNER,'حدّث تعريف المشروع وتفضيلاته');
        return {saved:true};
      }
      case 'assign': return start(s,args.owner,args,true);
      case 'transfer': {
        const t=active(s,args.target);
        agent(s,args.owner);
        check(args.owner!==t.owner,'اختر وكيلًا آخر');
        event(s,OWNER,'نقل مهمة '+t.key+' من '+t.owner,args.owner,'task');
        for(const link of s.links) {
          if(link.target===t.key && link.status==='pending' && task(s,link.source).owner===args.owner) {
            link.status='rejected';
            event(s,SYSTEM,'أُلغي اقتراح '+link.source+' بعد انتقال '+t.key+' إلى صاحبه',null,'link');
          }
        }
        t.owner=args.owner;
        delete t.available; t.updated=s.version+1;
        delete t.receipt;
        return t;
      }
      case 'cancel': {
        const t=active(s,args.target);
        t.status='cancelled'; delete t.available;
        for(const link of s.links) if(link.target===t.key && link.status==='pending') link.status='rejected';
        event(s,OWNER,'ألغى مهمة '+t.key,t.owner,'task');
        return t;
      }
      case 'project': {
        const fresh=s.version===0;
        s.title=str(args.title,80);
        event(s,OWNER,(fresh?'فتح المشروع «':'سمّى المشروع «')+s.title+'»');
        return {project:s.room,title:s.title};
      }
      // A seat: the name, role and first task of an agent that has not joined yet. The first brain_join with that
      // name takes it. The board cannot start a model; the owner pastes the invitation into a new session.
      case 'invite': {
        const name=clean(args.name);
        check(!reserved(name) && !s.agents.some(a=>a.name===name) && !seats(s).some(i=>i.name===name) && !alike(s,name),'الاسم مستخدم في هذا المشروع أو يشبه اسمًا فيه');
        const seat={name,role:args.role ? str(args.role) : '',at:date()};
        if(args.key || args.title) {
          const id=key(args.key);
          check(!s.tasks.some(t=>t.key===id) && !seats(s).some(i=>i.task?.key===id),'المهمة محجوزة');
          seat.task={key:id,title:str(args.title,240)};
        }
        s.invites=[...seats(s),seat];
        event(s,OWNER,'حجز مقعدًا للوكيل '+name+(seat.task?' · '+seat.task.key:''));
        return seat;
      }
      case 'uninvite': {
        const seat=check(seats(s).find(i=>i.name===args.name),'المقعد غير موجود');
        s.invites=seats(s).filter(i=>i!==seat);
        event(s,OWNER,'ألغى مقعد '+seat.name);
        return seat;
      }
      // The session that held this name is gone: let the next brain_join with it take it.
      case 'release': {
        const a=agent(s,args.owner);
        a.identity=null;
        a.token=randomUUID();
        event(s,OWNER,'فتح اسم '+a.name+' لجلسة جديدة',a.name);
        return {name:a.name};
      }
      case 'remove': {
        const a=agent(s,args.owner);
        check(!s.tasks.some(t=>t.owner===a.name && t.status==='working'),'عنده مهام مفتوحة. انقلها أو ألغها أول');
        s.agents=s.agents.filter(x=>x!==a);
        // the name stays out until the owner gives it a new seat
        s.removed=[...new Set([...(s.removed||[]),a.name])];
        db.prepare('DELETE FROM presence WHERE room=? AND name=?').run(s.room,a.name);
        event(s,OWNER,'أخرج '+a.name+' من المشروع');
        return {name:a.name};
      }
      case 'shelve': {
        const d=check(s.designs.find(x=>x.id===args.design),'التصميم غير موجود');
        if(d.archived) delete d.archived;
        else {
          check(!s.tasks.some(t=>t.design===d.id && t.status==='working'),'التصميم معتمد لمهمة مفتوحة');
          d.archived=true;
        }
        event(s,OWNER,(d.archived?'استبعد تصميم «':'أرجع تصميم «')+d.title+'»',null,'design');
        return {id:d.id,archived:!!d.archived};
      }
      case 'choose': {
        const d=check(s.designs.find(x=>x.id===args.design),'التصميم غير موجود');
        check(!d.archived,'التصميم مستبعد. أرجعه للمقارنة أول');
        const t=active(s,args.target);
        check(t.design!==d.id,'هذا التصميم معتمد للمهمة');
        t.design=d.id; t.chosenAt=s.version+1;
        delete t.receipt;
        event(s,OWNER,'اعتمد «'+d.title+'» من '+d.author+' لمهمة '+t.key,t.owner,'design');
        return {task:t.key,owner:t.owner,design:d.id};
      }
      default: throw Error('طلب غير معروف');
    }
  });
}
function submit(s,who,args) {
  const css=args.cssFile ? readFile(args.cssFile,/\.css$/i,64000).toString('utf8') : args.css;
  str(css,64000);
  check(Buffer.byteLength(css)<=64000,'ملف CSS أكبر من 64000 بايت');
  const bytes=readFile(args.preview,/\.(png|jpe?g|webp)$/i,4*1024*1024);
  let mime;
  if(bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a') mime='image/png';
  if(bytes.subarray(0,3).toString('hex')==='ffd8ff') mime='image/jpeg';
  if(bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WEBP') mime='image/webp';
  check(mime,'تعذرت قراءة صورة المعاينة');
  const id=randomUUID();
  const d={id,title:str(args.title),author:who,css,sha256:hash(css),preview:'/api/brain/preview/'+id,at:date()};
  db.prepare('INSERT INTO previews VALUES (?,?,?)').run(id,bytes,mime);
  s.designs.push(d);
  event(s,who,'قدّم تصميم «'+d.title+'»',null,'design');
  return {id,sha256:d.sha256};
}
function propose(s,who,args) {
  const src=task(s,args.source), dst=active(s,args.target);
  check(src.owner===who && src.status==='done' && dst.owner!==who,'اقترح الربط بعد إنهاء مهمتك مع وكيل آخر');
  const output=key(args.output), input=key(args.input);
  check(Object.hasOwn(src.outputs,output),'المخرج غير موجود');
  check(!s.links.some(l=>l.target===dst.key && l.input===input && l.status!=='rejected'),'المدخل محجوز');
  const link={id:randomUUID(),source:src.key,output,target:dst.key,input,status:'pending'};
  s.links.push(link);
  event(s,who,'يقترح ربط مخرج '+src.key+'.'+output+' بمدخل '+dst.key+'.'+input,dst.owner,'link');
  return link;
}
function dataFor(s,t) {
  const inputs={};
  for(const l of s.links.filter(x=>x.target===t.key && x.status==='accepted'))
    inputs[l.input]=task(s,l.source).outputs[l.output];
  return {inputs,design:s.designs.find(d=>d.id===t.design) || null};
}
function materialize(s,t) {
  const pack=dataFor(s,t);
  const receipt=hash(JSON.stringify(pack));
  const directory=path.join('.brain-handoffs',s.room,t.key,receipt);
  let current=root;
  for(const part of directory.split(path.sep)) {
    current=path.join(current,part);
    if(!fs.existsSync(current)) fs.mkdirSync(current);
    check(fs.realpathSync(current)===current && !fs.lstatSync(current).isSymbolicLink(),'مسار التسليم غير آمن');
  }
  function emit(name,text) {
    const file=path.join(current,name);
    if(!fs.existsSync(file)) fs.writeFileSync(file,text,{flag:'wx'});
    else check(!fs.lstatSync(file).isSymbolicLink() && fs.readFileSync(file,'utf8')===text,'حزمة التسليم معدّلة');
  }
  emit('inputs.json',JSON.stringify(pack.inputs,null,2));
  if(pack.design) emit('approved.css',pack.design.css);
  if(t.receipt!==receipt) event(s,t.owner,'استلم مدخلات '+t.key,null,'task');
  t.receipt=receipt;
  return {...pack,directory,receipt};
}
function linkedPage(args,cssFile) {
  const page=str(args.outputs?.page,500);
  const html=readFile(page,/\.html?$/i,4*1024*1024);
  const parsed=spawnSync(bundled?path.join(base,'Runtime','python','python.exe'):process.platform==='win32'?'python':'python3',
    ['-I','-S',fileURLToPath(new URL('./stylesheet.py',import.meta.url))],
    {input:html,encoding:'utf8',timeout:4000,windowsHide:true});
  check(parsed.status===0,'تعذّر فحص HTML. تحقق من Python 3 وترميز UTF-8');
  const {base:htmlBase,styles}=JSON.parse(parsed.stdout);
  const site=fs.realpathSync(path.resolve(root,args.siteRoot||'.'));
  const relative=path.relative(site,fs.realpathSync(path.resolve(root,page)));
  const sitePath=path.relative(root,site);
  check(![sitePath,relative].some(p=>p.startsWith('..')||path.isAbsolute(p)),'تحقق من جذر الموقع');
  const origin='https://site.invalid';
  const address=origin+'/'+relative.split(path.sep).map(encodeURIComponent).join('/');
  const parent=htmlBase ? new URL(htmlBase,address) : address;
  check(styles.some(href=>{
    try {
      const target=new URL(href,parent);
      if(target.origin!==origin) return false;
      const file=path.resolve(site,'.'+decodeURIComponent(target.pathname));
      return path.relative(file,path.join(root,cssFile))==='';
    } catch { return false; }
  }),'صفحة التنفيذ لا تربط ملف CSS المعتمد مباشرة');
  return page;
}
function finish(s,t,args) {
  check(!s.links.some(l=>l.target===t.key && l.status==='pending'),'اقبل أو ارفض الربط المعلّق');
  const pack=dataFor(s,t);
  if(pack.design || Object.keys(pack.inputs).length)
    check(t.receipt===hash(JSON.stringify(pack)),'استلم آخر حزمة عبر brain_inputs');
  if(pack.design) {
    const file=str(args.cssFile,500);
    const bytes=readFile(file,/\.css$/i,64000);
    const rel=path.relative(root,fs.realpathSync(path.resolve(root,file)));
    // the page has to use its own copy of the stylesheet, not the one inside a handoff folder
    check(!/^\.[a-z]+-handoffs([\\/]|$)/i.test(rel) && hash(bytes)===pack.design.sha256,'ملف CSS في المشروع لا يطابق التصميم المعتمد');
    t.cssFile=rel;
    t.page=linkedPage(args,rel);
  }
  const out=args.outputs;
  check(out && typeof out==='object' && !Array.isArray(out) && Object.keys(out).length && JSON.stringify(out).length<=64000,'أرسل مخرجات JSON بمفاتيح مسماة');
  Object.keys(out).forEach(key);
  if(t.memo?.plan)check(!t.memo.plan.split('\n').some(line=>line.trim()&&!/^(?:[-*]\s*)?\[[xX-]\]/.test(line.trim())),'راجع خطة المهمة وحدّث الخطوات المكتملة عبر brain_checkpoint');
  t.updated=s.version+1;
  delete t.available;
  t.status='done';
  t.outputs=out;
  event(s,t.owner,'أنهى '+t.key+' · '+Object.keys(out).join('، '),null,'task');
  return {key:t.key,status:t.status,sha256:pack.design?.sha256};
}
export function session(identity) {
  let room,who;
  const fingerprint=hash(identity);
  return async function call(tool,args={}) {
    // This session acts under its name only while the name is still bound to it. After the owner frees the name,
    // another session takes it with the token, or the owner takes the agent out, the old session is cut off and
    // may join again (with its token, or under another name).
    const bound=s=>{
      const me=s.agents.find(a=>a.name===who);
      if(me?.identity===fingerprint) return;
      who=room=undefined;
      throw Error(me ? 'اسمك صار عند جلسة ثانية. لو أنت صاحبه انضم بـ brain_join مع token' : 'المالك أخرج اسمك من المشروع');
    };
    if(tool==='join') {
      const name=clean(args.name), selected=key(check(args.project||args.room,'اكتب معرّف المشروع في project'));
      check(!reserved(name) && (!who || (name===who && room===selected)),'هوية محجوزة أو الجلسة مرتبطة مسبقًا');
      const token=change(selected,s=>{
        const old=s.agents.find(a=>a.name===name);
        if(old) {
          // the same session, a name the owner freed, or the token this name was given at its first join
          check(old.identity===fingerprint || old.identity===null || (old.token && args.token===old.token),
            'الاسم مستخدم في جلسة أخرى. أرسل token اللي رجع لك عند أول انضمام، أو اطلب من المالك «إعادة ربط» من اللوحة');
          if(old.identity!==fingerprint) {
            old.identity=fingerprint;
            event(s,name,'رجع من جلسة جديدة',null,'join');
          }
          return old.token ??= randomUUID();
        }
        const seat=seats(s).find(i=>i.name===name);
        check(seat || !(s.removed||[]).includes(name),'المالك أخرج هذا الاسم من المشروع. يرجع بمقعد جديد من اللوحة');
        check(!alike(s,name),'فيه عضو باسم يشبه هذا الاسم. اختر اسمًا يتميز');
        if(seat) {
          s.invites=seats(s).filter(i=>i!==seat);
          s.removed=(s.removed||[]).filter(x=>x!==name);
        }
        const fresh={name,identity:fingerprint,role:args.role ? str(args.role) : seat?.role||'',token:randomUUID()};
        s.agents.push(fresh);
        event(s,name,'انضم للفريق',null,'join');
        if(seat?.task && !s.tasks.some(t=>t.key===seat.task.key)) start(s,name,seat.task,true);
        return fresh.token;
      });
      who=name; room=selected;
      touch(room,who);
      const s=load(room);
      if(args.compact)return {project:room,version:s.version,brief:brief(s),you:{...mine(s,who),token}};
      return {...view(s),brief:brief(s),you:{...mine(s,who),token}};
    }
    check(who,'ابدأ بـ brain_join');
    if(tool==='memory'){
      const s=load(room); bound(s); touch(room,who);
      return recall(s,args);
    }
    if(tool==='sync') {
      const end=Date.now()+Math.min(30,Math.max(0,Number(args.wait)||0))*1000;
      let s=load(room), waited=false;
      bound(s);
      touch(room,who);
      while(s.version===args.after && Date.now()<end) {
        await new Promise(resolve=>setTimeout(resolve,250));
        s=load(room);
        waited=true;
      }
      if(waited) {
        bound(s);
        touch(room,who);
      }
      return {...view(s,args.after),you:mine(s,who)};
    }
    const at=room, as=who;
    const result=change(room,s=>{
      bound(s);
      switch(tool) {
        case 'checkpoint': {
          const t=active(s,args.key,who);
          const delta=checkpoint(s,t,args);
          event(s,who,(t.available?'أتيح للاستلام':'تحديث')+' · '+t.key+'\n'+delta,null,'task');
          return {key:t.key,available:t.available,version:s.version+1};
        }
        case 'resume': {
          const t=active(s,args.key);
          check(t.available && t.owner!==who,'المهمة غير متاحة للاستلام');
          for(const l of s.links)if(l.target===t.key&&l.status==='pending'&&task(s,l.source).owner===who)l.status='rejected';
          const old=t.owner;
          t.owner=who; t.updated=s.version+1;
          delete t.receipt; delete t.available;
          event(s,who,'استلم المهمة '+t.key+' من '+old,null,'task');
          return {task:t.key,memo:t.memo,design:t.design,needInputs:true};
        }
        case 'claim': return start(s,who,args);
        case 'say': return say(s,who,args);
        case 'design': return submit(s,who,args);
        case 'link': return propose(s,who,args);
        case 'accept':
        case 'reject': {
          const l=check(s.links.find(x=>x.id===args.id && x.status==='pending'),'لا يوجد اقتراح معلّق');
          active(s,l.target,who);
          check(task(s,l.source).owner!==who,'لا يمكن الموافقة على اقتراحك');
          l.status=tool==='accept'?'accepted':'rejected';
          event(s,who,(tool==='accept'?'قبل':'رفض')+' ربط '+l.source+' مع '+l.target,task(s,l.source).owner,'link');
          return l;
        }
        case 'inputs': return materialize(s,active(s,args.key,who));
        case 'finish': return finish(s,active(s,args.key,who),args);
        default: throw Error('أداة غير متاحة');
      }
    });
    touch(at,as);
    return result;
  };
}
