// Music-only mode: the panel asks for Demucs separation, assembles the chunked background track and
// plays it in step with the muted video while the dub plays.
const {chromium} = require('playwright-core')
const {spawn,execFileSync} = require('node:child_process')
const {once} = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const {choose} = require('./testlib.cjs')
const tmp = fs.mkdtempSync('/tmp/redub-bg-')
const dir = path.join(tmp,'extension')
const id = 'abcdefghijk'
const port = 18348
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
for (const file of ['worker.js','youtube.js']) {
  const name = dir+'/'+file
  let text = fs.readFileSync(name,'utf8')
  if (file==='youtube.js') text = text.replace('const bgAudio = new Audio()','const bgAudio = globalThis.testBg = new Audio()')
  fs.writeFileSync(name,text)
}
const server = spawn(process.execPath,['service.cjs'],{cwd:__dirname,env:{...process.env,REDUB_PORT:String(port),REDUB_DATA:tmp+'/data',REDUB_KEYS:tmp+'/keys.env',REDUB_SEPARATE_FAKE:'1',REDUB_CHUNK_BYTES:'16384'}})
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
    // The content script lives in the isolated world, so these helpers run there (as youtube.test.cjs does).
    const inPage = name => worker.evaluate(async name => {
      const [tab] = await chrome.tabs.query({url:'https://www.youtube.com/*'})
      const fns = {
        duration:()=>Object.defineProperty(document.querySelector('video'),'duration',{value:61}),
        state:()=>{const v=document.querySelector('video'),b=globalThis.testBg;return [v.currentTime,b.currentTime,b.paused,v.volume<.001&&!v.muted]},
        bgmuted:()=>globalThis.testBg.muted,
        src:()=>globalThis.testBg.getAttribute('src')
      }
      return (await chrome.scripting.executeScript({target:{tabId:tab.id},func:fns[name]}))[0].result
    },name)
    const bgState = () => inPage('state')
    const bgSrcAttr = () => inPage('src')
    await panel.locator('.card[data-view=done]').waitFor({timeout:15000})
    await panel.locator('#tune').click()   // background separation lives under "ปรับแต่ง"
    await inPage('duration')
    await p.waitForFunction(()=>document.querySelector('#redub-youtube').shadowRoot.querySelector('#separate')?.textContent==='แยกเสียงพื้นหลัง (ประมาณ 3 นาที)',null,{timeout:3000})
    assert(await panel.locator('#original option[value=music]').isDisabled())
    await panel.locator('#separate').dblclick()   // a second click while the request is in flight does nothing
    assert(await panel.locator('#separate').isHidden(),'button hidden while requesting')
    await p.waitForFunction(()=>!document.querySelector('#redub-youtube').shadowRoot.querySelector('#original option[value=music]').disabled,null,{timeout:15000})
    assert(await panel.locator('#separate').isHidden(),'the button goes away once ready')
    await choose(panel,'#original','music')
    await p.evaluate(()=>{const v=document.querySelector('video');v.volume=.8;v.muted=false;v.playbackRate=1})
    await panel.locator('#back').click()
    await panel.locator('#generate').click()
    await p.waitForTimeout(1500)
    let s = await bgState()
    assert(!s[2] && Math.abs(s[0]-s[1])<.3 && s[3],'background plays in step with the silenced video '+s)
    // A user mute silences the background too; unmuting brings it back, and the user's mute wins on stop.
    await p.evaluate(()=>document.querySelector('video').muted=true)
    await p.waitForTimeout(300)
    assert.equal(await inPage('bgmuted'),true,'background follows a user mute')
    await p.evaluate(()=>document.querySelector('video').muted=false)
    await p.waitForTimeout(300)
    assert.equal(await inPage('bgmuted'),false)
    // Pause stops it, and a user seek brings it back in line.
    await p.evaluate(()=>document.querySelector('video').pause())
    await p.waitForTimeout(300)
    assert((await bgState())[2],'background pauses with the video')
    await p.evaluate(()=>{const v=document.querySelector('video');v.currentTime=3.5;v.play()})
    await p.waitForTimeout(1200)
    s = await bgState()
    assert(!s[2] && Math.abs(s[0]-s[1])<.3,'background follows a seek '+s)
    await p.evaluate(()=>document.querySelector('#redub-youtube').dispatchEvent(new Event('redub-teardown')))
    assert.equal(await p.evaluate(()=>document.querySelector('video').muted),false)
    assert.equal(await p.evaluate(()=>document.querySelector('video').volume),.8)
    assert.equal(await bgSrcAttr(),null,'object URL revoked on close')
    console.log('PASS music-only plays the separated background in sync and restores the video')
  } finally {await ctx.close()}
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{server.kill();fs.rmSync(tmp,{recursive:true,force:true})})
