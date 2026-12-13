import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtempSync, mkdirSync, existsSync, writeFileSync, readFileSync, rmSync, cpSync, appendFileSync } from 'node:fs';
import { createServer as createHttp } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../', import.meta.url));
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
test('shared MCP board → agreement → owner choice → verified handoff', {timeout:25000}, async t => {
  const root = mkdtempSync(join(tmpdir(),'brain-test-'));
  const children = [];
  t.after(async () => {
    await Promise.all(children.map(async c => { if(c.exitCode === null && c.signalCode === null) { const exit=once(c,'exit'); c.kill(); await exit; } }));
    rmSync(root,{recursive:true,force:true});
  });
  function launch(file,id) {
    const child=spawn(process.execPath,[join(dir,file)],{stdio:['pipe','pipe','inherit'],
      env:{...process.env,BRAIN_PORT:'0',BRAIN_ROOT:root,BRAIN_HOME:join(root,'.brain'),BRAIN_IDENTITY:id}});
    children.push(child);
    return createInterface({input:child.stdout})[Symbol.asyncIterator]();
  }
  async function client(id) {
    const lines=launch('brain-mcp.mjs',id), child=children.at(-1);
    let seq=0;
    async function rpc(method,params) {
      child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++seq,method,params})+'\n');
      const line=await lines.next();
      assert.ok(!line.done,'MCP closed');
      const response=JSON.parse(line.value);
      assert.equal(response.id,seq);
      return response.result;
    }
    assert.ok((await rpc('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'test',version:'1'}})).capabilities.tools);
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    const tools=(await rpc('tools/list',{})).tools;
    assert.ok(tools.some(x=>x.name==='brain_join'));
    assert.ok(!tools.some(x=>x.name==='brain_choose'));
    return async (name,args={})=>{
      const r=await rpc('tools/call',{name:'brain_'+name,arguments:args});
      if(r.isError) throw Error(r.content[0].text);
      return JSON.parse(r.content[0].text);
    };
  }
  const [a,b]=await Promise.all([client('A'),client('B')]);
  await a('join',{name:'ألف',room:'alpha'});
  await b('join',{name:'باء',room:'alpha'});
  const task={key:'theme',title:'تصميم الهوية'};
  const race=await Promise.allSettled([a('claim',task),b('claim',task)]);
  assert.equal(race.filter(x=>x.status==='fulfilled').length,1);
  await a('claim',{key:'catalog',title:'بيانات المنتجات'});
  await b('claim',{key:'shop',title:'صفحة المتجر'});
  await assert.rejects(b('finish',{key:'catalog',outputs:{items:[1]}}));
  const before=await b('sync');
  const waiting=b('sync',{after:before.version,wait:4});
  await a('say',{to:'باء',text:'سأربط القائمة'});
  assert.equal((await waiting).events.at(-1).text,'سأربط القائمة');
  await assert.rejects(a('link',{source:'catalog',output:'items',target:'shop',input:'list'}));
  await a('finish',{key:'catalog',outputs:{items:[1,2]}});
  const link=await a('link',{source:'catalog',output:'items',target:'shop',input:'list'});
  await assert.rejects(a('accept',{id:link.id}));
  await assert.rejects(b('finish',{key:'shop',outputs:{result:'premature'}}));
  await b('accept',{id:link.id});
  assert.deepEqual((await b('inputs',{key:'shop'})).inputs,{list:[1,2]});
  const css=':root { --brand: #028; }';
  writeFileSync(join(root,'test.png'),Buffer.from(png,'base64'));
  await assert.rejects(a('design',{title:'oversize',preview:'test.png',css:'أ'.repeat(33000)}));
  const design=await a('design',{title:'الأزرق',preview:'test.png',css});
  await b('design',{title:'الأخضر',preview:'test.png',css:'body{color:green}'});
  await assert.rejects(a('design',{title:'خارج المشروع',preview:'../test.png',css}));
  await assert.rejects(a('choose',{design:design.id,target:'shop'}));
  const server=launch('server.mjs','web');
  const url=(await server.next()).value.match(/http:\S+/)[0];
  const post=(body,origin=url)=>fetch(url+'/api/brain',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)});
  assert.ok((await fetch(url+'/')).ok);
  const board=await (await fetch(url+'/api/brain?room=alpha')).json();
  assert.equal(board.designs.length,2);
  assert.ok((await fetch(url+board.designs[0].preview)).ok);
  const pick={room:'alpha',action:'choose',design:design.id,target:'shop',version:board.version};
  assert.equal((await post(pick,'https://other.example')).status,403);
  assert.ok((await post(pick)).ok);
  assert.ok(!(await post(pick)).ok);
  const pack=await b('inputs',{key:'shop'});
  assert.equal(pack.design.css,css);
  assert.equal(readFileSync(join(root,pack.directory,'approved.css'),'utf8'),css);
  assert.deepEqual(JSON.parse(readFileSync(join(root,pack.directory,'inputs.json'))),{list:[1,2]});
  const finish={key:'shop',outputs:{page:'shop.html'},cssFile:'shop.css'};
  writeFileSync(join(root,'shop.css'),'body{}');
  await assert.rejects(b('finish',finish));
  writeFileSync(join(root,'shop.css'),css);
  await assert.rejects(b('finish',finish));
  writeFileSync(join(root,'shop.html'),'<!-- <link rel="stylesheet" href="shop.css"> --><link rel="stylesheet" href="other.css">');
  await assert.rejects(b('finish',finish));
  writeFileSync(join(root,'shop.html'),'<link rel="stylesheet" href="./shop.css?v=1">');
  writeFileSync(join(root,'shop.css'),'body{}');
  await assert.rejects(b('finish',finish));
  writeFileSync(join(root,'shop.css'),css);
  await b('finish',finish);
  const again=await client('B');
  await again('join',{room:'alpha',name:'باء'});
  assert.equal((await again('sync')).tasks.find(x=>x.key==='shop').status,'done');
  const other=await client('C');
  await assert.rejects(other('join',{room:'alpha',name:'باء'}));
  await other('join',{room:'isolated',name:'باء'});
  assert.deepEqual((await other('sync')).tasks,[]);
  await a('claim',{key:'old',title:'مهمة متوقفة'});
  const latest=await b('sync');
  const transfer={room:'alpha',action:'transfer',owner:'باء',target:'old',version:latest.version};
  assert.ok((await post(transfer)).ok);
  await assert.rejects(a('finish',{key:'old',outputs:{value:'old'}}));
  await b('finish',{key:'old',outputs:{value:'new'}});
  await b('claim',{key:'extra',title:'تكملة'});
  const declined=await a('link',{source:'catalog',output:'items',target:'extra',input:'data'});
  await b('reject',{id:declined.id});
  assert.deepEqual((await b('inputs',{key:'extra'})).inputs,{});
  const pending=await a('link',{source:'catalog',output:'items',target:'extra',input:'data'});
  const version=(await b('sync')).version;
  assert.ok((await post({...transfer,owner:'ألف',target:'extra',version})).ok);
  await assert.rejects(a('accept',{id:pending.id}));
  const cursor=(await b('sync')).version;
  for(let i=1;i<=105;i++) await a('say',{text:String(i)});
  const batch=await b('sync',{after:cursor});
  assert.equal(batch.events[0].text,'1');
  assert.equal(batch.hasMore,true);
  const tail=await b('sync',{after:batch.nextAfter});
  assert.deepEqual(tail.events.map(e=>e.text),['101','102','103','104','105']);
  assert.equal(tail.hasMore,false);
  // this server is the board alone: nothing of any other tool answers on it
  assert.equal((await fetch(url+'/api/state')).status,404);
  assert.equal((await fetch(url+'/brain')).status,404);
});

