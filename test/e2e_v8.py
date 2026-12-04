# v8 점검: PORT=8796 node test/server.mjs
import asyncio
from playwright.async_api import async_playwright
B='http://localhost:8796'; ERR=[]
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch()
        ctx=await b.new_context(viewport={'width':390,'height':844},has_touch=True); pg=await ctx.new_page()
        pg.on('pageerror',lambda e:ERR.append('P '+str(e)))
        await pg.goto(B); await pg.wait_for_timeout(800)
        await pg.click('#gwBoot'); await pg.fill('#gcName','시현이네'); await pg.fill('#gcUrl','https://script.google.com/macros/s/AKfycbV8TEST_AAAAAAAAAAAAAAAAAAA/exec')
        await pg.click('#gcGo'); await pg.wait_for_timeout(1200)
        code=await pg.evaluate("JSON.parse(localStorage.getItem('wb-family'))")
        await pg.click('#gdGo'); await pg.wait_for_timeout(1200); await pg.fill('#gnIn','시현'); await pg.click('#gnGo'); await pg.wait_for_timeout(800)
        # 단어 + 시험일/형식
        await pg.click('.nav-items button[data-view=words]'); await pg.click('#addTop'); await pg.wait_for_timeout(300)
        await pg.fill('#unitIn','3단원'); await pg.fill('#wordIn','apple\nbanana\ncat\nget up'); await pg.click('#addGo'); await pg.wait_for_timeout(1200)
        await pg.click("#wUnits .chip[data-u='3단원']"); await pg.click('#examSet'); await pg.wait_for_timeout(300)
        await pg.fill('#exDate','2026-12-06'); await pg.click("#exFmt [data-f='write']"); await pg.click('#exYes'); await pg.wait_for_timeout(800)
        st=await pg.evaluate("__app.S.data.units['3단원']")
        print('3) 시험 형식 저장:', st)
        # PIN 설정
        await pg.click('#settingsBtn'); await pg.wait_for_timeout(500)
        await pg.fill('#sPin','1234'); await pg.click('#sSave'); await pg.wait_for_timeout(1200)
        await pg.click('.nav-items button[data-view=home]'); await pg.wait_for_timeout(300)
        await pg.screenshot(path='/tmp/v8_home_0.png')
        print('9) 홈 순서:', await pg.evaluate("[...document.querySelectorAll('#v-home .card')].map(c=>c.className.replace('card','').trim()||'card').join(' > ')"))
        # 최종 점검: 첫 판 2개 틀리고, 둘째 판 다 맞히기
        await pg.click('[data-exfinal]'); await pg.wait_for_timeout(500)
        wrongs=0
        for i in range(4):
            it=await pg.evaluate("(()=>{const s=__app.S.session;const it=s.queue[s.idx];return {m:it.mode,w:it.w.word}})()")
            ans = it['w'] if i>=2 else it['w'][:-1]+'x'
            await pg.fill('#typeIn', ans); await pg.click('#chk'); await pg.wait_for_timeout(300)
            if i==0:
                await pg.screenshot(path='/tmp/v8_diff.png')
                print('4) 철자 비교:', (await pg.inner_text('#fb .diff')).replace('\n',' / '))
            await pg.click('#contBtn'); await pg.wait_for_timeout(250)
        await pg.wait_for_timeout(800)
        print('3) 최종 점검 1판:', (await pg.inner_text('.final-no')), '| 버튼:', await pg.inner_text('#finalAgain'))
        await pg.click('#finalAgain'); await pg.wait_for_timeout(400)
        for i in range(2):
            w=await pg.evaluate("__app.S.session.queue[__app.S.session.idx].w.word")
            await pg.fill('#typeIn', w); await pg.click('#chk'); await pg.wait_for_timeout(250); await pg.click('#contBtn'); await pg.wait_for_timeout(250)
        await pg.wait_for_timeout(800)
        print('3) 최종 점검 2판:', await pg.inner_text('.final-ok'))
        await pg.click('#homeBtn'); await pg.wait_for_timeout(1200)
        # 5) 주간 요약
        await pg.click('.nav-items button[data-view=stats]'); await pg.wait_for_timeout(300)
        print('5) 주간 요약:', (await pg.inner_text('.week'))[:120].replace('\n',' '))
        await pg.click('#weekShare'); await pg.wait_for_timeout(300)
        print('5) 공유 텍스트:', (await pg.evaluate("navigator.clipboard.readText()").catch(lambda e: '') if False else ''))
        await pg.screenshot(path='/tmp/v8_stats.png')
        # 6) 새 버전 안내
        await pg.evaluate("__app.S.data.version='9.9'; __app.renderAll()"); await pg.wait_for_timeout(200)
        print('6) 새 버전 안내:', await pg.is_visible('#updBar'), await pg.inner_text('#updBar'))
        await pg.screenshot(path='/tmp/v8_upd.png')
        # 1) 빠른 시작: 다시 열면 저장본으로 바로 보이는지 (서버 응답 전)
        await pg.route('**/api/data*', lambda r: asyncio.ensure_future(delayed(r)))
        await pg.reload(); await pg.wait_for_timeout(700)
        print('1) 빠른 시작(서버 응답 전):', await pg.inner_text('#hello'), '| 동기화 표시:', await pg.is_visible('#syncDot'))
        await pg.wait_for_timeout(3500)
        print('1) 동기화 후:', await pg.is_visible('#syncDot'))
        await pg.unroute('**/api/data*')
        # 2) 아이용 기기 (연결 링크로 새 기기)
        ctx2=await b.new_context(viewport={'width':390,'height':844}); kp=await ctx2.new_page(); kp.on('pageerror',lambda e:ERR.append('K '+str(e)))
        await kp.goto(B+'/#join='+code); await kp.wait_for_timeout(1500)
        print('2) 누가 쓰나요 질문:', await kp.is_visible('#wuKid'))
        await kp.click('#wuKid'); await kp.wait_for_timeout(1500)
        vis=lambda sel: kp.is_visible(sel)
        print('2) 아이 화면 — 설정:', await vis('#settingsBtn'), '자물쇠:', await vis('#lockBtn'))
        await kp.click('.nav-items button[data-view=words]'); await kp.wait_for_timeout(300)
        print('2) 단어장 — 단어넣기:', await vis('#addTop'), '사진:', await vis('#addPhoto'), 'FAB:', await vis('#fab'), '단어 수:', await kp.evaluate("document.querySelectorAll('.witem').length"))
        await kp.screenshot(path='/tmp/v8_kid.png')
        await kp.click('#lockBtn'); await kp.wait_for_timeout(400)
        for d in '1234': await kp.click(f".keypad [data-k='{d}']") if await kp.is_visible(f".keypad [data-k='{d}']") else None
        await kp.wait_for_timeout(1200)
        print('2) 비밀번호 후 부모 화면 — 설정:', await vis('#settingsBtn'), '단어넣기:', await vis('#addTop'))
        await kp.click('#lockBtn'); await kp.wait_for_timeout(300)
        print('2) 다시 잠금 — 설정:', await vis('#settingsBtn'))
        # 8) 테마별 홈
        for k in ['a','b','c']:
            await pg.evaluate(f"localStorage.setItem('wb-theme', JSON.stringify('{k}'))"); await pg.reload(); await pg.wait_for_timeout(2500)
            await pg.screenshot(path=f'/tmp/v8_home_{k}.png')
        print('ERRORS', ERR); await b.close()
async def delayed(route):
    await asyncio.sleep(2.5); await route.continue_()
asyncio.run(main())
