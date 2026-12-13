// The project stands alone: nothing in it names, reads or links to another project of its owner, and every file it
// loads is its own. The owner's shortcuts to his other tools live in his settings (links.json beside the data).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../', import.meta.url));
function files(folder) {
  return readdirSync(folder,{withFileTypes:true}).flatMap(e=>{
    // not the project's own files: version control, packages, and handoffs an agent working here received
    if(['.git','node_modules','.brain-handoffs'].includes(e.name)) return [];
    const full=join(folder,e.name);
    return e.isDirectory() ? files(full) : [full];
  });
}
const all=files(dir), name=f=>relative(dir,f).replaceAll('\\','/');
// everything is read as text except the pictures and the fonts, whatever its extension
const binary=f=>/\.(woff2|png)$/.test(f);
const text=all.filter(f=>!binary(f));
const read=f=>readFileSync(f,'utf8');
const lines=(f,test)=>read(f).split('\n').flatMap((line,i)=>test(line) ? [name(f)+':'+(i+1)+'  '+line.trim().slice(0,110)] : []);
const code=all.filter(f=>/\.(mjs|py)$/.test(f) && !name(f).startsWith('tests/'));
const page=all.filter(f=>name(f).startsWith('ui/') && !binary(f));

test('no trace of another project in any file', () => {
  // written in pieces, so this list does not find itself
  const words=[['h','js'],['mon','tag'],['مون','تاق'],['ho','jas'],['هو','جاس'],['studio-','package'],['edit-','studio'],
    ['agents-','board'],['مكتبة ','الحركة'],['88','99'],['ros','ter']].map(p=>p.join('').toLowerCase());
  assert.ok(text.length>=16,'expected to scan the whole project, saw '+text.length+' files');
  const hits=text.flatMap(f=>lines(f,line=>words.some(w=>line.toLowerCase().includes(w))));
  assert.deepEqual(hits,[]);
  // a file's own name counts too
  assert.deepEqual(all.map(name).filter(n=>words.some(w=>n.toLowerCase().includes(w))),[]);
  // the only files not read as text are the pictures of the guide and the page's fonts
  assert.deepEqual(all.filter(binary).map(name).filter(n=>!/^(docs\/[a-z-]+\.png|ui\/fonts\/[a-z0-9-]+\.woff2)$/.test(n)),[]);
});

test('no path of the machine it was written on', () => {
  const hits=text.flatMap(f=>lines(f,line=>/[A-Za-z]:[\\/]+Users[\\/]|\/Users\/[a-z]|\/home\/[a-z]/.test(line)));
  assert.deepEqual(hits,[]);
});

test('every file the code loads is inside the project', () => {
  const missing=[];
  for(const f of code.filter(f=>f.endsWith('.mjs'))) {
    for(const m of read(f).matchAll(/(?:from\s+|import\s*\(\s*|new URL\(\s*)['"`](\.[^'"`]+)['"`]/g)) {
      const target=resolve(dirname(f),m[1]);
      if(relative(dir,target).startsWith('..') || !existsSync(target)) missing.push(name(f)+' → '+m[1]);
    }
  }
  assert.deepEqual(missing,[]);
  // no path in the code climbs out of a folder: «..» appears only where a path is checked to stay inside
  const climbs=code.flatMap(f=>lines(f,line=>/\.\.[\\/]|['"`]\.\.['"`]/.test(line.replace(/startsWith\((['"`])\.\.\1\)/g,''))));
  assert.deepEqual(climbs,[]);
});

test('the page asks for its own files and its own address, nothing else', () => {
  const html=read(join(dir,'ui','index.html')), css=read(join(dir,'ui','brain.css'));
  const asked=[...(html+css).matchAll(/(?:href|src)="([^"#][^"]*)"|url\(\s*['"]?([^'")]+)['"]?\s*\)|@import\s+['"]([^'"]+)['"]/g)].map(m=>m[1]||m[2]||m[3]);
  assert.ok(asked.length>=8,'expected the page to load its files, saw '+asked.length);
  for(const ref of asked) {
    if(ref==='/') continue;
    assert.ok(ref.startsWith('/ui/') && !ref.includes('..'),ref);
    assert.ok(existsSync(join(dir,ref)),ref+' is not a file of the project');
  }
  // no other address in anything the browser runs: not in the markup, the styles or the script. The one address
  // allowed is the name of the SVG format, which is never fetched.
  const elsewhere=page.flatMap(f=>lines(f,line=>/https?:\/\/|(^|[^:\w\/<])\/\/[\w-]+(\.[\w-]+)+/.test(line.replaceAll('http://www.w3.org/2000/svg',''))));
  assert.deepEqual(elsewhere,[]);
  // and the server tells the browser the same thing
  assert.match(read(join(dir,'server.mjs')),/Content-Security-Policy', "default-src 'self'/);
});