// ---- second generation: «project» naming, stable identity, presence, seats, owner tools ----
function harness(t) {
  const root = mkdtempSync(join(tmpdir(),'brain-test-'));
  const children = [];
  t.after(async () => {
    await Promise.all(children.map(async c => { if(c.exitCode === null && c.signalCode === null) { const exit=once(c,'exit'); c.kill(); await exit; } }));
    rmSync(root,{recursive:true,force:true});
  });
  const base = {...process.env,BRAIN_PORT:'0',BRAIN_ROOT:root,BRAIN_HOME:join(root,'.brain')};
  for(const k of ['BRAIN_IDENTITY','CODEX_THREAD_ID','CLAUDE_CODE_SESSION_ID']) delete base[k];
  function launch(file,env) {
    const child=spawn(process.execPath,[join(dir,file)],{stdio:['pipe','pipe','inherit'],env:{...base,...env}});
    children.push(child);
    return {child,lines:createInterface({input:child.stdout})[Symbol.asyncIterator]()};
  }
  async function client(env) {
    const {child,lines}=launch('brain-mcp.mjs',typeof env==='string'?{BRAIN_IDENTITY:env}:env);
    let seq=0;
    async function rpc(method,params) {
      child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++seq,method,params})+'\n');
      const line=await lines.next();
      assert.ok(!line.done,'MCP closed');
      return JSON.parse(line.value).result;
    }
    const init=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'1'}});
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    const call=async (name,args={})=>{
      const r=await rpc('tools/call',{name:'brain_'+name,arguments:args});
      if(r.isError) throw Error(r.content[0].text);
      return JSON.parse(r.content[0].text);
    };
    call.init=init;
    call.tools=(await rpc('tools/list',{})).tools;
    call.close=async()=>{ const exit=once(child,'exit'); child.kill(); await exit; };
    return call;
  }
  async function serve() {
    const {lines}=launch('server.mjs',{BRAIN_IDENTITY:'web'});
    const url=(await lines.next()).value.match(/http:\S+/)[0];
    const post=(body,origin=url)=>fetch(url+'/api/brain',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)});
    const get=async p=>{
      const r=await fetch(url+p);
      return {status:r.status,body:r.headers.get('content-type')?.includes('json')?await r.json():await r.text()};
    };
    const board=async id=>(await get('/api/brain?project='+id)).body;
    // an owner action against the board as it is now
    const act=async (project,action,data={})=>{
      const r=await post({project,action,version:(await board(project)).version,...data});
      return {ok:r.ok,body:await r.json()};
    };
    return {url,post,get,board,act};
  }
  return {root,client,serve};
}

