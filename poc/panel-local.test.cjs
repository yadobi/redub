// The panel with the engine on this device: a copy without the Thai voice part, the language pack named by
// the first-download card, and a start from outside the panel when the service has no voice list.
const assert = require('node:assert/strict')
const {launch,start,settle,scriptLocal,localVoices,SCENES} = require('./uilab.cjs')
const {replaceOnce,fakePrices,countPrices} = require('./testlib.cjs')

const port = 18460
const view = p => p.locator('#redub-youtube .card').getAttribute('data-view')
const text = (p,selector) => p.locator('#redub-youtube '+selector).textContent()
const button = p => p.locator('#redub-youtube #generate')
const calls = lab => lab.worker.evaluate(() => localCalls.map(call => call.action))
const until = (p,name) => p.locator('#redub-youtube .card[data-view='+name+']').waitFor({timeout:8000})

async function noVoicePart(lab) {
  const missing = localVoices(false,false)
  Object.assign(missing.voices[0],{downloadable:false,runtimeMissing:true})
  const idle = {library:{items:[],jobs:[]},voices:missing,status:{stage:'idle'},captions:{stored:true,events:1},prepare:{langReady:true}}
  await scriptLocal(lab.worker,{...idle,create:{stage:'ready',cues:[[0,4,'สวัสดี',0]],subs:[[0,4,'สวัสดี',0]],covered:[],complete:true}})
  for (const uiLang of ['th','en']) {
    const p = await lab.open({mode:'dub',uiLang})
    await until(p,'novoice')
    const shown = await p.locator('#redub-youtube .main').innerText()
    assert.doesNotMatch(shown,/60 MB|npm|พากย์ไทย\n|Dub in Thai/)
    assert.equal(await p.locator('#redub-youtube #secondary button').count(),0)
    assert.match(await text(p,'#detail'),/npm run runtime/)
    assert.equal(await p.locator('#redub-youtube #detail').isVisible(),false,'the command stays behind "details"')
    if (process.env.REDUB_PAGE_SHOTS) await p.screenshot({path:'shots/final-novoice-'+uiLang+'.png'})
    await p.close()
  }
  // a start from the button in the player or the popup starts nothing
  const p = await lab.open({mode:'dub',uiLang:'th'})
  await until(p,'novoice')
  await p.locator('#redub-youtube').evaluate(host => host.dispatchEvent(new Event('redub-start')))
  await p.waitForTimeout(400)
  assert(!(await calls(lab)).includes('create'))
  // subtitles work
  assert.equal(await button(p).textContent(),'ดูแค่ซับไทย · ฟรี')
  await button(p).click()
  await p.waitForFunction(() => document.querySelector('#redub-subs').shadowRoot.querySelector('p').textContent==='สวัสดี',null,{timeout:8000})
  const create = await lab.worker.evaluate(() => localCalls.find(call => call.action==='create'))
  assert.equal(create.mode,'sub')
  assert.equal(await button(p).textContent(),'ซ่อนซับไทย')
  await p.close()
  console.log('PASS a copy without the voice part says so, offers subtitles and never a dub, a download or a retry')
}

// Japanese is on this computer, English is not. The first answer is about Japanese, before the clip is known.
async function languagePack(lab) {
  await lab.worker.evaluate(voices => {
    globalThis.localEngine ??= redubLocal
    globalThis.asked = []
    globalThis.redubLocal = message => {
      if (message.action==='voices') { asked.push(message.lang); return {...voices,langReady:message.lang==='ja'} }
      if (message.action==='library') return {items:[],jobs:[]}
      if (message.action==='status') return {stage:'idle'}
      return localEngine(message)
    }
  },localVoices(false,true))
  for (const [code,detail] of [['en',/60 MB และชุดภาษาของ Chrome/],['ja',/60 MB ครั้งเดียว/]]) {
    await lab.worker.evaluate(() => { asked.length = 0 })
    const p = await lab.open({mode:'dub',uiLang:'th'},{tracks:[{languageCode:code,vssId:'a.'+code,name:code}]})
    await settle(p)
    await button(p).click()
    await until(p,'first')
    await p.waitForFunction(source => new RegExp(source).test(document.querySelector('#redub-youtube').shadowRoot.querySelector('#view-detail').textContent),detail.source,{timeout:4000})
    assert.deepEqual(await lab.worker.evaluate(() => asked),code==='en' ? ['ja','en'] : ['ja'],'asked again only for another language')
    await p.close()
  }
  console.log('PASS the first-download card is about the language of this clip')
}

// The saved voice is one of the service's own. Without its list only the built-in ones are in the menu.
async function savedVoiceUnknown(lab,svc) {
  await lab.worker.evaluate(async () => {
    await chrome.storage.local.remove('noService')
    await chrome.storage.local.set({serviceKnown:true})
  })
  const created = () => svc.calls.filter(call => call.action==='create')
  const press = async (settings,voices) => {
    svc.setScene({...SCENES.idle,...(voices ? {voices} : {}),create:{stage:'voice',pct:1}})
    svc.calls.length = 0
    const p = await lab.open({mode:'dub',uiLang:'th',...settings})
    await settle(p)
    await p.locator('#redub-youtube').evaluate(host => host.dispatchEvent(new Event('redub-start')))
    await p.waitForTimeout(700)
    const name = await view(p), jobs = created()
    await p.close()
    return {name,voices:jobs.map(job => job.voice)}
  }
  const catalog = require('./voices.cjs').list({},35000,'th')
  assert.deepEqual(await press({voice:'edge-gone'},{voices:[]}),{name:'idle',voices:[]},'no list')
  assert.deepEqual(await press({voice:'edge-gone'},{voices:catalog}),{name:'idle',voices:[]},'a list without the voice')
  assert.deepEqual((await press({voice:'edge-niwat'},{voices:catalog})).voices,['edge-niwat'])
  assert.deepEqual((await press({voice:'edge-niwat'},{voices:[]})).voices,['edge-niwat'],'a built-in voice needs no list')
  console.log('PASS a start from outside the panel never dubs with another voice than the saved one')
}

// The status of this device's engine carries the ratios; the panel reads them by row.
async function slowSentence(lab) {
  await lab.worker.evaluate(() => { globalThis.redubLocal = globalThis.localEngine || redubLocal })
  const audio = require('node:fs').readFileSync(__dirname+'/fixtures/line.mp3').toString('base64')
  const cues = [[0,2,'หนึ่ง',4],[2.8,5,'สอง',9]]
  await scriptLocal(lab.worker,{library:{items:[],jobs:[]},voices:localVoices(true),audio:{audio,mime:'audio/mpeg',speed:1.5},
    status:{stage:'ready',cues,subs:cues,covered:[[0,16]],complete:true,provider:'chrome',created:'2026-12-28T09:00:00.000Z',speeds:{4:1.5,9:3}}})
  const p = await lab.open({mode:'dub',uiLang:'th'})
  await until(p,'done')
  await button(p).click()
  const rateAt = async (time,rate) => p.waitForFunction(([time,rate]) => {
    const v = document.querySelector('video')
    return v.currentTime>time && Math.abs(v.playbackRate-rate)<.01
  },[time,rate],{timeout:8000})
  await rateAt(0,.833)
  await rateAt(2,1)
  await rateAt(2.8,.7)
  await rateAt(5,1)
  await p.close()
  console.log('PASS a sentence that is too long slows the video on this device')
}

// --- voices paid with the viewer's own key ---------------------------------------------------
// The real engine with a fake OpenRouter: every request it would send is counted in the worker, by path.
const LINES = ['こんにちは。','今日はいい天気。','また明日。'].map((text,i) => ({tStartMs:i*3000,dDurationMs:2500,segs:[{utf8:text}]}))
function fakeOpenRouter(dir) {
  fakePrices(dir)
  replaceOnce(dir+'/local/openrouter.js','fetch = root.fetch.bind(root)',`fetch = async (url,{body}) => {
      const speech = url.endsWith('audio/speech'), {input,voice,messages} = JSON.parse(body)
      const n = speech ? Number(sessionStorage.getItem('speech'))+1 : 0
      if (speech) sessionStorage.setItem('speech',n)
      await chrome.runtime.sendMessage({paidCall:{speech,input,voice}})
      if (!speech) {
        const ids = Object.keys(JSON.parse(messages[0].content[0].text.split('INPUT:').at(-1).replace(/^[^{]*/,'')).lines)
        return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(Object.fromEntries(ids.map(id => [id,REDUB_I18N.th['pv.idle']+id])))}}]}))
      }
      if (n===2) await new Promise(resolve => setTimeout(resolve,20000))
      const rate = 24000, bytes = rate*2, wav = new DataView(new ArrayBuffer(44+bytes))
      const tag = (at,text) => [...text].forEach((c,i) => wav.setUint8(at+i,c.charCodeAt(0)))
      tag(0,'RIFF'); wav.setUint32(4,36+bytes,true); tag(8,'WAVEfmt '); wav.setUint32(16,16,true); wav.setUint16(20,1,true)
      wav.setUint16(22,1,true); wav.setUint32(24,rate,true); wav.setUint32(28,rate*2,true); wav.setUint16(32,2,true); wav.setUint16(34,16,true)
      tag(36,'data'); wav.setUint32(40,bytes,true)
      for (let i = 0; i < rate; i++) wav.setInt16(44+i*2,Math.sin(i*440*2*Math.PI/rate)*8000,true)
      return new Response(wav.buffer)
    }`)
  // Piper is not on this device until it was downloaded
  replaceOnce(dir+'/local/offscreen.js','ready:async () => true, size:async () => 0, download:async () => {},',
    'ready:async () => globalThis.testVoice===true, size:async () => 0, download:async () => { globalThis.testVoice = true },')
  // the panel's clock and its frames: testLater moves it on, testHidden holds the frames as a hidden tab does
  replaceOnce(dir+'/youtube.js','Date.now()-pricedAt<PRICE_AGE && Date.now()>=pricedAt','testNow()-pricedAt<PRICE_AGE && testNow()>=pricedAt')
  replaceOnce(dir+'/youtube.js','pricedAt = Date.now()','pricedAt = testNow()')
  replaceOnce(dir+'/youtube.js','const pricesOld = () =>','const testNow = () => Date.now()+(globalThis.testLater || 0)\n  const pricesOld = () =>')
  replaceOnce(dir+'/youtube.js','frame = requestAnimationFrame(tick)','frame = globalThis.testHidden ? (globalThis.testFrame = tick,0) : requestAnimationFrame(tick)')
  replaceOnce(dir+'/youtube.js','  const audio = new Audio()','  const audio = globalThis.testAudio = new Audio()')
}
const setKey = (lab,on) => lab.worker.evaluate(on => new Promise((resolve,reject) => {
  const open = indexedDB.open('redub-secrets',1)
  open.onupgradeneeded = () => open.result.createObjectStore('keys')
  open.onerror = () => reject(open.error)
  open.onsuccess = () => {
    const tx = open.result.transaction('keys','readwrite'), keys = tx.objectStore('keys')
    if (on) keys.put('sk-or-'+'test'.repeat(5),'openrouter')
    else keys.delete('openrouter')
    tx.oncomplete = () => { open.result.close(); resolve() }
  }
}),on)
// answers: scripted ones, by action; change: what to put over the real voices answer.
const watch = (lab,answers={},change=null) => lab.worker.evaluate(([answers,change]) => {
  globalThis.localEngine ??= redubLocal
  if (!globalThis.paidCalls) chrome.runtime.onMessage.addListener(message => { if (message.paidCall) paidCalls.push(message.paidCall) })
  globalThis.paidCalls = []
  globalThis.localCalls = []
  globalThis.answers = answers
  globalThis.change = change
  globalThis.redubLocal = async message => {
    localCalls.push(message)
    if (answers[message.action]) return answers[message.action]
    const answer = await localEngine(message)
    // testLater moves the panel's clock only, so the engine's reading time says nothing here
    if (message.action==='voices') Object.assign(answer,{pricedAt:null},globalThis.change?.answer)
    if (message.action==='voices' && globalThis.change) for (const v of answer.voices) Object.assign(v,v.id==='piper' ? globalThis.change.piper : globalThis.change.paid)
    return answer
  }
},[answers,change])
const sent = (lab,action) => lab.worker.evaluate(action => localCalls.filter(call => call.action===action),action)
const paidCalls = lab => lab.worker.evaluate(() => paidCalls)
const stored = lab => lab.worker.evaluate(async () => (await chrome.storage.local.get('settings')).settings)
const allow = (lab,on) => lab.worker.evaluate(on => { chrome.permissions.contains = async () => on },on)
const wipe = lab => lab.worker.evaluate(() => (globalThis.localEngine || redubLocal)({action:'remove',id:'abcdefghijk'}))
const quiet = (p,id) => p.locator('#redub-youtube #secondary [data-action='+id+']')
const shows = (p,detail) => p.waitForFunction(source => new RegExp(source).test(document.querySelector('#redub-youtube').shadowRoot.querySelector('#view-detail').textContent),detail.source,{timeout:9000})
  .catch(async () => assert.fail('the panel says '+await text(p,'#view-detail')+', not '+detail))
