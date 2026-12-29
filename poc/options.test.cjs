// Settings / onboarding page: opens on install, connects to "another machine", lists the
// service's readiness, keeps the old address when a new one fails, and the library page and
// the panel link to it when the service cannot be reached.
// A newer deployed Redub shows a banner in the library and a line in the panel; "reload" first
// tears down the panels in every watch tab, then reloads the extension.
// The extension copy points its default at a port where nothing listens, so only the setting
// made on the page can make the library work.
const {chromium} = require('playwright-core')
const {spawn,execFileSync} = require('node:child_process')
const {once} = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'redub-options-'))
const dir = path.join(tmp,'extension'), data = path.join(tmp,'data'), ext = path.join(tmp,'ext'), library = path.join(tmp,'library')
fs.mkdirSync(data); fs.mkdirSync(ext)
fs.writeFileSync(path.join(ext,'manifest.json'),JSON.stringify({version:'0.9.0'}))
const port = 18380, nobody = 18381, missing = 18399
const remote = 'http://localhost:'+port
const clip = 'optionsaaaa', title = 'คลิปจากเครื่องอื่น'
process.env.REDUB_LIBRARY = library
const lib = require('./library.cjs')
lib.writeJsonAtomic(lib.paths({id:clip}).meta,{format:1,id:clip,title,channel:'ช่องทดสอบ',duration:90})
lib.writeJsonAtomic(lib.paths({id:clip,lang:'ja',track:'a.ja',provider:'local'}).subs,
  {format:1,created:'2026-12-18T00:00:00Z',provider:'local',model:'test',hash:'h',rows:[],cues:[[0,4,'สวัสดี']]})
// a ready dub, so a panel can duck the video before it is torn down
const voiceDir = lib.paths({id:clip,lang:'ja',track:'a.ja',provider:'local',voice:'edge-premwadee'}).voiceDir
fs.mkdirSync(voiceDir,{recursive:true})
lib.writeJsonAtomic(path.join(voiceDir,'voice.json'),{format:1,subsHash:'h',voice:'edge-premwadee',cues:[[0,4,'สวัสดี']],fallbackLines:[]})
execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','anullsrc=r=24000:cl=mono','-t','4','-q:a','9',path.join(voiceDir,'0.mp3')])
const deployed = version => fs.writeFileSync(path.join(data,'deployed'),JSON.stringify({commit:'test',extension:version}))
const fakeYouTube = route => route.request().url().endsWith('.webm') ?
  route.fulfill({path:__dirname+'/clip.webm',contentType:'video/webm'}) :
  route.fulfill({contentType:'text/html',body:'<div id="movie_player" style="position:relative;width:854px;height:480px"><video src="/clip.webm" style="width:100%;height:100%"></video></div><script>document.querySelector("#movie_player").getPlayerResponse=()=>({captions:{playerCaptionsTracklistRenderer:{captionTracks:[{languageCode:"ja",vssId:"a.ja",kind:"asr"}]}}})</script>'})
const version = require('./package.json').version.replace(/\./g,'\\.')
const oneLine = text => text.replace(/\s+/g,' ').trim()

fs.cpSync(path.join(__dirname,'extension'),dir,{recursive:true})
// localhost is granted up front, so permissions.contains is true and no dialog appears
const m = require('./extension/manifest.json')
m.host_permissions.push('http://localhost/*')
fs.writeFileSync(dir+'/manifest.json',JSON.stringify(m))
// The default address is intentionally offline.
require('./testlib.cjs').replaceOnce(dir+'/defaults.js','17342',String(nobody))
require('./testlib.cjs').thaiUi(dir)
require('./testlib.cjs').noTailnet(dir)
// A real chrome.runtime.reload() ends the worker, but headless Chromium then leaves an extension
// loaded with --load-extension blocked (ERR_BLOCKED_BY_CLIENT, no new worker), so the copy counts
// reloads instead.
require('./testlib.cjs').replaceOnce(dir+'/worker.js','chrome.runtime.reload()','globalThis.redubReloads=(globalThis.redubReloads||0)+1')

