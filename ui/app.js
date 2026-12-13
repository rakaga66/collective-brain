// The owner's board. / is the start screen; /?project=<id> is that project's room («room» in older links
// means the same). Everything shown is read from /api/brain; every change is one POST the server validates.
const $=id=>document.getElementById(id);
const SVG='http://www.w3.org/2000/svg';
const OWNER='راكان الزهراني';
const params=new URLSearchParams(location.search);
const project=params.get('project')||params.get('room')||'';
const store={
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k,v) { try { localStorage.setItem(k,v); } catch {} }
};
let current=null, list=[], meta=null, selected='', running=0, signature='', filter='all', unread=0, lastVersion=0, zoomAt=0;

// ---------- small helpers ----------
function el(tag,text,cls) {
  const node=document.createElement(tag);
  if(text!=null) node.textContent=text;
  if(cls) node.className=cls;
  return node;
}
function icon(name) {
  const svg=document.createElementNS(SVG,'svg'), use=document.createElementNS(SVG,'use');
  svg.setAttribute('class','icon');
  svg.setAttribute('aria-hidden','true');
  use.setAttribute('href','#i-'+name);
  svg.append(use);
  return svg;
}
function button(text,cls,onclick) {
  const b=el('button',text,cls);
  b.type='button';
  b.onclick=onclick;
  return b;
}
function options(id,items) {
  const select=$(id), value=select.value, same=JSON.stringify(items);
  // unchanged lists are left alone, so a dropdown the owner has open is not rebuilt under his hand
  if(select.dataset.items===same) return;
  select.dataset.items=same;
  select.replaceChildren(...items.map(([k,v])=>new Option(v,k)));
  if(items.some(([k])=>k===value)) select.value=value;
}
// Arabic counts: one, two, 3 to 10, then the rest
function count(n,[none,one,two,few,many]) {
  if(n===0) return none;
  if(n===1) return one;
  if(n===2) return two;
  return n+' '+(n%100>=3 && n%100<=10 ? few : many);
}
const words={
  agents:['بدون وكلاء','وكيل واحد','وكيلان','وكلاء','وكيلًا'],
  open:['لا مهام مفتوحة','مهمة مفتوحة','مهمتان مفتوحتان','مهام مفتوحة','مهمة مفتوحة'],
  designs:['بدون تصاميم','تصميم واحد','تصميمان','تصاميم','تصميمًا'],
  projects:['بدون مشاريع','مشروع واحد','مشروعان','مشاريع','مشروعًا'],
  fresh:['','تصميم جديد','تصميمان جديدان','تصاميم جديدة','تصميمًا جديدًا']
};
const stats=p=>[count(p.agents,words.agents),count(p.open,words.open),count(p.designs,words.designs)].join(' · ');
const clock=iso=>new Date(iso).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'});
function ago(iso) {
  if(!iso) return '';
  const minutes=Math.max(0,Math.round((Date.now()-Date.parse(iso))/60000));
  if(minutes<1) return 'الآن';
  if(minutes<60) return 'قبل '+minutes+' د';
  if(minutes<1440) return 'قبل '+Math.round(minutes/60)+' س';
  return new Date(iso).toLocaleDateString('en-GB',{day:'2-digit',month:'2-digit'});
}
const live=iso=>!!iso && Date.now()-Date.parse(iso)<90000;
function avatar(name,small) {
  let sum=0;
  for(const ch of name) sum=(sum*31+ch.codePointAt(0))%997;
  return el('span',Array.from(name.trim())[0]||'؟','avatar'+(small?' sm':'')+(name===OWNER?' tone-owner':' tone-'+(sum%5+1)));
}
function toast(text,error=false) {
  const box=$('toasts'), node=el('div',text,'toast'+(error?' error':''));
  node.setAttribute('role',error?'alert':'status');
  box.append(node);
  // shown again as the newest thing in the top layer, so it sits above a dialog that is open
  try {
    if(box.matches(':popover-open')) box.hidePopover();
    box.showPopover();
  } catch {}
  setTimeout(()=>{
    node.remove();
    if(!box.children.length) try { box.hidePopover(); } catch {}
  },error?6000:3200);
}
const fail=form=>form.querySelector('.fail');
function openDialog(id) {
  for(const f of $(id).querySelectorAll('.fail')) f.hidden=true;
  $(id).showModal();
}
const size=bytes=>bytes<1024 ? bytes+' B' : (bytes/1024).toFixed(1)+' KB';
function health(ok) {
  $('health').textContent=ok?'متصل':'انقطع الاتصال باللوحة';
  $('health').className=ok?'on':'off';
}
const down='اللوحة ما ترد. تأكد إن الخادم شغّال ثم جرّب مرة ثانية';
async function getJSON(path) {
  let r;
  try { r=await fetch(path,{signal:AbortSignal.timeout(6000)}); } catch { throw Error(down); }
  const body=await r.json();
  if(!r.ok) throw Object.assign(Error(body.error||'تعذّر الطلب'),{status:r.status});
  return body;
}
const done={assign:'تم إسناد المهمة للوكيل',transfer:'تم نقل المهمة',choose:'تم حفظ الاعتماد. الوكيل يستلمه عند المزامنة',invite:'تم حجز المقعد',
  uninvite:'تم إلغاء المقعد',release:'الاسم مفتوح الآن لجلسة جديدة',remove:'خرج الوكيل من المشروع',cancel:'تم إلغاء المهمة',project:'تم حفظ اسم المشروع'};
