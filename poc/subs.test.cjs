// Subtitle-only mode: create a job, show Thai subtitles over the video, keep them after the panel hides.
const {chromium} = require('playwright-core')
const {spawn} = require('node:child_process')
const {once} = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const {choose} = require('./testlib.cjs')
const tmp = fs.mkdtempSync('/tmp/redub-subs-')
const dir = path.join(tmp,'extension')
const id='abcdefghijk'
const id2='bcdefghijkl'
const id3='cdefghijklm'
const port=18343
process.env.REDUB_LIBRARY=tmp
const lib = require('./library.cjs')
const source=lib.paths({id,lang:'ja',track:'a.ja',provider:'local'}).source
lib.writeJsonAtomic(source,({events:[
  {tStartMs:0,dDurationMs:4200,segs:[{utf8:'今日はいい天気ですね。'}]},
  {tStartMs:5000,dDurationMs:3000,segs:[{utf8:'ありがとうございます。'}]}
]}))
// Subtitles already in the library for a page that has no CC track at all.
lib.writeJsonAtomic(lib.paths({id:id2,lang:'ja',track:'a.ja',provider:'local'}).subs,{format:1,created:new Date().toISOString(),
  provider:'local',model:'test',hash:'h',rows:[],cues:[[0,4,'สวัสดี'],[5,8,'ขอบคุณ']]})
// Another clip with a ready piper voice, while the remembered voice is Edge.
lib.writeJsonAtomic(lib.paths({id:id3,lang:'ja',track:'a.ja',provider:'local'}).subs,{format:1,created:new Date().toISOString(),
  provider:'local',model:'test',hash:'h',rows:[],cues:[[0,4,'สวัสดี']]})
lib.writeJsonAtomic(lib.paths({id:id3,lang:'ja',track:'a.ja',provider:'local',voice:'piper'}).voiceDir+'/voice.json',
  {format:1,voice:'piper',subsHash:'h',fallbackLines:[],cues:[]})