const actions = p => p.locator('#redub-youtube').evaluate(host => [host.shadowRoot.querySelector('#generate'),...host.shadowRoot.querySelectorAll('#secondary button')]
  .map(b => [b.dataset.action,b.querySelector('.words span').textContent.replace(' · ',''),!b.disabled]))
// the whole text of each button, by action
const faces = p => p.locator('#redub-youtube').evaluate(host => Object.fromEntries([host.shadowRoot.querySelector('#generate'),...host.shadowRoot.querySelectorAll('#secondary button')]
  .map(b => [b.dataset.action,b.textContent])))
const sounding = async (lab,why) => {
  for (let i = 0; i < 100; i++) {
    const on = await lab.worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({active:true,url:'https://www.youtube.com/watch?*'})
      const [{result}] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:() => !testAudio.paused && testAudio.currentTime>0})
      return result
    })
    if (on) return
    await new Promise(resolve => setTimeout(resolve,80))
  }
  assert.fail(why)
}
const reopen = async (lab,p) => {
  await p.reload()
  await lab.worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({active:true,url:'https://www.youtube.com/*'})
    await openPanel(tab.id)
  })
  await settle(p)
}
const PRICE = /^เสียง\u00a0\$0\.\d\d \+ แปล\u00a0\$0\.01$/
// the number on a button, and what the line above adds up to: the same
const dollars = async (p,id='start') => {
  const cents = text => [...text.matchAll(/\$(\d+)\.(\d\d)/g)].reduce((sum,[,d,c]) => sum+100*d+Number(c),0)
  const on = cents((await faces(p))[id])
  assert.equal(cents(await text(p,'#view-detail')),on,'the parts add up to the number on the button')
  return on/100
}
const priceCalls = lab => lab.worker.evaluate(() => priceCalls)

// A dub with the default better voice: priced, stopped, gone on with after a reload, played without the key.
async function geminiDub(lab) {
  await setKey(lab,true)
  await allow(lab,true)
  await watch(lab)
  let p = await lab.open({mode:'dub',localVoice:'',voice:'edge-niwat'},{captions:LINES})
  await settle(p)
  await shows(p,PRICE)
  assert.deepEqual(await actions(p),[['start','พากย์ไทย',true],['subs','ดูแค่ซับไทย',true]])
  const asked = (await sent(lab,'voices')).at(-1)
  assert.equal(Math.round(asked.duration),16,'the engine is told how long the clip is')
  const shown = await dollars(p)
  await button(p).click()
  await sounding(lab,'the first sentence plays, without a download card')
  const [create] = await sent(lab,'create')
  assert.deepEqual([create.provider,create.voice,create.mode,create.acceptedUsd,Math.round(create.duration)],
    ['openrouter','gemini-lite-zephyr','dub',shown,16])
  await quiet(p,'stop').click()
  await until(p,'playing')
  await button(p).click()
  await until(p,'partial')
  // the price of going on is the new one without a reload
  await quiet(p,'continue').locator('.price',{hasText:'≈ $0.01'}).waitFor({timeout:4000})
    .catch(async () => assert.fail('after stopping: '+JSON.stringify(await actions(p))))
  await shows(p,/เสียง\u00a0\$0\.01$/)
  const first = (await paidCalls(lab)).filter(call => call.speech)
  assert(first.length>=2 && first.every(call => call.voice==='Zephyr'))
  // the worker finds this panel by the names the engine gives, also while no model was asked for
  const [{name,parts}] = (await lab.worker.evaluate(() => localEngine({action:'library',id:'abcdefghijk'}))).items
  assert.deepEqual(await p.locator('#redub-youtube').evaluate(host => [host.dataset.part,host.dataset.voice]),[name,parts[0].voice])

  // another voice is chosen for new jobs meanwhile: this dub goes on with its own
  await lab.worker.evaluate(async () => {
    const {settings} = await chrome.storage.local.get('settings')
    await chrome.storage.local.set({settings:{...settings,localVoice:'gemini-flash-orus'}})
  })
  await watch(lab)
  await reopen(lab,p)
  await until(p,'partial')
  await shows(p,/เสียง\u00a0\$0\.01$/)   // what is left, and nothing to translate
  const again = await dollars(p,'continue')
  await quiet(p,'continue').click()
  await sounding(lab,'the rest plays')
  await until(p,'playing')
  await p.waitForFunction(() => !document.querySelector('#redub-youtube').shadowRoot.querySelector('[data-action=stop]'),null,{timeout:9000})
  const [more] = await sent(lab,'create')
  assert.deepEqual([more.voice,more.provider,more.acceptedUsd],['gemini-lite-zephyr','openrouter',again])
  const calls = await paidCalls(lab)
  assert.equal(calls.filter(call => !call.speech).length,0,'nothing is translated again')
  // the second one was cut off by the stop; the third was made beside it, unless the stop came first
  const missing = first.length===3 ? [first[1].input] : [first[1].input,'ฟังคลิปนี้เป็นภาษาไทย2']
  assert.deepEqual(calls.map(call => [call.voice,call.input]).sort(),missing.map(input => ['Zephyr',input]).sort(),'only what was missing')
  await p.close()

  // the key is removed, the permission withdrawn, and this copy has no runtime folder: it plays
  await setKey(lab,false)
  await allow(lab,false)
  await watch(lab,{},{piper:{ready:false,downloadable:false,runtimeMissing:true}})
  p = await lab.open({mode:'dub',localVoice:'gemini-flash-orus'},{captions:LINES})
  await until(p,'done')
  await button(p).click()
  await sounding(lab,'a finished dub needs no key')
  await p.close()
  await watch(lab)
  p = await lab.open({mode:'dub',localVoice:'gemini-flash-orus'},{captions:LINES})
  await until(p,'done')
  await quiet(p,'redo').click()
  assert.deepEqual((await actions(p)).map(a => a[0]),['subs','basic','back'],'without a key nothing that costs money is offered')
  await button(p).click()
  await p.waitForFunction(() => document.querySelector('#redub-subs').shadowRoot.querySelector('p').textContent,null,{timeout:8000})
  const [subs] = await sent(lab,'create')
  assert.deepEqual([subs.mode,subs.provider,'acceptedUsd' in subs],['sub','openrouter',false],'its subtitles are opened, not bought')
  assert.deepEqual(await paidCalls(lab),[])
  await p.close()
  assert.equal((await stored(lab)).localVoice,'gemini-flash-orus','the choice waits for a key')
  await wipe(lab)
  console.log('PASS a Gemini dub: price, own voice after a reload, only what is missing, and it plays without the key')
}

async function withoutKey(lab) {
  await setKey(lab,false)
  await allow(lab,false)
  await watch(lab)
  // a better voice without a key counts as no choice
  let p = await lab.open({mode:'dub',localVoice:'gemini-lite-kore',voice:'edge-niwat'},{captions:LINES})
  await settle(p)
  assert.equal(await text(p,'#view-detail'),'ฟรี ทำในเครื่องนี้')
  assert.deepEqual(await actions(p),[['subs','ดูซับไทย',true],['basic','พากย์ด้วยเสียงพื้นฐาน',true]])
  const voicePage = async () => {
    await p.locator('#redub-youtube #tune').click()
    await p.locator('#redub-youtube [data-menu=voice]').click()
  }
  await voicePage()
  const menu = () => p.locator('#redub-youtube .menu-body').innerText()
  assert.match(await menu(),/เสียงพื้นฐาน[^]*อยากได้เสียงดีกว่านี้\?/)
  assert.doesNotMatch(await menu(),/Gemini|\$|Piper/)
  await lab.worker.evaluate(() => { globalThis.optionsOpened = 0; globalThis.redubOpenOptions = async () => { optionsOpened++ } })
  await p.locator('#redub-youtube #better').click()
  await p.waitForTimeout(300)
  assert.equal(await lab.worker.evaluate(() => optionsOpened),1)
  // the key arrives while the settings page is open
  const comeBack = async () => {
    await setKey(lab,true)
    await p.locator('#redub-youtube #back').click()
    await p.locator('#redub-youtube #back').click()
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  }
  await comeBack()
  await shows(p,PRICE)
  assert.match(await p.locator('#redub-youtube #voice').inputValue(),/^gemini-lite-kore$/)
  await setKey(lab,false)
  await p.close()

  // subtitles are free, made by Chrome
  p = await lab.open({mode:'dub',localVoice:''},{captions:LINES})
  await settle(p)
  await button(p).click()
  await p.waitForFunction(() => document.querySelector('#redub-subs').shadowRoot.querySelector('p').textContent,null,{timeout:8000})
  let [create] = await sent(lab,'create')
  assert.deepEqual([create.provider,create.mode,'acceptedUsd' in create],['chrome','sub',false])
  await until(p,'idle')
  assert.deepEqual((await actions(p)).map(a => a[1]),['ซ่อนซับไทย','พากย์ด้วยเสียงพื้นฐาน'])
  // a key that arrives while the subtitles are on makes the better voice the offer, and leaves them on
  await voicePage()
  await p.locator('#redub-youtube #better').click()
  await comeBack()
  await shows(p,PRICE)
  assert.deepEqual((await actions(p)).map(a => a[1]),['พากย์ไทย','ซ่อนซับไทย'])
  await setKey(lab,false)
  await p.close()
  // the same while a job runs: the offer changes when the job ends
  await watch(lab,{status:{stage:'idle'}})
  p = await lab.open({mode:'dub',localVoice:''},{captions:LINES})
  await settle(p)
  await voicePage()
  await p.locator('#redub-youtube #better').click()
  await p.locator('#redub-youtube #back').click()
  await p.locator('#redub-youtube #back').click()
  await lab.worker.evaluate(() => { answers.create = answers.status = {stage:'translate',pct:1} })
  await button(p).click()
  await until(p,'preparing')
  await setKey(lab,true)
  await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await p.waitForTimeout(300)
  const line = [[0,4,'หนึ่ง',0]]
  await lab.worker.evaluate(line => { answers.status = {stage:'ready',cues:line,subs:line,covered:[[0,16]],complete:true} },line)
  await shows(p,PRICE)
  await setKey(lab,false)
  await p.close()
  await watch(lab)
  p = await lab.open({mode:'dub',localVoice:''},{captions:LINES})
  await settle(p)
  await watch(lab)
  // the basic voice: chosen once, its 60 MB asked about once
  await quiet(p,'basic').click()
  await until(p,'first')
  assert.match(await text(p,'#view-detail'),/60 MB/)
  assert.equal((await sent(lab,'create')).length,0,'nothing is made before the answer')
  await button(p).click()
  await sounding(lab,'the basic voice plays')
  const settings = await stored(lab)
  assert.equal(settings.localVoice,'piper')
  await p.close()
  await wipe(lab)
  await watch(lab)
  p = await lab.open({mode:'dub',localVoice:'piper',voice:'edge-niwat'},{captions:LINES})
  await settle(p)
  assert.equal(await text(p,'#view-detail'),'เสียงพื้นฐาน ฟรี')
  assert.deepEqual((await actions(p)).map(a => a[0]),['start','subs'])
  await button(p).click()
  await sounding(lab,'no second card')
  ;[create] = await sent(lab,'create')
  assert.deepEqual([create.provider,create.voice,'acceptedUsd' in create],['chrome','piper',false])
  await p.close()
  assert.deepEqual(await paidCalls(lab),[])
  assert.deepEqual(await priceCalls(lab),[],'no permission: no price list, also while a key is saved')
  await wipe(lab)
  console.log('PASS without a key: free subtitles first, the basic voice by choice, a better one behind a key')
}