// One owner action. The server refuses an action taken on an older board, and agents write all the time, so the
// version is read right before sending and a refusal for that reason alone is tried again.
async function post(action,data={},{target=project,version,report}={}) {
  if(report) report.hidden=true;
  try {
    for(let attempt=0;;attempt++) {
      const v=version ?? (action==='say' ? 0 : (await getJSON('/api/brain?project='+encodeURIComponent(target))).version);
      let r;
      try {
        r=await fetch('/api/brain',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,project:target,version:v,...data})});
      } catch { throw Error(down); }
      const result=await r.json();
      if(r.ok) {
        if(done[action]) toast(done[action]);
        return result;
      }
      if(attempt<2 && version===undefined && /تغيّرت اللوحة/.test(result.error||'')) continue;
      throw Error(result.error||'تعذّر الطلب');
    }
  } catch(e) {
    // a form inside a dialog says its own error; a toast would sit behind the dialog's own words
    if(report) {
      report.textContent=e.message;
      report.hidden=false;
    } else toast(e.message,true);
    return null;
  } finally {
    if(project) await refresh(true);
    else await loadHome();
  }
}
function ask({title,text,ok}) {
  $('confirm-title').textContent=title;
  $('confirm-text').textContent=text;
  $('confirm-ok').textContent=ok;
  return new Promise(resolve=>{
    const box=$('confirm');
    let answer=false;
    $('confirm-ok').onclick=()=>{ answer=true; box.close(); };
    $('confirm-no').onclick=()=>box.close();
    box.onclose=()=>resolve(answer);
    box.showModal();
  });
}
async function copy(text,node) {
  let ok=false;
  try { await navigator.clipboard.writeText(text); ok=true; } catch {}
  if(!ok && node) {
    const range=document.createRange();
    range.selectNodeContents(node);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    try { ok=document.execCommand('copy'); } catch {}
  }
  toast(ok?'تم النسخ':'ما قدرت أنسخ. حدّد النص وانسخه بيدك',!ok);
  return ok;
}
async function loadMeta() {
  meta ??= await getJSON('/api/brain/meta');
  return meta;
}
async function loadList() {
  const found=(await getJSON('/api/brain/projects')).projects;
  // only what exists: a new board has no project until the owner opens one or an agent joins one
  list=found;
  list.sort((a,b)=>(b.updated||'').localeCompare(a.updated||''));
  return list;
}
const label=p=>p.title||p.id;

// ---------- the invitation an agent session receives ----------
function invitation(seat,p) {
  const role=seat.role;
  return [
    'أنت وكيل في «العقل الجماعي» لمشروع '+(p.title?p.title+' ('+p.id+')':p.id)+'.',
    'اسمك: '+seat.name,
    ...(role?['دورك: '+role]:[]),
    '',
    '1. استدعِ brain_join من خادم collective-brain بهذه القيم: name="'+seat.name+'"، '+(role?'role="'+role+'"، ':'')+'project="'+p.id+'". احتفظ بـ you.token اللي يرجع لك عشان ترجع بنفس الاسم لو انقطعت الجلسة.',
    '2. اقرأ brief وyou، ثم استخدم brain_memory للقسم المطلوب من plan وproject وpreferences وhandoff. راجع brain_sync.',
    seat.task
      ? '3. مهمتك الأولى مسندة لك بالمعرّف '+seat.task.key+': '+seat.task.title+'. أعلن خطتك بـ brain_say قبل ما تبدأ.'
      : '3. احجز مهمتك بـ brain_claim قبل ما تبدأ، وأعلن خطتك بـ brain_say.',
    '4. كل تنسيقك مع الوكلاء عبر أدوات brain_* فقط، وراجع brain_sync عند كل مرحلة. لو تحتاج قراري اكتب لي بـ brain_say مع قيمة to الخاصة بصاحب المشروع في وصف الأداة.',
    'حدّث brain_checkpoint بخطة كاملة بصيغة Markdown تتضمن مربعات اختيار للخطوات المكتملة والمتبقية، والأدوات والملفات والنتائج والتحقق والخطوة التالية عند كل مرحلة وقبل نهاية الجلسة. عند التسليم لوكيل آخر استخدم release=true مع next. لا تسجل أسرارًا.',
    '5. قبل التنفيذ استلم المدخلات والتصميم المعتمد بـ brain_inputs، وسلّم نتائجك بـ brain_finish ثم اقترح ربطها بـ brain_link.',
    '',
    'لو أدوات brain_* ما ظهرت عندك قل لي ولا تكمل.'
  ].join('\n');
}
// a note is text with left-to-right pieces (paths, commands) kept in their own direction
const code=text=>({code:text});
function parts(node,items) {
  node.replaceChildren(...items.map(x=>{
    if(typeof x==='string') return x;
    const piece=el('bdi',x.code,'mono');
    piece.dir='ltr';
    return piece;
  }));
}
function client(kind) {
  const file=meta.mcp.replaceAll('\\','/');
  const exe=meta.executable.replaceAll('\\','/');
  if(kind==='claude') return {
    note:['شغّل هذا الأمر مرة وحدة في الطرفية، ويصير الخادم متاحًا لـ Claude Code في كل مجلداتك. تأكد بعدها من قائمة ',code('/mcp'),' داخل الجلسة:'],
    text:'claude mcp add --scope user collective-brain -- "'+exe+'" "'+file+'"'};
  if(kind==='codex') return {
    note:['أضف هذا في ملف ',code('~/.codex/config.toml'),' أو ملف ',code('.codex/config.toml'),' داخل المشروع، وتأكد بعدها بالأمر ',code('codex mcp get collective-brain'),' إن الخادم ظاهر:'],
    text:'[mcp_servers.collective-brain]\ncommand = "'+exe+'"\nargs = ["'+file+'"]\nenv_vars = ["CODEX_THREAD_ID", "BRAIN_IDENTITY"]'};
  return {
    note:['Cursor وAntigravity وClaude Desktop وأي عميل يقرأ ',code('mcpServers'),' من ملف إعداد: أضف هذا فيه ثم أعد تشغيل العميل.'],
    text:JSON.stringify({mcpServers:{'collective-brain':{command:exe,args:[file]}}},null,2)};
}
async function openConnect() {
  try { await loadMeta(); } catch(e) { return toast(e.message,true); }
  const show=kind=>{
    const c=client(kind);
    parts($('client-note'),c.note);
    $('client-text').textContent=c.text;
    for(const b of $('clients').children) b.setAttribute('aria-pressed',String(b.dataset.c===kind));
  };
  for(const b of $('clients').children) b.onclick=()=>show(b.dataset.c);
  show('claude');
  const p=list.find(x=>x.id===(project||store.get('brain-project')))||list.find(x=>!x.archived)||{id:project||'[معرّف المشروع]',title:''};
  $('join-text').textContent=invitation({name:'[اسم الوكيل]',role:'[دوره]'},p);
  $('server-line').textContent='collective-brain · '+meta.node+' · build '+meta.build.slice(0,8);
  openDialog('connect-dialog');
}
let selectedBoard=null, selectionVersion=0;
async function loadSeatBoard() {
  const id=$('seat-project').value, sequence=++selectionVersion;
  const submit=$('seat-form').querySelector('button[type=submit]');
  selectedBoard=null;
  submit.disabled=true;
  try {
    const state=await getJSON('/api/brain?project='+encodeURIComponent(id));
    if(sequence!==selectionVersion) return;
    selectedBoard=state;
    $('seat-title').oninput();
  } catch(e) {
    if(sequence!==selectionVersion) return;
    toast(e.message,true);
  } finally {
    if(sequence===selectionVersion) submit.disabled=false;
  }
}
$('seat-project').onchange=loadSeatBoard;
async function openSeat(preset) {
  await loadList().catch(()=>{});
  const items=list.filter(p=>!p.archived || p.id===project).map(p=>[p.id,label(p)]), want=project||store.get('brain-project')||'';
  if(project && !items.some(([id])=>id===project)) items.unshift([project,current?.title||project]);
  // a seat belongs to a project: with none yet, the first step is to open one
  if(!items.length) {
    toast('افتح مشروعًا أول، وبعدها احجز له وكيلًا');
    return openProject(false);
  }
  options('seat-project',items);
  $('seat-project').value=items.some(([id])=>id===want) ? want : items[0][0];
  $('seat-form').hidden=!!preset;
  $('seat-done').hidden=!preset;
  $('seat-h').textContent=preset?'رسالة انضمام '+preset.seat.name:'وكيل جديد';
  if(preset) $('invite-text').textContent=invitation(preset.seat,preset.project);
  openDialog('seat-dialog');
  if(!preset) loadSeatBoard();
}
function openProject(rename,id) {
  $('project-h').textContent=rename?'اسم المشروع':'مشروع جديد';
  $('project-submit').textContent=rename?'حفظ الاسم':'افتح المشروع';
  $('project-id-field').hidden=rename;
  $('project-id-input').required=!rename;
  $('project-form').reset();
  delete $('project-id-input').dataset.touched;
  if(rename) $('project-title').value=current?.title||'';
  if(id) {
    $('project-id-input').value=id;
    $('project-id-input').dataset.touched='1';
  }
  // any project can be put away from the start screen; nothing is deleted
  $('archive').hidden=!rename;
  $('project-form').dataset.mode=rename?'rename':'create';
  feedback();
  openDialog('project-dialog');
  $('project-title').focus();
}