test('project naming, stable identity, presence, seats and owner tools', {timeout:40000}, async t => {
  const {root,client,serve}=harness(t);
  const web=await serve();
  // the server says what it is, and serves the new interface from ui/ only
  const meta=(await web.get('/api/brain/meta')).body;
  assert.equal(meta.name,'collective-brain');
  assert.match(meta.build,/^[0-9a-f]{12,}$/);
  assert.ok(Number.isInteger(meta.pid));
  assert.equal(meta.mcp.replaceAll('\\','/'),join(dir,'brain-mcp.mjs').replaceAll('\\','/'));
  assert.equal(meta.home.replaceAll('\\','/'),join(root,'.brain').replaceAll('\\','/'));
  assert.equal((await web.get('/')).status,200);
  for(const file of ['brain.css','app.js','theme.js','mark.svg']) assert.equal((await web.get('/ui/'+file)).status,200,file);
  // the fonts are the project's own files
  for(const font of ['sans-400','sans-500','sans-700','display-500','display-700']) {
    const r=await fetch(web.url+'/ui/fonts/'+font+'.woff2');
    assert.equal(r.status,200,font);
    assert.equal(r.headers.get('content-type'),'font/woff2');
    assert.ok((await r.arrayBuffer()).byteLength>20000,font);
  }
  assert.equal((await web.get('/ui/..%2Fbrain.mjs')).status,404);
  assert.equal((await web.get('/ui/fonts/..%2F..%2Fbrain.mjs')).status,404);
  assert.equal((await web.get('/ui/nope.js')).status,404);
  for(const [what,r] of [['page',await fetch(web.url+'/')],['missing',await fetch(web.url+'/nope')],
    ['wrong host',await fetch(web.url+'/',{headers:{host:'evil.example'}})]])
    assert.match(r.headers.get('content-security-policy')||'',/default-src 'self'/,what);
  // a new board has no project of its own: the list is empty and a request has to name its project
  assert.deepEqual((await web.get('/api/brain/projects')).body.projects,[]);
  assert.equal((await web.get('/api/brain')).status,400);
  assert.deepEqual((await web.get('/api/links')).body.links,[]);
  // the owner opens a project before any agent joins
  assert.ok((await web.post({project:'shop',action:'project',title:'متجر تجريبي',version:0})).ok);
  assert.equal((await web.get('/api/brain/projects')).body.projects.find(p=>p.id==='shop').title,'متجر تجريبي');
  // «project» on the wire; «room» keeps working for agents already running
  const a=await client('A');
  assert.ok(a.init.instructions.includes('brain_join'));
  assert.equal(a.init.serverInfo.name,'collective-brain');
  // there is no project an agent lands in by default
  await assert.rejects(a('join',{name:'ألف'}),/project/);
  assert.equal(a.tools.length,13);
  assert.ok(Object.hasOwn(a.tools.find(x=>x.name==='brain_join').inputSchema.properties,'project'));
  const joined=await a('join',{name:'ألف',project:'shop',role:'مصمم'});
  assert.equal(joined.project,'shop');
  assert.equal(joined.room,'shop');
  assert.equal(joined.title,'متجر تجريبي');
  assert.equal(joined.you.name,'ألف');
  assert.ok(joined.you.token.length>=16);
  const legacy=await client('L');
  assert.equal((await legacy('join',{name:'قديم',room:'shop'})).project,'shop');
  // the same name from another session: refused without the token, accepted with it
  const lost=await client('A-after-restart');
  await assert.rejects(lost('join',{name:'ألف',project:'shop'}));
  await assert.rejects(lost('join',{name:'ألف',project:'shop',token:'wrong-token-0000000000'}));
  assert.equal((await lost('join',{name:'ألف',project:'shop',token:joined.you.token})).you.name,'ألف');
  // the session that lost the name is cut off; it may come back under a name of its own
  await assert.rejects(a('say',{text:'ما زلت هنا'}));
  assert.equal((await a('join',{name:'ألف القديم',project:'shop'})).you.name,'ألف القديم');
  // nobody joins as the owner, the system, or a look-alike of a member
  const mimic=await client('M');
  for(const name of ['راكان','النظام','راكان'+String.fromCharCode(0x200F),'را'+String.fromCharCode(0x640)+'كان','الف','ألف'+String.fromCharCode(0x200B)])
    await assert.rejects(mimic('join',{name,project:'shop'}),name);
  // tokens and identities never leave the server
  const open=JSON.stringify(await web.board('shop'))+JSON.stringify(await legacy('sync'));
  assert.ok(!open.includes(joined.you.token) && !open.includes('"identity"') && !open.includes('"token"'));
  // presence: reading never bumps the version, and the board shows who was seen, later each time
  const v1=(await lost('sync')).version;
  const seen1=Date.parse((await web.board('shop')).agents.find(x=>x.name==='ألف').seen);
  await new Promise(r=>setTimeout(r,40));
  await lost('sync');
  await legacy('sync');
  const seenBoard=await web.board('shop');
  assert.equal(seenBoard.version,v1);
  assert.ok(Date.parse(seenBoard.agents.find(x=>x.name==='ألف').seen)>seen1);
  // a Claude Code session keeps its name across MCP restarts
  const s1=await client({CLAUDE_CODE_SESSION_ID:'session-one'});
  await s1('join',{name:'ثابت',project:'shop'});
  await s1.close();
  const s2=await client({CLAUDE_CODE_SESSION_ID:'session-one'});
  const steady=await s2('join',{name:'ثابت',project:'shop'});
  assert.equal(steady.you.name,'ثابت');
  const s3=await client({CLAUDE_CODE_SESSION_ID:'session-two'});
  await assert.rejects(s3('join',{name:'ثابت',project:'shop'}));
  // the owner frees a name for a new session
  assert.ok((await web.act('shop','release',{owner:'ثابت'})).ok);
  assert.equal((await s3('join',{name:'ثابت',project:'shop'})).you.name,'ثابت');
  // the freed name's old token is dead, and its old session no longer acts under it
  await assert.rejects(mimic('join',{name:'ثابت',project:'shop',token:steady.you.token}));
  await assert.rejects(s2('sync'));
  // an owner action on an older board is refused; so is one that does not come from the board's own page
  assert.ok(!(await web.post({project:'shop',action:'invite',name:'واو',version:1})).ok);
  const raw=headers=>fetch(web.url+'/api/brain',{method:'POST',headers,body:JSON.stringify({project:'shop',action:'say',text:'x'})});
  assert.equal((await raw({'content-type':'application/json'})).status,403);
  assert.equal((await raw({origin:web.url,'content-type':'text/plain'})).status,403);
  assert.equal((await raw({origin:'http://localhost:1','content-type':'application/json'})).status,403);
  // a mistyped id in an owner action leaves no project behind
  assert.ok(!(await web.post({project:'typo',action:'say',text:'x'})).ok);
  assert.ok(!(await web.get('/api/brain/projects')).body.projects.some(p=>p.id==='typo'));
  // a seat for a new agent: name, role and first task wait for its first join
  assert.ok((await web.act('shop','invite',{name:'جيم',role:'منفّذ',key:'landing',title:'صفحة الهبوط'})).ok);
  assert.ok(!(await web.act('shop','invite',{name:'جيم'})).ok);
  assert.ok(!(await web.act('shop','invite',{name:'ألف'})).ok);
  assert.ok(!(await web.act('shop','invite',{name:'دال',key:'landing',title:'مكرر'})).ok);
  assert.deepEqual((await web.board('shop')).invites.map(i=>i.name),['جيم']);
  // the seat's task key is taken for everyone else
  await assert.rejects(lost('claim',{key:'landing',title:'سباق'}));
  const c=await client('C');
  const seated=await c('join',{name:'جيم',project:'shop'});
  assert.equal(seated.agents.find(x=>x.name==='جيم').role,'منفّذ');
  assert.equal(seated.invites.length,0);
  assert.equal(seated.tasks.find(x=>x.key==='landing').owner,'جيم');
  assert.deepEqual(seated.you.open,['landing']);
  assert.ok((await web.act('shop','invite',{name:'هاء'})).ok);
  assert.ok((await web.act('shop','uninvite',{name:'هاء'})).ok);
  assert.equal((await web.board('shop')).invites.length,0);
  // an agent can ask the owner directly
  await c('say',{to:'راكان',text:'أي لون أعتمد؟'});
  await assert.rejects(c('say',{to:'مجهول',text:'x'}));
  const asked=(await web.board('shop')).events.at(-1);
  assert.equal(asked.to,'راكان الزهراني');
  assert.equal(asked.kind,'say');
  // «you»: what waits for this agent
  await lost('claim',{key:'palette',title:'الألوان'});
  await lost('finish',{key:'palette',outputs:{brand:'#f95'}});
  const offer=await lost('link',{source:'palette',output:'brand',target:'landing',input:'primary'});
  const offered=await c('sync');
  assert.deepEqual(offered.you.pendingLinks,[offer.id]);
  assert.ok(offered.events.at(-1).text.includes('palette.brand') && !/[←→]/.test(offered.events.at(-1).text));
  await c('accept',{id:offer.id});
  assert.deepEqual((await c('sync')).you.needInputs,['landing']);
  await c('inputs',{key:'landing'});
  assert.deepEqual((await c('sync')).you.needInputs,[]);
  // the owner cancels a task taken by mistake
  await legacy('claim',{key:'wrong',title:'مهمة بالغلط'});
  const dangling=await lost('link',{source:'palette',output:'brand',target:'wrong',input:'tint'});
  assert.ok((await web.act('shop','cancel',{target:'wrong'})).ok);
  const cancelled=await web.board('shop');
  assert.equal(cancelled.tasks.find(x=>x.key==='wrong').status,'cancelled');
  assert.equal(cancelled.links.find(x=>x.id===dangling.id).status,'rejected');
  await assert.rejects(legacy('finish',{key:'wrong',outputs:{x:1}}));
  assert.ok(!(await web.act('shop','cancel',{target:'wrong'})).ok);
  // an agent with open work stays; one without leaves
  assert.ok(!(await web.act('shop','remove',{owner:'جيم'})).ok);
  assert.ok((await web.act('shop','remove',{owner:'قديم'})).ok);
  assert.ok(!(await web.board('shop')).agents.some(x=>x.name==='قديم'));
  // taken out means out: no more writes, no way back without a new seat from the owner
  await assert.rejects(legacy('say',{text:'ما زلت هنا'}));
  await assert.rejects(legacy('join',{name:'قديم',project:'shop'}));
  assert.ok((await web.act('shop','invite',{name:'قديم'})).ok);
  assert.equal((await legacy('join',{name:'قديم',project:'shop'})).you.name,'قديم');
  assert.ok(!(await web.act('shop','invite',{name:'ج'+String.fromCharCode(0x650)+'يم'})).ok);
  // a design set aside cannot be chosen until it is brought back; one in use cannot be set aside
  writeFileSync(join(root,'p.png'),Buffer.from(png,'base64'));
  const d=await lost('design',{title:'برتقالي',preview:'p.png',css:'body{color:#f95}'});
  assert.ok((await web.act('shop','shelve',{design:d.id})).ok);
  assert.equal((await web.board('shop')).designs[0].archived,true);
  assert.ok(!(await web.act('shop','choose',{design:d.id,target:'landing'})).ok);
  assert.ok((await web.act('shop','shelve',{design:d.id})).ok);
  assert.ok((await web.act('shop','choose',{design:d.id,target:'landing'})).ok);
  assert.ok(!(await web.act('shop','shelve',{design:d.id})).ok);
  // the start screen's list
  const listed=(await web.get('/api/brain/projects')).body.projects.find(p=>p.id==='shop');
  assert.equal(listed.agents,5);
  assert.equal(listed.open,1);
  assert.equal(listed.designs,1);
  assert.ok((await web.board('shop')).events.every(e=>typeof e.kind==='string'));
  // «room» still answers on the HTTP side too
  assert.equal((await web.get('/api/brain?room=shop')).body.project,'shop');
  // a question to the owner outlives the last page of events, until he answers that agent
  for(let i=0;i<105;i++) await lost('say',{text:'ضجيج '+i});
  const far=await web.board('shop');
  assert.ok(!far.events.some(e=>e.to==='راكان الزهراني'));
  assert.deepEqual(far.asks.map(e=>e.text),['أي لون أعتمد؟']);
  assert.ok((await web.post({project:'shop',action:'say',to:'جيم',text:'الأزرق'})).ok);
  assert.equal((await web.board('shop')).asks.length,0);
  // a project put away leaves the start screen's list and comes back; no project is exempt
  assert.ok((await web.act('shop','archive')).ok);
  assert.equal((await web.get('/api/brain/projects')).body.projects.find(p=>p.id==='shop').archived,true);
  assert.ok((await web.act('shop','archive')).ok);
  assert.equal((await web.get('/api/brain/projects')).body.projects.find(p=>p.id==='shop').archived,false);
  // an id nobody opened is not a project, and asking about it does not make it one
  assert.ok(!(await web.act('nobody','archive')).ok);
  assert.deepEqual((await web.get('/api/brain/projects')).body.projects.map(p=>p.id),['shop']);
});

