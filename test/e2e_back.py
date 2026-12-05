# 뒤로가기 점검: PORT=8800 node test/server.mjs
import asyncio
from playwright.async_api import async_playwright
B='http://localhost:8800'
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(); pg=await (await b.new_context(viewport={'width':390,'height':844})).new_page()
        errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
        await pg.goto('about:blank'); await pg.goto(B); await pg.wait_for_timeout(800)
        await pg.click('#gwBoot'); await pg.fill('#gcName','테스트네'); await pg.fill('#gcUrl','https://script.google.com/macros/s/AKfycbBACK_AAAAAAAAAAAAAAAAAAAAA/exec')
        await pg.click('#gcGo'); await pg.wait_for_timeout(1200); await pg.click('#gdGo'); await pg.wait_for_timeout(1200)
        await pg.fill('#gnIn','아이'); await pg.click('#gnGo'); await pg.wait_for_timeout(800)
        await pg.click('.nav-items button[data-view=words]'); await pg.click('#addTop'); await pg.wait_for_timeout(300)
        await pg.fill('#wordIn','apple\ncat\ndog\nbird'); await pg.click('#addGo'); await pg.wait_for_timeout(1200)
        back = lambda: pg.evaluate("history.back()")
        st = lambda: pg.evaluate("({url:location.href, screen:!document.getElementById('screen').classList.contains('hidden'), result:!!document.querySelector('.result'), session:!!__app.S.session, view:__app.S.view, sheet:document.getElementById('sheetWrap').classList.contains('open')})")
        # 연습 중 뒤로가기
        await pg.click('.nav-items button[data-view=practice]'); await pg.click("#v-practice [data-m='e2k']"); await pg.wait_for_timeout(500)
        await back(); await pg.wait_for_timeout(800); print('연습 중 뒤로 →', await st())
        await back(); await pg.wait_for_timeout(800); print('결과에서 뒤로 →', await st())
        # 오늘의 학습 중 ✕ 누르고 뒤로
        await pg.click('#startToday'); await pg.wait_for_timeout(500)
        await pg.click('#quitBtn'); await pg.wait_for_timeout(800); print('✕ 누름 →', await st())
        await back(); await pg.wait_for_timeout(800); print('그다음 뒤로 →', await st())
        # 설정 창 뒤로
        await pg.click('#settingsBtn'); await pg.wait_for_timeout(500)
        await back(); await pg.wait_for_timeout(500); print('설정 창 뒤로 →', await st())
        # 다른 탭 뒤로
        await pg.click('.nav-items button[data-view=stats]'); await back(); await pg.wait_for_timeout(500); print('기록 탭 뒤로 →', await st())
        # 첫 화면 뒤로 1번(머무름), 2번(나감)
        await back(); await pg.wait_for_timeout(500); print('첫 화면 뒤로 1번 →', (await st())['url'], '|', await pg.inner_text('#toast'))
        await back(); await pg.wait_for_timeout(1000); print('2초 안에 한 번 더 →', pg.url)
        # 철자 타일: 버튼 없이 바로 입력
        await pg.goto(B); await pg.wait_for_timeout(1500)
        await pg.click('.nav-items button[data-view=practice]'); await pg.click("#v-practice [data-m='tiles']"); await pg.wait_for_timeout(500)
        w=await pg.evaluate("__app.S.session.queue[0].w.word")
        print('타일 입력칸 보임:', await pg.is_visible('#tkIn'), '| 토글 버튼 없음:', not await pg.is_visible('#tkTog'))
        await pg.click('#tkIn'); await pg.type('#tkIn', w, delay=30); await pg.wait_for_timeout(400)
        print('바로 입력 →', w, await pg.evaluate("document.querySelector('#fb').className"))
        await pg.click('#contBtn'); await pg.wait_for_timeout(400)
        print('다음 문제 자동 커서:', await pg.evaluate("document.activeElement && document.activeElement.id"))
        await pg.screenshot(path='/tmp/tiles_kb.png')
        print('errs', errs); await b.close()
asyncio.run(main())