async function choices(lab) {
  await setKey(lab,true)
  await allow(lab,true)
  await watch(lab,{status:{stage:'idle'}})
  const p = await lab.open({mode:'dub',localVoice:'',voice:'edge-niwat'},{captions:LINES})
  await settle(p)
  await shows(p,PRICE)
  const row = name => p.locator('#redub-youtube [data-menu='+name+']')
  const opt = name => p.locator('#redub-youtube .menu .opt',{hasText:name})
  await p.locator('#redub-youtube #tune').click()
  await row('voice').click()
  assert.equal(await p.locator('#redub-youtube .menu .opt').count(),9)
  assert.match(await opt('Lite • Kore').innerText(),/≈ \$0\.\d\d/)
  // this browser is in English and the panel in Thai: the names follow the panel
  assert.match(await opt('Lite • Kore').innerText(),/หญิง/)
  assert.doesNotMatch(await opt('เสียงพื้นฐาน').innerText(),/\$/)
  assert.equal(await p.locator('#redub-youtube #better').count(),0)
  await opt('Flash • Kore').click()
  await p.waitForTimeout(500)
  let settings = await stored(lab)
  assert.deepEqual([settings.localVoice,settings.voice],['gemini-flash-kore','edge-niwat'],'the voice of the service is another choice')
  await p.locator('#redub-youtube #back').click()
  await row('translate').click()
  assert.match(await p.locator('#redub-youtube .menu-body').innerText(),/OpenRouter/)
  assert.doesNotMatch(await p.locator('#redub-youtube .menu-body').innerText(),/Chrome/)
  await p.locator('#redub-youtube #back').click()
  await row('voice').click()
  await opt('เสียงพื้นฐาน').click()
  await p.locator('#redub-youtube #back').click()
  await row('translate').click()
  assert.match(await p.locator('#redub-youtube .menu-body').innerText(),/Chrome/)
  assert.doesNotMatch(await p.locator('#redub-youtube .menu-body').innerText(),/OpenRouter/)
  await p.locator('#redub-youtube #back').click()
  await p.locator('#redub-youtube #back').click()
  await shows(p,/^เสียงพื้นฐาน ฟรี$/)
  // jobs for the service never see the choice made for this device
  assert.equal((await lab.worker.evaluate(s => redubJobSettings(s),{voice:'edge-niwat',localVoice:'gemini-lite-kore'})).voice,'edge-niwat')
  await p.close()
  // the names of the voices follow the language of the panel
  const en = await lab.open({mode:'dub',localVoice:'',uiLang:'en'},{captions:LINES})
  await settle(en)
  await shows(en,/^Voice\u00a0\$/)
  await en.locator('#redub-youtube #tune').click()
  await en.locator('#redub-youtube [data-menu=voice]').click()
  const names = await en.locator('#redub-youtube .menu-body').innerText()
  assert.match(names,/\(female\)/)
  assert.doesNotMatch(names,/หญิง|ชาย/)
  await en.close()
  console.log('PASS the voices of this device, their prices, and where the text goes')
}