// ---------- the start screen ----------
function renderHome() {
  const all=list, away=all.filter(p=>p.archived);
  const shown=all.filter(p=>!p.archived);
  $('archived').hidden=!away.length;
  $('archived').firstElementChild.textContent='المؤرشفة ('+away.length+')';
  $('archived-list').replaceChildren(...away.map(p=>{
    const row=el('div',null,'shelved');
    row.append(el('span',label(p)),button('أرجعه للقائمة','text-btn',async ()=>{
      if(await post('archive',{},{target:p.id})) toast('رجع المشروع للقائمة');
    }));
    return row;
  }));
  return renderProjects(shown,away.length);
}
function renderProjects(list,away) {
  const agents=list.reduce((n,p)=>n+p.agents,0), open=list.reduce((n,p)=>n+p.open,0), real=list.filter(p=>p.updated);
  $('pulse').textContent=real.length ? [count(real.length,words.projects),count(agents,words.agents),count(open,words.open)].join(' · ') : '';
  const last=list.find(p=>p.id===store.get('brain-project'))||list[0];
  $('enter').classList.toggle('main',!!last);
  $('new-project').classList.toggle('main',!last);
  const doors=$('enter').parentNode;
  // Match keyboard order to the most useful way in on a new board.
  const first=last ? $('enter') : $('new-project');
  if(doors.firstElementChild!==first) doors.prepend(first);
  $('enter').href=last ? '/?project='+encodeURIComponent(last.id) : '/';
  $('enter-sub').textContent=!last ? 'افتح أول مشروع وادخل غرفته' : last.updated ? 'ادخل «'+label(last)+'»: '+stats(last) : 'ادخل «'+label(last)+'» واربط أول وكيل';
  if(!list.length) {
    // nothing is made up: with no project to show, the list says how one opens
    const blank=el('div',null,'blank');
    blank.append(el('strong',away?'كل مشاريعك مؤرشفة':'ما فيه مشاريع للحين'),
      el('p',away?'أرجع واحدًا من «المؤرشفة» تحت، أو افتح مشروعًا جديدًا.':'سمِّ مشروعك، ثم احجز مقعدًا لوكيلك. الصق دعوته في جلسة متصلة بالخادم ليظهر هنا.'),
      button('مشروع جديد','btn primary',()=>openProject(false)));
    return $('projects').replaceChildren(blank);
  }
  $('projects').replaceChildren(...list.map(p=>{
    const row=el('a',null,'project');
    row.href='/?project='+encodeURIComponent(p.id);
    const name=el('span',null,'p-name');
    const id=el('bdi',p.id);
    id.dir='ltr';
    name.append(el('strong',label(p)));
    if(p.title) name.append(id);
    row.append(name,el('span',p.updated?stats(p)+(p.seats?' · '+p.seats+' بانتظار الانضمام':''):'ما بدأ. ادخل واربط أول وكيل','p-stats'),el('span',ago(p.updated),'p-time'),icon('next'));
    return row;
  }));
}
let previousHome;
async function loadHome() {
  try {
    await loadList();
    health(true);
    const signature=JSON.stringify(list.map(p=>[p,ago(p.updated)]));
    if(previousHome!==signature) {
      const active=document.activeElement;
      const focus=active?.matches('.project') ? active.href : '';
      renderHome();
      if(focus) [...document.querySelectorAll('.project')].find(x=>x.href===focus)?.focus({preventScroll:true});
      previousHome=signature;
    }
  } catch {
    health(false);
    if(previousHome===undefined) {
      const blank=el('div',null,'blank');
      blank.append(el('strong','تعذّر تحميل المشاريع'),el('p',down),button('إعادة المحاولة','btn',loadHome));
      $('projects').replaceChildren(blank);
    }
  }
}

