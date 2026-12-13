"""Test real MCP -> browser -> new MCP session, including the portable build."""
import json, os, subprocess, tempfile
from pathlib import Path
from contextlib import ExitStack
from playwright.sync_api import sync_playwright, expect

BASE=Path(__file__).resolve().parents[1]
portable=(BASE/'portable.flag').exists()
node=str(BASE.parent/'Runtime/node/node.exe') if portable else 'node'
with tempfile.TemporaryDirectory() as folder, ExitStack() as stack:
    root=Path(folder)
    def launch(script,identity):
        env=dict(os.environ,BRAIN_PORT='0',BRAIN_HOME=str(root/'data'),BRAIN_ROOT=folder,BRAIN_IDENTITY=identity)
        if portable:env['PATH']=os.environ['SystemRoot']+r'\System32'
        proc=subprocess.Popen([node,str(BASE/script)],env=env,cwd=folder,stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,encoding='utf8')
        stack.callback(proc.wait)
        stack.callback(proc.terminate)
        return proc
    def agent(identity):
        proc=launch('brain-mcp.mjs',identity)
        def call(action,**args):
            payload=dict(jsonrpc='2.0',method='tools/call',id=1,params=dict(name='brain_'+action,arguments=args))
            print(json.dumps(payload),file=proc.stdin,flush=True)
            res=json.loads(proc.stdout.readline())['result']
            assert not res.get('isError'),res
            return json.loads(res['content'][0]['text'])
        return call
    first=agent('a')
    first('join',name='A',project='campus')
    first('claim',key='map',title='خريطة الجامعة')
    first('checkpoint',key='map',profile='بوابات الكلية',plan='[x] رسم\n[ ] فحص',tools='HTML',next='تجربة الجوال',release=True)
    css='body{color:#123abc}'
    (root/'preview.png').write_bytes((BASE/'docs/home.png').read_bytes())
    design=first('design',title='البحر',preview='preview.png',css=css)
    server=launch('server.mjs','owner')
    url=server.stdout.readline().strip().split()[-1]
    pw=stack.enter_context(sync_playwright())
    browser=pw.chromium.launch(channel='chrome')
    stack.callback(browser.close)
    page=browser.new_page(permissions=['clipboard-read','clipboard-write'])
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.goto(url)
    expect(page.locator('.eyebrow')).to_contain_text('راكان الزهراني')
    page.click('#connect')
    if portable:expect(page.locator('#client-text')).to_contain_text('Runtime/node/node.exe')
    page.goto(url+'/?project=campus#memory')
    expect(page.locator('#mem-doc')).to_contain_text('تجربة الجوال')
    page.fill('#goal','التنقل بين الكليات')
    page.fill('#taste','ألوان هادئة')
    page.click('#preferences [type=submit]')
    expect(page.locator('#mem-doc')).to_contain_text('ألوان هادئة')
    page.click('#available button')
    assert 'brain_resume' in page.evaluate('navigator.clipboard.readText()')
    page.select_option('#section','plan')
    with page.expect_download() as dl:page.click('#save-md')
    assert '[x] رسم' in dl.value.path().read_text(encoding='utf8')
    for width in [1280,390,320]:
        page.set_viewport_size({'width':width,'height':820})
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'),width
    page.reload()
    expect(page.locator('#taste')).to_have_value('ألوان هادئة')
    second=agent('b')
    state=second('join',name='B',project='campus',compact=True)
    assert 'events' not in state and 'ألوان هادئة' in state['brief']
    assert 'تجربة الجوال' in second('memory',section='handoff')['text']
    assert second('resume',key='map')['memo']['tools']=='HTML'
    page.request.post(url+'/api/brain',headers={'Origin':url},data=dict(action='choose',version=second('sync')['version'],project='campus',target='map',design=design['id']))
    assert second('inputs',key='map')['design']['css']==css
    (root/'main.css').write_text(css,encoding='utf8')
    (root/'index.html').write_text('<link rel="stylesheet" href="main.css">',encoding='utf8')
    second('checkpoint',key='map',plan='[x] رسم\n[x] فحص',checks='نجح',files='index.html',result='جاهز')
    second('finish',key='map',outputs={'page':'index.html'},cssFile='main.css')
    assert '[x] خريطة الجامعة' in (root/'data/memory/campus/PLAN.md').read_text(encoding='utf8')
    assert not errors,errors
    print('PASS memory UI, 320/390/1280, persistence, download, MCP transfer, CSS and HTML, portable:',portable)
