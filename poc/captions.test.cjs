// v0.17: the panel reads the chosen track's json3 in the page and sends it before create.
const {chromium} = require('playwright-core')
const {spawn} = require('node:child_process')
const {once} = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const {choose} = require('./testlib.cjs')
const tmp = fs.mkdtempSync('/tmp/redub-captions-')
const dir = path.join(tmp,'extension')
const port=18344
process.env.REDUB_LIBRARY=tmp
const lib = require('./library.cjs')
fs.cpSync(path.join(__dirname,'extension'),dir,{recursive:true})
require('./testlib.cjs').patchDefaults(dir,port)
const server=spawn(process.execPath,['service.cjs'],{cwd:__dirname,env:{...process.env,REDUB_PORT:String(port),REDUB_DRY:'1',REDUB_DATA:tmp+'/data',REDUB_KEYS:tmp+'/keys.env'}})
let status=200, hits=0
// a YouTube-shaped page: setOption makes the player's own timed-text request, as the real one does
const page=id=>`<div id="movie_player"><video src="/clip.webm"></video></div><script>
const m=document.querySelector("#movie_player"), base="/api/timedtext?v=${id}"
const tracks=[{languageCode:"en",vssId:".en",baseUrl:base+"&lang=en"},{languageCode:"th",vssId:".th",baseUrl:base+"&lang=th"},
  {languageCode:"en-US",vssId:".en-US",baseUrl:base+"&lang=en-US"}]
let current=null
m.getPlayerResponse=()=>({captions:{playerCaptionsTracklistRenderer:{captionTracks:tracks}}})
m.getOption=()=>current
m.getVideoData=()=>({video_id:"${id}",title:"Stub title",author:"Stub channel"})
m.loadModule=()=>{}; m.unloadModule=()=>{}
m.setOption=(_,__,t)=>{current=t; fetch(t.baseUrl+"&pot=P&fmt=srv3")}
</script>`
const queued=id=>(lib.readJson(path.join(tmp,'queue.json'))?.jobs || []).filter(j=>j.id===id)
;(async()=>{
  await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('service exited')})])
  const ctx=await chromium.launchPersistentContext('',{headless:true,executablePath:process.env.CHROME,
    args:['--disable-extensions-except='+dir,'--load-extension='+dir, require('./testlib.cjs').OFFLINE]})
  try {
    const worker=ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker')
    const p=await ctx.newPage()
    await p.route('https://www.youtube.com/**',route=>{
      const url=new URL(route.request().url())
      if (url.pathname.endsWith('.webm')) return route.fulfill({path:__dirname+'/clip.webm',contentType:'video/webm'})
      if (url.pathname==='/api/timedtext') {
        if (url.searchParams.get('fmt')!=='json3') return route.fulfill({contentType:'application/json',body:'{}'})
        hits++
        const text=url.searchParams.get('lang')==='th'?'สวัสดีครับ':'Hello there'
        return route.fulfill({status,contentType:'application/json',body:JSON.stringify({wireMagic:'pb3',events:[{tStartMs:0,dDurationMs:1500,segs:[{utf8:text,acAsrConf:0}]}]})})
      }
      return route.fulfill({contentType:'text/html',body:page(url.searchParams.get('v'))})
    })
    const panel=p.locator('#redub-youtube')
    async function run(id,track) {
      await p.goto('https://www.youtube.com/watch?v='+id)
      await worker.evaluate(async()=>{
        const [tab]=await chrome.tabs.query({url:'https://www.youtube.com/*'})
        await chrome.scripting.executeScript({target:{tabId:tab.id},files:['i18n.js','panel-view.js','youtube.js']})
      })
      await panel.locator('#track option').first().waitFor({state:'attached',timeout:10000})
      await choose(panel,'#track',track)
      if (track!=='.th') await choose(panel,'#provider','local')
      await panel.locator('.card[data-view=idle] [data-action=subs]:enabled').click({timeout:10000})
      for (let i=0; i<100 && !queued(id).length; i++) await p.waitForTimeout(100)
      assert.equal(queued(id).length,1,'create was sent for '+id)
    }
    // 1. English: stripped captions and meta reach the library before create
    await run('capsenglish','.en')
    assert.deepEqual(lib.readJson(lib.paths({id:'capsenglish',lang:'en',track:'.en'}).source),{events:[{tStartMs:0,dDurationMs:1500,segs:[{utf8:'Hello there'}]}]})
    assert.equal(lib.readJson(lib.paths({id:'capsenglish'}).meta).title,'Stub title')
    assert.equal(queued('capsenglish')[0].track,'.en')
    // 2. YouTube refuses: no source, the job still goes to the service
    status=403
    await run('caps403xxxx','.en')
    assert.equal(fs.existsSync(lib.paths({id:'caps403xxxx',lang:'en',track:'.en'}).source),false)
    status=200
    // 3. Thai track: copied, no translator
    await run('capsthaixxx','.th')
    assert.equal(lib.readJson(lib.paths({id:'capsthaixxx',lang:'th',track:'.th'}).source).events[0].segs[0].utf8,'สวัสดีครับ')
    assert.equal(queued('capsthaixxx')[0].provider,'local')
    // 4. A regional track is English, not "unsupported"
    await run('capsenusxxx','.en-US')
    assert(fs.existsSync(lib.paths({id:'capsenusxxx',lang:'en',track:'.en-US'}).source))
    assert.equal(queued('capsenusxxx')[0].lang,'en')
    assert(hits>=4)
    console.log('PASS captions from the page: English, refused, Thai, regional track')
  } finally {await ctx.close()}
})().catch(e=>{console.error(e); process.exitCode=1}).finally(()=>{server.kill();fs.rmSync(tmp,{recursive:true,force:true})})
