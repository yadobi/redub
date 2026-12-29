// Dub playback lowers the video's own volume to 20% during each Thai line, follows the user's own
// volume and mute changes, and puts everything back on stop.
const {chromium} = require('playwright-core')
const {spawn,execFileSync} = require('node:child_process')
const {once} = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const {choose} = require('./testlib.cjs')
const tmp = fs.mkdtempSync('/tmp/redub-duck-')
const dir = path.join(tmp,'extension')
const id = 'abcdefghijk'
const port = 18347
process.env.REDUB_LIBRARY = tmp
const lib = require('./library.cjs')
const item = {lang:'ja',track:'a.ja',provider:'local'}
const paths = lib.paths({id,...item,voice:'edge-premwadee'})
lib.writeJsonAtomic(paths.source,{events:[{tStartMs:0,dDurationMs:2000,segs:[{utf8:'あ'}]},{tStartMs:5000,dDurationMs:2000,segs:[{utf8:'い'}]}]})
lib.writeJsonAtomic(paths.subs,{format:1,created:new Date().toISOString(),provider:'local',model:'test',hash:'h',rows:[],
  cues:[[0,2,'หนึ่ง'],[5,7,'สอง']]})
fs.mkdirSync(paths.voiceDir,{recursive:true})
lib.writeJsonAtomic(path.join(paths.voiceDir,'voice.json'),{format:1,subsHash:'h',voice:'edge-premwadee',cues:[[0,2,'หนึ่ง'],[5,7,'สอง']],fallbackLines:[]})
for (const i of [0,1]) execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','anullsrc=r=24000:cl=mono','-t','2','-q:a','9',path.join(paths.voiceDir,i+'.mp3')])
fs.cpSync(path.join(__dirname,'extension'),dir,{recursive:true})
const manifest = require('./extension/manifest.json')
manifest.host_permissions.push('https://www.youtube.com/*')
fs.writeFileSync(dir+'/manifest.json',JSON.stringify(manifest))
require('./testlib.cjs').patchDefaults(dir,port)
const server = spawn(process.execPath,['service.cjs'],{cwd:__dirname,env:{...process.env,REDUB_PORT:String(port),REDUB_DATA:tmp+'/data',REDUB_KEYS:tmp+'/keys.env'}})
;(async () => {
  await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('service exited')})])
  const ctx = await chromium.launchPersistentContext('',{headless:true,executablePath:process.env.CHROME,
    args:['--disable-extensions-except='+dir,'--load-extension='+dir, require('./testlib.cjs').OFFLINE,'--autoplay-policy=no-user-gesture-required']})
  try {
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker')
    const p = await ctx.newPage()
    await p.route('https://www.youtube.com/**',route=>route.request().url().endsWith('.webm') ?
      route.fulfill({path:__dirname+'/clip.webm',contentType:'video/webm'}) :
      route.fulfill({contentType:'text/html',body:'<div id="movie_player" style="position:relative;width:854px;height:480px"><video src="/clip.webm" style="width:100%;height:100%"></video></div><script>document.querySelector("#movie_player").getPlayerResponse=()=>({captions:{playerCaptionsTracklistRenderer:{captionTracks:[{languageCode:"ja",vssId:"a.ja",kind:"asr"}]}}})</script>'}))
    await p.goto('https://www.youtube.com/watch?v='+id)
    await worker.evaluate(async()=>{
      const [tab] = await chrome.tabs.query({url:'https://www.youtube.com/*'})
      await chrome.scripting.executeScript({target:{tabId:tab.id},files:['i18n.js','panel-view.js','youtube.js']})
    })
    const panel = p.locator('#redub-youtube')
    const video = fn => p.evaluate(fn)
    await panel.locator('.card[data-view=done]').waitFor({timeout:15000})
    assert.equal(await panel.locator('#original').inputValue(),'duck','duck is the default')
    assert.deepEqual(await panel.locator('#original option').allInnerTexts(),['เบาลง','ปิด','เฉพาะดนตรี'])
    assert(await panel.locator('#original option[value=music]').isDisabled(),'music stays disabled until a background track exists')
    await panel.getByText('เล่นเสียงไทย').waitFor()
    await p.evaluate(()=>{const v=document.querySelector('video');v.volume=.8;v.muted=false})
    await panel.locator('#generate').click()
    await p.waitForFunction(()=>Math.abs(document.querySelector('video').volume-.16)<.02,null,{timeout:3000})
    assert.equal(await p.evaluate(()=>document.querySelector('video').muted),false,'duck mode does not mute')
    // the dub's own volume: 0-200 %, applied live through a gain node, saved; 0 still plays
    const slide = n => panel.locator('#dub-volume').evaluate((e,n)=>{e.value=String(n); e.dispatchEvent(new Event('input',{bubbles:true}))},n)
    const gain = () => p.evaluate(()=>document.querySelector('#redub-youtube').dataset.dubGain)
    assert.equal(await panel.locator('#dub-volume + .v').innerText(),'100%')
    assert.equal(await gain(),'1')
    await slide(200)
    assert.equal(await panel.locator('#dub-volume + .v').innerText(),'200%')
    assert.equal(await gain(),'2')
    await slide(0)
    assert.equal(await gain(),'0')
    await p.waitForFunction(()=>(document.querySelector('#redub-youtube').dataset.dubGain==='0'))
    assert.equal((await worker.evaluate(()=>chrome.storage.local.get('settings'))).settings.dubVolume,0,'the volume is saved')
    await p.evaluate(()=>document.querySelector('video').volume=.5)
    await p.waitForFunction(()=>Math.abs(document.querySelector('video').volume-.1)<.02,null,{timeout:2000})
    await p.waitForFunction(()=>document.querySelector('video').currentTime>2.6)
    await p.waitForFunction(()=>Math.abs(document.querySelector('video').volume-.5)<.02,null,{timeout:2000})
    await p.evaluate(()=>document.querySelector('video').muted=true)
    await p.waitForTimeout(200)
    await panel.locator('[data-action=mute]').click()
    assert.equal(await p.evaluate(()=>document.querySelector('video').volume),.5,'the latest user volume is restored')
    assert.equal(await p.evaluate(()=>document.querySelector('video').muted),true,'the user mute is kept')
    await p.evaluate(()=>document.querySelector('video').muted=false)
    // Mute mode silences the video for the whole dub and gives it back afterwards.
    await choose(panel,'#original','mute')
    for (let i=0; i<50 && (await worker.evaluate(()=>chrome.storage.local.get('settings'))).settings?.original!=='mute'; i++) await p.waitForTimeout(100)
    assert.equal((await worker.evaluate(()=>chrome.storage.local.get('settings'))).settings.original,'mute','the choice is saved')
    await panel.locator('#generate').click()
    await p.waitForFunction(()=>document.querySelector('video').volume<.001,null,{timeout:3000})
    assert.equal(await p.evaluate(()=>document.querySelector('video').muted),false,'mute mode silences by volume so the user mute stays visible')
    await p.evaluate(()=>document.querySelector('video').volume=0)   // the user drags the slider to 0 while Redub holds it silent
    await p.waitForTimeout(200)
    await panel.locator('[data-action=mute]').click()
    assert.equal(await p.evaluate(()=>document.querySelector('video').volume),0,'a user move to 0 in mute mode survives stop')
    await p.evaluate(()=>document.querySelector('video').volume=.5)
    await panel.locator('#generate').click()
    await p.waitForFunction(()=>document.querySelector('video').volume<.001,null,{timeout:3000})
    await p.evaluate(()=>document.querySelector('video').muted=true)   // the user presses mute while Redub holds the original silent
    await p.waitForTimeout(200)
    await panel.locator('[data-action=mute]').click()
    assert.equal(await p.evaluate(()=>document.querySelector('video').muted),true,'a user mute during mute mode is kept')
    await p.evaluate(()=>document.querySelector('video').muted=false)
    assert.equal(await p.evaluate(()=>document.querySelector('video').volume),.5)
    // A volume change followed at once by stop (same task, no frame between) must survive.
    await choose(panel,'#original','duck')
    await p.evaluate(()=>{document.querySelector('video').currentTime=0})
    await panel.locator('#generate').click()
    await p.waitForFunction(()=>Math.abs(document.querySelector('video').volume-.1)<.02,null,{timeout:3000})
    await p.evaluate(()=>{
      document.querySelector('video').volume=.35
      document.querySelector('#redub-youtube').dispatchEvent(new Event('redub-listen'))   // the shortcut turns it off
    })
    assert.equal(await p.evaluate(()=>document.querySelector('video').volume),.35,'a volume change right before stop is kept')
    // a new panel starts from the saved volume
    await p.reload()
    await worker.evaluate(async()=>{
      const [tab] = await chrome.tabs.query({url:'https://www.youtube.com/*'})
      await chrome.scripting.executeScript({target:{tabId:tab.id},files:['i18n.js','panel-view.js','youtube.js']})
    })
    await panel.locator('.card[data-view=done]').waitFor({timeout:15000})
    assert.equal(await panel.locator('#dub-volume').inputValue(),'0')
    assert.equal(await panel.locator('#dub-volume + .v').textContent(),'0%')
    // the keyboard shortcut in a tab nobody clicked yet: no Web Audio (it would stay suspended and
    // play nothing), the dub plays through audio.volume instead
    await p.close()
    const q = await ctx.newPage()
    await q.route('https://www.youtube.com/**',route=>route.request().url().endsWith('.webm') ?
      route.fulfill({path:__dirname+'/clip.webm',contentType:'video/webm'}) :
      route.fulfill({contentType:'text/html',body:'<div id="movie_player" style="position:relative;width:854px;height:480px"><video src="/clip.webm" style="width:100%;height:100%"></video></div><script>document.querySelector("#movie_player").getPlayerResponse=()=>({captions:{playerCaptionsTracklistRenderer:{captionTracks:[{languageCode:"ja",vssId:"a.ja",kind:"asr"}]}}})</script>'}))
    await q.goto('https://www.youtube.com/watch?v='+id)
    const inject = func => worker.evaluate(async func=>{
      const [tab] = await chrome.tabs.query({url:'https://www.youtube.com/*'})
      await chrome.scripting.executeScript(func ? {target:{tabId:tab.id},func:()=>document.getElementById('redub-youtube').dispatchEvent(new Event('redub-listen'))}
        : {target:{tabId:tab.id},files:['i18n.js','panel-view.js','youtube.js']})
    },func)
    // Playwright pages always count as activated, so the content script's world is told otherwise
    await worker.evaluate(async()=>{
      const [tab] = await chrome.tabs.query({url:'https://www.youtube.com/*'})
      await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>Object.defineProperty(navigator,'userActivation',{value:{hasBeenActive:false}})})
    })
    await inject(false)
    await q.locator('#redub-youtube .card[data-view=done]').waitFor({timeout:15000})
    await inject(true)
    await q.waitForFunction(()=>document.querySelector('#redub-youtube').dataset.dubPath==='volume',null,{timeout:5000})
    console.log('PASS dub ducks the original to 20%, follows the user, and restores volume and mute')
  } finally {await ctx.close()}
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{server.kill();fs.rmSync(tmp,{recursive:true,force:true})})
