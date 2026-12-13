// Starts the board's server in the background (or reuses the one that runs) and opens the start screen.
// A board of this project that runs other code (an older build, or a copy from another folder) is asked to stop and
// is replaced: after an update, running this again is all it takes. Nothing is ever ended by a process number that
// whatever holds the port reports, and another program on the port is left alone.
import {spawn} from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from './build.mjs';

const NAME='collective-brain';
const port=Number(process.env.BRAIN_PORT||8900);
const url='http://127.0.0.1:'+port;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
// Does anything hold the port, whatever it speaks?
const held=()=>new Promise(resolve=>{
  const socket=net.connect({port,host:'127.0.0.1'});
  const done=answer=>{
    socket.destroy();
    resolve(answer);
  };
  socket.once('connect',()=>done(true));
  socket.once('error',()=>done(false));
  socket.setTimeout(1500,()=>done(true));
});
// What holds the port: this project's board (what it says about itself), another program ({other:true}), or
// nothing (null).
async function meta() {
  if(!await held()) return null;
  try {
    const res=await fetch(url+'/api/brain/meta',{signal:AbortSignal.timeout(1500)});
    const m=await res.json();
    if(res.ok && m.name===NAME && typeof m.build==='string') return m;
  } catch {}
  return {other:true};
}
// Returns the reason it could not, or nothing when the board is up.
async function run() {
  let state=await meta();
  // a board that is only just starting may be slow to say what it is: look twice before calling it another program
  if(state?.other) {
    await sleep(400);
    state=await meta();
  }
  if(state?.other) return 'Port '+port+' is used by another program, so the board was not started. Set BRAIN_PORT to a free port and run this again.';
  let replaced=null;
  if(state && (state.build!==build || (state.mcp && path.resolve(state.mcp)!==fileURLToPath(new URL('./brain-mcp.mjs',import.meta.url))))) {
    try {
      await fetch(url+'/api/brain/stop',{method:'POST',headers:{origin:url,'content-type':'application/json'},
        body:JSON.stringify({build:state.build}),signal:AbortSignal.timeout(3000)});
    } catch {}
    for(let n=0;n<50 && await held();n++) await sleep(120);
    if(await held()) return 'The board on '+url+' runs other code and did not stop when asked'+
      (Number.isInteger(state.pid) ? ' (it says it is process '+state.pid+')' : '')+'. End it yourself, then run this again.';
    replaced=state;
    state=null;
  }
  if(!state) {
    spawn(process.execPath,[fileURLToPath(new URL('./server.mjs',import.meta.url))],{windowsHide:true,detached:true,stdio:'ignore'}).unref();
    for(let n=0;n<40 && (await meta())?.build!==build;n++) await sleep(120);
  }
  const now=await meta();
  if(now?.build!==build) return 'Could not start the board on '+url+'. Check BRAIN_PORT, and that Node.js is version 24 or newer.';
  if(replaced && replaced.home!==now.home) console.error('Note: the board now reads its data from '+now.home+'. The one it replaced read '+replaced.home+'.');
  console.log(url+'/');
  if(process.argv.includes('--no-open')) return;
  const [command,args]=process.platform==='win32' ? ['rundll32.exe',['url.dll,FileProtocolHandler',url+'/']]
    : process.platform==='darwin' ? ['open',[url+'/']] : ['xdg-open',[url+'/']];
  const browser=spawn(command,args,{windowsHide:true,detached:true,stdio:'ignore'});
  browser.on('error',()=>{});
  browser.unref();
}
const problem=await run();
if(problem) {
  console.error(problem);
  process.exitCode=1;
}
