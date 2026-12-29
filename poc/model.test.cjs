// Model picker: shown only for Gemini, library item per model, remembered choice, unknown library model.
const {chromium} = require('playwright-core')
const {spawn} = require('node:child_process')
const {once} = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const {choose} = require('./testlib.cjs')
const tmp = fs.mkdtempSync('/tmp/redub-model-')
const dir = path.join(tmp,'extension')
const [idA,idB,idC]=['modelaaaaaa','modelbbbbbb','modelcccccc']
const port=18349
process.env.REDUB_LIBRARY=tmp
const lib = require('./library.cjs')
const seed=(id,provider,model,created,text)=>lib.writeJsonAtomic(lib.paths({id,lang:'ja',track:'a.ja',provider,model}).subs,
  {format:1,created,provider,model,hash:'h'+model,rows:[],cues:[[0,4,text]]})
seed(idA,'gemini','gemini-4-carbon-low','2026-12-16T02:00:00Z','คาร์บอน')
seed(idC,'gemini','gemini-9-gone','2026-12-16T02:00:00Z','หายไป')
seed(idC,'local','nllb','2026-12-15T02:00:00Z','ในเครื่อง')
{ // a dub where Edge used the other voice for one line
  const vd=lib.paths({id:idC,lang:'ja',track:'a.ja',provider:'local',model:'nllb',voice:'edge-premwadee'}).voiceDir
  lib.writeJsonAtomic(vd+'/voice.json',{format:1,voice:'edge-premwadee',subsHash:'hnllb',fallbackLines:[],altVoice:'edge-niwat',altVoiceLines:[0],cues:[[0,4,'ในเครื่อง']]})
  fs.writeFileSync(vd+'/0.mp3','x')
}
fs.cpSync(path.join(__dirname,'extension'),dir,{recursive:true})
const m=require('./extension/manifest.json')
m.host_permissions.push('https://www.youtube.com/*')
fs.writeFileSync(dir+'/manifest.json',JSON.stringify(m))
require('./testlib.cjs').patchDefaults(dir,port)
const server=spawn(process.execPath,['service.cjs'],{cwd:__dirname,env:{...process.env,REDUB_PORT:String(port),REDUB_DATA:tmp+'/data',REDUB_KEYS:tmp+'/keys.env',REDUB_DRY:'1'}})
;(async()=>{
  await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('service exited')})])
  const ctx=await chromium.launchPersistentContext('',{headless:true,executablePath:process.env.CHROME,
    args:['--disable-extensions-except='+dir,'--load-extension='+dir, require('./testlib.cjs').OFFLINE]})
  try {
    const worker=ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker')
    const p=await ctx.newPage()
    await p.route('https://www.youtube.com/**',route=>route.request().url().endsWith('.webm') ?
      route.fulfill({path:__dirname+'/clip.webm',contentType:'video/webm'}) :
      route.fulfill({contentType:'text/html',body:'<div id="movie_player" style="position:relative;width:854px;height:480px"><video src="/clip.webm"></video></div><script>document.querySelector("#movie_player").getPlayerResponse=()=>({captions:{playerCaptionsTracklistRenderer:{captionTracks:[{languageCode:"ja",vssId:"a.ja",kind:"asr"}]}}})</script>'}))
    const inject=()=>worker.evaluate(async()=>{
      const [tab]=await chrome.tabs.query({url:'https://www.youtube.com/*'})
      await chrome.scripting.executeScript({target:{tabId:tab.id},files:['i18n.js','panel-view.js','youtube.js']})
    })
    const panel=p.locator('#redub-youtube'), model=panel.locator('#model')
    const saved=async()=>(await worker.evaluate(()=>chrome.storage.local.get('settings'))).settings||{}
    // "ปรับแต่ง" offers "make again" only for a stored result, and names what it was made with
    const stored=()=>panel.locator('#redo').waitFor({timeout:5000})
    const fresh=()=>panel.locator('.menu-body:not(:has(#redo)) [data-menu=translate]').waitFor({timeout:5000})
    const translator=()=>panel.locator('[data-menu=translate] .v').innerText()
    const tune=async()=>{ await panel.locator('.card:not([data-view=""]) #tune').click(); await panel.locator('.menu-body [data-menu=voice]').waitFor() }
    // a user who last asked for subtitles only: stored ones show by themselves
    await worker.evaluate(()=>chrome.storage.local.set({settings:{mode:'sub'}}))
    // (e) library item for carbon-low is pinned, and its row names the model
    await p.goto('https://www.youtube.com/watch?v='+idA); await inject()
    await panel.getByText('ซ่อนซับไทย').waitFor({timeout:5000})
    await tune(); await stored()
    assert.match(await translator(),/เร็วสุด/)
    assert.match(await panel.locator('.menu-body .note-line').last().innerText(),/เร็วสุด/)
    assert.equal(await model.inputValue(),'gemini-4-carbon-low')
    assert.equal((await saved()).model,undefined,'a library model is never saved')
    // (a) the models are offered for Gemini only
    const models=()=>panel.locator('.menu .opt',{hasText:'สมดุล'}).count()
    await panel.locator('[data-menu=translate]').click()
    assert.equal(await models(),1)
    await panel.locator('.menu .opt',{hasText:'ในเครื่อง'}).click()
    assert.equal(await models(),0,'no models for the local translator')
    await panel.locator('#back').click(); await fresh()
    await panel.locator('[data-menu=translate]').click()
    await panel.locator('.menu .opt',{hasText:'Gemini'}).click()
    assert.equal(await models(),1)
    // (b) another model is another item
    await panel.locator('.menu .opt',{hasText:'สมดุล'}).click()
    await panel.locator('#back').click(); await fresh()
    assert.equal((await saved()).model,'gemini-4-neon-medium','the user choice is saved')
    await choose(panel,'#model','gemini-4-carbon-low')
    await stored()
    await panel.locator('#redo').click()
    assert.match(await panel.locator('#redo').innerText(),/เร็วสุด/,'redo confirm names the model')
    // a dub over library subtitles starts a job for the same model
    await panel.locator('#back').click()
    await panel.locator('#generate',{hasText:'พากย์ไทย'}).click()
    await panel.locator('.card[data-view=preparing], .card[data-view=queued]').waitFor({timeout:5000})
    for (let i=0; i<50 && !lib.readJson(path.join(tmp,'queue.json'))?.jobs?.some(j=>j.id===idA); i++) await p.waitForTimeout(100)
    const job=lib.readJson(path.join(tmp,'queue.json')).jobs.find(j=>j.id===idA)
    assert.deepEqual([job.mode,job.provider,job.model],['dub','gemini','gemini-4-carbon-low'])
    // (c) remembered after reload on a clip with no library item
    await p.goto('https://www.youtube.com/watch?v='+idB); await inject()
    await panel.locator('.card[data-view=idle] #generate:enabled').waitFor({timeout:5000})
    assert.equal(await model.inputValue(),'gemini-4-carbon-low')
    // a stored model that is no longer offered falls back to the default, not the first option
    await worker.evaluate(()=>chrome.storage.local.set({settings:{model:'gemini-9-gone'}}))
    await p.goto('https://www.youtube.com/watch?v='+idB); await inject()
    await panel.locator('.card[data-view=key] #generate:enabled').waitFor({timeout:5000})
    assert.equal(await model.inputValue(),'gemini-4-neon-medium')
    // (d) a library model with no option is skipped, the next item is pinned
    await p.goto('https://www.youtube.com/watch?v='+idC); await inject()
    await panel.locator('.card[data-view=done]').waitFor({timeout:5000})
    assert.equal(await panel.locator('#provider').inputValue(),'local')
    await panel.getByText(/นิวัฒน์แทน 1 บรรทัด/).waitFor({timeout:5000})
    console.log('PASS model picker: gemini only, per-model item, saved choice, redo names model, unknown library model skipped, other Edge voice note')
  }finally{await ctx.close()}
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{server.kill();fs.rmSync(tmp,{recursive:true,force:true})})