// Scripted answers: prices and failures that the real engine gives rarely.
async function prices(lab) {
  await setKey(lab,true)
  await allow(lab,true)
  const cues = [[0,4,'หนึ่ง',0],[4,8,'สอง',1]]
  const base = {library:{items:[],jobs:[]},status:{stage:'idle'},prepare:{langReady:true},captions:{stored:true}}
  const paid = (usd,redoUsd=usd,skippedUsd=null) => ({paid:{usd,redoUsd,skippedUsd}})
  const open = async (answers,change,settings={}) => {
    await watch(lab,{...base,...answers},change)
    const p = await lab.open({mode:'dub',localVoice:'',...settings})
    await settle(p)
    return p
  }
  const update = (answers,change) => lab.worker.evaluate(([answers,change]) => { Object.assign(globalThis.answers,answers); Object.assign(globalThis.change,change) },[answers,change])

  // no price: said so, never $0.00, and nothing can be pressed
  let p = await open({},{...paid(null,null),answer:{translateUsd:null}})
  await shows(p,/^$/)
  assert.deepEqual(await faces(p),{start:'พากย์ไทย · กำลังคิดราคา',subs:'ดูแค่ซับไทย · กำลังคิดราคา'})
  assert.deepEqual((await actions(p)).map(a => [a[0],a[2]]),[['start',false],['subs',false]])
  await p.locator('#redub-youtube #tune').click()
  await p.locator('#redub-youtube [data-menu=voice]').click()
  assert.doesNotMatch(await p.locator('#redub-youtube .menu-body').innerText(),/\$/)
  await update({},{...paid(.2),answer:{}})
  await p.locator('#redub-youtube #back').click()
  await p.locator('#redub-youtube #back').click()
  await shows(p,/\$0\.20/)
  assert((await actions(p)).every(a => a[2]),'the price is asked for again by itself')
  await p.close()

  // the price moved: the new one is shown and waits for a press
  p = await open({create:{stage:'error',pct:0,failure:{code:'price'}}},paid(.2))
  await shows(p,/\$0\.20/)
  await update({},paid(.35))
  await button(p).click()
  await shows(p,/^ราคาเปลี่ยนแล้ว · เสียง\u00a0\$0\.35 \+ แปล\u00a0\$0\.01$/)
  await p.waitForTimeout(700)
  assert.deepEqual((await sent(lab,'create')).map(call => call.acceptedUsd),[.21],'never by itself')
  await update({create:{stage:'voice',pct:1},status:{stage:'voice',pct:1}},{})
  await button(p).click()
  await until(p,'preparing')
  assert.deepEqual((await sent(lab,'create')).map(call => call.acceptedUsd),[.21,.36])
  await p.close()

  // making it again and the skipped sentences have prices of their own
  const done = {stage:'ready',cues,subs:cues,covered:[[0,16]],complete:true,provider:'openrouter',created:'2026-12-28T09:00:00.000Z',skipped:2}
  const items = [{source:'local',lang:'ja',track:'a.ja',provider:'openrouter',model:'google/gemini-3.8-flash',voices:['gemini-lite-kore'],rangeVoices:[]}]
  const made = {library:{items,jobs:[]},status:done,create:{stage:'voice',pct:1,cues,subs:cues,covered:[[0,16]]}}
  p = await open(made,paid(.2,.44,.03))
  await shows(p,/^ข้าม 2 ประโยค$/)
  assert.equal((await faces(p)).retrySkipped,'ลองประโยคที่ข้าม · ≈ $0.03')
  assert.deepEqual((await actions(p)).map(a => a[1]),['เล่นเสียงไทย','ลองประโยคที่ข้าม','พากย์ช่วงอื่นหรือทำใหม่'])
  await quiet(p,'retrySkipped').click()
  await p.waitForTimeout(300)
  let [create] = await sent(lab,'create')
  assert.deepEqual([create.retrySkipped,create.acceptedUsd,create.force,create.voice,create.model],[true,.03,undefined,'gemini-lite-kore','google/gemini-3.8-flash'])
  await p.close()
  p = await open(made,paid(.2,.44,.03))
  await shows(p,/^ข้าม 2 ประโยค$/)
  await quiet(p,'redo').click()
  await shows(p,/\$0\.44/)
  await button(p).click()
  await p.waitForTimeout(300)
  ;[create] = await sent(lab,'create')
  assert.deepEqual([create.force,create.acceptedUsd],[true,.45])
  await p.close()

  // a second try at the skipped sentences that fails says so in its own words
  p = await open({...made,create:{...done,lastError:'voice',failure:{code:'provider'}}},paid(.2,.44,.03))
  await shows(p,/^ข้าม 2 ประโยค$/)
  await quiet(p,'retrySkipped').click()
  await shows(p,/^ลองล่าสุดไม่สำเร็จ · OpenRouter ไม่ตอบ/)
  assert.equal(await text(p,'#fbtext'),'','said once')
  await p.close()

  // so does a redo, with the button that helps; trying again is the same job at its own price
  for (const [code,id] of [['credit','credits'],['key-bad','settings'],['provider','retry']]) {
    p = await open({...made,status:{...done,skipped:0},create:{...done,skipped:0,lastError:'voice',failure:{code}}},paid(.2,.44,null))
    await quiet(p,'redo').click()
    await shows(p,/\$0\.44/)
    await button(p).click()
    await shows(p,/^ลองล่าสุดไม่สำเร็จ · /)
    assert.equal(await quiet(p,id).count(),1,code)
    if (id==='retry') {
      await quiet(p,'retry').locator('.price',{hasText:'≈ $0.45'}).waitFor({timeout:4000})
      assert.equal((await faces(p)).retry,'ลองอีกครั้ง · ≈ $0.45')
      await quiet(p,'retry').click()
      await p.waitForTimeout(300)
      assert.deepEqual((await sent(lab,'create')).map(call => [call.force,call.acceptedUsd]),[[true,.45],[true,.45]])
    }
    await p.close()
  }

  // a paid job that has no finished sentence yet is shown before an older basic dub, and can be stopped
  const older = {...items[0],provider:'chrome',model:'chrome',voices:['piper']}
  const running = {key:'k',id:'abcdefghijk',source:'local',stage:'voice',pct:10,mode:'dub',lang:'ja',track:'a.ja',provider:'openrouter',
    model:'google/gemini-3.8-flash',voice:'gemini-lite-kore',position:null}
  for (const [job,name] of [[running,'preparing'],[{...running,stage:'error'},'done']]) {
    p = await open({library:{items:[older],jobs:[job]},status:job===running ? {stage:'voice',pct:10,covered:[]} : {...done,skipped:0},stop:{stage:'idle'}},paid(.2))
    await until(p,name)
    const status = (await sent(lab,'status')).at(-1)
    assert.deepEqual([status.provider,status.voice],job===running ? ['openrouter','gemini-lite-kore'] : ['chrome','piper'])
    if (job===running) {
      await button(p).click()
      await p.waitForTimeout(300)
      assert.equal((await sent(lab,'stop'))[0].voice,'gemini-lite-kore')
    }
    await p.close()
  }

  // the voice page shows what the main screen shows: the price of making it again
  p = await open({...made,status:{...done,skipped:0},create:{stage:'error',pct:0,failure:{code:'provider'}}},paid(.2,.44,null))
  await quiet(p,'redo').click()
  await shows(p,/\$0\.44/)
  await button(p).click()
  await until(p,'error')
  await shows(p,/\$0\.44/)
  await p.locator('#redub-youtube #tune').click({timeout:3000}).catch(() => assert.fail('no way to the voice page during a redo'))
  await p.locator('#redub-youtube [data-menu=voice]').click()
  const page = await p.locator('#redub-youtube .menu-body').innerText()
  assert.match(page,/\$0\.44/)
  assert.doesNotMatch(page,/\$0\.20/)
  await p.close()

  // a dub made with a voice that is gone from the list never borrows the price of another one
  const gone = [{...items[0],voices:['gemini-lite-gone']}]
  p = await open({...made,library:{items:gone,jobs:[]},status:{...done,stage:'idle',complete:false,covered:[[0,8]],skipped:0}},paid(.2))
  await until(p,'partial')
  assert.equal((await faces(p)).continue,'พากย์ต่อ · กำลังคิดราคา')
  assert.deepEqual((await actions(p)).map(a => [a[0],a[2]]),[['play',true],['continue',false],['again',true]])
  await p.close()

  // a Thai clip is not translated: no price for that, and its subtitles are free
  await watch(lab,{...base,create:{stage:'translate',pct:1}},paid(.2))
  p = await lab.open({mode:'dub',localVoice:''},{tracks:[{languageCode:'th',vssId:'.th',name:'ไทย'}]})
  await settle(p)
  await shows(p,/^เสียง\u00a0\$0\.20$/)
  await quiet(p,'subs').click()
  await p.waitForTimeout(300)
  ;[create] = await sent(lab,'create')
  assert.deepEqual([create.lang,create.provider,'acceptedUsd' in create],['th','chrome',false])
  await p.close()

  // going on where nothing is left to pay for: free on the button, and the press accepts that
  await watch(lab,{...base,library:{items:[{...items[0],lang:'th',track:'.th'}],jobs:[]},create:{stage:'voice',pct:1},
    status:{...done,stage:'idle',complete:false,covered:[[0,8]],skipped:0}},paid(0,.44))
  p = await lab.open({mode:'dub',localVoice:''},{tracks:[{languageCode:'th',vssId:'.th',name:'ไทย'}]})
  await until(p,'partial')
  await quiet(p,'continue').locator('.price',{hasText:'ฟรี'}).waitFor()
  await quiet(p,'continue').click()
  await p.waitForTimeout(300)
  ;[create] = await sent(lab,'create')
  assert.deepEqual([create.provider,create.acceptedUsd],['openrouter',0])
  await p.close()

  // however a job ends, the price is asked for again, and the old one is on no button meanwhile
  const half = {...done,stage:'idle',complete:false,covered:[[0,8]],skipped:0}, working = {...half,stage:'voice',pct:20}
  const price = () => p.locator('#redub-youtube [data-action=continue] .price')
  const ends = {
    stopped:{press:true,status:working,stop:half},
    'stopped in the queue':{press:true,status:{...half,stage:'queued'},stop:half},
    finished:{status:half},
    failed:{status:{...half,stage:'error',failedAt:'voice',failure:{code:'credit'}},id:'retry'},
    'gone while the connection was lost':{lost:true,status:half},
  }
  for (const [name,{press,lost,id='continue',...to}] of Object.entries(ends)) {
    p = await open({library:{items,jobs:[]},status:half,create:press ? to.status : working},paid(.2))
    await price().filter({hasText:'≈ $0.21'}).waitFor()
    await quiet(p,'continue').click()
    // the finished part may play meanwhile: the buttons are looked at without it
    const mute = p.locator('#redub-youtube [data-action=mute]')
    await mute.click()
    await until(p,to.status.stage==='queued' ? 'queued' : 'preparing')
    await lab.worker.evaluate(() => { change.paid = {usd:null,redoUsd:null,skippedUsd:null} })
    if (press) {
      await update(to,{})
      await p.locator('#redub-youtube [data-action=stop], #redub-youtube [data-action=cancel]').click()
    } else {
      if (lost) {
        await update({status:{stage:'offline'}},{})
        await p.locator('#redub-youtube .card[data-view=error]').waitFor({timeout:9000})
      }
      await update(to,{})
    }
    const next = p.locator('#redub-youtube [data-action='+id+']')
    await next.locator('.price',{hasText:'กำลังคิดราคา'}).waitFor({timeout:12000}).catch(async () => assert.fail(name+': '+JSON.stringify(await actions(p))))
    await update({create:working},paid(.05))
    await next.locator('.price',{hasText:'≈ $0.06'}).waitFor({timeout:9000}).catch(async () => assert.fail(name+': '+JSON.stringify(await actions(p))))
    await next.click()
    await p.waitForTimeout(300)
    assert.deepEqual((await sent(lab,'create')).map(call => call.acceptedUsd),[.21,.06],name)
    await p.close()
  }

  // another tab made more of it: seen when this panel looks again
  p = await open({library:{items,jobs:[]},status:half},paid(.2))
  await price().filter({hasText:'≈ $0.21'}).waitFor()
  await update({status:{...half,covered:[[0,12]]}},paid(.05))
  await lab.worker.evaluate(() => { for (const port of [...localPanels]) { localPanels.delete(port); port.disconnect() } })
  await price().filter({hasText:'≈ $0.06'}).waitFor({timeout:6000}).catch(async () => assert.fail('another tab: '+JSON.stringify(await actions(p))))
  await p.close()

  // the same when the viewer comes back to this tab
  p = await open({library:{items,jobs:[]},status:half},paid(.2))
  await price().filter({hasText:'≈ $0.21'}).waitFor()
  await update({status:{...half,covered:[[0,12]]}},paid(.05))
  await p.evaluate(() => window.dispatchEvent(new Event('focus')))
  await price().filter({hasText:'≈ $0.06'}).waitFor({timeout:6000}).catch(async () => assert.fail('back in this tab: '+JSON.stringify(await actions(p))))
  await p.close()

  // subtitles alone, translated with the key; a failure keeps them at their own price
  p = await open({create:{stage:'error',pct:0,failedAt:'translate',failure:{code:'provider'},covered:[]}},paid(.2))
  await shows(p,/\$0\.20/)
  await quiet(p,'subs').click()
  await shows(p,/^OpenRouter ไม่ตอบ ส่วนที่เสร็จยังอยู่ · แปล\u00a0\$0\.01$/)
  ;[create] = await sent(lab,'create')
  assert.deepEqual([create.mode,create.provider,create.acceptedUsd],['sub','openrouter',.01])
  await p.close()

  // what the finished part is stays when the next job is refused
  const part = {...done,stage:'idle',complete:false,covered:[[0,8]],skipped:0}
  for (const [code,primary] of [['key-bad','settings'],['credit','credits'],['key-permission','settings']]) {
    p = await open({library:{items,jobs:[]},status:part,create:{stage:'error',pct:0,failure:{code}}},paid(.2))
    await until(p,'partial')
    await shows(p,/\$0\.20/)
    await quiet(p,'continue').click()
    await until(p,'error')
    assert.equal((await actions(p))[0][0],primary)
    if (code!=='credit') assert.equal(await quiet(p,'play').count(),1,'the finished part can still be played')
    await p.close()
  }
  console.log('PASS prices: none, changed, again, skipped and subtitles, each accepted as shown')
}

// Every button that starts work, with five different prices at hand: the number on it is the one it accepts.
const CUES = [[0,4,'หนึ่ง',0],[4,8,'สอง',1]]
const DONE = {stage:'ready',cues:CUES,subs:CUES,covered:[[0,16]],complete:true,provider:'openrouter',created:'2026-12-28T09:00:00.000Z'}
const PART = {...DONE,stage:'idle',complete:false,covered:[[0,8]]}
const ITEM = {source:'local',lang:'ja',track:'a.ja',provider:'openrouter',model:'google/gemini-3.8-flash',voices:['gemini-lite-kore'],rangeVoices:[]}
const DIFFERENT = {paid:{usd:.2,redoUsd:.44,skippedUsd:.03},answer:{translateUsd:.05,redoTranslateUsd:.07}}
const HIGHER = {paid:{usd:.3,redoUsd:.64,skippedUsd:.06},answer:{translateUsd:.09,redoTranslateUsd:.12}}
const jobSent = ({mode,force,retrySkipped,from,to,range,voice,provider,model}) => JSON.parse(JSON.stringify({mode,force,retrySkipped,from,to,range,voice,provider,model}))
// name, what is stored, the presses before, the button, the job, its price and that price after a rise
const again = async p => { await openTune(p); await tuneRow(p,'again').click() }
const KINDS = [
  ['dub',{},null,'start',{mode:'dub'},.25,.39],
  ['first subtitles',{},null,'subs',{mode:'sub'},.05,.09],
  ['continue',{status:PART,items:[ITEM]},null,'continue',{mode:'dub'},.25,.39],
  ['dub again',{status:DONE,items:[ITEM]},again,'start',{mode:'dub',force:true},.51,.76],
  ['skipped sentences',{status:{...DONE,skipped:2},items:[ITEM]},null,'retrySkipped',{mode:'dub',retrySkipped:true},.03,.06],
  ['subtitles again',{status:DONE,items:[{...ITEM,voices:[]}],mode:'sub'},again,'resub',{mode:'sub',force:true},.07,.12],
  ['a part',{long:true},null,'start',{mode:'dub',range:{from:0,to:540}},.25,.39],
]
const openKind = async (lab,{status={stage:'idle'},items=[],mode='dub',long,uiLang='th'},create,change=DIFFERENT) => {
  await setKey(lab,true)
  await allow(lab,true)
  await watch(lab,{library:{items,jobs:[]},prepare:{langReady:true},captions:{stored:true},status,create},change)
  const p = await lab.open({mode,uiLang,localVoice:'gemini-lite-kore'},long ? {unloaded:true,length:2460} : {})
  await settle(p)
  return p
}
const face = (p,id,want) => settled(async () => (await faces(p))[id]?.split(' · ').at(-1),want,id)
const REFUSED = {stage:'error',pct:0,failure:{code:'price'}}
async function eachPrice(lab) {
  for (const [name,state,before,id,job,usd] of KINDS) {
    const p = await openKind(lab,state,{stage:'voice',pct:1})
    await before?.(p)
    await face(p,id,'≈ $'+usd.toFixed(2))
    await p.locator(HOST+' button[data-action='+id+']').click()
    await settled(async () => (await sent(lab,'create')).map(c => c.acceptedUsd),[usd],name)
    const {mode,force,retrySkipped,range} = jobSent((await sent(lab,'create'))[0])
    assert.deepEqual(JSON.parse(JSON.stringify({mode,force,retrySkipped,range})),job,name)
    await p.close()
  }
  // two buttons of one view, each with its own price: subtitles beside a dub that is made again
  let p = await openKind(lab,{status:PART,items:[ITEM]},{stage:'translate',pct:1})
  await again(p)
  await face(p,'start','≈ $0.51')
  await face(p,'subs','≈ $0.05')
  await quiet(p,'subs').click()
  await settled(async () => (await sent(lab,'create')).map(c => [c.mode,c.force ?? false,c.acceptedUsd]),[['sub',false,.05]],'subtitles beside a redo')
  await p.close()
  // trying a failed job again
  for (const [sub,usd] of [[false,.25],[true,.05]]) {
    p = await openKind(lab,{},{stage:'error',pct:0,failedAt:'translate',failure:{code:'provider'}})
    await face(p,'start','≈ $0.25')
    await (sub ? quiet(p,'subs') : button(p)).click()
    await until(p,'error')
    await face(p,'retry','≈ $'+usd.toFixed(2))
    await button(p).click()
    await settled(async () => (await sent(lab,'create')).map(c => c.acceptedUsd),[usd,usd],'retry')
    await p.close()
  }
  // a picked part that is finished only plays: it costs nothing and sends nothing
  p = await openKind(lab,{status:PART,items:[ITEM]},{stage:'voice',pct:1})
  await openTune(p)
  await p.locator(HOST+' #pick-range').click()
  await p.locator(HOST+' #range-from').fill('0:00')
  await p.locator(HOST+' #range-to').fill('0:08')
  await face(p,'start','ฟรี')
  await button(p).click()
  await until(p,'playing')
  assert.equal((await sent(lab,'create')).length,0)
  await p.close()
  // the name a screen reader says has the price, and a button that waits again leaves the focus in the panel
  p = await openKind(lab,{},{stage:'voice',pct:1})
  await p.getByRole('button',{name:'พากย์ไทย · ≈ $0.25',exact:true}).waitFor({timeout:4000})
  await p.getByRole('button',{name:'ดูแค่ซับไทย · ≈ $0.05',exact:true}).focus()
  await lab.worker.evaluate(higher => { globalThis.change = higher },HIGHER)
  await later(lab,3600001)
  await face(p,'subs','≈ $0.09')
  assert.equal(await p.locator(HOST).evaluate(host => host.shadowRoot.activeElement?.id),'close')
  await p.close()
  console.log('PASS every button that starts work carries its own price, and accepts that number')
}

