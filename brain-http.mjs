import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {board,projects,review,preview,home,memoryFiles} from './brain.mjs';
import {links,openLink} from './links.mjs';
import {build} from './build.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const ui=path.join(here,'ui');
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.woff2':'font/woff2'};
const started=new Date().toISOString();
// The interface lives in ui/ and is read on every request: a new or changed file there needs no restart.
function asset(page) {
  if(page==='/') return path.join(ui,'index.html');
  const name=page.startsWith('/ui/') ? page.slice(4) : '';
  return /^([a-z0-9-]+\.(html|js|css|svg)|fonts\/[a-z0-9-]+\.woff2)$/.test(name) ? path.join(ui,name) : null;
}
export async function route(req,res,url,send) {
  const page=url.pathname;
  res.setHeader('Content-Security-Policy',"default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Cache-Control','no-store');
  const binary=(mime,bytes)=>{res.writeHead(200,{'Content-Type':mime});res.end(bytes);};
  // An owner action comes from the board's own page only: same origin, sent as JSON. Returns the parsed request, or
  // undefined after it has answered with a refusal itself.
  async function body(limit) {
    if(req.headers.origin!=='http://'+req.headers.host || req.headers['content-type']?.split(';')[0]!=='application/json')
      return void send(res,403,{error:'origin'});
    let text='';
    req.setEncoding('utf8');
    for await(const chunk of req) {
      text+=chunk;
      if(text.length>limit) return void send(res,413,{error:'الطلب كبير'});
    }
    return JSON.parse(text);
  }
  try {
    if(req.method==='GET') {
      const file=asset(page);
      if(file && fs.existsSync(file)) {
        // the fonts never change under their name; everything else is read fresh
        if(file.endsWith('.woff2')) res.setHeader('Cache-Control','private, max-age=86400');
        return binary(types[path.extname(file)],fs.readFileSync(file));
      }
      if(page==='/api/brain/memory')return send(res,200,memoryFiles(url.searchParams.get('project')));
      if(page==='/api/brain') {
        const id=url.searchParams.get('project')||url.searchParams.get('room');
        if(!id) return send(res,400,{error:'اكتب معرّف المشروع في project'});
        return send(res,200,board(id));
      }
      // what this server is: the launcher compares «build» with the code on disk, the board shows clients the real paths
      if(page==='/api/brain/meta') return send(res,200,{name:'collective-brain',build,pid:process.pid,started,home,mcp:path.join(here,'brain-mcp.mjs'),node:process.version,executable:process.execPath});
      if(page==='/api/brain/projects') return send(res,200,{projects:projects()});
      if(page==='/api/links') return send(res,200,{links:links()});
      if(page.startsWith('/api/brain/preview/')) {
        const item=preview(page.split('/').at(-1));
        if(item) {
          res.setHeader('Cache-Control','private, max-age=31536000, immutable');
          return binary(item.mime,item.data);
        }
      }
    }
    if(req.method==='POST' && page==='/api/brain') {
      const action=await body(12000);
      return action===undefined ? undefined : send(res,200,review(action||{}));
    }
    if(req.method==='POST' && page==='/api/links/open') {
      const press=await body(2500);
      return press===undefined ? undefined : send(res,200,await openLink(press?.id,press?.url));
    }
    // The launcher asks a board that runs other code to leave the port, naming the build it saw. It ends itself:
    // nothing outside has to end a process by number.
    if(req.method==='POST' && page==='/api/brain/stop') {
      const ask=await body(200);
      if(ask===undefined) return;
      if(ask?.build!==build) return send(res,409,{error:'build'});
      send(res,200,{stopping:true});
      return void setTimeout(()=>process.exit(0),60);
    }
    send(res,404,{error:'not found'});
  } catch(e) {send(res,Number.isInteger(e.status) ? e.status : 400,{error:e.message});}
}