const server = spawn(process.execPath,['service.cjs'],{cwd:__dirname,
  env:{...process.env,REDUB_PORT:String(port),REDUB_DRY:'1',REDUB_HOSTS:'localhost:'+port,REDUB_LIBRARY:library,
    REDUB_DATA:data,REDUB_EXTENSION_DIR:ext,REDUB_KEYS:path.join(data,'keys.env')}})
const optionsPage = async (ctx,ms=10000) => {
  for (const end=Date.now()+ms; Date.now()<end; await new Promise(r=>setTimeout(r,200))) {
    const p = ctx.pages().find(p=>/\/options\.html$/.test(p.url()))
    if (p) return p
  }
  throw Error('no options.html tab')
}
;(async()=>{
  await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('service exited')})])
  const ctx = await chromium.launchPersistentContext('',{headless:true,executablePath:process.env.CHROME,colorScheme:'light',
    viewport:{width:900,height:900},args:['--disable-extensions-except='+dir,'--load-extension='+dir, require('./testlib.cjs').OFFLINE,'--autoplay-policy=no-user-gesture-required']})
  try {
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker')
    const stored = () => worker.evaluate(async()=>(await chrome.storage.local.get('connection')).connection?.url)
    // the panel goes into the watch tab with this exact address
    const inject = url => worker.evaluate(async url=>{
      const tab = (await chrome.tabs.query({url:'https://www.youtube.com/*'})).find(t=>t.url===url)
      await chrome.scripting.executeScript({target:{tabId:tab.id},files:['i18n.js','panel-view.js','youtube.js']})
    },url)

    // First install leaves the settings page closed when the service is offline.
    await new Promise(resolve=>setTimeout(resolve,600))
    assert(!ctx.pages().some(p=>p.url().endsWith('/options.html')))
    await worker.evaluate(() => chrome.runtime.openOptionsPage())
    const o = await optionsPage(ctx)
    await o.waitForLoadState()
    assert.equal(await stored(),undefined,'nothing answered, nothing saved')

    // set-up finds a service by itself: the first address that answers is saved, a saved one stays
    const setUp = list => worker.evaluate(async list=>{globalThis.REDUB_FIND=list; await redubSetUp('update')},list)
    await setUp(['http://127.0.0.1:'+nobody,remote])
    assert.equal(await stored(),remote)
    await setUp(['http://127.0.0.1:'+nobody])
    assert.equal(await stored(),remote,'a saved address is kept')
    await worker.evaluate(()=>chrome.storage.local.remove(['connection','serviceKnown']))

    // what the page says about the service: the heading, the line below, the choice, and what belongs to a service
    const service = page => page.evaluate(() => {
      const shown = s => { const n = document.querySelector(s); return !n.hidden && !n.closest('[hidden]') }
      return {title:document.querySelector('#where-title').textContent,current:document.querySelector('#current').textContent,
        choice:document.querySelector('input[name=where]:checked')?.value ?? null,
        shown:['#forget','#model-panel','#service-picks','#health-panel'].filter(shown)}
    })
    const serviceIs = async (page,want,why) => {
      for (const end=Date.now()+10000;;await new Promise(r=>setTimeout(r,100))) {
        try { return assert.deepEqual(await service(page),want,why) } catch (e) { if (Date.now()>end) throw e }
      }
    }
    const none = {title:'เชื่อมต่อ service',current:'ไม่ได้ใช้ service ตอนนี้ Redub ทำงานใน Chrome นี้',choice:null,shown:[]}
    const connected = {title:'service อยู่ที่ไหน',current:'ใช้อยู่ตอนนี้: '+remote,choice:'remote',
      shown:['#forget','#model-panel','#service-picks','#health-panel']}
    const silent = {title:'เชื่อมต่อ service',current:'เก็บที่อยู่ '+remote+' ไว้ แต่ตอนนี้ต่อไม่ได้',choice:null,shown:['#forget']}

    // never connected: no service is in use, and nothing is chosen
    await o.locator('#advanced summary').click()
    await o.reload()
    await o.locator('#advanced summary').click()
    await serviceIs(o,none,'never connected')
    await o.getByRole('button',{name:'เชื่อมต่อ',exact:true}).click()
    await o.locator('#result').getByText('เลือกก่อนว่า service อยู่ที่ไหน').waitFor({timeout:3000})
    assert.equal(await stored(),undefined)
    // an address that does not answer is not in use
    await o.getByLabel('เครื่องนี้').check()
    await o.getByRole('button',{name:'เชื่อมต่อ',exact:true}).click()
    await o.locator('#result.bad').waitFor({timeout:8000})
    await serviceIs(o,{...none,choice:'local'},'a failed first connect')

    // another machine: connect, then the readiness list
    await o.getByLabel('เครื่องอื่น').check()
    assert.equal(await o.locator('#url').getAttribute('placeholder'),'https://redub.example.com')
    await o.locator('#url').fill(remote+'/')
    await o.getByRole('button',{name:'เชื่อมต่อ',exact:true}).click()
    await o.getByText(new RegExp('✓ เชื่อมต่อแล้ว · service '+version)).waitFor({timeout:8000})
    assert.equal(await stored(),remote,'saved without the trailing slash')
    assert.equal(await o.locator('#url').inputValue(),remote,'the field shows the saved address')
    await serviceIs(o,connected,'connected')
    await o.locator('#checks li').nth(11).waitFor({timeout:40000})
    assert.equal(await o.locator('#checks li').count(),12,'11 tools + the storage row')
    assert.equal(await o.locator('#checks li[data-id="node"] .mark').innerText(),'✓')
    // the test library has never made a background, so Demucs is missing and offers a fix
    const demucs = o.locator('#checks li[data-id="demucs"]')
    assert.equal(await demucs.locator('.mark').innerText(),'✗')
    assert.equal(await demucs.locator('details summary').innerText(),'วิธีแก้')
    assert.match(await demucs.locator('details code').textContent(),/\.\/redub add demucs/)
    // every row that is not ok has its fix, an ok row has none
    for (const li of await o.locator('#checks li').all())
      assert.equal(await li.locator('details').count(),(await li.getAttribute('data-state'))==='ok' ? 0 : 1)
    if (process.env.REDUB_SHOT) await o.screenshot({path:process.env.REDUB_SHOT,fullPage:true})
    // "check again" asks the service afresh
    await o.getByRole('button',{name:'เช็กใหม่'}).click()
    await o.locator('#checks li').nth(10).waitFor({timeout:40000})

    // the library page now reads that service
    const lp = await ctx.newPage()
    await ctx.route('https://i.ytimg.com/**',route=>route.fulfill({contentType:'image/svg+xml',
      body:'<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#79e8cb"/></svg>'}))
    await lp.goto(o.url().replace(/options\.html$/,'library.html'))
    await lp.locator('.card',{hasText:title}).waitFor({timeout:8000})
    assert(await lp.locator('#offline').isHidden())
    // the ⚙ button leads to the settings page
    assert.match(await lp.locator('#settings').getAttribute('href'),/options\.html$/)

    // --- a newer Redub is deployed -----------------------------------------------------------
    // versions compare part by part as numbers
    assert.deepEqual(await worker.evaluate(()=>[redubNewer('0.10.0','0.9.0'),redubNewer('0.9.0','0.9.0'),redubNewer('0.8.9','0.9.0')]),[true,false,false])
    // which side is older when the protocols differ; garbage means no banner
    assert.deepEqual(await worker.evaluate(()=>[redubUpdate({protocol:REDUB_PROTOCOL+1,extension:'0.9.0'}),redubUpdate({protocol:0,extension:'0.9.0'}),
      redubUpdate(null),redubUpdate({extension:'0.9.0'})]),['extension-old','service-old',null,null])
    deployed('9.9.9')
    const lv = await ctx.newPage()
    await lv.goto(lp.url())
    await lv.locator('#update').waitFor({timeout:8000})
    assert.equal(oneLine(await lv.locator('#update').innerText()),'มี Redub เวอร์ชันใหม่ • โหลดใหม่')
    // an older deployed version (a Mac with a test build) shows nothing
    deployed('0.0.1')
    await lv.reload()
    await lv.locator('.card',{hasText:title}).waitFor({timeout:8000})
    await lv.waitForTimeout(1000)
    assert(await lv.locator('#update').isHidden(),'no banner for an older deployed version')
    deployed('9.9.9')
    await lv.reload()
    await lv.locator('#update').waitFor({timeout:8000})
    // the settings page shows both sides
    const ov = await ctx.newPage()
    await ov.goto(lp.url().replace(/library\.html$/,'options.html'))
    await ov.getByText(/✓ เชื่อมต่อแล้ว/).waitFor({timeout:8000})
    await ov.locator('#versions').getByText(/9\.9\.9/).waitFor({timeout:8000})
    assert.match(oneLine(await ov.locator('#versions').innerText()),new RegExp(version))
    // the OpenRouter model: the placeholder is what the service will use; a bad id is refused, a good one saved, empty clears
    const orField = ov.locator('#or-model')
    await ov.waitForFunction(() => document.querySelector('#or-model').placeholder==='google/gemini-3.8-flash', null, {timeout:8000})
    const orSettings = async () => (await worker.evaluate(()=>chrome.storage.local.get('settings'))).settings || {}
    const save = ov.locator('#or-save')
    const savePosition = () => save.evaluate(button => {
      const {x,y} = button.getBoundingClientRect()
      return {x:x+scrollX,y:y+scrollY}
    })
    const beforeNote = await savePosition()
    await ov.locator('#local-voice option[value=piper]',{hasText:'เสียงพื้นฐานในเครื่อง ฟรี'}).waitFor({state:'attached',timeout:8000})
    await orField.fill('not a model'); await save.click()
    await ov.locator('#or-note', {hasText:'ชื่อรุ่นไม่ถูกต้อง'}).waitFor({timeout:5000})
    assert.deepEqual(await savePosition(),beforeNote,'Save stays in place when the note appears')
    assert(!('orModel' in await orSettings()))
    await orField.fill(' acme/fancy:free '); await ov.locator('#or-save').click()
    await ov.locator('#or-note', {hasText:'บันทึกแล้ว'}).waitFor({timeout:5000})
    assert.equal((await orSettings()).orModel, 'acme/fancy:free')
    await ov.reload()
    await ov.waitForFunction(() => document.querySelector('#or-model').value==='acme/fancy:free', null, {timeout:8000})
    await ov.locator('#or-model').fill(''); await ov.locator('#or-save').click()
    await ov.locator('#or-note', {hasText:'ใช้รุ่นของ service'}).waitFor({timeout:5000})
    assert(!('orModel' in await orSettings()))
    await ov.close()

    // the panel says so in one line, and a panel told to tear down stops the dub, gives the
    // video its own sound back and leaves; the icon then opens a new panel
    const ya = await ctx.newPage()
    await ya.route('https://www.youtube.com/**',fakeYouTube)
    await ya.goto('https://www.youtube.com/watch?v='+clip)
    await inject(ya.url())
    const pa = ya.locator('#redub-youtube')
    await pa.locator('.card[data-view=done]').waitFor({timeout:15000})
    await pa.locator('#update').waitFor({timeout:5000})
    assert.equal(oneLine(await pa.locator('#update').innerText()),'มี Redub เวอร์ชันใหม่ • โหลดใหม่ (แผงจะปิด กดไอคอนเปิดใหม่)')
    await pa.getByText('เล่นเสียงไทย').waitFor()
    await ya.evaluate(()=>{const v=document.querySelector('video');v.volume=.8;v.muted=false;v.currentTime=0})
    await pa.locator('#generate').click()
    await ya.waitForFunction(()=>Math.abs(document.querySelector('video').volume-.16)<.02,null,{timeout:5000})
    await ya.evaluate(()=>document.querySelector('#redub-youtube').dispatchEvent(new Event('redub-teardown')))
    const after = () => ya.evaluate(()=>({panel:!!document.querySelector('#redub-youtube'),subs:!!document.querySelector('#redub-subs'),
      volume:document.querySelector('video').volume,muted:document.querySelector('video').muted}))
    assert.deepEqual(await after(),{panel:false,subs:false,volume:.8,muted:false})
    await ya.waitForTimeout(500)
    assert.deepEqual(await after(),{panel:false,subs:false,volume:.8,muted:false},'nothing touches the video after teardown')
    await inject(ya.url())
    await pa.locator('.card[data-view=done]').waitFor({timeout:15000})
    await ya.close()

    // an address with no service: says so, keeps the old one
    const o2 = await ctx.newPage()
    await o2.goto(o.url())
    await o.close()
    await o2.getByText(/✓ เชื่อมต่อแล้ว/).waitFor({timeout:8000})
    assert(await o2.getByLabel('เครื่องอื่น').isChecked(),'the stored remote address is shown as another machine')
    assert.equal(await o2.locator('#url').inputValue(),remote)
    await serviceIs(o2,connected,'after a reload')
    await o2.locator('#url').fill('http://localhost:'+missing)
    await o2.getByRole('button',{name:'เชื่อมต่อ',exact:true}).click()
    await o2.getByText('ติดต่อ http://localhost:'+missing+' ไม่ได้ • เช็กว่าเครื่องนี้อยู่ใน Tailscale และที่อยู่ถูก').waitFor({timeout:10000})
    assert.equal(await stored(),remote,'a failed connect does not change the address')
    // not http(s): refused before anything else
    await o2.locator('#url').fill('ftp://localhost:'+port)
    await o2.getByRole('button',{name:'เชื่อมต่อ',exact:true}).click()
    await o2.getByText(/ใส่ที่อยู่ที่ขึ้นต้นด้วย http:\/\/ หรือ https:\/\//).waitFor({timeout:3000})
    assert.equal(await stored(),remote)

    // a refused press while the stored address is still being asked: the answer still counts
    const o4 = await ctx.newPage()
    await o4.goto(o.url())
    await serviceIs(o4,connected,'before a slow answer')
    const slowly = () => o4.evaluate(() => {
      const ask = globalThis.realAsk ??= redubAsk
      globalThis.redubAsk = async (message,...more) => {
        if (message.action==='hello') await new Promise(resolve => setTimeout(resolve,1500))
        return ask(message,...more)
      }
      setService('none')
      document.querySelector('#where-local').checked = document.querySelector('#where-remote').checked = false
      readService()
    })
    const press = () => o4.getByRole('button',{name:'เชื่อมต่อ',exact:true}).click()
    await slowly()
    await press()
    await o4.locator('#result',{hasText:'เลือกก่อนว่า'}).waitFor({timeout:1000})
    await serviceIs(o4,connected,'a press without a choice')
    await slowly()
    await o4.getByLabel('เครื่องอื่น').check()
    await o4.locator('#url').fill('ftp://typed')
    await press()
    await serviceIs(o4,connected,'a press with a bad address')
    assert.equal(await o4.locator('#url').inputValue(),'ftp://typed','what is being typed stays')
    // forgetting that fails: the service is still in use, and the page says it failed
    for (const broken of ['throws','answers']) {
      await o4.evaluate(broken => {
        globalThis.redubAsk = async (message,...more) => {
          if (message.action!=='forget-service') return realAsk(message,...more)
          if (broken==='throws') throw Error('storage')
          return {stage:'rejected',failure:{code:'local-error'}}
        }
      },broken)
      await o4.locator('#forget').click()
      await o4.locator('#forget-yes').click()
      await o4.locator('#result.bad',{hasText:'เลิกใช้ service ไม่สำเร็จ'}).waitFor({timeout:3000})
      await serviceIs(o4,connected,'still in use')
      await o4.evaluate(() => { document.querySelector('#result').textContent = '' })
    }
    await o4.close()

    // service gone: an open settings page and a new one say that the address does not answer
    server.kill()
    await o2.getByRole('button',{name:'เช็กใหม่'}).click()
    await serviceIs(o2,silent,'the service went away')
    const o3 = await ctx.newPage()
    await o3.goto(o2.url())
    await o3.locator('#result.bad').waitFor({timeout:10000})
    await serviceIs(o3,silent,'a stored address that does not answer')
    assert.equal(await o3.locator('#url').inputValue(),remote)
    // forgotten in one page: both say so, also after a reload
    await o3.locator('#forget').click()
    await o3.locator('#forget-yes').click()
    await o3.locator('#result').getByText('ลืมการเชื่อมต่อแล้ว').waitFor({timeout:5000})
    await serviceIs(o3,none,'forgotten')
    await serviceIs(o2,none,'forgotten in another page')
    await o3.reload()
    await o3.locator('#advanced summary').click()
    await serviceIs(o3,none,'forgotten, after a reload')
    assert.equal(await o3.locator('#result').textContent(),'')
    // the rest of the test needs the address
    await worker.evaluate(async url => {
      await chrome.storage.local.remove('noService')
      await chrome.storage.local.set({connection:{url},serviceKnown:true})
    },remote)
    await serviceIs(o3,silent,'an address stored by another page')
    await o3.close()
    // the library banner links to the settings
    await lp.locator('#offline').waitFor({timeout:8000})
    const link = lp.locator('#offline a',{hasText:'ตั้งค่าการเชื่อมต่อ'})
    assert(await link.isVisible(),'offline banner links to the settings')
    assert.match(await link.getAttribute('href'),/options\.html$/)

    // the panel says so too, and its button opens the settings page
    const yt = await ctx.newPage()
    await yt.route('https://www.youtube.com/**',route=>route.fulfill({contentType:'text/html',
      body:'<div id="movie_player"><video></video></div><script>document.querySelector("#movie_player").getPlayerResponse=()=>({captions:{playerCaptionsTracklistRenderer:{captionTracks:[{languageCode:"ja",vssId:"a.ja",kind:"asr"}]}}})</script>'}))
    await yt.goto('https://www.youtube.com/watch?v='+clip)
    await worker.evaluate(async()=>{
      const [tab]=await chrome.tabs.query({url:'https://www.youtube.com/*'})
      await chrome.scripting.executeScript({target:{tabId:tab.id},files:['i18n.js','panel-view.js','youtube.js']})
    })
    const panel = yt.locator('#redub-youtube')
    await panel.getByText('ต่อ Redub service ไม่ได้').waitFor({timeout:10000})
    await panel.getByText('ดูรายละเอียด').click()
    const settings = panel.getByRole('button',{name:'ตั้งค่า',exact:true})
    await settings.waitFor({timeout:3000})
    for (const p of ctx.pages()) if (/options\.html$/.test(p.url())) await p.close()
    await settings.click()
    await optionsPage(ctx,8000)

    // "reload" in the library: panels in every watch tab close, then the extension reloads
    const yb = await ctx.newPage()
    await yb.route('https://www.youtube.com/**',fakeYouTube)
    await yb.goto('https://www.youtube.com/watch?v=optionsbbbb')
    await inject(yb.url())
    await yb.locator('#redub-youtube').waitFor({state:'attached',timeout:5000})
    assert.equal(await yt.locator('#redub-youtube').count(),1)
    await lv.bringToFront()
    await lv.locator('#update').getByRole('button',{name:'โหลดใหม่'}).click()
    for (const page of [yt,yb]) await page.waitForFunction(()=>!document.querySelector('#redub-youtube') && !document.querySelector('#redub-subs'),null,{timeout:5000})
    for (const end=Date.now()+5000; !(await worker.evaluate(()=>globalThis.redubReloads)); await new Promise(r=>setTimeout(r,100)))
      if (Date.now()>end) throw Error('the worker never reloaded')
    assert.equal(await worker.evaluate(()=>globalThis.redubReloads),1)
    console.log('PASS settings page: stays closed on install, connect to another machine, readiness list, check again, library uses it, failed address keeps the old one, bad scheme, library offline link, panel settings button, newer-version banner, panel teardown, reload')
  } finally { await ctx.close() }
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{server.kill();fs.rmSync(tmp,{recursive:true,force:true})})