// ---------- shortcuts ----------
// Buttons to the owner's other local tools, read from his own links.json (see the README). A press asks the server,
// which starts the tool first when it is down. The tool opens in a tab of its own, so the board stays where it is.
async function loadShortcuts() {
  let found;
  try { found=(await getJSON('/api/links')).links; } catch { return; }
  $('shortcuts').replaceChildren(...found.map(link=>{
    const b=button(link.title,'btn ghost sm',async ()=>{
      // opened by the click itself, which is when a browser allows a new tab; it waits there while the tool starts
      const tab=window.open('about:blank');
      try {
        tab.opener=null;
        tab.document.title=link.title;
        tab.document.body.textContent='جارٍ فتح '+link.title;
      } catch {}
      b.disabled=true;
      try {
        let r;
        try {
          r=await fetch('/api/links/open',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:link.id,url:link.url})});
        } catch { throw Error(down); }
        const body=await r.json();
        if(r.status===409) {
          // links.json changed since this page read it: show the buttons as they are now
          loadShortcuts();
          throw Error('الاختصارات تغيّرت وتحدّثت قدامك. اضغط الزر مرة ثانية');
        }
        if(!r.ok) throw Error(body.error||'تعذّر الطلب');
        if(tab) tab.location.replace(body.url);
        else location.assign(body.url);
      } catch(e) {
        try { tab?.close(); } catch {}
        toast(e.message,true);
      } finally { b.disabled=false; }
    });
    return b;
  }));
}

