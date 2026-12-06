# 한 번에 담기 한도 점검: PORT=8801 node test/server.mjs
import asyncio
from playwright.async_api import async_playwright
B='http://localhost:8801'
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(); pg=await (await b.new_context(viewport={'width':390,'height':844})).new_page()
        errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
        await pg.goto(B); await pg.wait_for_timeout(800)
        await pg.click('#gwBoot'); await pg.fill('#gcName','테스트네'); await pg.fill('#gcUrl','https://script.google.com/macros/s/AKfycbLIMIT_AAAAAAAAAAAAAAAAAAAA/exec')
        await pg.click('#gcGo'); await pg.wait_for_timeout(1200); await pg.click('#gdGo'); await pg.wait_for_timeout(1200)
        await pg.fill('#gnIn','아이'); await pg.click('#gnGo'); await pg.wait_for_timeout(800)
        await pg.click('.nav-items button[data-view=words]'); await pg.click('#addTop'); await pg.wait_for_timeout(300)
        words='\n'.join('word'+chr(97+i%26)+chr(97+(i//26)%26)+'x' for i in range(230))
        await pg.fill('#wordIn', words); await pg.wait_for_timeout(300)
        lines=await pg.evaluate("document.getElementById('wordIn').value.split('\\n').length")
        print('230개 붙여넣기 → 입력칸', lines, '줄 | 안내:', (await pg.inner_text('#addLimit')).replace('\n',' '))
        print('버튼:', await pg.inner_text('#addGo'))
        await pg.screenshot(path='/tmp/limit1.png')
        await pg.focus('#wordIn'); await pg.keyboard.press('End'); await pg.keyboard.press('Control+End'); await pg.keyboard.press('Enter'); await pg.keyboard.type('zebra')
        await pg.wait_for_timeout(300)
        print('가득 찬 뒤 Enter+입력 → 줄 수', await pg.evaluate("document.getElementById('wordIn').value.split('\\n').length"), '| 토스트:', await pg.inner_text('#toast'))
        await pg.click('#addGo'); await pg.wait_for_timeout(6000)
        print('담은 단어 수:', await pg.evaluate("__app.S.data.words.length"))
        print('이어서 열린 창:', await pg.evaluate("document.getElementById('sheetWrap').classList.contains('open')"), '| 남은 줄', await pg.evaluate("(document.getElementById('wordIn')||{value:''}).value.split('\\n').filter(Boolean).length"), '|', (await pg.inner_text('#addLimit')).replace('\n',' '))
        await pg.click('#addGo'); await pg.wait_for_timeout(3000)
        print('모두 담은 뒤 단어 수:', await pg.evaluate("__app.S.data.words.length"))
        print('errs', errs); await b.close()
asyncio.run(main())
