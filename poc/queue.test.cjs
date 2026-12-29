// Library page: ready cards, pasted links, settings line, open a clip with the panel, remove,
// retry, the link context-menu handler, offline banner, and defaults shared with the panel.
const {chromium} = require('playwright-core')
const {spawn} = require('node:child_process')
const {once} = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const vm = require('node:vm')
const path = require('node:path')
const assert = require('node:assert/strict')
const {choose} = require('./testlib.cjs')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'redub-queue-'))
const dir = path.join(tmp,'extension')
const port=18350
const ready='readyaaaaaa'
process.env.REDUB_LIBRARY=tmp
const lib = require('./library.cjs')

// defaults.js and the panel each keep a copy; they must match
const read=(file,re)=>JSON.parse(JSON.stringify(vm.runInNewContext('('+fs.readFileSync(path.join(__dirname,'extension',file),'utf8').match(re)[1]+')')))
assert.deepEqual(read('defaults.js',/REDUB_DEFAULTS\s*=\s*(\{[^}]*\})/),read('youtube.js',/const defaults = (\{[^}]*\})/))
// the model list too: the library's allow-list and the panel's <option>s
assert.deepEqual(read('defaults.js',/REDUB_MODELS\s*=\s*(\[[^\]]*\])/),lib.GEMINI_MODELS)
assert.deepEqual([...fs.readFileSync(path.join(__dirname,'extension/youtube.js'),'utf8').match(/<select id="model"[^]*?<\/select>/)[0].matchAll(/value="([^"]+)"/g)].map(m=>m[1]),lib.GEMINI_MODELS)

// a ready clip with subtitles from two models and a dub with a partial voice
lib.writeJsonAtomic(lib.paths({id:ready}).meta,{format:1,id:ready,title:'「父、クシャミでかいっ」',channel:'ช่องทดสอบ',duration:412})
const seed=(model,created)=>lib.writeJsonAtomic(lib.paths({id:ready,lang:'ja',track:'a.ja',provider:'gemini',model}).subs,
  {format:1,created,provider:'gemini',model,hash:'h'+model,rows:[],cues:[[0,4,'สวัสดี']]})
seed('gemini-4-neon-medium','2026-12-16T02:00:00Z')
seed('gemini-4-carbon-low','2026-12-15T02:00:00Z')
{
  const vd=lib.paths({id:ready,lang:'ja',track:'a.ja',provider:'gemini',model:'gemini-4-neon-medium',voice:'edge-premwadee'}).voiceDir
  lib.writeJsonAtomic(vd+'/voice.json',{format:1,voice:'edge-premwadee',subsHash:'hgemini-4-neon-medium',fallbackLines:[0],cues:[[0,4,'สวัสดี']]})
  fs.writeFileSync(vd+'/0.mp3','x')
  // a paid voice whose credit ran out on line 0, said by Edge instead
  const pd=lib.paths({id:ready,lang:'ja',track:'a.ja',provider:'gemini',model:'gemini-4-neon-medium',voice:'gemini-lite-kore'}).voiceDir
  lib.writeJsonAtomic(pd+'/voice.json',{format:1,voice:'gemini-lite-kore',subsHash:'hgemini-4-neon-medium',fallbackLines:[],
    altVoice:'edge-premwadee',altVoiceLines:[0],altReason:'credit',cues:[[0,4,'สวัสดี']]})
  fs.writeFileSync(pd+'/0.mp3','x')
}
fs.writeFileSync(path.join(tmp,'keys.env'),'OPENROUTER_API_KEY=sk-or-v1-test\n')
// failed jobs: a link job whose track lookup failed, and a normal job that failed while translating
lib.writeJsonAtomic(path.join(tmp,'queue.json'),{format:1,jobs:[
  {id:'erroraaaaaa',provider:'gemini',model:'gemini-4-neon-medium',mode:'sub',voice:'edge-premwadee',force:false,repair:false,
    stage:'error',failedAt:'resolve',error:'ไม่มีซับภาษาที่รองรับ',added:'2026-12-17T00:00:00Z'},
  {id:'errorbbbbbb',lang:'ja',track:'a.ja',provider:'gemini',model:'gemini-4-neon-medium',mode:'sub',voice:'edge-premwadee',force:false,repair:false,
    stage:'error',failedAt:'translate',detail:'ValueError: Invalid Thai line from Claude',added:'2026-12-17T00:00:01Z'}]})
const fake=path.join(tmp,'info.json')
fs.copyFileSync(path.join(__dirname,'fixtures/info-doywozsd0dk.json'),fake)

fs.cpSync(path.join(__dirname,'extension'),dir,{recursive:true})
require('./testlib.cjs').patchDefaults(dir,port)
require('./testlib.cjs').routeOpenedClips(dir)
const server=spawn(process.execPath,['service.cjs'],{cwd:__dirname,
  env:{...process.env,REDUB_PORT:String(port),REDUB_DATA:tmp+'/data',REDUB_KEYS:tmp+'/keys.env',REDUB_DRY:'1',REDUB_TRACKS_FAKE:fake,REDUB_TRACKS_FAKE_DELAY:'3500'}})
;(async()=>{
  await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('service exited')})])
  const ctx=await chromium.launchPersistentContext('',{headless:true,executablePath:process.env.CHROME,
    args:['--disable-extensions-except='+dir,'--load-extension='+dir, require('./testlib.cjs').OFFLINE]})
  try {
    const worker=ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker')
    // the player arrives 2 s after the page loads, like YouTube's own
    await ctx.route('https://www.youtube.com/**',route=>route.request().url().endsWith('.webm') ?
      route.fulfill({path:__dirname+'/clip.webm',contentType:'video/webm'}) :
      route.fulfill({contentType:'text/html',body:'<div id="movie_player" style="position:relative;width:854px;height:480px"></div><script>'+
        'document.querySelector("#movie_player").getPlayerResponse=()=>({captions:{playerCaptionsTracklistRenderer:{captionTracks:[{languageCode:"ja",vssId:"a.ja",kind:"asr"}]}}});'+
        'setTimeout(()=>{const v=document.createElement("video");v.src="/clip.webm";document.querySelector("#movie_player").append(v)},2000)</script>'}))
    await ctx.route('https://i.ytimg.com/**',route=>route.fulfill({contentType:'image/svg+xml',
      body:'<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><defs><linearGradient id="g"><stop offset="0" stop-color="#4a6fa5"/><stop offset="1" stop-color="#79e8cb"/></linearGradient></defs><rect width="320" height="180" fill="url(#g)"/></svg>'}))

    const p=await ctx.newPage()
    await p.goto(worker.url().replace(/worker\.js$/,'library.html'))
    // the ready clip shows as a card with its title, chips per model and voice
    const card=p.locator('.card',{hasText:'「父、クシャミでかいっ」'})
    await card.waitFor({timeout:5000})
    const cardText=await card.innerText()
    assert.match(cardText,/ช่องทดสอบ/)
    assert.match(cardText,/6:52/)
    assert.match(cardText,/ซับ neon-medium/)
    assert.match(cardText,/ซับ carbon-low/)
    assert.match(cardText,/พากย์ เปรมวดี \(บางบรรทัดใช้เสียงสำรอง\)/)
    await card.getByText('พากย์ Gemini Flash-Lite • Kore (หญิง)').waitFor({timeout:5000})
    assert.equal(await card.locator('img').getAttribute('src'),'https://i.ytimg.com/vi/'+ready+'/mqdefault.jpg')
    assert(await p.locator('#offline').isHidden(),'no offline banner while the service answers')

    // a job from the library keeps a catalog voice; the service is the one that checks it
    assert.deepEqual(await worker.evaluate(()=>[redubJobSettings({mode:'dub',voice:'gemini-lite-kore'}).voice,
      redubJobSettings({mode:'dub',voice:'../x'}).voice]),['gemini-lite-kore','edge-premwadee'])
    // OpenRouter jobs from the library carry the options-page model when it is valid
    assert.deepEqual(await worker.evaluate(()=>[redubJobSettings({provider:'openrouter',orModel:'acme/x:free'}),
      redubJobSettings({provider:'openrouter',orModel:'bad model'}).orModel, redubValidOrModel('a__b/c')]),
      [{provider:'openrouter',mode:'sub',voice:'edge-premwadee',direct:'listen',orModel:'acme/x:free'},undefined,false])
    // an update pins installs that never chose a translator to Gemini (agy); a fresh install keeps the new default
    const pin = async (reason, settings, previous='0.15.0') => worker.evaluate(async ([reason, settings, previous]) => {
      await chrome.storage.local.set({settings}); await redubPinTranslator(reason, previous)
      return (await chrome.storage.local.get('settings')).settings
    }, [reason, settings, previous])
    assert.deepEqual(await pin('update', {mode:'dub'}), {mode:'dub',provider:'gemini',model:'gemini-4-neon-medium'})
    assert.deepEqual(await pin('update', {model:'gemini-4-carbon-low'}), {provider:'gemini',model:'gemini-4-carbon-low'})
    assert.deepEqual(await pin('update', {provider:'claude'}), {provider:'claude'})
    assert.deepEqual(await pin('install', {}), {})
    // a reload or a later update of a 0.16+ install is also reason 'update': it keeps the OpenRouter default
    assert.deepEqual(await pin('update', {mode:'dub'}, '0.16.0'), {mode:'dub'})
    assert.deepEqual(await pin('update', {}, '0.17.2'), {})
    assert.deepEqual(await pin('update', {}, undefined), {provider:'gemini',model:'gemini-4-neon-medium'})
    await worker.evaluate(()=>chrome.storage.local.set({settings:{}}))
    // parseLinks is shared through defaults.js
    const parsed=await p.evaluate(()=>parseLinks('https://www.youtube.com/embed/embedaaaaaa\n  dQw4w9WgXcQ  \nhttps://youtu.be/short\nhttps://youtu.be/embedaaaaaa\n\n'))
    assert.deepEqual(parsed,{ids:['embedaaaaaa','dQw4w9WgXcQ'],bad:['https://youtu.be/short']})

    // the settings line follows chrome.storage, including changes made while the page is open
    const using=p.locator('#using')
    await using.getByText(/ซับอย่างเดียว · OpenRouter/).waitFor({timeout:5000})
    await worker.evaluate(()=>chrome.storage.local.set({settings:{mode:'dub',voice:'edge-niwat'}}))
    await using.getByText(/นิวัฒน์/).waitFor({timeout:5000})
    assert.match(await using.innerText(),/ซับ \+ พากย์ · นิวัฒน์ · OpenRouter/)

    // pasted links: two clips queued, one bad line reported and left in the box
    await p.locator('#links').fill(['https://youtu.be/linkaaaaaaa?t=3','https://m.youtube.com/watch?v=linkaaaaaaa&list=x',
      'https://www.youtube.com/shorts/linkccccccc','https://example.com/watch?v=zzzzzzzzzzz'].join('\n'))
    await p.getByRole('button',{name:'เพิ่มเข้าคิว'}).click()
    const jobs=p.locator('#jobs')
    await jobs.locator('.job[data-id="linkccccccc"]').waitFor({timeout:5000})
    await jobs.locator('.job[data-id="linkaaaaaaa"]').waitFor({timeout:5000})
    assert.equal(await jobs.locator('.job[data-id="linkaaaaaaa"]').count(),1)
    assert.equal(await jobs.locator('.job[data-id="linkccccccc"]').count(),1)
    // job rows carry a small thumbnail; the id stands in until the probe finds a title
    assert.equal(await jobs.locator('.job[data-id="linkccccccc"] img.thumb').getAttribute('src'),'https://i.ytimg.com/vi/linkccccccc/default.jpg')
    assert.equal(await jobs.locator('.job[data-id="linkccccccc"] .title').innerText(),'linkccccccc')
    assert.match(await p.locator('#note').innerText(),/อ่านไม่ออก 1 บรรทัด/)
    assert.equal(await p.locator('#links').inputValue(),'https://example.com/watch?v=zzzzzzzzzzz')
    // the link job resolves (fake yt-dlp) and starts; DRY stops it at the first stage
    await jobs.locator('.job[data-id="linkaaaaaaa"]',{hasText:'กำลังอ่าน CC'}).waitFor({timeout:8000})
    // failed jobs say why; one without a message gets a generic Thai one
    await jobs.locator('.job[data-id="erroraaaaaa"]',{hasText:'ไม่มีซับภาษาที่รองรับ'}).waitFor()
    await jobs.locator('.job[data-id="errorbbbbbb"]',{hasText:'กำลังแปลไทย'}).waitFor()
    assert.equal(await jobs.locator('.job[data-id="errorbbbbbb"] .state span').first().getAttribute('title'),'ValueError: Invalid Thai line from Claude')
    // the panel of that clip says which step failed and offers to try again
    {
      // that job is subtitles only; the panel opens with the stored settings, so use those for now
      const before=await worker.evaluate(async()=>(await chrome.storage.local.get('settings')).settings)
      await worker.evaluate(s=>chrome.storage.local.set({settings:{...s,mode:'sub',provider:'gemini'}}),before)
      const t=ctx.waitForEvent('page')
      await worker.evaluate(()=>openVideo('errorbbbbbb'))
      const e=await t
      await e.locator('#redub-youtube').waitFor({state:'attached',timeout:15000})
      await e.locator('#redub-youtube .card[data-view=translate]').waitFor({timeout:10000})
      await e.locator('#technical summary').click()
      await e.locator('#detail',{hasText:'ValueError: Invalid Thai line from Claude'}).waitFor()
      assert.equal(await e.locator('#generate').innerText(),'ลองอีกครั้ง')
      await e.close()
      await worker.evaluate(s=>chrome.storage.local.set({settings:s}),before)
    }
    if (process.env.REDUB_SHOT) {
      await p.emulateMedia({colorScheme:'light'})
      await p.setViewportSize({width:900,height:820})
      await p.screenshot({path:process.env.REDUB_SHOT,fullPage:true})
    }

    // remove a failed job; retry the other (create path, since it already has a track)
    await jobs.locator('.job[data-id="erroraaaaaa"]').getByRole('button',{name:'เอาออก'}).click()
    await jobs.locator('.job[data-id="erroraaaaaa"]').waitFor({state:'detached',timeout:5000})
    await jobs.locator('.job[data-id="errorbbbbbb"]').getByRole('button',{name:'ลองใหม่'}).click()
    await jobs.locator('.job[data-id="errorbbbbbb"]',{hasText:'กำลังอ่าน CC'}).waitFor({timeout:10000})

    // the context-menu handler queues a clicked link and flashes a check on the icon
    await worker.evaluate(()=>redubEnqueueLink('https://www.youtube.com/watch?v=linkddddddd&t=10'))
    assert.equal(await worker.evaluate(()=>chrome.action.getBadgeText({})),'✓')
    await jobs.locator('.job[data-id="linkddddddd"]').waitFor({timeout:5000})
    await worker.evaluate(()=>redubEnqueueLink('https://example.com/'))
    assert.equal(await worker.evaluate(()=>chrome.action.getBadgeText({})),'!')

    // open-library focuses the open page instead of opening another
    const before=ctx.pages().length
    await p.evaluate(()=>chrome.runtime.sendMessage({service:'redub',action:'open-library'}))
    await p.waitForTimeout(300)
    assert.equal(ctx.pages().length,before)
    // a bad id is refused
    await p.evaluate(()=>chrome.runtime.sendMessage({action:'open-video',id:'bad'}))
    await p.waitForTimeout(300)
    assert.equal(ctx.pages().length,before)

    // a card opens the clip in a new tab with the panel, once the late player shows up
    const tab=ctx.waitForEvent('page')
    await card.click()
    const v=await tab
    await v.waitForURL('https://www.youtube.com/watch?v='+ready)
    await v.locator('#redub-youtube').waitFor({state:'attached',timeout:15000})
    // the paid voice's note says which voice stood in and why, and offers a retry
    await v.locator('#voice option[value="gemini-lite-kore"]:not([disabled])').waitFor({state:'attached',timeout:10000})
    await choose(v,'#voice','gemini-lite-kore')
    await v.locator('#fbtext',{hasText:'ใช้เสียง เปรมวดี แทน 1 บรรทัด (เครดิต OpenRouter หมด)'}).waitFor({timeout:10000})
    assert.equal(await v.locator('#repair').innerText(),'ลองเสียงที่เลือกอีกครั้ง')
    await choose(v,'#voice','edge-niwat')   // the voice the stored settings had


    // a clip whose link job found its track (DRY stops at probe): the panel follows it and offers no duplicate
    const panelOf=async id=>{
      const t=ctx.waitForEvent('page')
      await worker.evaluate(id=>openVideo(id),id)
      const page=await t
      await page.waitForURL('https://www.youtube.com/watch?v='+id)
      await page.locator('#redub-youtube').waitFor({state:'attached',timeout:15000})
      return page
    }
    const followed=await panelOf('linkaaaaaaa')
    // the job is followed and can be cancelled; nothing offers to start another
    const following=page=>page.locator('.card[data-view=preparing] #generate, .card[data-view=queued] #generate')
    const offers=page=>page.locator('[data-action=start], [data-action=retry]').count()
    await following(followed).waitFor({timeout:10000})
    assert.equal(await offers(followed),0,'no create button for a queued clip')
    // the library button opens the library page: close it first, then expect a new library.html tab
    await p.close()
    const lp=ctx.waitForEvent('page')
    await followed.locator('#library').click()
    const p2=await lp
    assert.match(p2.url(),/library\.html$/)
    await followed.close()

    // a clip whose link waits in line: the panel shows its place, then the track lookup
    // (each fake probe takes 3.5 s, longer than the panel's 3 s poll, so the lookup is seen)
    for (const id of ['slowaaaaaaa','slowbbbbbbb','slowccccccc']) await worker.evaluate(id=>redubEnqueueLink('https://youtu.be/'+id),id)
    const waiting=await panelOf('slowccccccc')
    await waiting.locator('#view-detail',{hasText:/^อยู่ในคิวจากหน้าคลัง • รอคิว \(ลำดับ [12]\)$/}).waitFor({timeout:10000})
    assert.equal(await offers(waiting),0)
    await waiting.locator('#view-detail',{hasText:'อยู่ในคิวจากหน้าคลัง • กำลังหาแทร็กซับ'}).waitFor({timeout:20000})
    assert.equal(await offers(waiting),0)
    // once the probe ends the panel picks up the job by itself
    await waiting.locator('.card[data-view=preparing]').waitFor({timeout:20000})
    assert.equal(await offers(waiting),0)

    // service gone: the page says so
    server.kill()
    await p2.getByText('เชื่อมต่อ Redub service ไม่ได้').waitFor({timeout:8000})
    assert.match(await p2.locator('#offline').innerText(),/ไม่มี service บนเครื่องนี้/,'local default: no local service hint')
    console.log('PASS library page: cards, pasted links, settings line, remove, retry, context-menu handler, open-library, open clip with late player, panel follows a link job and its library button, offline banner, shared defaults')
  }finally{await ctx.close()}
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{server.kill();fs.rmSync(tmp,{recursive:true,force:true})})
