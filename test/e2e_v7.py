# v7 화면 점검: APP_PASSWORD=adminpw LEGACY=AKfycbLEGACY_SIHYUN_AAAAAAAAAAAA PORT=8791 node test/server.mjs
import asyncio, re
from playwright.async_api import async_playwright
BASE='http://localhost:8791'
ERR=[]
async def newpage(b, name, vw=390, vh=844, touch=True, init=''):
    ctx=await b.new_context(viewport={'width':vw,'height':vh}, has_touch=touch)
    await ctx.grant_permissions(['clipboard-read','clipboard-write'], origin=BASE)
    if init: await ctx.add_init_script(init)
    pg=await ctx.new_page()
    pg.on('pageerror', lambda e: ERR.append(name+' PAGEERR '+str(e)))
    pg.on('console', lambda m: ERR.append(name+' '+m.text) if m.type=='error' and 'Failed to load resource' not in m.text else None)
    return ctx, pg
async def shot(pg, n): await pg.screenshot(path=f'/tmp/v7_{n}.png')

async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch()
        # 1) 시현이 기기: 예전 관리자 키가 저장돼 있음 → 자동 이전
        ctx, pg = await newpage(b, 'admin', init="localStorage.setItem('wb-appkey', JSON.stringify('adminpw'))")
        await pg.goto(BASE); await pg.wait_for_timeout(1500)
        if await pg.is_visible('#gnIn'):
            await pg.fill('#gnIn','시현'); await pg.click('#gnGo'); await pg.wait_for_timeout(800)
        print('admin hello:', await pg.inner_text('#hello'), '| adminBtn visible:', await pg.is_visible('#adminBtn'))
        fam = await pg.evaluate("JSON.parse(localStorage.getItem('wb-family'))")
        print('admin family code saved:', bool(fam))
        await shot(pg,'1_admin_home')
        # 설정 → 우리 가정
        await pg.click('#settingsBtn'); await pg.wait_for_timeout(1200)
        await pg.locator('#famBox').scroll_into_view_if_needed(); await shot(pg,'2_settings_family')
        print('family box:', (await pg.inner_text('#famBox'))[:120].replace('\n',' | '))
        await pg.click('#sheetX'); await pg.wait_for_timeout(300)
        # 관리자 메뉴 → 초대 코드
        await pg.click('#adminBtn'); await pg.wait_for_timeout(1200)
        await pg.fill('#invNote','민준 엄마'); await pg.click('#invNew'); await pg.wait_for_timeout(1500)
        await shot(pg,'3_admin_invites')
        inv = await pg.evaluate("[...document.querySelectorAll('[data-inv-cp]')].map(b=>b.dataset.invCp)[0]")
        print('invite:', inv)
        # 2) 민준이네: 초대 링크로 열기
        ctx2, pg2 = await newpage(b, 'minjun')
        await pg2.goto(BASE+'/#invite='+inv); await pg2.wait_for_timeout(1200)
        await shot(pg2,'4_invite_gate')
        print('invite gate filled:', await pg2.input_value('#giIn'))
        await pg2.click('#giGo'); await pg2.wait_for_timeout(800)
        await shot(pg2,'5_create')
        await pg2.fill('#gcName','민준이네')
        await pg2.fill('#gcUrl','https://script.google.com/macros/s/AKfycbLEGACY_SIHYUN_AAAAAAAAAAAA/exec')
        await pg2.click('#gcGo'); await pg2.wait_for_timeout(1000)
        print('same sheet err:', (await pg2.inner_text('.err'))[:40])
        await pg2.fill('#gcUrl','https://script.google.com/macros/s/AKfycbMINJUN_UI_AAAAAAAAAAAAAAA/exec')
        await pg2.click('#gcGo'); await pg2.wait_for_timeout(1500)
        await shot(pg2,'6_done')
        mcode = await pg2.evaluate("JSON.parse(localStorage.getItem('wb-family'))")
        print('minjun code:', mcode)
        await pg2.click('#gdGo'); await pg2.wait_for_timeout(1500)
        if await pg2.is_visible('#gnIn'):
            await pg2.fill('#gnIn','민준'); await pg2.click('#gnGo'); await pg2.wait_for_timeout(800)
        print('minjun hello:', await pg2.inner_text('#hello'), '| words:', await pg2.evaluate("__app.S.data.words.length"), '| adminBtn:', await pg2.is_visible('#adminBtn'))
        # 단어 넣기
        await pg2.click('.nav-items button[data-view=words]'); await pg2.click('#addTop'); await pg2.wait_for_timeout(300)
        await pg2.fill('#wordIn','apple\nget up the bus now\norange'); await pg2.click('#addGo'); await pg2.wait_for_timeout(1200)
        print('minjun words:', await pg2.evaluate("__app.S.data.words.map(w=>w.word+'='+w.meaning).join(', ')"))
        # 철자 타일 + 키보드
        await pg2.click('.nav-items button[data-view=practice]'); await pg2.wait_for_timeout(300)
        await pg2.click("#v-practice [data-m='tiles']"); await pg2.wait_for_timeout(600)
        for rnd in range(3):
            st = await pg2.evaluate("(()=>{const s=__app.S.session;if(!s)return null;const it=s.queue[s.idx];return {m:it.mode,w:it.w.word}})()")
            if not st or st['m']!='tiles': print('not tiles:', st); break
            await pg2.click('#tkTog'); await pg2.wait_for_timeout(200)
            await shot(pg2, f'7_tiles_kb_{rnd}')
            word = st['w']
            await pg2.type('#tkIn', 'zz', delay=30)  # 없는 글자는 무시
            print('after bad letters:', repr(await pg2.input_value('#tkIn')))
            await pg2.type('#tkIn', word if ' ' not in word else word+' ', delay=30)
            await pg2.wait_for_timeout(500)
            fb = await pg2.is_visible('#fb.show')
            print('tiles kb:', word, '| answered:', fb, '| ok class:', await pg2.evaluate("document.querySelector('#fb').className"))
            await shot(pg2, f'8_tiles_done_{rnd}')
            if fb: await pg2.click('#contBtn'); await pg2.wait_for_timeout(400)
            # 이후로는 키보드 모드 기억됨 → 토글 다시 누르면 꺼지니 한 번만
            break
        # 3) 민준이네 둘째 기기: 연결 링크
        ctx3, pg3 = await newpage(b, 'join', 1280, 820, False)
        await pg3.goto(BASE+'/#join='+mcode); await pg3.wait_for_timeout(1500)
        print('join hello:', await pg3.inner_text('#hello'), '| words:', await pg3.evaluate("__app.S.data && __app.S.data.words.length"))
        # 4) 관리자 현황 (창이 열려 있으면 새로고침 버튼으로)
        await pg.click('#admRe'); await pg.wait_for_timeout(1500)
        await pg.click("[data-at='families']"); await pg.wait_for_timeout(500)
        await shot(pg,'9_admin_families')
        print('families tab:', (await pg.inner_text('#admBody'))[:260].replace('\n',' | '))
        await pg.click("[data-at='invites']"); await pg.wait_for_timeout(300)
        print('invites tab:', (await pg.inner_text('#admBody'))[-80:].replace('\n',' | '))
        await pg.click("[data-at='site']"); await pg.wait_for_timeout(300); await shot(pg,'10_admin_site')
        # 5) 처음 방문자 화면
        ctx4, pg4 = await newpage(b, 'new', 1280, 820, False)
        await pg4.goto(BASE); await pg4.wait_for_timeout(1000); await shot(pg4,'11_welcome')
        print('welcome:', (await pg4.inner_text('#gate'))[:60].replace('\n',' '))
        print('ERRORS', ERR)
        await b.close()
asyncio.run(main())