// A session started anywhere reaches the same board; the files it names are read from its own workspace.
test('one data home for every session, and the workspace comes from the session folder', {timeout:30000}, async t => {
  const tmp=mkdtempSync(join(tmpdir(),'brain-where-'));
  const children=[];
  t.after(async () => {
    await Promise.all(children.map(async c => { if(c.exitCode === null && c.signalCode === null) { const exit=once(c,'exit'); c.kill(); await exit; } }));
    rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  });
  // two unrelated workspaces, each marked by its own .git, and a user folder that stands in for the real one
  for(const d of ['one/.git','one/site/deep','two/.git','user']) mkdirSync(join(tmp,d),{recursive:true});
  const env={...process.env,USERPROFILE:join(tmp,'user'),HOME:join(tmp,'user')};
  for(const k of ['BRAIN_HOME','BRAIN_ROOT','BRAIN_IDENTITY','CODEX_THREAD_ID','CLAUDE_CODE_SESSION_ID','BRAIN_PORT']) delete env[k];
  async function start(cwd,identity) {
    const child=spawn(process.execPath,[join(dir,'brain-mcp.mjs')],{cwd,stdio:['pipe','pipe','inherit'],env:{...env,BRAIN_IDENTITY:identity}});
    children.push(child);
    const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
    let seq=0;
    async function rpc(method,params) {
      child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++seq,method,params})+'\n');
      const line=await lines.next();
      assert.ok(!line.done,'MCP closed');
      return JSON.parse(line.value).result;
    }
    const init=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'1'}});
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    const call=async (name,args={})=>{
      const r=await rpc('tools/call',{name:'brain_'+name,arguments:args});
      if(r.isError) throw Error(r.content[0].text);
      return JSON.parse(r.content[0].text);
    };
    call.init=init;
    call.tools=(await rpc('tools/list',{})).tools;
    return call;
  }
  const a=await start(join(tmp,'one','site','deep'),'one');
  assert.equal(a.init.serverInfo.name,'collective-brain');
  assert.equal(a.tools.length,13);
  await a('join',{name:'أول',project:'shared'});
  // the data sits in the user's own folder: not beside the code, not in the session's folder
  assert.ok(existsSync(join(tmp,'user','.collective-brain','board.db')));
  assert.ok(!existsSync(join(dir,'board.db')));
  assert.ok(!existsSync(join(tmp,'one','board.db')));
  // a file is named from the workspace root (the nearest .git above the session's folder), not from that folder
  writeFileSync(join(tmp,'one','look.png'),Buffer.from(png,'base64'));
  const d=await a('design',{title:'من الجذر',preview:'look.png',css:'body{}'});
  await assert.rejects(a('design',{title:'خارج المساحة',preview:'../two/look.png',css:'body{}'}));
  // another session, another workspace, the same board
  const b=await start(join(tmp,'two'),'two');
  const seen=await b('join',{name:'ثاني',project:'shared'});
  assert.deepEqual(seen.agents.map(x=>x.name),['أول','ثاني']);
  assert.equal(seen.designs[0].id,d.id);
  // its own files are read from its own workspace, and its handoff is written there
  await assert.rejects(b('design',{title:'ملف الجار',preview:'look.png',css:'body{}'}));
  await b('claim',{key:'page',title:'صفحة'});
  await a('claim',{key:'data',title:'بيانات'});
  await a('finish',{key:'data',outputs:{rows:[1]}});
  const link=await a('link',{source:'data',output:'rows',target:'page',input:'rows'});
  await b('accept',{id:link.id});
  const pack=await b('inputs',{key:'page'});
  assert.ok(pack.directory.replaceAll('\\','/').startsWith('.brain-handoffs/shared/page/'));
  assert.deepEqual(JSON.parse(readFileSync(join(tmp,'two',pack.directory,'inputs.json'))),{rows:[1]});
  assert.ok(!existsSync(join(tmp,'one','.brain-handoffs')));
});

