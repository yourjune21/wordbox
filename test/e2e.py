import asyncio, json, sys
from playwright.async_api import async_playwright
BASE='http://localhost:8788'
CODE=''
async def flow(b, name, vw, vh, touch):
    ctx=await b.new_context(viewport={'width':vw,'height':vh}, has_touch=touch)
    await ctx.add_init_script("window.print=()=>{window.__printed=(window.__printed||0)+1}")
    pg=await ctx.new_page(); errs=[]
    pg.on('pageerror', lambda e: errs.append('PAGEERR '+str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type=='error' and 'Failed to load resource' not in m.text and 'fonts' not in m.text else None)
    await pg.goto(BASE); await pg.wait_for_timeout(800)
    async def shot(n): await pg.screenshot(path=f'/tmp/e2e_{name}_{n}.png')
    global CODE
    if CODE: await pg.goto(BASE+'/#join='+CODE); await pg.wait_for_timeout(1000)
    if await pg.is_visible('#wuParent'): await pg.click('#wuParent'); await pg.wait_for_timeout(1200)
    if await pg.is_visible('#gwBoot'):
        await shot('gate_welcome'); await pg.click('#gwBoot'); await pg.wait_for_timeout(300)
        await pg.fill('#gcName','시현이네')
        await pg.fill('#gcUrl','https://script.google.com/macros/s/AKfycbNOTDEPLOYEDXXXXXXXXXXXX/exec')
        await pg.click('#gcGo'); await pg.wait_for_timeout(500)
        print(name,'bad sheet err:', (await pg.inner_text('.err'))[:40])
        await pg.fill('#gcUrl','https://script.google.com/macros/s/AKfycbTEST_BRIDGE_AAAAAAAAAAAAAAAA/exec')
        await pg.click('#gcGo'); await pg.wait_for_timeout(900)
        CODE = await pg.evaluate("JSON.parse(localStorage.getItem('wb-family'))")
        await pg.click('#gdGo'); await pg.wait_for_timeout(900)
    if await pg.is_visible('#gnIn'):
        await shot('gate_name')
        await pg.fill('#gnIn','시현'); await pg.click('#gnGo'); await pg.wait_for_timeout(700)
    if await pg.is_visible('.prof-list'):
        await pg.click('.prof-list .prof >> nth=0'); await pg.wait_for_timeout(600)
    print(name,'hello:', await pg.inner_text('#hello'), '| ver', await pg.inner_text('#verPill'))
    # add words (first device only)
    nwords=await pg.evaluate("__app.S.data.words.length")
    if nwords==0:
        await pg.click('.nav-items button[data-view=words]'); await pg.click('#addTop'); await pg.wait_for_timeout(300)
        await pg.fill('#unitIn','3단원'); await pg.fill('#wordIn','apple\nbanana\ncat, dog\nget up - 일어나다\norange\ngrape 포도')
        await pg.click('#addGo'); await pg.wait_for_timeout(900)
        print(name,'words:', await pg.evaluate("__app.S.data.words.map(w=>w.word+'='+w.meaning).join(', ')"))
        # exam date
        await pg.click("#wUnits .chip[data-u='3단원']"); await pg.wait_for_timeout(200)
        await pg.click('#examSet'); await pg.wait_for_timeout(300)
        await pg.fill('#exDate','2026-12-07'); await pg.click('#exYes'); await pg.wait_for_timeout(600)
        await shot('words')
        # print
        await pg.click('#unitPrint'); await pg.wait_for_timeout(300); await shot('print_dialog')
        await pg.click('#prGo'); await pg.wait_for_timeout(500)
        print(name,'printed:', await pg.evaluate("window.__printed"), 'qs:', await pg.evaluate("document.querySelectorAll('#print .pt-q').length"))
        await pg.emulate_media(media='print'); await pg.screenshot(path=f'/tmp/e2e_{name}_printpage.png', full_page=True); await pg.emulate_media(media='screen')
    await pg.click('.nav-items button[data-view=home]'); await pg.wait_for_timeout(300); await shot('home')
    print(name,'home exam:', (await pg.inner_text('#v-home'))[:80].replace('\n',' '))
    # today session
    modes=[]
    if not await pg.is_visible('#startToday'):
        print(name,'today already done on other device (ok)')
    else:
        await pg.click('#startToday'); await pg.wait_for_timeout(400)
    for i in range(60 if modes is not None and await pg.is_visible('#screen:not(.hidden)') else 0):
        await pg.wait_for_timeout(120)
        st=await pg.evaluate("(()=>{const S=__app.S;return S.session?{m:S.session.queue[S.session.idx].mode,id:S.session.queue[S.session.idx].w.id}:null})()")
        if not st: break
        modes.append(st['m'])
        if st['m']=='learn': await pg.click('#okBtn'); continue
        if i==len(modes)-1 and len(modes)==8: await shot('quiz')
        await pg.click(f".opt[data-id='{st['id']}']"); await pg.wait_for_timeout(150); await pg.click('#contBtn')
    if modes:
        await pg.wait_for_timeout(1200)
        await shot('result')
        print(name,'session modes:', len(modes), modes[:10], '| save:', await pg.inner_text('#saveState'))
        await pg.click('#homeBtn'); await pg.wait_for_timeout(300)
    # sound check
    await pg.evaluate("__app.S.data.words[0] && 0")
    await pg.click('#settingsBtn'); await pg.wait_for_timeout(400); await shot('settings')
    await pg.click('#vTest'); await pg.wait_for_timeout(4000)
    print(name,'sound test:', await pg.inner_text('#vStat'))
    if name=='m':
        await pg.fill('#newProf','지우'); await pg.click('#addProf'); await pg.wait_for_timeout(900)
        print(name,'profiles:', await pg.evaluate("__app.S.data.profiles.map(p=>p.name).join(',')"))
        await pg.click('#sheetX'); await pg.wait_for_timeout(300)
        await pg.click('#whoBtn'); await pg.wait_for_timeout(300); await shot('profiles')
        await pg.click(".prof:has-text('지우')"); await pg.wait_for_timeout(800)
        print(name,'switched:', await pg.inner_text('#hello'), 'xp', await pg.evaluate("__app.S.data.stats.xp"), 'boxes', await pg.evaluate("__app.S.data.words.map(w=>w.box).join('')"))
    else:
        await pg.click('#sheetX')
    print(name,'ERRORS', errs)
    await ctx.close()
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch()
        await flow(b,'m',390,844,True)
        await flow(b,'d',1366,860,False)
        await b.close()
asyncio.run(main())