fs.cpSync(path.join(__dirname,'extension'),dir,{recursive:true})
const m=require('./extension/manifest.json')
m.host_permissions.push('https://www.youtube.com/*')
fs.writeFileSync(dir+'/manifest.json',JSON.stringify(m))
require('./testlib.cjs').patchDefaults(dir,port)
const server=spawn(process.execPath,['service.cjs'],{cwd:__dirname,env:{...process.env,REDUB_PORT:String(port),REDUB_DATA:tmp+'/data',REDUB_KEYS:tmp+'/keys.env'}})
;(async()=>{
  await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('service exited')})])
  const ctx=await chromium.launchPersistentContext('',{headless:true,executablePath:process.env.CHROME,
    args:['--disable-extensions-except='+dir,'--load-extension='+dir, require('./testlib.cjs').OFFLINE,'--autoplay-policy=no-user-gesture-required']})
  try {
    const worker=ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker')
    const p=await ctx.newPage()
    await p.route('https://www.youtube.com/**',route=>route.request().url().endsWith('.webm') ?
      route.fulfill({path:__dirname+'/clip.webm',contentType:'video/webm'}) :
      route.fulfill({contentType:'text/html',body:'<div id="movie_player" style="position:relative;width:854px;height:480px"><video src="/clip.webm" style="width:100%;height:100%"></video></div><script>document.querySelector("#movie_player").getPlayerResponse=()=>({captions:{playerCaptionsTracklistRenderer:{captionTracks:'+
        (route.request().url().includes(id) ? '[{languageCode:"ja",vssId:"a.ja",kind:"asr"}]' : '[]')+'}}})</script>'}))
    await p.goto('https://www.youtube.com/watch?v='+id)
    const inject=()=>worker.evaluate(async()=>{
      const [tab]=await chrome.tabs.query({url:'https://www.youtube.com/*'})
      await chrome.scripting.executeScript({target:{tabId:tab.id},files:['i18n.js','panel-view.js','youtube.js']})
    })
    await inject()
    const panel=p.locator('#redub-youtube')
    const subs=()=>p.evaluate(()=>document.querySelector('#redub-subs')?.shadowRoot.querySelector('p').textContent || '')
    const showing=()=>panel.locator('[data-action=subs]',{hasText:'ซ่อนซับไทย'})
    await panel.locator('#generate:enabled').waitFor({timeout:10000})
    assert.equal(await panel.locator('#provider').inputValue(),'openrouter','OpenRouter is the default translator on a fresh install')
    await choose(panel,'#provider','local')
    await panel.locator('.card[data-view=idle] [data-action=subs]:enabled',{hasText:'ดูแค่ซับไทย'}).click()
    await panel.locator('progress').waitFor({state:'visible'})
    // subtitles start by themselves when the job finishes
    await panel.locator('.card[data-view=idle]').waitFor({timeout:120000})
    await showing().waitFor({timeout:5000})
    await p.evaluate(()=>{const v=document.querySelector('video');v.muted=false;return v.play()})
    await p.waitForFunction(()=>document.querySelector('video').currentTime>.5)
    const first=await subs()
    assert.match(first,/[ก-๙]/,'Thai subtitle visible')
    assert(!await p.evaluate(()=>document.querySelector('video').muted),'subtitle mode never mutes the video')
    await panel.locator('#close').click()
    assert(await panel.isHidden(),'panel hidden')
    await p.waitForTimeout(300)
    assert.match(await subs(),/[ก-๙]/,'subtitle stays while the panel is hidden')
    // The mocked media is not seekable, so let playback reach the gap and the second cue.
    await p.waitForFunction(()=>document.querySelector('video').currentTime>4.35,null,{timeout:10000})
    assert.equal(await subs(),'','no subtitle between cues')
    await inject()
    assert(await panel.isVisible(),'toolbar icon brings the panel back')
    await choose(panel,'#subpos','top')
    await p.waitForFunction(()=>document.querySelector('video').currentTime>5.3,null,{timeout:10000})
    await p.waitForTimeout(100)
    assert.match(await subs(),/[ก-๙]/)
    assert.equal(await p.evaluate(()=>document.querySelector('#redub-subs').style.top),'7%')
    await showing().click()
    await p.waitForTimeout(200)
    assert.equal(await subs(),'','subtitles can be switched off')
    const close=()=>p.evaluate(()=>document.querySelector('#redub-youtube').dispatchEvent(new Event('redub-teardown')))
    await close()
    assert.equal(await p.locator('#redub-subs').count(),0,'teardown removes the subtitle layer')
    await p.evaluate(()=>document.querySelector('video').pause())
    await inject()
    await showing().waitFor({timeout:5000})   // library subtitles show without pressing anything
    assert(await p.evaluate(()=>document.querySelector('video').paused),'opening the panel does not start playback')
    await panel.locator('#tune').click()
    await panel.locator('#redo').waitFor({timeout:5000})
    await panel.locator('#redo').click()   // first click asks, the second re-translates
    await panel.locator('#redo').click()
    await panel.locator('progress').waitFor({state:'visible'})
    await showing().waitFor({timeout:120000})
    await choose(panel,'#subsize','1.3'); await choose(panel,'#subpos','top')
    await choose(panel,'#provider','gemini')
    await p.waitForTimeout(300)
    await close(); await inject()
    await showing().waitFor({timeout:5000})
    assert.equal(await panel.locator('#subsize').inputValue(),'1.3')
    assert.equal(await panel.locator('#subpos').inputValue(),'top')
    assert.equal(await panel.locator('#provider').inputValue(),'local','the library item for this clip is local')
    const saved=await worker.evaluate(()=>chrome.storage.local.get('settings'))
    assert.equal(saved.settings.provider,'gemini','a library item never overwrites the saved translator')
    await choose(panel,'#subsize','1')
    await p.waitForTimeout(300)
    const after=await worker.evaluate(()=>chrome.storage.local.get('settings'))
    assert.equal(after.settings.provider,'gemini','changing another control while a library item is pinned keeps the saved translator')
    assert.equal(after.settings.subsize,'1')
    // A page with no CC track at all, but the library has subtitles (seeded for id2 before the service started).
    await p.goto('https://www.youtube.com/watch?v='+id2)
    await inject()
    await showing().waitFor({timeout:5000})   // no-CC page shows library subtitles
    assert(!await panel.locator('#generate').isDisabled())
    assert(await p.evaluate(()=>document.querySelector('video').paused),'no-CC page does not start playback either')
    await p.evaluate(()=>{const v=document.querySelector('video');v.muted=true;return v.play()})
    await p.waitForFunction(()=>document.querySelector('video').currentTime>.3)
    assert.equal(await subs(),'สวัสดี','seeded Thai text at 0-4 s')
    await p.goto('https://www.youtube.com/watch?v='+id3)
    await inject()
    await p.waitForFunction(()=>document.querySelector('#redub-youtube').shadowRoot.querySelector('#voice').value==='piper',null,{timeout:5000})   // the clip uses its ready voice, not the remembered one
    await panel.locator('#generate:enabled').waitFor({timeout:5000})
    assert.equal((await worker.evaluate(()=>chrome.storage.local.get('settings'))).settings.voice,undefined,'the clip voice is never saved')
    console.log('PASS subtitle job, auto-show, hiding keeps subtitles, position, toggle, close, library load, re-translate, no-CC page')
  }finally{await ctx.close()}
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{server.kill();fs.rmSync(tmp,{recursive:true,force:true})})