// The price rises, the press is refused: the main button is the same request at its new price.
async function priceRises(lab) {
  for (const late of [false,true]) for (const [name,state,before,id,,usd,higher] of KINDS) {
    // late: refused when its turn came. What was finished before is then ready, with the reason beside it.
    const kept = late && state.status===undefined ? REFUSED : {...(state.status || {}),...(state.status?.stage==='ready' ? {lastError:'captions'} : REFUSED),failure:{code:'price'}}
    const p = await openKind(lab,state,late ? {stage:'queued',pct:0} : REFUSED)
    await before?.(p)
    await face(p,id,'≈ $'+usd.toFixed(2))
    await lab.worker.evaluate(([higher,status]) => { globalThis.change = higher; if (status) answers.status = status },[HIGHER,late ? kept : null])
    await p.locator(HOST+' button[data-action='+id+']').click()
    await until(p,'repriced')
    const same = id==='continue' ? 'start' : id
    await face(p,same,'≈ $'+higher.toFixed(2))
    const [main,...others] = await actions(p)
    assert.deepEqual([main[0],main[2]],[same,true],name)
    if (state.mode==='sub' || id==='subs') assert(!others.some(a => ['start','continue'].includes(a[0])),name+': no dub instead')
    assert.equal((await sent(lab,'create')).length,1,name+': never by itself')
    await lab.worker.evaluate(() => { answers.create = answers.status = {stage:'translate',pct:1} })
    await button(p).click()
    await settled(async () => (await sent(lab,'create')).map(c => c.acceptedUsd),[usd,higher],name)
    const [first,second] = await sent(lab,'create')
    assert.deepEqual(jobSent(second),jobSent(first),name+': the same request')
    await p.close()
  }
  // the same after a reload, when only this device's answer knows what was refused
  for (const [name,state,,id,job,,higher] of KINDS.filter(kind => kind[4].force || kind[4].retrySkipped)) {
    const p = await openKind(lab,{...state,status:{...state.status,lastError:'captions',failure:{code:'price'},force:job.force,retrySkipped:job.retrySkipped}},
      {stage:'translate',pct:1},HIGHER)
    await until(p,'repriced')
    await face(p,id,'≈ $'+higher.toFixed(2))
    await button(p).click()
    await settled(async () => (await sent(lab,'create')).map(c => [c.mode,c.force,c.retrySkipped,c.acceptedUsd]),
      [[job.mode,job.force,job.retrySkipped,higher]],name+' after a reload')
    await p.close()
  }
  // a question that was put aside does not return with the tab
  {
    const [,state] = KINDS[5]
    const p = await openKind(lab,{...state,status:{...state.status,lastError:'captions',failure:{code:'price'},force:true}})
    await until(p,'repriced')
    await quiet(p,'later').click()
    await until(p,'idle')
    await p.evaluate(() => window.dispatchEvent(new Event('focus')))
    await p.waitForTimeout(600)
    assert.equal(await view(p),'idle')
    await p.close()
  }
  // left alone, the subtitles that were here still are
  const p = await openKind(lab,KINDS[5][1],REFUSED)
  await again(p)
  await face(p,'resub','≈ $0.07')
  await button(p).click()
  await until(p,'repriced')
  await quiet(p,'later').click()
  await until(p,'idle')
  assert.equal((await actions(p)).some(a => a[0]==='subs'),true)
  assert.equal((await sent(lab,'create')).length,1)
  await p.close()
  console.log('PASS a refused price is confirmed for the same request, whatever it was')
}

// The same while the old dub plays: the queued answer still has its lines.
async function refusedWhilePlaying(lab) {
  for (const uiLang of ['th','en']) for (const name of ['skipped sentences','dub again']) {
    const [,state,before,id,,,higher] = KINDS.find(kind => kind[0]===name)
    const p = await openKind(lab,{...state,uiLang},{...state.status,stage:'queued',pct:0,position:1})
    await before?.(p)
    await p.locator(HOST+' button[data-action='+id+']:enabled').click()
    await until(p,'playing')
    await lab.worker.evaluate(([higher,status]) => { globalThis.change = higher; answers.status = status },
      [HIGHER,{...state.status,lastError:'captions',failure:{code:'price'}}])
    await until(p,'repriced')
    assert.equal(await p.locator(HOST+' .card.playing').count(),1,'the old dub goes on')
    await face(p,id,'≈ $'+higher.toFixed(2))
    assert.equal(await button(p).isEnabled(),true,name)
    assert.equal(await quiet(p,'mute').count(),1,name+': the dub can be turned off')
    const outside = await p.evaluate(() => {
      const root = document.querySelector('#redub-youtube').shadowRoot, card = root.querySelector('.card').getBoundingClientRect()
      const player = document.querySelector('#movie_player').getBoundingClientRect(), bar = document.querySelector('.ytp-progress-bar').getBoundingClientRect()
      const view = root.querySelector('.view')
      const parts = [...root.querySelectorAll('.actions button:not([hidden]) .words, .actions #tune')].map(b => [b.textContent,b.getBoundingClientRect()])
      return [card.width,card.top>=player.top && card.bottom<=bar.top,view.scrollHeight<=view.clientHeight+1,
        parts.filter(([,r]) => r.left<card.left || r.right>card.right || r.top<card.top || r.bottom>card.bottom).map(([text]) => text)]
    })
    assert.deepEqual(outside,[320,true,true,[]],name+' fits, '+uiLang)
    if (process.env.PANEL_SHOTS) await p.screenshot({path:process.env.PANEL_SHOTS+'/854x480-refused-playing-'+id+'-'+uiLang+'.png'})
    await quiet(p,'mute').click()
    await p.locator(HOST+' .card:not(.playing)').waitFor({timeout:4000})
    assert.equal(await view(p),'repriced','the question stays')
    assert.equal(await quiet(p,'mute').count(),0)
    await lab.worker.evaluate(() => { answers.create = answers.status = {stage:'translate',pct:1} })
    await button(p).click()
    await settled(async () => (await sent(lab,'create')).length,2)
    const [first,second] = await sent(lab,'create')
    assert.deepEqual([jobSent(second),second.acceptedUsd],[jobSent(first),higher],name)
    await p.close()
  }
  console.log('PASS a price refused while the old dub plays: the new one is asked for, and the dub can be turned off')
}

const inPanel = (lab,values) => lab.worker.evaluate(async values => {
  const [tab] = await chrome.tabs.query({active:true,url:'https://www.youtube.com/watch?*'})
  await chrome.scripting.executeScript({target:{tabId:tab.id},args:[values],func:values => {
    Object.assign(globalThis,values)
    if (values.testHidden===false) testFrame()
  }})
},values)
const later = (lab,ms) => inPanel(lab,{testLater:ms})
async function oldPrice(lab) {
  let p = await openKind(lab,{},{stage:'voice',pct:1})
  await face(p,'start','≈ $0.25')
  const asked = async () => (await sent(lab,'voices')).length
  let before = await asked()
  await later(lab,3500000)
  await p.waitForTimeout(500)
  assert.equal(await asked(),before,'within the hour nothing is asked')
  // an open tab
  await lab.worker.evaluate(higher => { globalThis.change = higher },HIGHER)
  await later(lab,3600001)
  await face(p,'start','≈ $0.39')
  assert.equal(await asked(),before+1,'asked once')
  // a hidden tab draws nothing; its first frame back takes the old price away
  before = await asked()
  await inPanel(lab,{testHidden:true})
  await p.waitForTimeout(100)
  await later(lab,7300000)
  await p.waitForTimeout(400)
  assert.equal(await asked(),before)
  await lab.worker.evaluate(() => {
    const answer = redubLocal
    globalThis.redubLocal = async message => { if (message.action==='voices') await new Promise(resolve => { globalThis.answerVoices = resolve }); return answer(message) }
  })
  await inPanel(lab,{testHidden:false})
  await face(p,'start','กำลังคิดราคา')
  assert.equal(await button(p).isDisabled(),true)
  await settled(() => lab.worker.evaluate(() => !!globalThis.answerVoices),true)
  await lab.worker.evaluate(() => answerVoices())
  await face(p,'start','≈ $0.39')
  await p.close()
  // the press itself looks at the age too
  p = await openKind(lab,{},{stage:'voice',pct:1})
  await face(p,'start','≈ $0.25')
  await inPanel(lab,{testHidden:true})
  await p.waitForTimeout(100)
  before = await asked()
  await later(lab,3600001)
  await button(p).click()
  await settled(asked,before+1,'asked again')
  assert.equal((await sent(lab,'create')).length,0,'an old price is not accepted')
  await face(p,'start','≈ $0.25')
  await button(p).click()
  await settled(async () => (await sent(lab,'create')).map(c => c.acceptedUsd),[.25])
  await p.close()

  // the answer names the age of its price: read 50 minutes ago, it is old in 10
  const readAt = Date.now()-3000000
  p = await openKind(lab,{},{stage:'voice',pct:1},{...DIFFERENT,answer:{...DIFFERENT.answer,priceChecked:true,pricedAt:readAt}})
  await face(p,'start','≈ $0.25')
  before = await asked()
  await lab.worker.evaluate(higher => { globalThis.change = higher },{...HIGHER,answer:{...HIGHER.answer,pricedAt:Date.now()+700000}})
  await later(lab,700000)
  await face(p,'start','≈ $0.39')
  assert.equal(await asked(),before+1,'asked once')
  await p.close()
  // the list could not be read: said below the buttons, and the button works
  p = await openKind(lab,{},{stage:'voice',pct:1},{...DIFFERENT,answer:{...DIFFERENT.answer,priceChecked:false}})
  await face(p,'start','≈ $0.25')
  assert.equal(await text(p,'#price-note'),'เช็กราคาล่าสุดไม่ได้')
  await button(p).click()
  await settled(async () => (await sent(lab,'create')).map(c => c.acceptedUsd),[.25])
  await p.close()
  console.log('PASS a price over an hour old is asked for again before it is shown or accepted')
}