async function freePort() {
  const probe=createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port=probe.address().port;
  probe.close();
  await once(probe,'close');
  return port;
}

test('shortcut buttons come from the owner\'s links.json, and a press can start the tool behind one', {timeout:60000}, async t => {
  const {root,serve}=harness(t);
  const port=await freePort(), target='http://127.0.0.1:'+port+'/';
  // Stand-ins for other local tools of the owner. Each start leaves a line in a log, and each stops by itself.
  const log=join(root,'starts.log'), tool=join(root,'tool.mjs');
  writeFileSync(tool,[
    "import http from 'node:http';",
    "import fs from 'node:fs';",
    "const [kind,port,log]=process.argv.slice(2);",
    "fs.appendFileSync(log,kind+'\\n');",
    "if(kind==='crash') process.exit(3);",
    "if(kind==='page') http.createServer((q,s)=>s.end('side tool')).listen(Number(port),'127.0.0.1');",
    "setTimeout(()=>process.exit(0),14000);",
  ].join('\n'));
  const starts=()=>existsSync(log) ? readFileSync(log,'utf8').trim().split('\n') : [];
  const start=kind=>({command:process.execPath,args:[tool,kind,String(port),log]});
  mkdirSync(join(root,'.brain'),{recursive:true});
  const write=list=>writeFileSync(join(root,'.brain','links.json'),JSON.stringify(list));
  const web=await serve();
  const own={origin:web.url,'content-type':'application/json'};
  const press=(body,headers=own,signal)=>fetch(web.url+'/api/links/open',{method:'POST',headers,body:JSON.stringify(body),signal});
  const said=async r=>(await r.json()).error;
  // the file is read on every request, and an entry that is not a titled http link is left out
  write([{title:'أداة جانبية',url:target,start:start('page')},{title:'بدون رابط'},{title:'ملف',url:'file:///c:/x'},'x']);
  assert.deepEqual((await web.get('/api/links')).body.links,[{id:0,title:'أداة جانبية',url:target}]);
  // the start command never leaves the server
  assert.ok(!JSON.stringify((await web.get('/api/links')).body).includes('tool.mjs'));
  // only the board's own page may press a button
  const me={id:0,url:target};
  assert.equal((await press(me,{origin:'https://other.example','content-type':'application/json'})).status,403);
  assert.equal((await press(me,{origin:web.url,'content-type':'text/plain'})).status,403);
  assert.equal((await press(me,{'content-type':'application/json'})).status,403);
  // a press names a button exactly as the page shows it, its number and its address: nothing looser is taken
  for(const loose of [{id:'0',url:target},{id:0.5,url:target},{id:-1,url:target},{id:null,url:target},{id:[0],url:target},
    {id:7,url:target},{id:0},{id:0,url:target+'x'},{url:target},null,[0]])
    assert.equal((await press(loose)).status,409,JSON.stringify(loose));
  assert.deepEqual(starts(),[]);
  await assert.rejects(fetch(target,{signal:AbortSignal.timeout(800)}));
  // whatever else a request carries is never run: the command comes from the file. The press starts the tool
  // that is down, then says where to go.
  const first=await press({...me,start:start('crash'),command:process.execPath,args:[tool,'crash',String(port),log],cwd:root});
  assert.deepEqual(await first.json(),{url:target,started:true});
  assert.deepEqual(starts(),['page']);
  assert.equal(await (await fetch(target)).text(),'side tool');
  // it runs now: the next press only answers
  assert.deepEqual(await (await press(me)).json(),{url:target,started:false});
  assert.deepEqual(starts(),['page']);
  // the file was reordered after the page read it: the old number now means another button, so the press is refused
  const other='http://127.0.0.1:'+await freePort()+'/';
  write([{title:'ثانية',url:other,start:start('crash')},{title:'أداة جانبية',url:target,start:start('page')}]);
  assert.equal((await press(me)).status,409);
  assert.deepEqual(starts(),['page']);
  assert.deepEqual(await (await press({id:1,url:target})).json(),{url:target,started:false});
  // a tool that ends at once with an error is reported with its exit code
  const crashed=await press({id:0,url:other});
  assert.equal(crashed.status,400);
  assert.match(await said(crashed),/رمز الخروج 3/);
  assert.deepEqual(starts(),['page','crash']);
  // a link that is down and has no start command says so; a command written wrong says that instead
  write([{title:'طافي',url:other},{title:'غلط',url:other+'x',start:{command:'node',args:'tool.mjs'}}]);
  const dead=await press({id:0,url:other});
  assert.equal(dead.status,400);
  assert.match(await said(dead),/ما له أمر تشغيل في links\.json/);
  const wrong=await press({id:1,url:other+'x'});
  assert.equal(wrong.status,400);
  assert.match(await said(wrong),/مكتوب غلط/);
  // a tool that is slow to answer is not started a second time while its process lives
  const slow='http://127.0.0.1:'+await freePort()+'/';
  write([{title:'بطيء',url:slow,start:start('silent')}]);
  const late=await press({id:0,url:slow});
  assert.equal(late.status,400);
  assert.match(await said(late),/8 ثوانٍ/);
  await press({id:0,url:slow},own,AbortSignal.timeout(1200)).catch(()=>{});
  assert.deepEqual(starts().filter(x=>x==='silent'),['silent']);
  // no list in the file: no buttons, no error
  write('not a list');
  assert.deepEqual((await web.get('/api/links')).body.links,[]);
});

