"""End-to-end owner workflow with isolated MCP processes and an actual browser."""
import json
import os
import re
import socket
import subprocess
import tempfile
from pathlib import Path
from contextlib import ExitStack
from playwright.sync_api import sync_playwright, expect

BOARD = Path(__file__).resolve().parents[1]
PROJECT = 'shop-demo'
SHOTS = Path(os.environ.get('BRAIN_SHOTS') or tempfile.gettempdir())
with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
    root = Path(tmp)
    def launch(file, identity):
        env = dict(os.environ, BRAIN_PORT='0', BRAIN_HOME=str(root/'data'), BRAIN_ROOT=tmp, BRAIN_IDENTITY=identity)
        proc = subprocess.Popen(['node', str(BOARD/file)], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding='utf8')
        stack.callback(proc.wait)
        stack.callback(proc.terminate)
        return proc

    def client(name, identity=None, project=PROJECT):
        proc = launch('brain-mcp.mjs', identity or name)
        def rpc(method, params):
            print(json.dumps(dict(jsonrpc='2.0', id=1, method=method, params=params)), file=proc.stdin, flush=True)
            return json.loads(proc.stdout.readline())['result']
        rpc('initialize', dict(protocolVersion='2025-03-26', capabilities={},clientInfo=dict(name='qa',version='1')))
        print('{"jsonrpc":"2.0","method":"notifications/initialized"}',file=proc.stdin,flush=True)
        def call(tool, **args):
            result = rpc('tools/call',dict(name='brain_'+tool,arguments=args))
            assert not result.get('isError'),result
            return json.loads(result['content'][0]['text'])
        call('join',name=name,project=project)
        return call

    # a stand-in for another local tool of the owner, down until its shortcut button is pressed
    with socket.socket() as probe:
        probe.bind(('127.0.0.1',0))
        side = probe.getsockname()[1]
    (root/'tool.mjs').write_text("import http from 'node:http';\nhttp.createServer((q,s)=>{s.setHeader('content-type','text/html; charset=utf-8');s.end('<title>side</title><h1>side tool</h1>')}).listen(Number(process.argv[2]),'127.0.0.1');\nsetTimeout(()=>process.exit(0),40000);\n")
    (root/'data').mkdir()
    links = root/'data'/'links.json'
    one_link = json.dumps([dict(title='أداة جانبية',url='http://127.0.0.1:%d/'%side,start=dict(command='node',args=[str(root/'tool.mjs'),str(side)]))])
    links.write_text(one_link,encoding='utf8')
    server = launch('server.mjs','web')
    url = server.stdout.readline().strip().split()[-1]
    pw = stack.enter_context(sync_playwright())
    browser = pw.chromium.launch(channel='chrome',headless=True)
    stack.callback(browser.close)
    context = browser.new_context(viewport={'width':1350,'height':900},permissions=['clipboard-read','clipboard-write'])
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    # a blocked inline style or script (the board's CSP) shows up here
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    theme = lambda: page.evaluate('document.documentElement.dataset.theme')
    fits = lambda: page.evaluate('document.documentElement.scrollWidth<=innerWidth')
    clipboard = lambda: page.evaluate('navigator.clipboard.readText()')
    fonts_ready = lambda: page.evaluate("document.fonts.ready.then(()=>[...document.fonts].filter(f=>f.status==='loaded').length>=2 && ![...document.fonts].some(f=>f.status==='error'))")
    def shot(name):
        # what the owner sees first: the top of the page, after the short entry animations
        page.evaluate('scrollTo(0,0)')
        page.wait_for_timeout(1300)
        page.screenshot(path=str(SHOTS/('brain-'+name+'.png')))
    view = lambda name: page.click('#nav [data-view='+name+']')
    lane = lambda name: page.locator('.lane').filter(has=page.locator('h3',has_text=re.compile('^'+re.escape(name)+'$')))
    task = lambda key: page.locator('.task').filter(has=page.locator('.task-key',has_text=re.compile('^'+re.escape(key)+r'\b')))

    # the start screen comes first, dark by default; the theme choice survives a reload
    page.goto(url+'/')
    expect(page.locator('#home')).to_be_visible()
    expect(page.locator('#home h1')).to_have_text('العقل الجماعي')
    expect(page.locator('#room')).to_be_hidden()
    expect(page.locator('.door')).to_have_count(4)
    # a new board has no project of its own: the list says so, and both ways in lead to «مشروع جديد»
    expect(page.locator('.project')).to_have_count(0)
    expect(page.locator('#projects .blank')).to_be_visible()
    expect(page.locator('#pulse')).to_have_text('')
    assert fonts_ready(),'the page fonts did not load'
    assert theme() == 'dark'
    shot('home')
    page.click('#enter')
    expect(page.locator('#project-dialog')).to_be_visible()
    page.keyboard.press('Escape')
    page.click('#new-agent')
    expect(page.locator('#project-dialog')).to_be_visible()
    expect(page.locator('#seat-dialog')).to_be_hidden()
    page.keyboard.press('Escape')
    page.click('#projects .blank .btn')
    expect(page.locator('#project-dialog')).to_be_visible()
    page.keyboard.press('Escape')
    # the owner's shortcut: one button from his links.json, a real button in size. The tool behind it is down: the
    # press starts it and opens it in a tab of its own, and the board stays where it was.
    expect(page.locator('#shortcuts button')).to_have_count(1)
    expect(page.locator('#shortcuts button')).to_have_text('أداة جانبية')
    assert page.locator('#shortcuts button').bounding_box()['height']>=36
    with context.expect_page() as opened:
        page.click('#shortcuts button')
    tool = opened.value
    tool.wait_for_url('http://127.0.0.1:%d/'%side)
    expect(tool.locator('h1')).to_have_text('side tool')
    assert tool.evaluate('window.opener') is None
    tool.close()
    expect(page.locator('#home')).to_be_visible()
    expect(page.locator('#shortcuts button')).to_be_enabled()
    assert len(context.pages)==1
    # links.json changed after the page read it: the press is refused in plain words and the buttons are read again
    links.write_text(json.dumps([dict(title='أداة ثانية',url='http://127.0.0.1:%d/x'%side),dict(title='أداة جانبية',url='http://127.0.0.1:%d/'%side)]),encoding='utf8')
    page.click('#shortcuts button')
    expect(page.locator('.toast.error')).to_contain_text('الاختصارات تغيّرت')
    expect(page.locator('#shortcuts button')).to_have_count(2)
    page.wait_for_timeout(300)
    assert len(context.pages)==1,'the waiting tab was left open'
    errors[:] = [e for e in errors if 'status of 409' not in e]
    links.write_text(one_link,encoding='utf8')
    page.reload()
    expect(page.locator('#shortcuts button')).to_have_count(1)
    page.click('#theme')
    assert theme() == 'light'
    page.reload()
    assert theme() == 'light'
    shot('home-light')
    page.click('#theme')
    assert theme() == 'dark'
    # how to connect a client: real paths from the running server, and the copy button really copies
    page.click('#connect')
    expect(page.locator('#client-text')).to_contain_text('brain-mcp.mjs')
    page.click('#clients [data-c=codex]')
    expect(page.locator('#client-text')).to_contain_text('[mcp_servers.collective-brain]')
    page.click('#connect-dialog .copy[data-copy=client-text]')
    assert '[mcp_servers.collective-brain]' in clipboard()
    expect(page.locator('.toast')).to_be_visible()
    expect(page.locator('#join-text')).to_contain_text('brain_join')
    page.click('#connect-dialog .close')

    # a new project from the start screen opens its room
    page.click('#new-project')
    page.fill('#project-title','متجر تجريبي')
    page.fill('#project-id-input',PROJECT)
    page.click('#project-form button[type=submit]')
    expect(page.locator('#room')).to_be_visible()
    expect(page.locator('#project-name')).to_have_text('متجر تجريبي')
    assert 'project='+PROJECT in page.url
    expect(page.locator('#assign')).to_be_disabled()

    # a seat for a new agent with its ready invitation; the agent takes it at its first join
    page.click('#invite')
    page.fill('#seat-name','جيم')
    page.fill('#seat-role','منفّذ')
    page.fill('#seat-title','صفحة الهبوط')
    page.fill('#seat-key','landing')
    page.click('#seat-form button[type=submit]')
    for piece in ['brain_join','جيم',PROJECT,'landing','role="منفّذ"']:
        expect(page.locator('#invite-text')).to_contain_text(piece)
    page.click('#seat-done .copy')
    assert 'brain_join' in clipboard() and 'جيم' in clipboard()
    page.click('#seat-dialog .close')
    expect(page.locator('.seat')).to_have_count(1)
    # a seat without a role invites without one, and a seat can be taken back
    page.click('#invite')
    page.fill('#seat-name','هاء')
    page.click('#seat-form button[type=submit]')
    expect(page.locator('#invite-text')).to_contain_text('name="هاء"')
    expect(page.locator('#invite-text')).not_to_contain_text('role=')
    expect(page.locator('#invite-text')).not_to_contain_text('[')
    page.click('#seat-dialog .close')
    expect(page.locator('.seat')).to_have_count(2)
    shot('seat')
    page.locator('.seat').filter(has_text='هاء').locator('.text-btn.warn').click()
    page.click('#confirm-ok')
    expect(page.locator('.seat')).to_have_count(1)
    c = client('جيم')
    expect(page.locator('.seat')).to_have_count(0)
    expect(page.locator('.lane')).to_have_count(1)
    expect(page.locator('.lane .role')).to_have_text('منفّذ')
    expect(page.locator('.lane .seen')).to_have_text('نشط الآن')
    expect(page.locator('.task')).to_have_count(1)

    view('designs')
    expect(page.locator('#empty')).to_be_visible()
    shot('empty')
    view('team')
    a,b = client('ألف'),client('باء')
    demo = browser.new_page(viewport={'width':560,'height':320})
    for agent,color,label in [(a,'#214687','الأزرق'),(b,'#286541','الأخضر')]:
        css='body{background:'+color+';color:white;text-align:center;padding:50px}'
        demo.set_content('<style>'+css+'</style><h1>'+label+'</h1>')
        demo.screenshot(path=str(root/'preview.png'))
        agent('design',title=label,preview='preview.png',css=css)
    # new designs are announced until the owner opens them
    expect(page.locator('#n-designs')).to_have_text('2')
    expect(page.locator('#inbox .decide')).to_contain_text('تصميمان جديدان')
    page.click('#inbox .decide .btn')
    expect(page.locator('article')).to_have_count(2)
    expect(page.locator('article').first).to_contain_text(re.compile(r'CSS \d+ B'))
    expect(page.locator('#empty')).to_be_hidden()
    expect(page.locator('#n-designs')).to_be_hidden()
    view('team')
    expect(page.locator('#inbox')).to_be_hidden()
    # a refused task stays in its form with the reason; fixed in place, it goes through
    page.click('#assign')
    page.select_option('#owner','باء')
    page.fill('#title','صفحة المتجر')
    page.fill('#key','landing')
    page.click('#task button[type=submit]')
    expect(page.locator('#task .fail')).to_contain_text('محجوزة')
    expect(page.locator('#modal')).to_be_visible()
    errors[:] = [e for e in errors if 'status of 400' not in e]
    page.fill('#key','shop')
    page.click('#task button[type=submit]')
    expect(page.locator('#modal')).to_be_hidden()
    expect(page.locator('.task')).to_have_count(2)
    view('designs')
    page.locator('article .image').first.click()
    expect(page.locator('#zoom')).to_be_visible()
    expect(page.locator('#zoom-title')).to_contain_text('1 من 2')
    page.click('#zoom-next')
    expect(page.locator('#zoom-title')).to_contain_text('2 من 2')
    page.keyboard.press('Escape')
    page.locator('article label').first.click()
    page.select_option('#target','shop')
    shot('designs')
    page.click('#approve')
    view('team')
    expect(page.locator('.task .good')).to_contain_text('الأزرق')
    page.select_option('#to','باء')
    page.fill('#text','طبّق التصميم المعتمد')
    page.click('#say button[type=submit]')
    expect(page.locator('.entry').last).to_contain_text('طبّق التصميم المعتمد')
    assert b('sync')['events'][-1]['to']=='باء'
    # an agent asks the owner: it waits in «بانتظارك» until he answers that agent, or marks it read
    b('say',to='راكان الزهراني',text='أعتمد الخط العريض؟')
    expect(page.locator('#inbox .ask')).to_have_count(1)
    expect(page.locator('#inbox .ask')).to_contain_text('أعتمد الخط العريض؟')
    page.click('#inbox .ask .btn')
    expect(page.locator('#to')).to_have_value('باء')
    page.fill('#text','إيه اعتمده')
    page.keyboard.press('Enter')
    expect(page.locator('#inbox .ask')).to_have_count(0)
    a('say',to='راكان الزهراني',text='أبدأ بالألوان؟')
    expect(page.locator('#inbox .ask')).to_have_count(1)
    page.click('#inbox h2 .text-btn')
    expect(page.locator('#inbox')).to_be_hidden()
    # the log shows messages alone on request
    expect(page.locator('.entry.sys').first).to_be_visible()
    page.click('#filter [data-f=say]')
    expect(page.locator('.entry.sys')).to_have_count(0)
    expect(page.locator('.entry.say').last).to_contain_text('أبدأ بالألوان؟')
    page.click('#filter [data-f=all]')
    expect(page.locator('.entry.sys').first).to_be_visible()
    pack=b('inputs',key='shop')
    assert pack['design']['author']=='ألف'
    (root/'shop.css').write_bytes((root/pack['directory']/'approved.css').read_bytes())
    (root/'shop.html').write_text('<link rel="stylesheet" href="shop.css"><h1>Shop</h1>')
    demo.goto((root/'shop.html').as_uri())
    expect(demo.locator('body')).to_have_css('background-color','rgb(33, 70, 135)')
    # two agents agree on a link: it shows in its own view
    a('claim',key='palette',title='الألوان')
    a('finish',key='palette',outputs={'brand':'#214687'})
    offer=a('link',source='palette',output='brand',target='shop',input='primary')
    view('links')
    expect(page.locator('.link')).to_have_count(1)
    expect(page.locator('.link .status')).to_have_text('بانتظار الموافقة')
    expect(page.locator('#n-links')).to_have_text('1')
    b('accept',id=offer['id'])
    expect(page.locator('.link .status')).to_have_text('تم الربط')
    assert b('sync')['you']['needInputs']==['shop']
    b('inputs',key='shop')
    b('finish',key='shop',cssFile='shop.css',outputs={'page':'shop.html'})
    view('team')
    expect(task('shop')).to_contain_text('مكتملة')
    # the project gets another name
    page.click('#rename')
    expect(page.locator('#project-id-field')).to_be_hidden()
    page.fill('#project-title','متجر الاختبار')
    page.click('#project-form button[type=submit]')
    expect(page.locator('#project-name')).to_have_text('متجر الاختبار')
    # a task moves to another agent
    page.click('#assign')
    page.select_option('#owner','ألف')
    page.fill('#title','صفحة إضافية')
    page.fill('#key','extra')
    page.click('#task button[type=submit]')
    expect(lane('ألف')).to_contain_text('extra')
    task('extra').locator('.move').click()
    page.select_option('#next','باء')
    page.click('#move button[type=submit]')
    expect(lane('باء')).to_contain_text('extra')
    expect(lane('ألف')).not_to_contain_text('extra')
    # the owner cancels a task and takes an idle agent out, from the board
    task('landing').locator('.cancel').click()
    page.click('#confirm-ok')
    expect(task('landing')).to_contain_text('ملغاة')
    lane('جيم').locator('.remove').click()
    page.click('#confirm-ok')
    expect(lane('وكلاء غادروا')).to_contain_text('landing')
    expect(page.locator('.lane')).to_have_count(3)
    # a freed name goes to the next session that joins with it, and the old session is cut off
    lane('ألف').locator('.release').click()
    page.click('#confirm-ok')
    expect(page.locator('.entry').last).to_contain_text('فتح اسم ألف')
    client('ألف','ألف من جلسة جديدة')
    try:
        a('sync')
        raise SystemExit('the old session still acts under the freed name')
    except AssertionError:
        pass
    # set a design aside and bring it back
    view('designs')
    page.locator('article').filter(has_text='الأخضر').locator('.text-btn').click()
    expect(page.locator('article')).to_have_count(1)
    page.click('#shelf summary')
    page.click('#shelved .text-btn')
    expect(page.locator('article')).to_have_count(2)
    # the picker in the bar goes to another project and back
    client('زائر',project='side-room')
    page.select_option('#rooms','side-room')
    expect(page.locator('#project-name')).to_have_text('side-room')
    expect(page.locator('.lane')).to_have_count(1)
    page.select_option('#rooms',PROJECT)
    expect(page.locator('#project-name')).to_have_text('متجر الاختبار')
    # the room as it looks in ordinary use, in both themes (the README's pictures)
    view('team')
    expect(page.locator('.lane')).to_have_count(3)
    shot('room')
    page.click('#theme')
    shot('room-light')
    page.click('#theme')
    # the longest things an agent can send: a 60-character name, a 240-character title, 2000 unbroken characters
    wide = client('A'*30+'ب'*30)
    wide('claim',key='k'+'x'*47,title='ع'*240)
    wide('say',text='م'*2000)
    wide('say',to='راكان الزهراني',text='س'*2000)
    expect(page.locator('#inbox .ask')).to_have_count(1)
    assert page.locator('#inbox .ask p').bounding_box()['height']<120
    assert fits(),'desktop with long data'
    shot('full')
    page.click('#theme')
    shot('full-light')
    view('designs')
    shot('designs-light')
    page.click('#theme')
    view('links')
    shot('links')
    view('team')
    # the start screen now lists the project with what happened in it
    home = browser.new_page(viewport={'width':1350,'height':900})
    home.goto(url+'/')
    expect(home.locator('.project').filter(has_text='متجر الاختبار')).to_contain_text('3 وكلاء')
    expect(home.locator('.project')).to_have_count(2)
    expect(home.locator('#projects .blank')).to_have_count(0)
    home.wait_for_timeout(1300)
    home.screenshot(path=str(SHOTS/'brain-home-filled.png'),full_page=True)
    home.close()
    for width in [390,320]:
        page.set_viewport_size(dict(width=width,height=830))
        for name in ['team','designs','links','log']:
            view(name)
            assert fits(),(width,name)
            shot(str(width)+'-'+name)
        expect(page.locator('#events')).to_be_visible()
        for opener,dialog in [('#setup','#connect-dialog'),('#invite','#seat-dialog'),('#assign','#modal')]:
            page.click(opener)
            expect(page.locator(dialog)).to_be_visible()
            assert fits(),(width,dialog)
            page.keyboard.press('Escape')
            expect(page.locator(dialog)).to_be_hidden()
        page.goto(url+'/')
        expect(page.locator('#home')).to_be_visible()
        expect(page.locator('#shortcuts button')).to_be_visible()
        assert fits(),(width,'home')
        shot(str(width)+'-home')
        page.go_back()
        expect(page.locator('#room')).to_be_visible()
    # a project put away leaves the start screen and comes back from «المؤرشفة»
    page.set_viewport_size(dict(width=1350,height=900))
    view('team')
    page.click('#rename')
    page.click('#archive')
    page.click('#confirm-ok')
    expect(page.locator('#home')).to_be_visible()
    expect(page.locator('.project').filter(has_text='متجر الاختبار')).to_have_count(0)
    page.click('#archived summary')
    page.click('#archived-list .text-btn')
    expect(page.locator('.project').filter(has_text='متجر الاختبار')).to_have_count(1)
    expect(page.locator('#archived')).to_be_hidden()
    # an id the server refuses is said plainly, without asking again every few seconds
    page.goto(url+'/?project=Not%20Valid')
    expect(page.locator('#team')).to_contain_text('معرّف المشروع غير صالح')
    expect(page.locator('#health')).to_have_text('متصل')
    errors[:] = [e for e in errors if 'status of 400' not in e]
    asked = []
    page.on('request', lambda r: asked.append(r.url) if '/api/brain?' in r.url else None)
    page.wait_for_timeout(3200)
    assert not asked,asked
    assert not errors,errors
    print('PASS Chrome: empty start screen, own fonts, shortcut button, theme, connect, copy, project, seats, new designs, refused task, compare, zoom, approve, message, ask, read, filter, link, sync, apply CSS, finish, rename, move, cancel, remove, release, shelve, picker, long data, mobile, archive, bad id')