// Every way a job starts that is not a press on the panel's own button. The panel says what it costs,
// and no `create` was sent; then one press starts it.
async function startsNothing(lab,p,why) {
  await shows(p,/\$0\.20/)
  await p.waitForTimeout(500)
  assert.equal((await sent(lab,'create')).length,0,why+': no create')
  assert.equal(await p.locator('#redub-youtube .card').isVisible(),true,why+': the panel is shown')
  assert.deepEqual((await actions(p))[0],['start','พากย์ไทย',true],why)
}
async function pressStarts(lab,p,why) {
  await button(p).click()
  for (let i = 0; i < 40 && !(await sent(lab,'create')).length; i++) await p.waitForTimeout(100)
  assert.deepEqual((await sent(lab,'create')).map(call => [call.mode,call.acceptedUsd]),[['dub',.21]],why+': one press starts it at the price shown')
}
const HOST = '#redub-youtube'
const fire = (p,name) => p.locator(HOST).evaluate((host,name) => host.dispatchEvent(new Event(name)),name)
const hidePanel = p => p.locator(HOST+' #close').click()
// The worker's own way in: the popup sends start, the shortcut is a command.
const byWorker = (lab,how) => lab.worker.evaluate(async how => {
  const [tab] = await chrome.tabs.query({active:true,url:'https://www.youtube.com/watch?*'})
  if (how==='shortcut') await redubOnCommand('toggle-dubbing',tab)
  else await openPanel(tab.id,true,true)
},how)
async function noPaidStart(lab) {
  await setKey(lab,true)
  await allow(lab,true)
  const price = {paid:{usd:.2,redoUsd:.2,skippedUsd:null}}
  const base = {library:{items:[],jobs:[]},status:{stage:'idle'},prepare:{langReady:true,modelReady:true},captions:{stored:true},
    create:{stage:'voice',pct:1}}
  const fresh = (answers={},change=price) => watch(lab,{...base,...answers},change)

  // from the popup or the player button, and from the shortcut: the panel closed, hidden or never opened
  for (const how of ['start','shortcut']) {
    await fresh()
    let p = await lab.open({mode:'dub',localVoice:''},{injectPanel:false})
    await byWorker(lab,how)
    await startsNothing(lab,p,how+', no panel yet')
    await hidePanel(p)
    await byWorker(lab,how)
    await startsNothing(lab,p,how+', hidden panel')
    await pressStarts(lab,p,how)
    await p.close()
  }
  // the shortcut for someone who last asked for subtitles only
  await fresh()
  let p = await lab.open({mode:'sub',localVoice:''},{injectPanel:false})
  await byWorker(lab,'shortcut')
  await startsNothing(lab,p,'shortcut after subtitles')
  await p.close()

  // a page loaded again, and a job that stopped with the browser
  await fresh()
  p = await lab.open({mode:'dub',localVoice:''})
  await startsNothing(lab,p,'open')
  await reopen(lab,p)
  await startsNothing(lab,p,'reload')
  await p.close()
  const item = {source:'local',lang:'ja',track:'a.ja',provider:'openrouter',model:'google/gemini-3.8-flash',voices:[],
    rangeVoices:[{voice:'gemini-lite-kore',covered:[[0,8]]}]}
  await fresh({library:{items:[item],jobs:[]},status:{stage:'idle',cues:[[0,4,'หนึ่ง',0]],subs:[[0,4,'หนึ่ง',0]],covered:[[0,8]],complete:false}})
  p = await lab.open({mode:'dub',localVoice:''})
  await until(p,'partial')
  await byWorker(lab,'start')   // plays what is there
  await until(p,'playing')
  await p.waitForTimeout(400)
  assert.equal((await sent(lab,'create')).length,0,'the rest is not made by itself')
  await p.close()

  // "on this device instead", with a key saved, chosen better voice or none
  await lab.worker.evaluate(async () => {
    await chrome.storage.local.remove('noService')
    await chrome.storage.local.set({serviceKnown:true})
  })
  for (const localVoice of ['','gemini-lite-kore']) {
    await lab.worker.evaluate(() => chrome.storage.session.remove('useLocal'))
    await fresh()
    p = await lab.open({mode:'dub',localVoice})
    await until(p,'service')
    await quiet(p,'local').click()
    await startsNothing(lab,p,'useLocal '+localVoice)
    assert.equal((await sent(lab,'prepare')).length,0,'Chrome is not made ready for a job it does not do')
    await pressStarts(lab,p,'useLocal')
    await p.close()
  }
  await lab.worker.evaluate(async () => {
    await chrome.storage.session.remove('useLocal')
    await chrome.storage.local.set({noService:true})
  })

  // a free start waits for the end of an ad, and meanwhile another voice is chosen: it costs something now
  // The second time subtitles are on: the panel then keeps the waiting start until the ad is over.
  const line = [[0,4,'หนึ่ง',0]]
  for (const mode of ['dub','sub']) {
    await fresh(mode==='dub' ? {} : {library:{items:[{source:'local',lang:'ja',track:'a.ja',provider:'chrome',model:null,voices:[],rangeVoices:[]}],jobs:[]},
      status:{stage:'ready',cues:line,subs:line,covered:[[0,16]],complete:true,provider:'chrome'}})
    p = await lab.open({mode,localVoice:'piper'},{ad:true,length:0})
    await settle(p)
    await button(p).click()
    await p.locator(HOST+' #message',{hasText:'โฆษณา'}).waitFor()
    await hidePanel(p)
    await lab.worker.evaluate(async () => {
      const {settings} = await chrome.storage.local.get('settings')
      await chrome.storage.local.set({settings:{...settings,localVoice:'gemini-lite-kore'}})
    })
    await p.waitForTimeout(300)
    await p.evaluate(() => {
      document.querySelector('#movie_player').classList.remove('ad-showing')
      document.querySelector('video').src = '/clip.webm'
    })
    await startsNothing(lab,p,'held, '+mode)
    await pressStarts(lab,p,'held, '+mode)
    await p.close()
  }

  // the download of the basic voice is on offer, and a better voice is chosen elsewhere
  await fresh({},{...price,piper:{ready:false}})
  p = await lab.open({mode:'dub',localVoice:'piper'})
  await settle(p)
  await button(p).click()
  await until(p,'first')
  await lab.worker.evaluate(async () => {
    const {settings} = await chrome.storage.local.get('settings')
    await chrome.storage.local.set({settings:{...settings,localVoice:'gemini-lite-kore'}})
  })
  await startsNothing(lab,p,'the download card')
  await p.close()

  // two presses: the second click of a double click is not one, and a second Enter is on "stop"
  const enter = async () => {
    await button(p).evaluate(b => b.focus())
    await p.keyboard.press('Enter')
    await p.waitForTimeout(300)
    await p.keyboard.press('Enter')
  }
  for (const [twice,stops] of [[() => button(p).dblclick(),0],[enter,1]]) {
    await fresh({stop:{stage:'idle'}})
    p = await lab.open({mode:'dub',localVoice:''})
    await startsNothing(lab,p,'before two presses')
    await twice()
    await p.waitForTimeout(600)
    assert.deepEqual([(await sent(lab,'create')).length,(await sent(lab,'stop')).length],[1,stops])
    await p.close()
  }

  // without a price every paid button waits, also those of a finished or failed job
  const cues = [[0,4,'หนึ่ง',0]], done = {stage:'ready',cues,subs:cues,covered:[[0,16]],complete:true,skipped:2,provider:'openrouter'}
  const made = {library:{items:[{...item,voices:['gemini-lite-kore'],rangeVoices:[]}],jobs:[]}}, none = {paid:{usd:null,redoUsd:null,skippedUsd:null}}
  await fresh({...made,status:done},none)
  p = await lab.open({mode:'dub',localVoice:''})
  await until(p,'done')
  assert.equal(await quiet(p,'retrySkipped').isDisabled(),true)
  await quiet(p,'redo').click()
  assert.deepEqual((await actions(p))[0],['start','พากย์ไทย',false])
  await p.close()
  // the retry beside a note about stand-in lines has no price: the last check before a job is sent stops it
  await fresh({...made,status:{...done,skipped:0,fallback:1}})
  p = await lab.open({mode:'dub',localVoice:''})
  await until(p,'done')
  await p.locator(HOST+' #repair').click()
  await p.waitForTimeout(500)
  assert.equal((await sent(lab,'create')).length,0,'repair: no create without an accepted price')
  await p.close()
  await fresh({...made,status:{stage:'error',failure:{code:'provider'},failedAt:'voice'}},none)
  p = await lab.open({mode:'dub',localVoice:''})
  await until(p,'error')
  assert.deepEqual((await actions(p))[0],['retry','ลองอีกครั้ง',false])
  await p.close()
  assert.deepEqual(await paidCalls(lab),[])
  console.log('PASS nothing paid starts from outside the panel, a reload, a held start or a second press')
}

// A browser without a translator of its own: only a job of Chrome's needs one.
function noTranslator(dir) {
  fakeOpenRouter(dir)
  replaceOnce(dir+'/local/offscreen.js','const translator = fake ? {','globalThis.Translator = undefined\n  const translator = false ? {')
}
// The real engine: what reaches OpenRouter, in a browser without a translator of its own.
async function requests(lab) {
  await setKey(lab,true)
  await allow(lab,true)
  await watch(lab)
  const p = await lab.open({mode:'dub',localVoice:''},{captions:LINES,injectPanel:false})
  await byWorker(lab,'start')
  await shows(p,PRICE)
  await byWorker(lab,'shortcut')
  await reopen(lab,p)
  await shows(p,PRICE)
  await p.waitForTimeout(800)
  assert.deepEqual(await paidCalls(lab),[],'nothing was asked of OpenRouter')
  assert.equal((await sent(lab,'create')).length,0)
  const shown = await dollars(p)
  await button(p).dblclick()
  await sounding(lab,'a Gemini job needs no translator in the browser')
  await p.waitForTimeout(500)
  const creates = await sent(lab,'create'), calls = await paidCalls(lab)
  assert.deepEqual(creates.map(call => [call.acceptedUsd,Math.round(call.duration)]),[[shown,16]])
  assert.equal((await sent(lab,'prepare')).length,0)
  // the public price list: each model once, and nothing about the viewer
  const asked = await priceCalls(lab)
  assert.deepEqual(asked.map(call => call.url.split('/models/')[1]).sort(),
    ['','-lite-tts','-tts'].map(name => 'google/gemini-3.8-flash'+name+'/endpoints').sort())
  for (const {init} of asked) assert.deepEqual(init,{credentials:'omit',redirect:'error'})
  assert.equal(calls.filter(call => !call.speech).length,1,'translated once')
  const spoken = calls.filter(call => call.speech).map(call => call.input)
  assert(spoken.length && new Set(spoken).size===spoken.length,'no sentence is bought twice')
  // the key is removed while the second sentence is on its way
  await setKey(lab,false)
  await lab.worker.evaluate(() => redubKeyChanged())
  await until(p,'error')
  await shows(p,/^ลบ key ไปแล้ว ส่วนที่เสร็จยังอยู่$/)
  assert.deepEqual((await actions(p))[0],['settings','เปิดตั้งค่า',true])
  assert.equal((await paidCalls(lab)).length,calls.length,'nothing more is sent')
  await p.close()
  await wipe(lab)
  console.log('PASS OpenRouter hears nothing before the press, and each sentence once after it')
}

