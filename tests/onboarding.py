"""Regression for the owner's Arabic first-run flow. Real server and empty, disposable SQLite home."""
from pathlib import Path
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright,expect
import subprocess,os,sys,json
board=Path(__file__).resolve().parents[1]
shots=Path(os.environ.get('QA_SHOTS') or os.environ['TEMP'])
baseline='--baseline' in sys.argv
phase='before' if baseline else 'after'
with TemporaryDirectory() as d,sync_playwright() as pw:
    env=dict(os.environ,BRAIN_PORT='0',BRAIN_HOME=d,BRAIN_ROOT=d)
    server=subprocess.Popen(['node',str(board/'server.mjs')],stdout=subprocess.PIPE,env=env,text=True,encoding='utf-8')
    try:
        url=server.stdout.readline().strip().split()[-1]
        browser=pw.chromium.launch(channel='chrome')
        p=browser.new_page(viewport={'width':1440,'height':900},reduced_motion='reduce')
        p.set_default_timeout(4000)
        errors=[]
        p.on('pageerror',lambda e:errors.append(str(e)))
        p.goto(url)
        p.wait_for_selector('#projects .blank')
        p.evaluate('document.fonts.ready')
        def shot(name):
            p.wait_for_timeout(180)
            p.screenshot(path=str(shots/f'{phase}-{name}.png'))
        shot('home')
        for w in [320,390,768,1024,1440]:
            p.set_viewport_size({'width':w,'height':900})
            assert p.evaluate('document.documentElement.scrollWidth<=innerWidth'),w
            if w==390:shot('mobile')
        p.click('#new-project')
        p.fill('#project-title','دليل الجامعة')
        field=p.locator('#project-id-input')
        generated=field.input_value()
        shot('form')
        print(phase,'generated id:',repr(generated),'valid:',field.evaluate('e=>e.checkValidity()'))
        assert generated and field.evaluate('e=>e.checkValidity()'),'Arabic name alone cannot be submitted'
        if not baseline:
            p.fill('#project-title','دليل الجامعة الجديد')
            assert field.input_value()==generated
            field.fill('con')
            p.click('#project-submit')
            expect(p.locator('#id-feedback')).to_contain_text('محجوز')
            field.fill('دليل')
            expect(p.locator('#id-feedback')).to_contain_text('إنجليزي')
            field.fill('guide')
            p.fill('#project-title','دليل الجامعة')
            assert field.input_value()=='guide'
            p.click('#project-submit')
            p.wait_for_url('**/?project=guide')
            p.click('#invite')
            p.fill('#seat-name','المصمم')
            p.fill('#seat-title','صفحة الدليل')
            assert p.input_value('#seat-key')
            p.click('#seat-form button[type=submit]')
            expect(p.locator('#invite-text')).to_contain_text('brain_join')
            p.keyboard.press('Escape')
            expect(p.locator('#events')).not_to_contain_text('راكان')
            p.click('#invite')
            p.fill('#seat-title','مهمة أخرى')
            assert p.input_value('#seat-key')!='task-1'
            p.keyboard.press('Escape')
            p.goto(url)
            p.wait_for_selector('.project')
            p.click('#new-agent')
            p.fill('#seat-name','المطور')
            p.fill('#seat-title','برمجة الموقع')
            expect(p.locator('#seat-key')).to_have_value('task-2',timeout=1400)
            p.click('#seat-form button[type=submit]')
            expect(p.locator('#invite-text')).to_contain_text('task-2')
            p.keyboard.press('Escape')
            p.focus('.project')
            p.wait_for_timeout(5200)
            assert p.evaluate("document.activeElement.matches('.project')")
            p.click('#new-project')
            p.fill('#project-title','Guide')
            assert field.input_value()!='guide'
            p.keyboard.press('Escape')
            result=p.request.post(url+'/api/brain',headers={'Origin':url},data=dict(action='project',project='second',version=0,title='تجربة ثانية'))
            assert result.ok
            p.click('#new-agent')
            p.fill('#seat-title','مهمة ثانية')
            p.select_option('#seat-project','second')
            expect(p.locator('#seat-key')).to_have_value('task-1')
            p.select_option('#seat-project','guide')
            expect(p.locator('#seat-key')).to_have_value('task-3')
            p.fill('#seat-key','custom')
            p.select_option('#seat-project','second')
            expect(p.locator('#seat-form button[type=submit]')).to_be_enabled()
            assert p.input_value('#seat-key')=='custom'
            assert not errors,errors
            print('PASS reserved, invalid, stable, manual, creation, invitation, focus, duplicate, responsive')
    finally:
        server.terminate()
        server.wait()
