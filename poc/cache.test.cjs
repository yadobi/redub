// Intercepted player with a temporary library served by the test's own service.
const {chromium} = require('playwright-core')
const {spawn,execFileSync} = require('node:child_process')
const {once} = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const {choose} = require('./testlib.cjs')
const tmp = fs.mkdtempSync('/tmp/redub-cache-')
const dir = path.join(tmp,'extension')
const id = '36U6Q3cP_lU'
const port = 18346
process.env.REDUB_LIBRARY = tmp
const lib = require('./library.cjs')
const item = {lang:'ja',track:'',provider:'local'}
lib.writeJsonAtomic(lib.paths({id,...item}).source,[{start:30,end:40,text:'テスト'}])
lib.writeJsonAtomic(lib.paths({id,...item}).subs,{format:1,created:new Date().toISOString(),provider:'local',model:'test',hash:'h',rows:[],
  cues:[[30,33,'บรรทัดแรก'],[33,36,'บรรทัดสอง'],[36,40,'บรรทัดสาม']]})
// A seeded voice so dub playback can run on the intercepted page; the clips are silent.
const voice = lib.paths({id,...item,voice:'edge-premwadee'}).voiceDir
const voiceCues = [[30,33,'บรรทัดแรก'],[33,36,'บรรทัดสอง'],[36,40,'บรรทัดสาม']]
fs.mkdirSync(voice,{recursive:true})
lib.writeJsonAtomic(path.join(voice,'voice.json'),{format:1,subsHash:'h',voice:'edge-premwadee',cues:voiceCues,fallbackLines:[]})
for (const i of [0,1,2]) execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','anullsrc=r=24000:cl=mono','-t','3','-q:a','9',path.join(voice,i+'.mp3')])
fs.cpSync(path.join(__dirname,'extension'),dir,{recursive:true})
// Only the temporary test copy gets site access in place of a toolbar click.
const manifest = require('./extension/manifest.json')
manifest.host_permissions.push('https://www.youtube.com/*')
fs.writeFileSync(dir+'/manifest.json',JSON.stringify(manifest))
require('./testlib.cjs').patchDefaults(dir,port)
const server = spawn(process.execPath,['service.cjs'],{cwd:__dirname,env:{...process.env,REDUB_PORT:String(port),REDUB_DATA:tmp+'/data',REDUB_KEYS:tmp+'/keys.env'}})
;(async () => {
  await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('service exited')})])
  const ctx = await chromium.launchPersistentContext('',{
    executablePath:process.env.CHROME, channel:'chromium', headless:true,
    args:['--disable-extensions-except='+dir,'--load-extension='+dir, require('./testlib.cjs').OFFLINE,'--autoplay-policy=no-user-gesture-required']
  })
  try {
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker')
    const p = await ctx.newPage()
    p.on('pageerror',e=>console.warn(e.message.slice(0,80)))
    const {ensureClip,mediaRoute} = require('./uilab.cjs')
    const mock = mediaRoute(ensureClip())
    await p.route('https://www.youtube.com/**',route=>route.request().url().endsWith('.mp4')
      ? mock(route)
      : route.fulfill({contentType:'text/html',body:`
        <div id="movie_player"><video src="/mock.mp4" style="width:800px;height:450px"></video></div>
        <script>document.querySelector('#movie_player').getVolume=()=>100</script>`}))
    await p.goto('https://www.youtube.com/watch?v='+id,{waitUntil:'domcontentloaded'})
    await p.waitForFunction(()=>document.querySelector('#movie_player video')?.duration > 300)
    await worker.evaluate(async()=>{
      const [tab] = await chrome.tabs.query({url:'https://www.youtube.com/*'})
      await chrome.scripting.executeScript({target:{tabId:tab.id},files:['i18n.js','panel-view.js','youtube.js']})
    })
    const panel = p.locator('#redub-youtube')
    await panel.locator('.card[data-view=done]').waitFor({timeout:15000})
    await panel.locator('#generate').click()
    await p.evaluate(()=>{const v=document.querySelector('#movie_player video');v.muted=true;v.currentTime=31;return v.play()})
    await p.waitForFunction(()=>document.querySelector('#movie_player video').currentTime>=31 && !document.querySelector('#movie_player video').seeking)
    await p.waitForFunction(()=>document.querySelector('#redub-subs')?.shadowRoot.querySelector('p').textContent==='บรรทัดแรก',null,{timeout:10000})
    console.log('PASS the subtitles of a stored dub show on the intercepted player at 31 s')
    // Dub playback must lower only the element's volume, never YouTube's own player volume.
    const playerVolume = () => worker.evaluate(async()=>{
      const [tab] = await chrome.tabs.query({url:'https://www.youtube.com/*'})
      const [r] = await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',func:()=>document.querySelector('#movie_player').getVolume()})
      return r.result
    })
    const storedVolume = () => worker.evaluate(async()=>{
      const [tab] = await chrome.tabs.query({url:'https://www.youtube.com/*'})
      const [r] = await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',func:()=>localStorage.getItem('yt-player-volume')+'|'+sessionStorage.getItem('yt-player-volume')})
      return r.result
    })
    await panel.locator('[data-action=mute]').click()
    await panel.getByText('เล่นเสียงไทย').waitFor({timeout:15000})
    await p.evaluate(()=>{const v=document.querySelector('#movie_player video');v.muted=false;v.currentTime=30.3})
    const before = await playerVolume()
    const base = await p.evaluate(()=>document.querySelector('#movie_player video').volume)
    await panel.locator('#generate').click()
    await p.waitForFunction(b=>Math.abs(document.querySelector('#movie_player video').volume-b*.2)<.03,base,{timeout:5000})
    assert.equal(await playerVolume(),before,'player.getVolume() is unchanged while ducking')
    await panel.locator('[data-action=mute]').click()
    await p.waitForFunction(b=>Math.abs(document.querySelector('#movie_player video').volume-b)<.001,base,{timeout:3000})
    assert.equal(await playerVolume(),before,'player.getVolume() is unchanged after the dub stops')
    // Mute mode holds the element at ~0; YouTube must neither persist that nor change getVolume().
    const storedBefore = await storedVolume()
    await choose(panel,'#original','mute')
    await panel.locator('#generate').click()
    await p.waitForFunction(()=>document.querySelector('#movie_player video').volume<.001,null,{timeout:5000})
    await p.waitForTimeout(1000)
    const during = [await playerVolume(),await storedVolume()]
    await panel.locator('[data-action=mute]').click()
    await p.waitForFunction(b=>Math.abs(document.querySelector('#movie_player video').volume-b)<.001,base,{timeout:3000})
    await p.waitForTimeout(500)
    console.log('mute mode evidence: getVolume before/during/after',before,during[0],await playerVolume(),'stored before/during/after',storedBefore,during[1],await storedVolume())
    assert.equal(await playerVolume(),before,'player.getVolume() is unchanged after mute mode')
    assert.equal(await storedVolume(),storedBefore,'yt-player-volume is unchanged after mute mode')
    console.log('PASS dub playback ducks the video element on the intercepted player and leaves player.getVolume() at '+before)
  } finally {await ctx.close()}
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{server.kill();fs.rmSync(tmp,{recursive:true,force:true})})
