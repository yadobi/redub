// Manual end-to-end check against real YouTube and the running service (port 17342):
// Gemini subtitle job for the sample clip, then subtitles shown with the panel collapsed.
// Writes a screenshot path given as argv[2]. Uses and fills the real cache.
const {chromium} = require('playwright-core')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const shot = process.argv[2] || '/tmp/redub-gemini.png'
const video = process.argv[3] || '36U6Q3cP_lU'
const dir = fs.mkdtempSync('/tmp/redub-e2e-')
;(async () => {
  fs.cpSync(path.join(__dirname,'extension'),dir,{recursive:true})
  require('./testlib.cjs').thaiUi(dir)
  const m = require('./extension/manifest.json')
  m.host_permissions.push('https://www.youtube.com/*')
  fs.writeFileSync(dir+'/manifest.json',JSON.stringify(m))
  const ctx = await chromium.launchPersistentContext('',{executablePath:process.env.CHROME,headless:true,
    viewport:{width:1280,height:800},args:['--disable-extensions-except='+dir,'--load-extension='+dir,'--autoplay-policy=no-user-gesture-required']})
  try {
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker')
    const p = await ctx.newPage()
    await p.goto('https://www.youtube.com/watch?v='+video,{waitUntil:'domcontentloaded'})
    await p.waitForFunction(()=>document.querySelector('#movie_player video')?.duration > 5 && !document.querySelector('#movie_player').classList.contains('ad-showing'),null,{timeout:90000})
    const tabId = await worker.evaluate(async()=>(await chrome.tabs.query({url:'https://www.youtube.com/*'}))[0].id)
    await worker.evaluate(tabId=>chrome.scripting.executeScript({target:{tabId},files:['i18n.js','panel-view.js','youtube.js']}),tabId)
    const panel = p.locator('#redub-youtube')
    console.log('step: injected')
    const said = async () => (await panel.locator('.view').innerText()).replace(/\s+/g,' ')
    const hide = panel.locator('[data-action=subs]',{hasText:'ซ่อนซับ'})
    await panel.locator('.card[data-view=idle] #generate:enabled').waitFor({timeout:30000})
    const t0 = Date.now()
    console.log('step: subtitles', await said())
    if (!await hide.isVisible()) await panel.locator('[data-action=subs]').click()
    for (let i=0; i<150 && !await hide.isVisible(); i++) {
      if (i%5===0) console.log('  ', await said())
      await p.waitForTimeout(2000)
    }
    console.log('job', await said(), Math.round((Date.now()-t0)/1000)+'s')
    const at = video==='36U6Q3cP_lU' ? 49.5 : 0
    await p.evaluate(at=>{const v=document.querySelector('video');v.muted=true;v.currentTime=at;return v.play()},at)
    await p.waitForFunction(()=>document.querySelector('#redub-subs')?.shadowRoot.querySelector('p').textContent.trim(),null,{timeout:30000})
    await panel.locator('#close').click()
    assert(await panel.isHidden())
    await p.waitForTimeout(400)
    await p.evaluate(()=>document.querySelector('video').pause())
    const text = await p.evaluate(()=>document.querySelector('#redub-subs').shadowRoot.querySelector('p').textContent)
    console.log('subtitle at', await p.evaluate(()=>document.querySelector('video').currentTime.toFixed(1)), text)
    assert.match(text,/[ก-๙]/)
    await p.locator('#movie_player').screenshot({path:shot})
    console.log('PASS real YouTube + Gemini subtitles with the panel hidden ->', shot)
  } finally {await ctx.close(); fs.rmSync(dir,{recursive:true,force:true})}
})().catch(e=>{console.error(e);process.exitCode=1})