// ---------- a project's room ----------
function setView(v) {
  if(!['team','designs','links','memory','log'].includes(v)) v='team';
  $('room').dataset.view=v;
  for(const b of $('nav').children) b.dataset.view===v ? b.setAttribute('aria-current','page') : b.removeAttribute('aria-current');
  history.replaceState(null,'',location.pathname+location.search+(v==='team'?'':'#'+v));
  fitLog();
  if(v==='log') $('events').scrollTop=$('events').scrollHeight;
  // opening the designs is what clears «new designs»
  if(v==='memory'&&current)showMemory(current);
  if(v==='designs' && current) display(current,false);
}
function badge(id,n) {
  $(id).hidden=!n;
  $(id).textContent=n;
}
function taskRow(t,s,names) {
  const row=el('li',null,'task');
  row.dataset.status=t.status;
  const top=el('div',null,'task-top');
  top.append(el('bdi',t.title,'task-title'),el('span',{working:'قيد التنفيذ',done:'مكتملة',cancelled:'ملغاة'}[t.status]||t.status,'status '+t.status));
  const id=el('small',t.key,'task-key');
  id.dir='ltr';
  row.append(top,id);
  const design=s.designs.find(d=>d.id===t.design);
  if(design) row.append(el('small','المعتمد: '+design.title+' من '+design.author,'good'));
  if(t.cssFile) row.append(el('bdi',t.page+' → '+t.cssFile,'file'));
  if(t.status==='done' && t.outputs.length) {
    const out=el('small','المخرجات: '+t.outputs.join('، '));
    out.dir='auto';
    row.append(out);
  }
  if(t.status==='working') {
    const acts=el('div',null,'task-acts');
    if(names.length>1 && names.includes(t.owner)) acts.append(button('نقل','text-btn move',()=>{
      $('moving').textContent=t.title+' · عند '+t.owner;
      options('next',names.filter(n=>n!==t.owner).map(n=>[n,n]));
      $('move').onsubmit=async e=>{
        e.preventDefault();
        if(await post('transfer',{owner:$('next').value,target:t.key},{report:fail($('move'))})) $('transfer').close();
      };
      openDialog('transfer');
    }));
    acts.append(button('إلغاء','text-btn warn cancel',async ()=>{
      if(await ask({title:'إلغاء المهمة',text:'«'+t.title+'» تتقفل بدون مخرجات، والمعرّف '+t.key+' ما ينحجز مرة ثانية.',ok:'إلغاء المهمة'}))
        await post('cancel',{target:t.key});
    }));
    row.append(acts);
  }
  return row;
}
function laneHead(name,role,state,cls) {
  const head=el('header');
  const who=el('div',null,'who');
  who.append(el('h3',name),el('span',state,'seen'+(cls?' '+cls:'')));
  head.append(avatar(name),who,el('p',role||'بدون دور محدد','role'));
  return head;
}
function renderTeam(s) {
  const names=s.agents.map(a=>a.name);
  const lanes=s.agents.map(a=>{
    const lane=el('section',null,'lane');
    const tasks=s.tasks.filter(t=>t.owner===a.name);
    lane.append(laneHead(a.name,a.role,live(a.seen)?'نشط الآن':a.seen?ago(a.seen):'ما ظهر',live(a.seen)?'on':''));
    const box=el('ul',null,'tasks');
    // open work first, then the newest finished
    box.append(...[...tasks.filter(t=>t.status==='working'),...tasks.filter(t=>t.status!=='working').reverse()].map(t=>taskRow(t,s,names)));
    if(!tasks.length) box.append(el('li','ما عنده مهام','none'));
    const foot=el('div',null,'lane-foot');
    foot.append(button('إسناد مهمة','text-btn',()=>openAssign(a.name)),button('إعادة ربط','text-btn release',async ()=>{
      if(await ask({title:'إعادة ربط '+a.name,text:'استخدمها لما تنقفل جلسة الوكيل وما يقدر يرجع باسمه. أول جلسة تنضم باسم «'+a.name+'» تاخذ مهامه.',ok:'افتح الاسم'}))
        await post('release',{owner:a.name});
    }));
    if(!tasks.some(t=>t.status==='working')) foot.append(button('إخراج','text-btn warn remove',async ()=>{
      if(await ask({title:'إخراج '+a.name,text:'يطلع من الفريق، ومهامه المنتهية تبقى في السجل.',ok:'إخراج'}))
        await post('remove',{owner:a.name});
    }));
    lane.append(box,foot);
    return lane;
  });
  for(const seat of s.invites) {
    const lane=el('section',null,'seat');
    lane.append(laneHead(seat.name,seat.role,'بانتظار الانضمام'));
    const box=el('ul',null,'tasks');
    if(seat.task) {
      const row=el('li',null,'task');
      const top=el('div',null,'task-top');
      top.append(el('bdi',seat.task.title,'task-title'),el('span','تنتظره','status pending'));
      const id=el('small',seat.task.key,'task-key');
      id.dir='ltr';
      row.append(top,id);
      box.append(row);
    }
    const foot=el('div',null,'lane-foot');
    foot.append(button('رسالة الانضمام','text-btn',()=>openSeat({seat,project:{id:s.project,title:s.title}})),button('إلغاء المقعد','text-btn warn',async ()=>{
      if(await ask({title:'إلغاء المقعد',text:'ينحذف مقعد «'+seat.name+'» ومهمته المحجوزة.',ok:'إلغاء المقعد'}))
        await post('uninvite',{name:seat.name});
    }));
    lane.append(box,foot);
    lanes.push(lane);
  }
  // tasks whose agent left the project
  const orphans=s.tasks.filter(t=>!names.includes(t.owner));
  if(orphans.length) {
    const lane=el('section',null,'lane');
    const head=el('header');
    const who=el('div',null,'who');
    who.append(el('h3','وكلاء غادروا'));
    head.append(avatar('؟'),who,el('p','مهامهم باقية للرجوع لها','role'));
    const box=el('ul',null,'tasks');
    box.append(...orphans.map(t=>{
      const row=taskRow(t,s,names);
      row.querySelector('.task-key').textContent=t.key+' · '+t.owner;
      return row;
    }));
    lane.append(head,box);
    lanes.push(lane);
  }
  if(!lanes.length) {
    const blank=el('div',null,'blank'), acts=el('div',null,'actions');
    if(!s.exists) {
      // an id nobody opened yet: the owner names it here, or an agent's first join opens it
      blank.append(el('strong','هذا المشروع ما انفتح للحين'),el('p','سمّه وافتحه من هنا، أو خلّ أول وكيل ينضم له بمعرّفه.'));
      acts.append(button('افتح المشروع','btn primary',()=>openProject(false,s.project)));
      blank.append(acts);
      return $('team').replaceChildren(blank);
    }
    blank.append(el('strong','ما انضم أحد للحين'),el('p','احجز مقعدًا لأول وكيل وانسخ رسالة انضمامه، أو اربط عميلك بالخادم وخلّ الوكيل ينضم باسمه.'));
    acts.append(button('وكيل جديد','btn primary',()=>openSeat()),button('ربط العملاء','btn',openConnect));
    blank.append(acts);
    lanes.push(blank);
  }
  $('team').replaceChildren(...lanes);
}
// An agent's question to the owner stays until he writes back to that agent or to everyone, or marks it read.
function renderInbox(s) {
  const read=Number(store.get('brain-read-'+s.project))||0, names=s.agents.map(a=>a.name);
  const waiting=(s.asks||[]).filter(e=>e.version>read), fresh=unseen(s);
  const rows=waiting.map(e=>{
    const row=el('div',null,'ask'), here=names.includes(e.from);
    // an agent that left cannot be written to alone
    const reply=button(here?'رد':'رد للجميع','btn sm',()=>{
      if(matchMedia('(max-width:999px)').matches) setView('log');
      $('to').value=here?e.from:'';
      $('text').focus();
    });
    const body=el('p',e.text);
    row.append(body,reply,el('small',e.from+' يسألك · '+clock(e.at)));
    return row;
  });
  if(fresh.length) {
    const row=el('div',null,'decide');
    row.append(el('p',count(fresh.length,words.fresh)+' للمقارنة'),button('قارن','btn sm',()=>setView('designs')));
    rows.push(row);
  }
  $('inbox').hidden=!rows.length;
  const head=el('h2','بانتظارك');
  if(waiting.length) head.append(' ',button('قرأتها','text-btn',()=>{
    store.set('brain-read-'+s.project,String(s.version));
    delete drawn.inbox;
    renderInbox(s);
  }));
  // emptied too when nothing waits, so an answered question does not stay in the page behind a hidden box
  $('inbox').replaceChildren(...(rows.length ? [head,...rows] : []));
}
// designs the owner has not opened in the designs view yet (kept per project in this browser)
function unseen(s) {
  let seen=[];
  try { seen=JSON.parse(store.get('brain-designs-'+s.project)||'[]'); } catch {}
  return s.designs.filter(d=>!d.archived && !seen.includes(d.id));
}
function renderDesigns(s) {
  const shown=s.designs.filter(d=>!d.archived), away=s.designs.filter(d=>d.archived);
  if(!shown.some(d=>d.id===selected)) selected='';
  $('empty').hidden=!!shown.length;
  $('choose').hidden=!shown.length;
  $('cards').replaceChildren(...shown.map((d,i)=>{
    const item=el('article');
    const zoom=button(null,'image',()=>openZoom(i));
    const img=new Image();
    img.src=d.preview;
    img.alt='تكبير '+d.title;
    img.loading='lazy';
    zoom.append(img);
    const cap=el('div',null,'cap'), pick=el('label'), radio=el('input');
    radio.type='radio';
    radio.name='design';
    radio.value=d.id;
    radio.checked=d.id===selected;
    radio.onchange=()=>{ selected=d.id; summary(); };
    pick.append(radio,el('span',d.title));
    const uses=s.tasks.filter(t=>t.design===d.id).map(t=>t.key);
    cap.append(pick,button('استبعاد','text-btn',()=>post('shelve',{design:d.id})),el('small','من '+d.author+(d.bytes?' · CSS '+size(d.bytes):'')));
    if(uses.length) {
      const used=el('small','معتمد لـ '+uses.join('، '),'good');
      used.dir='auto';
      cap.append(used);
    }
    item.append(zoom,cap);
    return item;
  }));
  $('shelf').hidden=!away.length;
  $('shelf').firstElementChild.textContent='المستبعدة ('+away.length+')';
  $('shelved').replaceChildren(...away.map(d=>{
    const row=el('div',null,'shelved');
    row.append(el('span',d.title+' من '+d.author),button('أرجعه للمقارنة','text-btn',()=>post('shelve',{design:d.id})));
    return row;
  }));
  options('target',[['','اختر المهمة والوكيل'],...s.tasks.filter(t=>t.status==='working').map(t=>[t.key,t.owner+' · '+t.title+' ('+t.key+')'])]);
  summary();
}
function summary() {
  if(!current) return;
  const t=current.tasks.find(x=>x.key===$('target').value), d=current.designs.find(x=>x.id===selected);
  $('approve').disabled=!t || !d || t.design===d.id;
  $('selection').textContent=!current.tasks.some(x=>x.status==='working') ? 'أسند مهمة تنفيذ لوكيل عشان تقدر تعتمد له تصميمًا.'
    : t && d ? (t.design===d.id ? 'هذا التصميم معتمد حاليًا لهذه المهمة.' : (t.design?'يستبدل التصميم الحالي: ':'يعتمد: ')+d.title+' لمهمة '+t.title+' عند '+t.owner)
    : 'اضغط الصورة للتكبير والتنقل بين التصاميم، ثم علّم على اسم التصميم واختر مهمة التنفيذ.';
}
function openZoom(i) {
  const shown=current.designs.filter(d=>!d.archived);
  if(!shown.length) return;
  zoomAt=(i+shown.length)%shown.length;
  const d=shown[zoomAt];
  $('zoom').querySelector('img').src=d.preview;
  $('zoom').querySelector('img').alt=d.title;
  $('zoom-title').textContent=d.title+' · '+d.author+(shown.length>1?' ('+(zoomAt+1)+' من '+shown.length+')':'');
  $('zoom-prev').hidden=$('zoom-next').hidden=shown.length<2;
  if(!$('zoom').open) $('zoom').showModal();
}
function renderLinks(s) {
  const order={pending:0,accepted:1,rejected:2}, text={pending:'بانتظار الموافقة',accepted:'تم الربط',rejected:'مرفوض'};
  const side=(id,field)=>{
    const t=s.tasks.find(x=>x.key===id), box=el('div',null,'end'), name=el('bdi',id+'.'+field);
    name.dir='ltr';
    box.append(name,el('small',t?t.owner+' · '+t.title:''));
    return box;
  };
  const rows=[...s.links].sort((a,b)=>order[a.status]-order[b.status]).map(l=>{
    const row=el('div',null,'link');
    row.dataset.status=l.status;
    const span=el('div',null,'span');
    span.append(el('span',text[l.status],'status '+l.status));
    row.append(side(l.source,l.output),span,side(l.target,l.input));
    return row;
  });
  if(!rows.length) {
    const blank=el('div',null,'blank');
    blank.append(el('strong','ما فيه ربط للحين'),el('p','لما ينهي وكيل مهمته ويقترح توصيل مخرجها بمهمة وكيل ثاني، يظهر الاتفاق هنا: المخرج، المدخل، وهل وافق المستلم.'));
    rows.push(blank);
  }
  $('links').replaceChildren(...rows);
  return s.links.filter(l=>l.status==='pending').length;
}
// events written before «kind» existed: free text counts as a message, the server's own wording as an event
const fixed=/^(انضم للفريق|بدأ |أنهى |قدّم تصميم|يقترح ربط|قبل ربط|رفض ربط|استلم مدخلات|أسند |نقل مهمة|اعتمد «|أُلغي اقتراح)/;
const kindOf=e=>e.kind||(fixed.test(e.text)?'system':'say');
const author=name=>name===OWNER?'صاحب المشروع':name;
function renderLog(s,first) {
  const box=$('events'), stick=first || box.scrollHeight-box.scrollTop-box.clientHeight<80;
  const rows=s.events.filter(e=>filter==='all' || kindOf(e)==='say').map(e=>{
    const say=kindOf(e)==='say', row=el('div',null,'entry '+(say?'say':'sys')+(e.from===OWNER?' owner':'')+(e.to===OWNER?' to-owner':''));
    const body=el('div');
    if(say) {
      const line=el('small',null,'meta');
      line.append(el('b',author(e.from)),(e.to?' إلى '+author(e.to):'')+' · '+clock(e.at));
      body.append(line,el('p',e.text));
      row.append(avatar(author(e.from),true),body);
    } else {
      body.append(el('p',author(e.from)+' '+e.text+(e.to?' ('+author(e.to)+')':'')));
      row.append(el('span',null,'dot'),body,el('small',clock(e.at),'meta'));
    }
    return row;
  });
  if(s.historyTruncated && filter==='all') rows.unshift(el('small','يظهر هنا آخر 100 حدث. الأقدم محفوظ للوكلاء عبر brain_sync.','meta'));
  if(!rows.length) {
    const blank=el('div',null,'blank');
    blank.append(el('p',filter==='say'?'ما فيه رسائل للحين.':'هنا تظهر خطط الوكلاء ورسائلهم وقراراتك.'));
    rows.push(blank);
  }
  box.replaceChildren(...rows);
  if(stick) box.scrollTop=box.scrollHeight;
}
const drawn={};
function draw(part,data,fn) {
  const same=JSON.stringify(data);
  if(drawn[part]===same) return;
  drawn[part]=same;
  fn();
}
let memoryVersion=-1, memoryDocs=null, requestId=0, draft=null;
const prefForm=$('preferences');
const profile=s=>[s.goal||'',s.preferences||''];
function fillProfile(){
  if(!current)return;
  [$('goal').value,$('taste').value]=profile(current);
  draft=null;
  fail(prefForm).hidden=true;
}
prefForm.oninput=()=>{draft??=JSON.stringify(profile(current));};
prefForm.onreset=e=>{e.preventDefault();fillProfile();};
prefForm.onsubmit=async e=>{
  e.preventDefault();
  if(!current?.exists)return;
  if(draft && draft!==JSON.stringify(profile(current))){
    fail(prefForm).textContent='تغيّرت التفضيلات في نافذة أخرى. انسخ تعديلاتك واستعد المحفوظ قبل الدمج.';
    fail(prefForm).hidden=false;return;
  }
  if(await post('preferences',{goal:$('goal').value,preferences:$('taste').value},{version:current.version,report:fail(prefForm)})){
    fillProfile();toast('حُفظت التفضيلات للجلسات القادمة');
  }
};
function printDoc(){
  $('mem-doc').textContent=memoryDocs?.[$('section').value]||'';
}
$('section').onchange=printDoc;
$('save-md').onclick=()=>{
  if(!memoryDocs)return;
  const a=document.createElement('a');
  a.download=project+'-'+$('section').value+'.md';
  a.href=URL.createObjectURL(new Blob([$('mem-doc').textContent],{type:'text/markdown;charset=utf-8'}));
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
};
$('copy-brief').onclick=()=>{if(memoryDocs)copy(memoryDocs.handoff);};
async function showMemory(s){
  if(!draft)fillProfile();
  if(memoryVersion===s.version)return;
  const serial=++requestId;
  const ready=s.tasks.filter(t=>t.available&&t.status==='working');
  $('available').replaceChildren(...ready.map(t=>{
    const box=el('div',null,'mem-offer');
    box.append(el('strong',t.title+' · جاهزة للاستلام'),el('p',t.memo?.next||''),button('نسخ دعوة الاستلام','btn sm',()=>copy('اتصل بخادم collective-brain عبر brain_join مع project='+project+' واسم جديد لك، واقرأ brief. استلم المهمة بـ brain_resume مع key='+t.key+' ثم brain_inputs وراجع brain_memory لقسمي plan وpreferences. حدّث brain_checkpoint عند كل مرحلة.')));
    return box;
  }));
  $('copy-brief').disabled=$('save-md').disabled=true;
  prefForm.querySelector('button[type=submit]').disabled=!s.exists;
  if(!s.exists){$('mem-doc').textContent='أنشئ المشروع لحفظ الذاكرة.';return;}
  try{
    const res=await getJSON('/api/brain/memory?project='+encodeURIComponent(project));
    if(serial!==requestId)return;
    memoryDocs=res.documents;memoryVersion=res.version;
    printDoc();$('copy-brief').disabled=$('save-md').disabled=false;
  }catch(e){if(serial===requestId)$('mem-doc').textContent=e.message;}
}
function display(s,first) {
  if($('room').dataset.view==='memory')showMemory(s);
  const name=s.title||s.project;
  $('project-name').textContent=name;
  $('project-id').textContent=s.project;
  $('project-id').hidden=!s.title;
  $('project-sub').textContent=stats({agents:s.agents.length,open:s.tasks.filter(t=>t.status==='working').length,designs:s.designs.filter(d=>!d.archived).length})
    +(s.invites.length?' · '+s.invites.length+' بانتظار الانضمام':'');
  const ids=Array.from(new Set([s.project,...s.rooms])).filter(id=>id===s.project || !list.find(p=>p.id===id)?.archived);
  options('rooms',ids.map(id=>[id,label(list.find(p=>p.id===id)||{id,title:id===s.project?s.title:''})]));
  $('rooms').value=s.project;
  const names=s.agents.map(a=>a.name);
  options('owner',names.map(n=>[n,n]));
  options('to',[['','الجميع'],...names.map(n=>[n,n])]);
  $('assign').disabled=!names.length;
  $('assign').title=names.length?'':'ما فيه وكلاء في المشروع للحين';
  if($('room').dataset.view==='designs') store.set('brain-designs-'+s.project,JSON.stringify(s.designs.map(d=>d.id)));
  const used=s.tasks.map(t=>[t.key,t.title,t.owner,t.status,t.design]), fresh=unseen(s).length;
  draw('team',[s.exists,s.agents.map(a=>[a.name,a.role,live(a.seen)||ago(a.seen)]),s.tasks,s.invites,s.designs.map(d=>[d.id,d.title,d.author])],()=>renderTeam(s));
  draw('designs',[s.designs,used],()=>renderDesigns(s));
  draw('inbox',[(s.asks||[]).map(e=>e.version),s.agents.map(a=>a.name),fresh,store.get('brain-read-'+s.project)],()=>renderInbox(s));
  draw('links',[s.links,used],()=>renderLinks(s));
  draw('log',[s.events.length,s.events.at(-1)?.version,s.historyTruncated],()=>renderLog(s,first));
  badge('n-designs',fresh);
  badge('n-links',s.links.filter(l=>l.status==='pending').length);
  // new messages while the tab is in the background show in its title
  if(document.hidden) unread+=s.events.filter(e=>e.version>lastVersion && e.from!==OWNER && kindOf(e)==='say').length;
  else unread=0;
  lastVersion=s.version;
  document.title=(unread?'('+unread+') ':'')+name+' · العقل الجماعي';
}
let stopped=false;
async function refresh(force) {
  if(stopped) return;
  const token=++running;
  try {
    const s=await getJSON('/api/brain?project='+encodeURIComponent(project));
    if(token!==running) return;
    health(true);
    // presence changes without a new version, and «قبل 3 د» ages on its own
    const sig=[s.version,s.title,s.rooms.join(),s.agents.map(a=>a.seen).join(),Math.floor(Date.now()/30000)].join('|');
    if(!force && sig===signature) return;
    if(current && s.rooms.join()!==current.rooms.join()) await loadList().catch(()=>{});
    const first=!current;
    signature=sig;
    current=s;
    display(s,first);
    if(first) {
      fitLog();
      $('events').scrollTop=$('events').scrollHeight;
    }
  } catch(e) {
    stopped=e.status===400;
    health(stopped);
    if(!current) {
      const blank=el('div',null,'blank');
      blank.append(el('strong',stopped?'معرّف المشروع غير صالح':'ما قدرت أفتح المشروع'),el('p',e.message));
      const back=el('a','صفحة البداية','btn');
      back.href='/';
      blank.append(back);
      $('team').replaceChildren(blank);
      $('project-name').textContent=project;
    }
  }
}
function fitLog() {
  const top=$('log').getBoundingClientRect().top+scrollY;
  if(top>0) document.documentElement.style.setProperty('--log-top',Math.round(top)+'px');
}
function openAssign(owner) {
  if(owner) $('owner').value=owner;
  openDialog('modal');
  $('title').focus();
}