// Free starts from outside the panel: one press, as the main button says.
async function freeStart(lab) {
  await setKey(lab,false)
  await allow(lab,false)
  await watch(lab)
  const line = p => p.waitForFunction(() => document.querySelector('#redub-subs').shadowRoot.querySelector('p').textContent,null,{timeout:8000})
  let p = await lab.open({mode:'dub',localVoice:''},{captions:LINES,injectPanel:false})
  await byWorker(lab,'start')
  await line(p)
  assert.deepEqual((await sent(lab,'create')).map(call => [call.mode,call.provider,'acceptedUsd' in call]),[['sub','chrome',false]])
  // asked again while they are on: they stay
  await byWorker(lab,'start')
  await p.waitForTimeout(400)
  assert.equal(await button(p).textContent(),'ซ่อนซับไทย')
  await reopen(lab,p)
  await line(p)
  await fire(p,'redub-start')
  await p.waitForTimeout(400)
  assert.equal(await button(p).textContent(),'ซ่อนซับไทย','stored subtitles that show by themselves are not hidden')
  await p.close()
  await wipe(lab)
  assert.deepEqual(await paidCalls(lab),[])
  // the basic voice, chosen before
  await watch(lab,{library:{items:[],jobs:[]},status:{stage:'idle'},captions:{stored:true},create:{stage:'voice',pct:1}},{piper:{ready:true}})
  p = await lab.open({mode:'dub',localVoice:'piper'},{injectPanel:false})
  await byWorker(lab,'start')
  await until(p,'preparing')
  assert.deepEqual((await sent(lab,'create')).map(call => [call.mode,call.voice]),[['dub','piper']])
  await p.close()
  console.log('PASS free starts from outside the panel do what its main button says')
}

// Making it again, from "ปรับแต่ง": always there when something is stored, also while it plays. It only opens the
// view with the price; the job starts from the button in that view.
const tuneRow = (p,id) => p.locator(HOST+' .menu-body #'+id)
const openTune = p => p.locator(HOST+' #tune').click({timeout:4000})
const settled = async (read,want,why) => {
  let last
  const plain = value => JSON.parse(JSON.stringify(value))
  for (let i = 0; i < 60; i++) {
    try { return assert.deepEqual(plain(await read()),plain(want),why) } catch (error) { last = error }
    await new Promise(resolve => setTimeout(resolve,100))
  }
  throw last
}
async function dubAgain(lab) {
  await setKey(lab,true)
  await allow(lab,true)
  const cues = [[0,4,'หนึ่ง',0],[4,8,'สอง',1]], price = {paid:{usd:.2,redoUsd:.44,skippedUsd:null}}
  const done = {stage:'ready',cues,subs:cues,covered:[[0,16]],complete:true,provider:'openrouter',created:'2026-12-28T09:00:00.000Z'}
  const item = {source:'local',lang:'ja',track:'a.ja',provider:'openrouter',model:'google/gemini-3.8-flash',voices:['gemini-lite-kore'],rangeVoices:[]}
  const states = {
    finished:done,
    partial:{...done,stage:'idle',complete:false,covered:[[0,8]]},
    range:{...done,complete:false,range:{from:0,to:8},covered:[[0,8]]},
  }
  const open = async (status,{items=[item],settings={},answers={},options={},change=price} = {}) => {
    await watch(lab,{library:{items,jobs:[]},prepare:{langReady:true,modelReady:true},captions:{stored:true},
      create:{stage:'voice',pct:1},stop:{stage:'idle'},status,...answers},change)
    const p = await lab.open({mode:'dub',localVoice:'',...settings},options)
    await settle(p)
    return p
  }
  const creates = async () => (await sent(lab,'create')).map(({mode,provider,voice,force,range,from,to,acceptedUsd}) => ({mode,provider,voice,force,range,from,to,acceptedUsd}))
  const PAID_DUB = {mode:'dub',provider:'openrouter',voice:'gemini-lite-kore',force:true,acceptedUsd:.45}
  const AGAIN = /^เสียง\u00a0\$0\.44 \+ แปล\u00a0\$0\.01$/

  for (const [name,status] of Object.entries(states)) for (const playing of [false,true]) {
    const p = await open(status)
    await until(p,name==='finished' ? 'done' : 'partial')
    if (playing) { await button(p).click(); await until(p,'playing') }
    await openTune(p)
    assert.equal(await tuneRow(p,'again').textContent(),'พากย์ใหม่ทั้งคลิป',name)
    await tuneRow(p,'again').click()
    await shows(p,AGAIN)
    assert.deepEqual(await actions(p),[['start','พากย์ไทย',true],['subs','ดูแค่ซับไทย',true],['back','กลับ',true]],name)
    assert.equal(await p.locator(HOST+' .card.playing').count(),playing ? 1 : 0,'the old dub goes on')
    if (playing) {
      await quiet(p,'back').click()
      await until(p,'playing')
      await openTune(p)
      await tuneRow(p,'again').click()
      await shows(p,AGAIN)
    }
    assert.deepEqual(await creates(),[],'nothing starts before its button')
    await button(p).click()
    await settled(creates,[PAID_DUB],name)
    // no way to make it again, or to delete it, beside a running job
    await until(p,'preparing')
    assert.equal(await p.locator(HOST+' #tune').isVisible(),false)
    await p.close()
  }

  // beside "go on", which keeps making only what is missing
  let p = await open(states.partial)
  assert.deepEqual((await actions(p)).map(a => a[1]),['เล่นเสียงไทย','พากย์ต่อ','พากย์ใหม่ทั้งคลิป'])
  await quiet(p,'again').click()
  await shows(p,AGAIN)
  await quiet(p,'back').click()
  await shows(p,/\$0\.20/)
  await quiet(p,'continue').click()
  await settled(creates,[{...PAID_DUB,force:undefined,acceptedUsd:.21}],'go on')
  await p.close()

  // a long clip: the whole clip first, or the part the view shows; both are made anew
  p = await open({...states.partial,covered:[[0,540]]},{options:{unloaded:true,length:2460}})
  await quiet(p,'again').click()
  await shows(p,/\$0\.44/)
  assert.equal(await p.locator(HOST+' #range-whole').getAttribute('aria-pressed'),'true')
  await p.locator(HOST+' #range-here').click()
  await p.waitForTimeout(600)
  await shows(p,/\$0\.44/)
  await button(p).click()
  await settled(async () => (await creates()).map(c => [c.force,c.range?.from ?? c.from,c.range?.to ?? c.to]),[[true,0,540]],'the part shown')
  await p.close()

  // without a key: the free ways, and every button works
  await setKey(lab,false)
  p = await open(states.partial)
  await button(p).click()
  await until(p,'playing')
  await openTune(p)
  await tuneRow(p,'again').click()
  await until(p,'idle')
  assert.deepEqual((await actions(p)).map(a => [a[0],a[2]]),[['subs',true],['basic',true],['back',true]])
  await quiet(p,'basic').click()
  await until(p,'first')
  await p.close()

  // the same on a long clip: the basic voice dubs what the screen says, also after the download card
  const spans = async () => (await creates()).map(c => [c.voice,c.range ?? null,c.from ?? null,c.to ?? null])
  for (const part of ['whole','here']) for (const ready of [true,false]) {
    p = await open({...states.partial,covered:[[0,540]]},{options:{unloaded:true,length:2460},change:{...price,piper:{ready}}})
    await quiet(p,'again').click()
    if (part==='here') await p.locator(HOST+' #range-here').click()
    await quiet(p,'basic').click()
    if (!ready) { await until(p,'first'); await button(p).click() }
    const range = part==='here' ? [{from:0,to:540},null,null] : [null,null,null]
    await settled(spans,[['piper',...range]],part+', voice '+(ready ? 'here' : 'to download'))
    await p.close()
  }

  // the basic voice costs nothing
  const basic = {...item,provider:'chrome',model:null,voices:['piper']}
  p = await open({...done,provider:'chrome'},{items:[basic],settings:{localVoice:'piper'},change:{...price,piper:{ready:true}}})
  await openTune(p)
  await tuneRow(p,'again').click()
  await shows(p,/^เสียงพื้นฐาน ฟรี$/)
  // the button in the player and the popup never make anything again
  await fire(p,'redub-start')
  await until(p,'playing')
  assert.deepEqual(await creates(),[])
  await openTune(p)
  await tuneRow(p,'again').click()
  await until(p,'idle')
  await button(p).click()
  await settled(creates,[{mode:'dub',provider:'chrome',voice:'piper',force:true}],'free')
  await p.close()

  // subtitles only: translated again, at the price of the translation, or by Chrome without a key
  const subs = {...item,voices:[]}
  for (const keyed of [true,false]) {
    await setKey(lab,keyed)
    p = await open(done,{items:[subs],settings:{mode:'sub'}})
    await openTune(p)
    assert.equal(await tuneRow(p,'again').textContent(),'แปลซับใหม่')
    await tuneRow(p,'again').click()
    await shows(p,keyed ? /^แปล\u00a0\$0\.01$/ : /^ฟรี ทำในเครื่องนี้$/)
    assert.equal(await text(p,'#view-title'),'แปลซับของคลิปนี้ใหม่')
    assert.deepEqual(await actions(p),[['resub','แปลซับใหม่',true],['back','กลับ',true]])
    await button(p).click()
    await settled(async () => (await creates()).map(c => [c.mode,c.provider,c.force,c.acceptedUsd]),
      [keyed ? ['sub','openrouter',true,.01] : ['sub','chrome',true,undefined]],'subtitles')
    await p.close()
  }
  // the subtitles are here, a dub was last asked for
  p = await open({stage:'idle',hasSubs:true},{items:[{...subs,provider:'chrome'}],settings:{localVoice:'piper'}})
  await openTune(p)
  await lab.worker.evaluate(status => { answers.status = status },{...done,provider:'chrome'})
  await tuneRow(p,'again').click()
  await shows(p,/^ฟรี ทำในเครื่องนี้$/)
  await button(p).click()
  await settled(async () => (await creates()).map(c => [c.mode,c.provider,c.force]),[['sub','chrome',true]],'stored subtitles')
  await p.close()

  // nothing stored: nothing to make again or to delete
  p = await open({stage:'idle'},{items:[]})
  await openTune(p)
  assert.deepEqual([await tuneRow(p,'again').count(),await tuneRow(p,'remove-clip').count()],[0,0])
  await p.close()
  console.log('PASS dubbing or translating again: finished, partial, range, playing, without a key, subtitles, from its own button only')
}

