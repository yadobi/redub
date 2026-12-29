// UI lab smoke test: the fake service answers and the panel opens on the fake YouTube page.
const assert = require('node:assert/strict')
const uilab = require('./uilab.cjs')
const SHOTS = process.env.SHOTS
;(async () => {
  const svc = await uilab.start({port:18420})
  const lab = await uilab.launch({port:18420,size:[854,480]})
  try {
    svc.setScene(uilab.SCENES.idle)
    const p = await lab.open({mode:'dub'})
    await uilab.settle(p)
    await p.locator('#redub-youtube .card[data-view=idle]').waitFor({timeout:10000})
    assert.equal(await p.locator('#redub-youtube #generate').isEnabled(), true)
    // a coded failure is shown in words, in both languages
    const text = (page,sel) => page.locator('#redub-youtube '+sel).textContent()
    const failure = {code:'feature-missing',feature:'nllb'}
    for (const [uiLang,start] of [['th','ต้องลง NLLB'],['en','NLLB (local translation) is not installed']]) {
      svc.setScene(uilab.SCENES.missing)
      const q = await lab.open({mode:'dub',uiLang})
      await uilab.settle(q)
      assert((await text(q,'#detail')).includes('./redub add piper'),uiLang)
      assert.equal(await q.locator('#redub-youtube #detail').isVisible(),false,'the command is not on the main screen')
      await q.locator('#redub-youtube #technical summary').click()
      assert.equal(await q.locator('#redub-youtube #detail').isVisible(),true)
      // the command is at the end of the message: none of it may be cut off
      assert(await q.locator('#redub-youtube #detail').evaluate(e => e.scrollHeight <= e.clientHeight+1),uiLang+': message cut off')
      if (SHOTS) await q.screenshot({path:SHOTS+'/failed-'+uiLang+'.png'})
      await q.close()
      // a failed Make again stays ready and still says why; a failed separation too
      svc.setScene({...uilab.SCENES.ready,status:{...uilab.SCENES.ready.status,lastError:'translate',failure},
        background:'error',backgroundFailure:{code:'feature-missing',feature:'demucs'}})
      const r = await lab.open({mode:'dub',uiLang})
      await uilab.settle(r)
      assert((await text(r,'#detail')).startsWith(start),await text(r,'#detail'))
      await r.locator('#redub-youtube #technical summary').click()
      assert.equal(await r.locator('#redub-youtube #detail').isVisible(),true)
      await r.locator('#redub-youtube #tune').click()
      assert((await text(r,'#bgnote')).includes('./redub add demucs'),await text(r,'#bgnote'))
      if (SHOTS) await r.screenshot({path:SHOTS+'/ready-'+uiLang+'.png'})
      await r.close()
      // the library page
      svc.setScene({status:{stage:'idle'},jobs:[{key:'k',id:uilab.VIDEO,title:'T',stage:'error',pct:0,mode:'sub',provider:'local',failedAt:'translate',failure}]})
      await lab.worker.evaluate(s => chrome.storage.local.set({settings:{uiLang:s}}),uiLang)
      const lib = await lab.ctx.newPage()
      await lib.goto(new URL('library.html',lab.worker.url()).href)
      await lib.locator('.job .state').getByText('./redub add nllb').waitFor({timeout:10000})
      if (SHOTS) await lib.screenshot({path:SHOTS+'/library-'+uiLang+'.png'})
      await lib.close()
    }
    console.log('PASS uilab: fake service + panel on the fake player')
  } finally { await lab.close(); svc.close() }
})().catch(e => { console.error(e); process.exit(1) })