// ---------- wiring ----------
$('theme').onclick=()=>{
  const next=document.documentElement.dataset.theme==='light'?'dark':'light';
  document.documentElement.dataset.theme=next;
  store.set('brain-theme',next);
};
for(const b of document.querySelectorAll('dialog .close')) b.onclick=()=>b.closest('dialog').close();
// a click on the dimmed page around a dialog closes it
for(const d of document.querySelectorAll('dialog')) d.addEventListener('mousedown',e=>{
  if(e.target!==d) return;
  const r=d.getBoundingClientRect();
  if(e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom) d.close();
});
for(const b of document.querySelectorAll('.copy')) b.onclick=async ()=>{
  if(!await copy($(b.dataset.copy).textContent,$(b.dataset.copy))) return;
  b.classList.add('done');
  setTimeout(()=>b.classList.remove('done'),1600);
};
$('archive').onclick=async ()=>{
  $('project-dialog').close();
  if(!await ask({title:'أرشفة المشروع',text:'يختفي «'+(current?.title||project)+'» من صفحة البداية وقائمة المشاريع. ما ينحذف شي، وترجعه من «المؤرشفة» متى ما تبي.',ok:'أرشفة'})) return;
  if(await post('archive')) location.assign('/');
};
$('connect').onclick=$('setup').onclick=$('seat-connect').onclick=()=>{
  $('seat-dialog').close();
  openConnect();
};
$('new-agent').onclick=$('invite').onclick=()=>openSeat();
$('new-project').onclick=()=>openProject(false);
// with no project yet, the way into a room is to open the first one
$('enter').onclick=e=>{
  if($('enter').getAttribute('href')!=='/') return;
  e.preventDefault();
  openProject(false);
};
$('rename').onclick=()=>openProject(true);
$('assign').onclick=()=>openAssign();
// Suggest a stable short id, also for entirely Arabic names. The server still checks uniqueness.
const reserved=/^(constructor|prototype|aux|prn|nul|con|com[1-9]|lpt[1-9])$/;
function feedback() {
  const field=$('project-id-input'), hint=$('id-feedback'), id=field.value;
  const error=!id ? '' : reserved.test(id) ? 'هذا المعرّف محجوز. أضف رقمًا أو غيّر الاسم.' :
    field.validity.patternMismatch ? 'ابدأ بحرف إنجليزي صغير واستخدم حروفًا صغيرة وأرقامًا وشرطة أو شرطة سفلية فقط.' : '';
  field.setCustomValidity(error);
  field.setAttribute('aria-invalid', String(!!error));
  hint.hidden=!error;
  hint.textContent=error;
}
function bindSuggestion(titleId,fieldId,prefix) {
  const title=$(titleId), field=$(fieldId);
  field.form.addEventListener('reset',()=>{delete field.dataset.touched;});
  field.oninput=()=>{
    field.dataset.touched='1';
    if(prefix==='project') feedback();
  };
  title.oninput=()=>{
    if(field.dataset.touched || (prefix==='project' && field.form.dataset.mode!=='create')) return;
    const source=fieldId==='seat-key' ? selectedBoard : current;
    const used=prefix==='project' ? list.map(p=>p.id) : [
      ...(source?.tasks||[]).map(t=>t.key),...(source?.invites||[]).map(i=>i.task?.key)];
    const latin=title.value.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^[^a-z]+|-+$/g,'').slice(0,44);
    const base=latin||prefix;
    let value=base, n=1;
    if(!latin || reserved.test(value)) value=base+'-'+n;
    while(used.includes(value)) value=base+'-'+(++n);
    field.value=title.value.trim()?value:'';
    if(prefix==='project') feedback();
  };
}
bindSuggestion('project-title','project-id-input','project');
bindSuggestion('seat-title','seat-key','task');
bindSuggestion('title','key','task');
$('project-id-input').oninvalid=()=>{
  if(!$('project-id-input').value) {
    $('id-feedback').textContent='اكتب معرّفًا يبدأ بحرف إنجليزي صغير.';
    $('id-feedback').hidden=false;
  }
};
$('project-form').onsubmit=async e=>{
  e.preventDefault();
  const title=$('project-title').value;
  const report=fail($('project-form')), say=text=>{
    report.textContent=text;
    report.hidden=false;
  };
  if($('project-form').dataset.mode==='rename') {
    if(!await post('project',{title},{report})) return;
    $('project-dialog').close();
    await loadList().catch(()=>{});
    return refresh(true);
  }
  const id=$('project-id-input').value;
  try {
    if((await getJSON('/api/brain?project='+encodeURIComponent(id))).exists) return say('المعرّف '+id+' مستخدم لمشروع ثاني');
  } catch(error) { return say(error.message); }
  const submit=$('project-submit');
  if(submit.disabled) return;
  submit.disabled=true;
  submit.textContent='جارٍ الحفظ…';
  const saved=await post('project',{title},{target:id,version:0,report});
  submit.disabled=false;
  submit.textContent='افتح المشروع';
  if(saved) {
    store.set('brain-project',id);
    location.assign('/?project='+encodeURIComponent(id));
  }
};
$('seat-form').onsubmit=async e=>{
  e.preventDefault();
  const seat={name:$('seat-name').value.trim(),role:$('seat-role').value.trim()}, key=$('seat-key').value, title=$('seat-title').value.trim();
  const report=fail($('seat-form'));
  if(!!key!==!!title) {
    report.textContent='المهمة الأولى تحتاج اسمًا ومعرّفًا مع بعض';
    report.hidden=false;
    return;
  }
  if(key) seat.task={key,title};
  const target=$('seat-project').value;
  const saved=await post('invite',{name:seat.name,...(seat.role && {role:seat.role}),...(key && {key,title})},{target,report});
  if(!saved) return;
  $('seat-form').reset();
  $('seat-form').hidden=true;
  $('seat-done').hidden=false;
  $('seat-h').textContent='رسالة انضمام '+seat.name;
  $('invite-text').textContent=invitation(seat,list.find(p=>p.id===target)||{id:target,title:target===project?current?.title:''});
};
$('task').onsubmit=async e=>{
  e.preventDefault();
  // the form stays open until the server took the task: a refused id is fixed in place
  if(!await post('assign',{owner:$('owner').value,key:$('key').value,title:$('title').value},{report:fail($('task'))})) return;
  $('modal').close();
  $('task').reset();
};
$('choose').onsubmit=async e=>{
  e.preventDefault();
  if(selected && $('target').value) await post('choose',{design:selected,target:$('target').value});
};
$('target').onchange=summary;
$('say').onsubmit=async e=>{
  e.preventDefault();
  const text=$('text').value.trim();
  if(!text) return;
  if(await post('say',{text,...($('to').value && {to:$('to').value})})) {
    $('text').value='';
    $('events').scrollTop=$('events').scrollHeight;
  }
};
$('text').addEventListener('keydown',e=>{
  if(e.key==='Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(pointer:coarse)').matches) {
    e.preventDefault();
    $('say').requestSubmit();
  }
});
for(const b of $('filter').children) b.onclick=()=>{
  filter=b.dataset.f;
  for(const x of $('filter').children) x.setAttribute('aria-pressed',String(x===b));
  if(current) renderLog(current,true);
};
for(const b of $('nav').children) b.onclick=()=>setView(b.dataset.view);
$('rooms').onchange=e=>location.assign('/?project='+encodeURIComponent(e.target.value));
$('zoom-prev').onclick=()=>openZoom(zoomAt-1);
$('zoom-next').onclick=()=>openZoom(zoomAt+1);
$('zoom').addEventListener('keydown',e=>{
  // in a right-to-left page the next design is to the left
  if(e.key==='ArrowLeft') openZoom(zoomAt+1);
  if(e.key==='ArrowRight') openZoom(zoomAt-1);
});
addEventListener('resize',fitLog);
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden && project) {
    unread=0;
    refresh(true);
  }
});

// ---------- start ----------
document.body.dataset.screen=project?'room':'home';
if(project) {
  $('room').hidden=false;
  $('nav').hidden=false;
  $('crumb').hidden=false;
  store.set('brain-project',project);
  setView(location.hash.slice(1)||'team');
  await loadList().catch(()=>{});
  await refresh();
  setInterval(refresh,2500);
} else {
  $('home').hidden=false;
  await loadHome();
  loadShortcuts();
  setInterval(loadHome,5000);
}