test('the launcher never ends a process it is told about, and leaves other programs on the port alone', {timeout:60000}, async t => {
  // a bystander that the made-up boards below point at: it has to outlive every one of them
  const bystander=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
  t.after(()=>bystander.kill());
  async function open(port) {
    const began=Date.now();
    const opener=spawn(process.execPath,[join(dir,'open.mjs'),'--no-open'],{stdio:['ignore','pipe','pipe'],env:{...process.env,BRAIN_PORT:String(port)}});
    let said='', printed='';
    opener.stderr.on('data',x=>said+=x);
    opener.stdout.on('data',x=>printed+=x);
    const [code]=await once(opener,'exit');
    return {code,said,printed,took:Date.now()-began};
  }
  async function fake(answer) {
    const asked=[];
    const server=createHttp((req,res)=>{
      asked.push(req.method+' '+req.url);
      const body=answer(req);
      res.writeHead(200,{'content-type':body.text===undefined ? 'application/json' : 'text/plain',connection:'close'});
      res.end(body.text===undefined ? JSON.stringify(body) : body.text);
    }).listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>{ server.closeAllConnections(); server.close(); });
    return {port:server.address().port,asked};
  }
  // 1. another program that answers in plain text
  const plain=await fake(()=>({text:'another tool'}));
  let r=await open(plain.port);
  assert.notEqual(r.code,0);
  assert.ok(r.said.includes(String(plain.port)) && r.said.includes('another program'),r.said);
  assert.ok(plain.asked.length && plain.asked.every(x=>x.startsWith('GET ')),plain.asked.join());
  assert.equal(await (await fetch('http://127.0.0.1:'+plain.port+'/')).text(),'another tool');
  // 2. another board: a well-formed answer under another name, pointing at the bystander. It is not asked to stop.
  const named=await fake(()=>({name:'another-board',build:'x',pid:bystander.pid,home:'x'}));
  r=await open(named.port);
  assert.notEqual(r.code,0);
  assert.ok(r.said.includes('another program'),r.said);
  assert.ok(named.asked.length && named.asked.every(x=>x.startsWith('GET ')),named.asked.join());
  // 3. something that says it is this board on other code, and names the bystander as its process. It is asked to
  //    stop; it stays; nothing is ended and the launcher says so.
  const liar=await fake(req=>req.method==='POST' ? {stopping:true} : {name:'collective-brain',build:'0000000000000000',pid:bystander.pid,home:'x'});
  r=await open(liar.port);
  assert.notEqual(r.code,0);
  assert.ok(r.said.includes('did not stop') && r.said.includes(String(bystander.pid)),r.said);
  assert.ok(liar.asked.includes('POST /api/brain/stop'),liar.asked.join());
  assert.equal(r.printed,'');
  assert.ok((await fetch('http://127.0.0.1:'+liar.port+'/api/brain/meta')).ok);
  // 4. a port held by something that does not speak HTTP is not taken for a free one, and that is said quickly
  const mute=createServer(()=>{}).listen(0,'127.0.0.1');
  await once(mute,'listening');
  t.after(()=>mute.close());
  r=await open(mute.address().port);
  assert.notEqual(r.code,0);
  assert.ok(r.said.includes('another program'),r.said);
  assert.ok(r.took<9000,'took '+r.took+' ms');
  assert.equal(r.printed,'');
  // the bystander lived through all of it
  assert.equal(bystander.exitCode,null);
  assert.equal(bystander.signalCode,null);
  assert.doesNotThrow(()=>process.kill(bystander.pid,0));
});

