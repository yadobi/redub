const { chromium } = require('playwright-core')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const dir = fs.mkdtempSync('/tmp/redub-extension-')
// The Thai sound on the clip that used to have its own prepared audio: it starts, follows a pause and
// seeks to any line like on every other clip. The CC tools live on the language page.
const uilab = require('./uilab.cjs')
const url = 'https://www.youtube.com/watch?v=36U6Q3cP_lU'
const lines = [[30,33,'หนึ่ง'],[33,36.2,'สอง'],[36.2,40,'สาม'],[40,44.4,'สี่'],[44.4,46,'ห้า'],[1200,1204,'กลางคลิป'],[2450,2454,'ท้ายคลิป']].map((c,i)=>[...c,i])
;(async () => {
  const service = await uilab.start({port:18452})
  // the clip tells which line it is
  const line = fs.readFileSync(path.join(__dirname,'fixtures/line.mp3')).toString('base64')
  service.setScene({...uilab.SCENES.ready,audio:m=>({audio:line,mime:'audio/mpeg;row='+m.row}),status:{...uilab.SCENES.ready.status,cues:lines}})
  fs.cpSync(path.join(__dirname,'extension'), dir, {recursive:true})
  require('./testlib.cjs').patchDefaults(dir,18452)
  // Only the temporary test copy gets site access in place of a toolbar click.
  const manifest = require('./extension/manifest.json')
  manifest.host_permissions.push('https://www.youtube.com/*')
  fs.writeFileSync(dir+'/manifest.json', JSON.stringify(manifest))
  const file = dir+'/youtube.js'
  fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('const audio = new Audio()', 'const audio = globalThis.testAudio = new Audio()'))
  const ctx = await chromium.launchPersistentContext('',{
    executablePath:process.env.CHROME, channel:'chromium', headless:true,
    args:['--disable-extensions-except='+dir,'--load-extension='+dir, require('./testlib.cjs').OFFLINE]
  })
  try {
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker')
    const p = await ctx.newPage()
    p.on('pageerror', e=>console.warn(e.message.slice(0,80)))
    const media = uilab.mediaRoute(uilab.ensureClip())
    await p.route('https://www.youtube.com/**', route=>route.request().url().endsWith('.mp4') ? media(route) :
      route.fulfill({contentType:'text/html',body:`
        <div id="movie_player" style="width:854px;height:480px"><video src="/mock.mp4"></video></div>
        <script>
          const player=document.querySelector('#movie_player')
          player.getPlayerResponse=()=>({captions:{playerCaptionsTracklistRenderer:{
            captionTracks:[{languageCode:'ja',vssId:'a.ja',kind:'asr',isTranslatable:true}],
            translationLanguages:[{languageCode:'th'}],
          }}})
          player.getOption=()=>({})
          player.setOption=()=>{}
        </script>`}))
    await p.goto(url,{waitUntil:'domcontentloaded'})
    await p.waitForFunction(()=>document.querySelector('#movie_player video')?.duration > 300)
    const tabId = await worker.evaluate(async () => (await chrome.tabs.query({url:'https://www.youtube.com/*'}))[0].id)
    await worker.evaluate(tabId=>chrome.scripting.executeScript({target:{tabId},files:['i18n.js','panel-view.js','youtube.js']}),tabId)
    const state = () => worker.evaluate(async tabId => (await chrome.scripting.executeScript({target:{tabId},func:()=>{
      const a=globalThis.testAudio, v=document.querySelector('#movie_player video')
      return [v.currentTime,a.currentTime,a.paused,a.error?.message,Number(/row=(\d+)/.exec(a.currentSrc)?.[1])]
    }}))[0].result,tabId)
    const panel = p.locator('#redub-youtube')
    const tracks=panel.locator('#track')
    await tracks.locator('option[value*=ja]').waitFor({state:'attached',timeout:12000})
    console.log('CC',await tracks.innerText())
    assert((await tracks.inputValue()).includes('ja'))
    const text = () => p.evaluate(()=>document.querySelector('#redub-subs').shadowRoot.querySelector('p').textContent)
    const ccTool = async name => {
      await panel.locator('#tune').click()
      await panel.locator('.menu [data-menu=track]').click()
      await panel.locator('.menu .row',{hasText:name}).click()
    }
    await panel.locator('.card[data-view=done]').waitFor({timeout:10000})
    await ccTool('เปิด CC บน YouTube')
    await p.waitForTimeout(500)
    await p.evaluate(()=>{document.querySelector('video').currentTime=30})
    await panel.locator('#generate').click()
    await p.waitForFunction(()=>document.querySelector('video').currentTime > 30.2)
    const first = await state()
    console.log('start',first)
    assert(first[1]>0 && !first[2] && first[4]===0)
    await p.evaluate(()=>document.querySelector('video').pause())
    await p.waitForTimeout(100)
    assert((await state())[2])
    await p.evaluate(()=>{const v=document.querySelector('video');v.currentTime=36.5;return v.play()})
    await p.waitForTimeout(650)
    const seek = await state()
    console.log('seek',seek)
    assert(seek[4]===2 && !seek[2] && Math.abs(seek[0]-36.2-seek[1])<.3)
    for (const [i,time] of [[1,33.2],[3,40.2],[4,44.6],[5,1200.2],[6,2450.2]]) {
      await p.evaluate(t=>document.querySelector('video').currentTime=t,time)
      await p.waitForFunction(()=>!document.querySelector('video').seeking)
      await p.waitForTimeout(400)
      const result = await state()
      console.log('line',i,result)
      assert(result[1]>0 && !result[2] && result[4]===i)
      assert.equal(await text(),lines[i][2])
    }
    // after the last line the voice is silent and the video goes on
    await p.evaluate(()=>{document.querySelector('video').currentTime=2454.2})
    await p.waitForTimeout(500)
    assert((await state())[2])
    assert.equal(await text(),'')
    assert(!await p.evaluate(()=>document.querySelector('video').paused))
    await panel.locator('[data-action=mute]').click()
    await ccTool('แปล CC ไทย (YouTube)')
    assert((await state())[2])
    await panel.locator('#message',{hasText:/CC/}).waitFor({timeout:12000})
    await p.evaluate(()=>document.querySelector('#redub-youtube').dispatchEvent(new Event('redub-teardown')))
    assert.equal(await panel.count(),0)
    console.log('PASS dub start, pause, seeks across the clip, CC tools')
  } finally {await ctx.close(); service.close()}
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>fs.rmSync(dir,{recursive:true,force:true}))
