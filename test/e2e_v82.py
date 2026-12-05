# 단원평가 날짜 입력·연습·달력 점검: PORT=8798 node test/server.mjs
import asyncio, json, urllib.request
from playwright.async_api import async_playwright
B='http://localhost:8798'
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(); pg=await (await b.new_context(viewport={'width':390,'height':844})).new_page()
        errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
        await pg.goto(B); await pg.wait_for_timeout(800)
        await pg.click('#gwBoot'); await pg.fill('#gcName','시현이네'); await pg.fill('#gcUrl','https://script.google.com/macros/s/AKfycbV82_AAAAAAAAAAAAAAAAAAAAAA/exec')
        await pg.click('#gcGo'); await pg.wait_for_timeout(1200); await pg.click('#gdGo'); await pg.wait_for_timeout(1200)
        await pg.fill('#gnIn','시현'); await pg.click('#gnGo'); await pg.wait_for_timeout(800)
        today=await pg.evaluate("__app.S.data.today")
        y,m,d=map(int,today.split('-')); exam=f"{y}-{m:02d}-{min(d+4,28):02d}"
        await pg.click('.nav-items button[data-view=words]'); await pg.click('#addTop'); await pg.wait_for_timeout(300)
        # 날짜만 있고 단원 없음 → 막기
        await pg.fill('#unitIn',''); await pg.fill('#tyDate', exam); await pg.fill('#wordIn','apple\ncat'); await pg.click('#addGo'); await pg.wait_for_timeout(400)
        print('단원 없이 날짜:', await pg.inner_text('#toast'))
        await pg.fill('#unitIn','5단원'); await pg.select_option('#tyFmt','dictation')
        await pg.screenshot(path='/tmp/v82_add.png')
        await pg.click('#addGo'); await pg.wait_for_timeout(1500)
        print('담기 결과:', await pg.inner_text('#toast'))
        print('앱 단원 정보:', await pg.evaluate("__app.S.data.units['5단원']"))
        st=json.load(urllib.request.urlopen(B+'/__state'))
        g=list(st['gas'].values())[0]
        print('구글 시트 단원 탭:', [x['rows'] for x in g['sheets'] if x['name']=='단원'])
        # 이미 있는 단어만 넣어도 단원 시험 정보는 저장
        await pg.click('#addTop'); await pg.wait_for_timeout(300)
        await pg.fill('#unitIn','6단원')
        print('새 단원으로 바꾸면 자동값 지움:', repr(await pg.input_value('#tyDate')), repr(await pg.input_value('#tyFmt')))
        await pg.fill('#tyDate', exam); await pg.fill('#wordIn','dog')
        await pg.click('#addGo'); await pg.wait_for_timeout(1300)
        # 기존 단원 입력하면 날짜 자동 채움
        await pg.click('#addTop'); await pg.wait_for_timeout(300)
        await pg.fill('#unitIn',''); await pg.type('#unitIn','5단원'); await pg.wait_for_timeout(200)
        print('기존 단원 자동 채움:', await pg.input_value('#tyDate'), await pg.input_value('#tyFmt'), '|', (await pg.inner_text('#tyNote'))[:30])
        await pg.click('#sheetX'); await pg.wait_for_timeout(300)
        # 연습 탭 단원평가 대비
        await pg.click('.nav-items button[data-view=practice]'); await pg.wait_for_timeout(300)
        print('연습 탭:', (await pg.inner_text('.prep'))[:140].replace('\n',' '))
        await pg.screenshot(path='/tmp/v82_prep.png')
        await pg.click("[data-pt='5단원']"); await pg.wait_for_timeout(500)
        print('시험 연습 형식:', await pg.evaluate("(()=>{const s=__app.S.session;return s.queue.map(q=>q.mode+'/'+q.testStyle).join(',')})()"))
        await pg.click('#quitBtn'); await pg.wait_for_timeout(500); await pg.click('#homeBtn'); await pg.wait_for_timeout(800)
        # 달력
        await pg.click('.nav-items button[data-view=stats]'); await pg.wait_for_timeout(300)
        print('달력 시험 칸:', await pg.evaluate("[...document.querySelectorAll('.cal .d.exam')].map(e=>e.title).join(' | ')"))
        print('달력 목록:', (await pg.inner_text('.cal-exams')).replace('\n',' / '))
        await pg.locator('.cal').scroll_into_view_if_needed(); await pg.screenshot(path='/tmp/v82_cal.png')
        print('errs', errs); await b.close()
asyncio.run(main())
