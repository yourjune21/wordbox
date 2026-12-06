# 여러 단원 점검: PORT=8802 node test/server.mjs
import asyncio, json, urllib.request
from playwright.async_api import async_playwright
B='http://localhost:8802'
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(); pg=await (await b.new_context(viewport={'width':390,'height':844})).new_page()
        errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
        await pg.goto(B); await pg.wait_for_timeout(800)
        await pg.click('#gwBoot'); await pg.fill('#gcName','테스트네'); await pg.fill('#gcUrl','https://script.google.com/macros/s/AKfycbUNITS_AAAAAAAAAAAAAAAAAAAA/exec')
        await pg.click('#gcGo'); await pg.wait_for_timeout(1200); await pg.click('#gdGo'); await pg.wait_for_timeout(1200)
        await pg.fill('#gnIn','아이'); await pg.click('#gnGo'); await pg.wait_for_timeout(800)
        await pg.click('.nav-items button[data-view=words]')
        async def add(unit, words):
            await pg.click('#addTop'); await pg.wait_for_timeout(300)
            await pg.fill('#unitIn', unit); await pg.fill('#wordIn', words); await pg.wait_for_timeout(200)
            prev=(await pg.inner_text('#prev')).replace('\n',' '); btn=await pg.inner_text('#addGo')
            await pg.click('#addGo'); await pg.wait_for_timeout(1500)
            return prev, btn, await pg.inner_text('#toast')
        print('3단원:', await add('3단원','apple\ncat\ndog'))
        await pg.click('#sheetX') if await pg.is_visible('#sheetX') else None
        r=await add('5단원','apple\ncat\nbird')
        print('5단원 미리보기:', r[0]); print('   버튼:', r[1], '| 결과:', r[2])
        await pg.click('#addTop'); await pg.wait_for_timeout(300)
        await pg.fill('#unitIn','5단원'); await pg.fill('#wordIn','apple'); await pg.wait_for_timeout(200)
        print('같은 단원 다시:', (await pg.inner_text('#prev')).replace('\n',' '), '| 버튼:', await pg.inner_text('#addGo'), '비활성:', await pg.is_disabled('#addGo'))
        await pg.click('#sheetX') if await pg.is_visible('#sheetX') else None
        print('apple 단원:', await pg.evaluate("__app.S.data.words.find(w=>w.word==='apple').unit"), '| 기록 1개:', await pg.evaluate("__app.S.data.words.filter(w=>w.word==='apple').length"))
        st=json.load(urllib.request.urlopen(B+'/__state')); g=list(st['gas'].values())[0]
        print('시트 D열:', [r[1]+'→'+r[3] for r in [x for x in g['sheets'] if x['name']=='단어'][0]['rows'][1:]])
        await pg.click("#wUnits .chip[data-u='3단원']"); await pg.wait_for_timeout(200)
        print('3단원 목록:', await pg.evaluate("[...document.querySelectorAll('.witem .w')].map(e=>e.textContent).join(',')"))
        await pg.click("#wUnits .chip[data-u='5단원']"); await pg.wait_for_timeout(200)
        print('5단원 목록:', await pg.evaluate("[...document.querySelectorAll('.witem .w')].map(e=>e.textContent).join(',')"))
        print('단원 칩:', await pg.evaluate("[...document.querySelectorAll('#wUnits .chip')].map(e=>e.textContent).join('|')"))
        await pg.screenshot(path='/tmp/units.png')
        # 쉼표 막기
        await pg.click('#addTop'); await pg.wait_for_timeout(300); await pg.fill('#unitIn',''); await pg.type('#unitIn','6,단원'); await pg.wait_for_timeout(200)
        print('쉼표 입력:', repr(await pg.input_value('#unitIn')), await pg.inner_text('#toast'))
        await pg.click('#sheetX'); await pg.wait_for_timeout(300)
        # 시험 대비: 5단원 시험 연습에 apple 포함
        await pg.click("#wUnits .chip[data-u='5단원']"); await pg.click('#examSet'); await pg.wait_for_timeout(300)
        today=await pg.evaluate("__app.S.data.today"); y,m,d=map(int,today.split('-'))
        await pg.fill('#exDate', f"{y}-{m:02d}-{min(d+3,28):02d}"); await pg.click('#exYes'); await pg.wait_for_timeout(800)
        await pg.click('.nav-items button[data-view=practice]'); await pg.click("[data-pt='5단원']"); await pg.wait_for_timeout(400)
        print('5단원 시험 연습 단어:', sorted(await pg.evaluate("__app.S.session.queue.map(q=>q.w.word)")))
        await pg.click('#quitBtn'); await pg.wait_for_timeout(400); await pg.click('#homeBtn'); await pg.wait_for_timeout(400)
        # 단어 고치기에서 여러 단원
        await pg.click('.nav-items button[data-view=words]'); await pg.click("#wUnits .chip[data-u='']"); await pg.wait_for_timeout(200)
        await pg.evaluate("[...document.querySelectorAll('.witem')].find(e=>e.textContent.includes('dog')).click()"); await pg.wait_for_timeout(300)
        await pg.click('#wsEdit'); await pg.wait_for_timeout(300); await pg.fill('#eU','3단원, 7단원, 3단원'); await pg.click('#eYes'); await pg.wait_for_timeout(1000)
        print('고친 dog 단원:', await pg.evaluate("__app.S.data.words.find(w=>w.word==='dog').unit"))
        print('errs', errs); await b.close()
asyncio.run(main())