// The real engine: deleting the clip from its own panel, and from the library page while it is open.
async function deleteClip(lab) {
  await setKey(lab,true)
  await allow(lab,true)
  await watch(lab)
  const library = () => lab.worker.evaluate(async () => (await localEngine({action:'library',id:'abcdefghijk'})).items.length)
  const sound = p => p.evaluate(() => { const v = document.querySelector('video'); return [v.volume,v.playbackRate,v.muted] })
  let p = await lab.open({mode:'dub',localVoice:''},{captions:LINES})
  await shows(p,PRICE)
  await p.evaluate(() => { const v = document.querySelector('video'); v.volume = .8; v.playbackRate = 1.25 })
  await button(p).click()
  await sounding(lab,'the first sentence plays')
  // a running job refuses, whoever asks; and a page may only name its own clip
  const ask = id => lab.worker.evaluate(async id => {
    const [tab] = await chrome.tabs.query({active:true,url:'https://www.youtube.com/watch?*'})
    const [{result}] = await chrome.scripting.executeScript({target:{tabId:tab.id},args:[id],func:id => chrome.runtime.sendMessage({service:'redub',ask:{action:'remove',id,source:'local'}})})
    return result
  },id)
  assert.equal((await ask('abcdefghijk')).failure.code,'clip-busy')
  assert.equal((await ask('otherclipaa')).stage,'rejected')
  assert.equal((await sent(lab,'remove')).length,0)
  assert.equal(await p.locator(HOST).count(),1,'a refused deletion leaves the panel')
  // stopped: it can be deleted at once, while a request is still on its way
  await quiet(p,'stop').click()
  await openTune(p)
  const rows = await p.locator(HOST+' .menu-body > :last-child').getAttribute('id')
  assert.equal(rows,'remove-clip','the last row')
  // what is stored is one press away, on the library page
  assert.equal(await tuneRow(p,'manage-clip').textContent(),'จัดการงานที่เก็บไว้')
  const managed = lab.ctx.waitForEvent('page')
  await tuneRow(p,'manage-clip').click()
  const store = await managed
  await store.locator('dialog#manage[open] .row.voice').waitFor({timeout:6000})
  assert.match(store.url(),/library\.html$/)
  const kept = (await lab.worker.evaluate(() => localEngine({action:'library',id:'abcdefghijk',uiLang:'th'}))).items[0]
  assert.equal(await store.locator('#manage .row.voice .name').textContent(),'เสียง '+kept.parts[0].label+' '+await store.locator('#manage .row.voice .name small').textContent())
  assert.equal(await store.locator('#manage .foot .line').textContent(),
    (await store.locator('.card[data-id=abcdefghijk] .spent').textContent()).replace('ใช้เงินไป ',''),'the total is the one on the card')
  await store.close()
  await p.bringToFront()
  const remove = tuneRow(p,'remove-clip')
  assert.equal(await remove.textContent(),'ลบเสียงพากย์และซับของคลิปนี้')
  await remove.evaluate(b => { b.click(); b.click() })
  assert.equal(await remove.textContent(),'ลบเสียงพากย์และซับของคลิปนี้','only a real press counts')
  await remove.dblclick()
  assert.equal(await remove.textContent(),'กดอีกครั้งเพื่อลบ ถ้าทำใหม่ต้องจ่ายอีก')
  assert(await library()>0,'a double click deletes nothing')
  await p.waitForTimeout(4300)
  assert.equal(await remove.textContent(),'ลบเสียงพากย์และซับของคลิปนี้','the question goes away')
  // a key that is held down is one press: here and on the row that opens the price
  const hold = async times => {
    for (let i = 0; i < times; i++) { await p.keyboard.down('Enter'); await p.waitForTimeout(60) }
    await p.keyboard.up('Enter')
  }
  await remove.focus()
  await hold(6)
  assert.equal(await remove.textContent(),'กดอีกครั้งเพื่อลบ ถ้าทำใหม่ต้องจ่ายอีก')
  assert(await library()>0,'holding Enter deletes nothing')
  await p.keyboard.press('Enter')
  await settled(library,0,'deleted')
  await until(p,'idle')   // a new panel took the place of the old one
  await shows(p,PRICE)
  assert.equal(await view(p),'idle')
  assert.deepEqual(await sound(p),[.8,1.25,false],'the video has its own sound and speed back')
  assert.equal(await p.locator('#redub-subs').count(),1)
  await openTune(p)
  assert.equal(await tuneRow(p,'remove-clip').count(),0)
  await p.close()

  // from the library page: the time to undo, then the panels go before the clip does
  await setKey(lab,false)
  await watch(lab)
  p = await lab.open({mode:'dub',localVoice:'piper'},{captions:LINES,injectPanel:false})
  await lab.worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({active:true,url:'https://www.youtube.com/*'})
    await chrome.scripting.executeScript({target:{tabId:tab.id},files:['i18n.js','route.js','player-button.js']})
    await openPanel(tab.id)
  })
  await settle(p)
  await button(p).click()
  await until(p,'first')
  await button(p).click()
  await sounding(lab,'the basic voice plays')
  await p.waitForFunction(() => !document.querySelector('#redub-youtube').shadowRoot.querySelector('[data-action=stop]'),null,{timeout:9000})
  await p.evaluate(() => { document.querySelector('video').loop = true })
  // another tab shows the service's dub of the same clip: that one stays
  const other = await lab.open({mode:'dub',localVoice:'piper'},{injectPanel:false})
  await lab.worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({active:true,url:'https://www.youtube.com/*'})
    await chrome.scripting.executeScript({target:{tabId:tab.id},func:() => { globalThis.redubItemSource = 'service' }})
    await openPanel(tab.id)
  })
  await until(other,'service')
  const extension = await lab.worker.evaluate(() => chrome.runtime.getURL('library.html'))
  const page = await lab.ctx.newPage()
  await page.goto(extension)
  await page.locator('.card[data-id=abcdefghijk] .clip-delete').click()
  await page.locator('#undo-abcdefghijk').waitFor({timeout:4000})
  assert.equal(await p.locator(HOST).count(),1,'there is time to undo')
  // the button asks what there still is
  await lab.worker.evaluate(() => { globalThis.askedState = 0; globalThis.buttonState = async () => { askedState++; return {state:'ready',pct:0} } })
  await p.waitForFunction(() => !document.querySelector('#redub-youtube') && !document.querySelector('#redub-subs'),null,{timeout:12000})
  await settled(library,0,'deleted from the library')
  assert.deepEqual((await sound(p))[0],1)
  await p.waitForFunction(() => document.querySelector('#redub-player-button').dataset.state==='ready',null,{timeout:4000})
  assert(await lab.worker.evaluate(() => askedState)>0)
  assert.equal(await other.locator(HOST).count(),1,'the panel with the dub of the service stays')
  await other.close()
  assert.equal(await page.locator('#deleted [role=status]',{hasText:/เปิดอยู่|หยุดงาน/}).count(),0)
  await page.close()
  await p.bringToFront()
  await p.locator('#redub-player-button').click()
  await until(p,'idle')
  await p.close()

  // a start that waits for the end of an ad is dropped with the clip
  const line = [[0,4,'หนึ่ง',0]]
  await watch(lab,{library:{items:[{source:'local',lang:'ja',track:'a.ja',provider:'chrome',model:null,voices:['piper'],rangeVoices:[]}],jobs:[]},
    status:{stage:'idle',cues:line,subs:line,covered:[[0,8]],complete:false},create:{stage:'voice',pct:1},prepare:{langReady:true}},{piper:{ready:true}})
  p = await lab.open({mode:'dub',localVoice:'piper'},{ad:true,length:0})
  await until(p,'partial')
  await quiet(p,'continue').click()
  await p.locator(HOST+' #message',{hasText:'โฆษณา'}).waitFor()
  await lab.worker.evaluate(() => {
    const local = redubLocal
    globalThis.redubLocal = async message => {
      if (message.action!=='remove') return local(message)
      await new Promise(resolve => setTimeout(resolve,2500))
      return {stage:'error',failure:{code:'local-error'}}
    }
  })
  await openTune(p)
  await tuneRow(p,'remove-clip').click()
  await tuneRow(p,'remove-clip').click()
  await p.evaluate(() => {
    document.querySelector('#movie_player').classList.remove('ad-showing')
    document.querySelector('video').src = '/clip.webm'
  })
  await p.locator(HOST+' #message',{hasText:'ลบไม่สำเร็จ'}).waitFor({timeout:6000})
  await p.waitForTimeout(500)
  assert.equal((await sent(lab,'create')).length,0,'nothing starts on a clip that is being deleted')
  await p.close()
  console.log('PASS deleting a clip: from its panel right after stop, and from the library while it plays')
}

// The service gets its own voice and nothing about prices accepted here.
async function serviceUnchanged(lab,svc) {
  svc.setScene({...SCENES.idle,create:{stage:'voice',pct:1}})
  svc.calls.length = 0
  const p = await lab.open({mode:'dub',uiLang:'th',voice:'edge-niwat',localVoice:'gemini-lite-kore'})
  await settle(p)
  await button(p).click()
  const made = () => svc.calls.find(call => call.action==='create')
  for (let i = 0; i < 50 && !made(); i++) await p.waitForTimeout(100)
  const create = made()
  assert.equal(create.voice,'edge-niwat')
  for (const call of svc.calls) assert(!('acceptedUsd' in call) && !('duration' in call),call.action)
  await p.close()
  console.log('PASS the service keeps its own voice and gets no new field')
}

async function free() {
  const svc = await start({port})
  const lab = await launch({port,local:true})
  try {
    await lab.worker.evaluate(() => chrome.storage.local.set({noService:true}))
    await noVoicePart(lab)
    await languagePack(lab)
    await slowSentence(lab)
    await savedVoiceUnknown(lab,svc)
    await serviceUnchanged(lab,svc)
  } finally {
    await lab.close()
    svc.close()
  }
}
async function paid() {
  // each has its own library, so its own browser: four at a time
  const runs = [geminiDub,prices,eachPrice,priceRises,refusedWhilePlaying,oldPrice,noPaidStart,dubAgain,withoutKey,choices,requests,freeStart,deleteClip]
    .filter(run => !process.argv[3] || run.name===process.argv[3])
  const one = async (run,port) => {
    const lab = await launch({port,local:true,patchExtension:run===requests ? noTranslator : fakeOpenRouter})
    try {
      await countPrices(lab.worker)
      await lab.worker.evaluate(() => chrome.storage.local.set({noService:true}))
      await run(lab)
    } catch (error) { error.message = run.name+': '+error.message; throw error } finally { await lab.close() }
  }
  await Promise.all([18470,18471,18472,18473].map(async port => {
    while (runs.length) await one(runs.shift(),port).catch(error => { console.error(error); process.exitCode = 1 })
  }))
}
;(async () => {
  const only = process.argv[2]
  if (only!=='paid') await free()
  if (only!=='free') await paid()
})().catch(error => { console.error(error); process.exitCode = 1 })
