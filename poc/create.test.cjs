// Exercise a genuine extension click with a local YouTube-shaped page and timed captions.
const {chromium} = require('playwright-core')
const {spawn} = require('node:child_process')
const {once} = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const {choose} = require('./testlib.cjs')
const tmp = fs.mkdtempSync('/tmp/redub-create-')
const dir = path.join(tmp,'extension')
const id='abcdefghijk'
const port=18342
process.env.REDUB_LIBRARY=tmp
const lib = require('./library.cjs')
const source=lib.paths({id,lang:'ja',track:'a.ja',provider:'local'}).source
lib.writeJsonAtomic(lib.paths({id}).meta,{format:1,id,title:'t',duration:180})   // ≈ 7,000 characters
lib.writeJsonAtomic(source,({events:[
  {tStartMs:0,dDurationMs:4200,segs:[{utf8:'今日はいい天気ですね。'}]},
  {tStartMs:5000,dDurationMs:3000,segs:[{utf8:'ありがとうございます。'}]}
]}))
fs.cpSync(path.join(__dirname,'extension'),dir,{recursive:true})
const m=require('./extension/manifest.json')
m.host_permissions.push('https://www.youtube.com/*')
fs.writeFileSync(dir+'/manifest.json',JSON.stringify(m))
require('./testlib.cjs').patchDefaults(dir,port)
for(const file of ['worker.js','youtube.js']){
  const name=dir+'/'+file
  fs.writeFileSync(name,fs.readFileSync(name,'utf8')
    .replace('const audio = new Audio()', 'const audio = globalThis.testAudio = new Audio()'))
}
const server=spawn(process.execPath,['service.cjs'],{cwd:__dirname,env:{...process.env,REDUB_PORT:String(port),REDUB_DATA:tmp+'/data',REDUB_KEYS:tmp+'/keys.env',REDUB_TTS_FAKE:'1',REDUB_EDGE_FAIL:'1'}})
;(async()=>{
  await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('service exited')})])
  const ctx=await chromium.launchPersistentContext('',{headless:true,executablePath:process.env.CHROME,
    args:['--disable-extensions-except='+dir,'--load-extension='+dir, require('./testlib.cjs').OFFLINE]})
  try {
    const worker=ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker')
    const p=await ctx.newPage()
    await p.route('https://www.youtube.com/**',route=>route.request().url().endsWith('.webm') ?
      route.fulfill({path:__dirname+'/clip.webm',contentType:'video/webm'}) :
      route.fulfill({contentType:'text/html',body:'<div id="movie_player"><video src="/clip.webm"></video></div><script>document.querySelector("#movie_player").getPlayerResponse=()=>({captions:{playerCaptionsTracklistRenderer:{captionTracks:[{languageCode:"ja",vssId:"a.ja",kind:"asr"}]}}})</script>'}))
    const open=async()=>{
      await p.goto('https://www.youtube.com/watch?v='+id)
      await worker.evaluate(async()=>{
        const [tab]=await chrome.tabs.query({url:'https://www.youtube.com/*'})
        await chrome.scripting.executeScript({target:{tabId:tab.id},files:['i18n.js','panel-view.js','youtube.js']})
      })
    }
    await open()
    const panel=p.locator('#redub-youtube')
    // the voice list comes from the service: free and paid groups, a paid voice needs its key
    const kore=panel.locator('#voice option[value="gemini-lite-kore"]')
    await kore.waitFor({state:'attached',timeout:10000})
    assert.deepEqual(await panel.locator('#voice optgroup').evaluateAll(g=>g.map(x=>x.label)),['ฟรี','จ่ายเงิน (OpenRouter)'])
    assert(await kore.isDisabled())
    assert.equal(await kore.getAttribute('title'),'ยังไม่มี OPENROUTER_API_KEY บนเครื่อง service')
    fs.writeFileSync(tmp+'/keys.env','OPENROUTER_API_KEY=sk-or-v1-test\n')
    await open()
    await kore.waitFor({state:'attached',timeout:10000})
    await panel.locator('#voice option[value="gemini-lite-kore"]:not([disabled])').waitFor({state:'attached',timeout:10000})
    await panel.locator('#generate:enabled').waitFor({timeout:10000})
    await choose(panel,'#provider','local')
    await choose(panel,'#voice','gemini-lite-kore')
    // the price is on the main screen, and where the text goes on the voice page
    await panel.locator('#view-detail',{hasText:'≈ $0.03'}).waitFor({timeout:5000})
    const privacy=async()=>{
      if (!await panel.locator('.menu [data-menu=voice]').isVisible()) await panel.locator('#tune').click()
      await panel.locator('.menu [data-menu=voice]').click()
      const text=await panel.locator('.menu-body .note-line').last().innerText()
      await panel.locator('#back').click()
      return text
    }
    // the chosen paid voice is still chosen when the panel opens again
    await open()
    await panel.locator('#voice option[value="gemini-lite-kore"]:not([disabled])').waitFor({state:'attached',timeout:10000})
    await p.waitForTimeout(300)
    assert.equal(await panel.locator('#voice').inputValue(),'gemini-lite-kore','a saved paid voice survives reopening')
    await choose(panel,'#provider','local')
    await panel.locator('#view-detail',{hasText:'≈ $0.03'}).waitFor({timeout:6000})   // no stated length: it counts after three seconds
    assert.match(await privacy(),/ส่งข้อความไทยให้ OpenRouter \(Gemini\) สร้างเสียง • ≈ \$0\.03$/)
    await choose(panel,'#voice','edge-premwadee')
    await choose(panel,'#provider','local')
    await panel.locator('#back').click()
    await panel.locator('#generate:enabled',{hasText:'พากย์ไทย'}).click()
    await panel.locator('progress').waitFor({state:'visible'})
    await panel.locator('.card[data-view=playing], .card[data-view=done]').waitFor({timeout:90000})
    await panel.getByText(/ใช้เสียงในเครื่องแทน 1 บรรทัด/).waitFor({timeout:90000})
    assert.equal(await panel.locator('#repair').innerText(),'ลองเสียง Edge อีกครั้ง')
    assert.match(await privacy(),/ส่งข้อความไทยให้ Microsoft \(Edge TTS\) สร้างเสียง/)
    assert(await panel.locator('#redo').isVisible(),'re-translate is reachable for a dub')
    await panel.locator('#back').click()
    await panel.locator('[data-action=mute]').waitFor({state:'visible'})   // it plays by itself once ready
    await p.waitForTimeout(700)
    assert.match(await p.locator('#redub-subs p').innerText(),/[ก-๙]/)
    const seconds=await worker.evaluate(async()=>{
      const [tab]=await chrome.tabs.query({url:'https://www.youtube.com/*'})
      return (await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>globalThis.testAudio.currentTime}))[0].result
    })
    assert(seconds>0)
    await panel.locator('[data-action=mute]').click()
    await panel.locator('#generate',{hasText:'เล่นเสียงไทย'}).waitFor()
    await choose(panel,'#voice','piper')
    assert.doesNotMatch(await privacy(),/Microsoft/)
    console.log('PASS new job, progress, local translation, TTS fallback note + repair button, privacy per voice, play, stop')
  }finally{await ctx.close()}
})().finally(()=>{server.kill();fs.rmSync(tmp,{recursive:true,force:true})})
