// With the service down the panel must say so visibly, then connect by itself once the service is up.
const {chromium} = require('playwright-core')
const {spawn} = require('node:child_process')
const {once} = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const tmp = fs.mkdtempSync('/tmp/redub-offline-')
const dir = path.join(tmp,'extension')
const id='abcdefghijk'
const port=18345
fs.cpSync(path.join(__dirname,'extension'),dir,{recursive:true})
const m=require('./extension/manifest.json')
m.host_permissions.push('https://www.youtube.com/*')
fs.writeFileSync(dir+'/manifest.json',JSON.stringify(m))
require('./testlib.cjs').patchDefaults(dir,port)
process.env.REDUB_LIBRARY=tmp
const lib=require('./library.cjs')
// A stored video the panel cannot see while the service is down.
lib.writeJsonAtomic(lib.paths({id,lang:'ja',track:'a.ja',provider:'local'}).subs,{format:1,created:new Date().toISOString(),
  provider:'local',model:'test',hash:'h',rows:[],cues:[[0,4,'สวัสดี'],[5,8,'ขอบคุณ']]})
let server
;(async()=>{
  const ctx=await chromium.launchPersistentContext('',{headless:true,executablePath:process.env.CHROME,
    args:['--disable-extensions-except='+dir,'--load-extension='+dir, require('./testlib.cjs').OFFLINE]})
  try {
    const worker=ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker')
    await worker.evaluate(() => chrome.storage.local.set({serviceKnown:true,settings:{mode:'sub'}}))
    const open=async()=>{
      const p=await ctx.newPage()
      await p.route('https://www.youtube.com/**',route=>route.fulfill({contentType:'text/html',
        body:'<div id="movie_player"><video></video></div><script>document.querySelector("#movie_player").getPlayerResponse=()=>({captions:{playerCaptionsTracklistRenderer:{captionTracks:[{languageCode:"ja",vssId:"a.ja",kind:"asr"}]}}})</script>'}))
      await p.goto('https://www.youtube.com/watch?v='+id)
      await worker.evaluate(async()=>{
        const [tab]=await chrome.tabs.query({active:true,url:'https://www.youtube.com/*'})
        await chrome.scripting.executeScript({target:{tabId:tab.id},files:['i18n.js','panel-view.js','youtube.js']})
      })
      return p
    }
    // chosen while the service is down: dubbing (the shortcut), and another voice and translator
    const dub=await open()
    await dub.getByText('ต่อ Redub service ไม่ได้').waitFor({timeout:8000})
    await dub.locator('#redub-youtube').evaluate(host=>host.dispatchEvent(new Event('redub-listen')))
    const other=await open()
    await other.getByText('ต่อ Redub service ไม่ได้').waitFor({timeout:8000})
    await other.evaluate(()=>{
      for (const [name,value] of [['voice','edge-niwat'],['provider','gemini']]) {
        const control=document.querySelector('#redub-youtube').shadowRoot.querySelector('#'+name)
        control.value=value
        control.dispatchEvent(new Event('change',{bubbles:true}))
      }
    })
    const p=await open()
    const panel=p.locator('#redub-youtube')
    const detail=panel.locator('#detail')
    await panel.getByText('ต่อ Redub service ไม่ได้').waitFor({timeout:8000})
    await panel.getByText('ดูรายละเอียด').click()
    const first=await detail.innerText()
    assert(await panel.getByRole('button',{name:'ตั้งค่า'}).isVisible(),'offers the settings page to fix the connection')
    assert.match(first,/\d\d:\d\d:\d\d/,'shows when it last tried')
    await p.waitForTimeout(1100)
    await panel.locator('#generate').click()
    await p.waitForTimeout(300)
    assert.notEqual(await detail.innerText(),first,'a manual retry visibly changes the status')
    server=spawn(process.execPath,['service.cjs'],{cwd:__dirname,env:{...process.env,REDUB_PORT:String(port),REDUB_DATA:tmp+'/data',REDUB_KEYS:tmp+'/keys.env',REDUB_LIBRARY:tmp}})
    await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('service exited')})])
    await panel.getByText('ซ่อนซับไทย').waitFor({timeout:12000})
    // a stored video is not offered as new work after reconnect: its subtitles show at once, without a job
    const queue=await(await fetch('http://127.0.0.1:'+port,{method:'POST',headers:{'Content-Type':'application/json'},body:'{"action":"queue"}'})).json().catch(()=>({}))
    await p.waitForFunction(()=>document.querySelector('#redub-subs').shadowRoot.textContent.includes('สวัสดี'),null,{timeout:5000})
    assert.deepEqual(queue.jobs ?? [],[],'no job was started')
    const button=page=>page.locator('#redub-youtube #generate[data-action=start],#redub-youtube #generate[data-action=play]')
    await button(dub).waitFor({timeout:12000})
    await dub.waitForTimeout(500)
    assert.equal(await dub.locator('#redub-subs p').innerText(),'','dubbing was chosen: stored subtitles do not take over')
    await button(other).waitFor({timeout:12000})
    assert.equal(await other.locator('#redub-youtube #voice').inputValue(),'edge-niwat')
    await other.locator('#redub-youtube #tune').click()
    assert.match(await other.locator('#redub-youtube [data-menu=translate] .v').innerText(),/^Gemini/)
    console.log('PASS choices made offline stay after the reconnect')
    console.log('PASS offline message, visible retry, automatic reconnect, library re-read after reconnect')
  }finally{await ctx.close()}
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{server?.kill();fs.rmSync(tmp,{recursive:true,force:true})})
