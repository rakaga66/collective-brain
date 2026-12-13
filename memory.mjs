import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

const short=(v,n=220)=>String(v||'').trim().slice(0,n);
const fields={profile:'وصف الجزء',plan:'خطوات التنفيذ',tools:'الأدوات',files:'الملفات',result:'المنجز',checks:'التحقق',next:'الخطوة التالية',blockers:'العوائق'};
const taskLabel=t=>t.title+' ('+t.key+') · '+t.owner;
function choices(s){
  const selected=new Map();
  for(const t of s.tasks){
    const d=s.designs.find(x=>x.id===t.design&&!x.archived);
    if(d && t.status!=='cancelled'){
      const v=selected.get(d.sha256)||{...d,count:0};
      v.count++;
      v.last=Math.max(v.last||0,t.chosenAt||0);
      selected.set(d.sha256,v);
    }
  }
  return [...selected.values()].sort((a,b)=>b.count-a.count||b.last-a.last);
}
function taste(s){
  const rows=choices(s).map(d=>{
    const colors=[...new Set(d.css.replace(/\/\*[\s\S]*?\*\//g,'').match(/#[a-f0-9]{3,8}\b/gi)||[])].slice(0,7);
    return '- '+d.title+' · '+d.author+' · مرات الاعتماد '+d.count+' '+colors.join(' ');
  });
  return [s.preferences,...rows].filter(Boolean).join('\n')||'لم تُحفظ تفضيلات بعد.';
}
export function brief(s){
  const latest=[...s.tasks].sort((a,b)=>(b.updated||0)-(a.updated||0));
  const focus=latest.filter(t=>t.status==='working').slice(0,6);
  const recent=latest.filter(t=>t.status==='done').slice(0,3);
  return ['# '+(s.title||s.room),short(s.goal,450),short(taste(s),600),
    ...focus.map(t=>[t.available?'جاهزة للاستلام':'قيد العمل',taskLabel(t),short(t.memo?.result),short(t.memo?.next),short(t.memo?.blockers)].filter(Boolean).join(' · ')),
    ...recent.map(t=>'اكتمل · '+taskLabel(t)+' · '+short(t.memo?.result||Object.keys(t.outputs||{}).join(', '))),
    ...s.events.filter(e=>e.kind==='say').slice(-2).map(e=>e.from+' · '+short(e.text))].filter(Boolean).join('\n').slice(0,4200);
}
export function checkpoint(s,t,args){
  const memo={...t.memo};
  const delta=[];
  for(const [k,title] of Object.entries(fields)){
    if(args[k]===undefined) continue;
    const val=args[k];
    if(typeof val!=='string'||val.includes('\0')||val.length>(k==='plan'?8000:2500))throw Error('تحقق من '+title);
    memo[k]=val.trim();
    delta.push(title+' · '+(memo[k]||'تم المسح'));
  }
  if(!delta.length&&!args.release)throw Error('اذكر خطوة أو نتيجة لتحديث الذاكرة');
  if(args.release&&!memo.next)throw Error('اكتب ما يحتاجه الوكيل التالي في next');
  t.memo=memo;
  t.updated=s.version+1;
  t.available=args.release===true;
  return delta.join('\n');
}
function sections(s){
  const plan=[],parts=[],handoff=[];
  for(const t of s.tasks){
    const m=t.memo||{};
    const state=t.status==='done'?'x':t.status==='cancelled'?'-':' ';
    plan.push('- ['+state+'] '+taskLabel(t)+(t.available?' · جاهزة للاستلام':''));
    for(const step of (m.plan||'').split('\n').filter(Boolean)){
      const row=step.trim().replace(/^[-*]\s+/,'');
      plan.push('  - '+(/^\[[xX -]\]/.test(row)?row:'[ ] '+row));
    }
    const details=(keys)=>keys.filter(k=>m[k]).map(k=>'- '+fields[k]+' · '+m[k]);
    plan.push(...details(['tools','checks']));
    parts.push('## '+taskLabel(t),...details(['profile','files','result','checks']));
    if(t.outputs)parts.push('- المخرجات · '+Object.keys(t.outputs).join('، '));
    const design=s.designs.find(x=>x.id===t.design);
    if(design)parts.push('- التصميم المعتمد · '+design.title+' · '+design.sha256);
    if(t.status==='working')handoff.push('## '+taskLabel(t),...details(['result','checks','blockers','next']));
  }
  for(const l of s.links)parts.push('- '+l.source+'.'+l.output+' → '+l.target+'.'+l.input+' · '+l.status);
  const log=s.events.map(e=>'- '+e.at+' · '+e.from+' · '+e.text);
  return {project:[s.goal,...parts],plan,preferences:[taste(s)],handoff:[brief(s),...handoff],log};
}
export function documents(s){
  return Object.fromEntries(Object.entries(sections(s)).map(([k,rows])=>[k,['# '+({project:'تعريف المشروع',plan:'خطة العمل',handoff:'تسليم الجلسة',preferences:'تفضيلات المالك',log:'سجل التحديثات'})[k]+' · '+(s.title||s.room),'الإصدار '+s.version,...rows.filter(Boolean)].join('\n\n')+'\n']));
}
export function recall(s,args){
  const name=args.section||'handoff';
  const docs=documents(s);
  if(name!=='style'&&!Object.hasOwn(docs,name))throw Error('قسم غير معروف');
  const text=name==='style'?choices(s)[0]?.css||'':docs[name];
  const off=args.offset??0;
  if(!Number.isSafeInteger(off)||off<0||off>text.length)throw Error('موضع غير صالح');
  const end=Math.min(off+6000,text.length);
  return {section:name,version:s.version,text:text.slice(off,end),nextOffset:end<text.length?end:null};
}
// Write projections while SQLite holds the project write lock. No client controls a filename.
export function publish(home,s){
  let dir=home;
  for(const part of ['memory',s.room]){
    dir=path.join(dir,part);
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    if(fs.lstatSync(dir).isSymbolicLink())throw Error('مجلد الذاكرة رابط رمزي');
  }
  for(const [k,text] of Object.entries(documents(s))){
    const dest=path.join(dir,k.toUpperCase()+'.md');
    const tmp=dest+'.'+randomUUID()+'.tmp';
    fs.writeFileSync(tmp,text,{flag:'wx',mode:0o600});
    try{fs.renameSync(tmp,dest);}finally{fs.rmSync(tmp,{force:true});}
  }
}