test('the launcher replaces a server that runs older code', {timeout:40000}, async t => {
  const tmp=mkdtempSync(join(tmpdir(),'brain-stale-'));
  const pids=[];
  t.after(() => {
    for(const pid of pids) { try { process.kill(pid); } catch {} }
    rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  });
  // an older copy of the board: the same files with one changed, on its own port
  const old=join(tmp,'old');
  cpSync(dir,old,{recursive:true,filter:from=>!/[\\/](\.git|node_modules|docs|tests)$/.test(from)});
  appendFileSync(join(old,'server.mjs'),'\n// older build\n');
  const probe=createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port=probe.address().port;
  probe.close();
  await once(probe,'close');
  const env={...process.env,BRAIN_PORT:String(port),BRAIN_ROOT:tmp,BRAIN_HOME:join(tmp,'.brain')};
  const stale=spawn(process.execPath,[join(old,'server.mjs')],{stdio:['ignore','pipe','inherit'],env});
  pids.push(stale.pid);
  await createInterface({input:stale.stdout})[Symbol.asyncIterator]().next();
  const url='http://127.0.0.1:'+port;
  const before=await (await fetch(url+'/api/brain/meta')).json();
  assert.equal(before.pid,stale.pid);
  const gone=once(stale,'exit');
  const opener=spawn(process.execPath,[join(dir,'open.mjs'),'--no-open'],{stdio:['ignore','pipe','inherit'],env});
  let printed='';
  opener.stdout.on('data',x=>printed+=x);
  const [code]=await once(opener,'exit');
  assert.equal(code,0);
  assert.equal(printed.trim(),url+'/');
  const after=await (await fetch(url+'/api/brain/meta')).json();
  pids.push(after.pid);
  assert.notEqual(after.pid,before.pid);
  assert.notEqual(after.build,before.build);
  // the older board was asked to stop and ended by itself: nothing ended it from outside
  assert.deepEqual((await gone).slice(0,2),[0,null]);
  // a stop that names another build is refused, and so is one that is not from the board's own address
  const stop=(build,origin=url)=>fetch(url+'/api/brain/stop',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({build})});
  assert.equal((await stop(before.build)).status,409);
  assert.equal((await stop(after.build,'https://other.example')).status,403);
  assert.equal((await (await fetch(url+'/api/brain/meta')).json()).pid,after.pid);
  // a second run finds the current build and keeps it
  const again=spawn(process.execPath,[join(dir,'open.mjs'),'--no-open'],{stdio:'ignore',env});
  assert.equal((await once(again,'exit'))[0],0);
  assert.equal((await (await fetch(url+'/api/brain/meta')).json()).pid,after.pid);
});
