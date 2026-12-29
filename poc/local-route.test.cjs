const {replaceOnce, choose} = require('./testlib.cjs')
const assert = require('node:assert/strict')
const http = require('node:http')
const {launch, start, ensureClip, VIDEO} = require('./uilab.cjs')

async function routing() {
  const port = 18445
  const lab = await launch({port, local:true})
  let service
  const {worker} = lab
  const engine = () => worker.evaluate(() => redubEngineFor())
  const ask = message => worker.evaluate(message => redubRoute(message), message)
  try {
    assert.equal(await engine(), 'local', 'fresh install uses local')
    await worker.evaluate(() => redubRecordUpdate({reason:'update',previousVersion:'0.20.0'}, '0.21.0'))
    assert.equal(await engine(), 'ask', 'updated user with a sleeping service')
    const spec = {id:VIDEO,lang:'th',provider:'chrome',voice:'piper',mode:'dub'}
    assert.equal((await ask({action:'create',...spec})).engine, 'ask')
    assert.deepEqual((await ask({action:'queue',source:'local'})).jobs, [])
    await worker.evaluate(() => redubUseLocal(true))
    assert.equal(await engine(), 'local')
    await worker.evaluate(() => chrome.storage.session.clear())
    assert.equal(await engine(), 'ask')
    await ask({action:'captions',source:'local',...spec,json:{events:[{
      tStartMs:0,dDurationMs:2000,segs:[{utf8:'สวัสดีครับ'}],
    }]}})
    assert.equal((await ask({action:'create',source:'local',...spec})).source, 'local')
    service = await start({port})
    assert.equal(await engine(), 'service', 'service answers')
    for (const action of ['status','stop','create']) {
      assert.equal((await ask({action,source:'local',...spec})).source, 'local')
    }
    assert(!service.calls.some(call => call.provider === 'chrome'))
    const thai = {...spec,provider:'local'}
    assert.equal((await ask({action:'create',source:'service',...thai})).source, 'service')
    assert(service.calls.some(call => call.action === 'create' && call.provider === 'local' && call.lang === 'th'))
    service.setScene({status:{stage:'idle'},items:[{lang:'th',provider:'local'}]})
    const library = await ask({action:'library',id:VIDEO})
    assert.deepEqual(library.items.map(item => item.source).sort(), ['local','service'])
    service.setScene({status:{stage:'idle'},jobs:[{id:VIDEO,key:'test',stage:'queued'}],
      videos:[{id:VIDEO,items:[{lang:'th',provider:'local'}]}]})
    assert.equal((await ask({action:'queue'})).jobs[0].source, 'service')
    assert.deepEqual((await ask({action:'videos'})).videos.map(entry => entry.items[0].source).sort(), ['local','service'])
    await worker.evaluate(() => redubUseLocal(true))
    assert.equal(await engine(), 'local')
    assert.equal((await ask({action:'audio',source:'service',...thai,row:0})).source,'service')
    await worker.evaluate(() => redubForgetService())
    const calls = service.calls.length
    assert.equal(await engine(), 'local', 'forgotten service still answers hello')
    assert.equal(service.calls.length,calls,'forgetting does not probe the old service')
    assert.deepEqual(await worker.evaluate(async () => ({
      ...(await chrome.storage.local.get(['connection','serviceKnown','noService'])),
      ...(await chrome.storage.session.get('useLocal')),
    })),{noService:true})
    await new Promise(resolve => service.server.close(resolve))
    service = null
    assert.deepEqual(await ask({action:'status',source:'service',...thai}), {
      engine:'service',source:'service',stage:'offline',kind:'offline',
    })
    await worker.evaluate(async () => {
      await chrome.storage.local.remove('noService')
      await chrome.storage.local.set({serviceKnown:true})
    })
    const offlineLibrary = await ask({action:'library',id:VIDEO})
    assert.deepEqual(offlineLibrary.items.map(item => item.source), ['local'])
    assert.equal(offlineLibrary.serviceFailure,'offline')
    const libraryPage = await lab.ctx.newPage()
    await libraryPage.route('https://i.ytimg.com/**',route=>route.abort())
    await libraryPage.goto(new URL('library.html',worker.url()).href)
    await libraryPage.locator('.card[data-source=local][data-id='+VIDEO+']').waitFor({timeout:5000})
    await libraryPage.locator('#offline').waitFor({timeout:5000})
    console.log('PASS local routing, source affinity, migration, preferences and merged library')
  } finally {
    service?.close()
    await lab.close()
  }
}

async function readiness() {
  const lab = await launch({port:18447,local:true,clip:ensureClip()})
  try {
    await lab.worker.evaluate(() => {
      const open = redubLocalOpen
      const gate = new Promise(resolve => { globalThis.releaseOpen = resolve })
      globalThis.redubLocalOpen = () => {
        globalThis.waitingForOpen = true
        return gate.then(open)
      }
    })
    const page = await lab.open({}, {deferPanel:true})
    const generate = page.locator('#redub-youtube #generate')
    await generate.waitFor({state:'visible'})
    assert(await generate.isDisabled(), 'main button is disabled until the local engine is open')
    await page.waitForTimeout(500)
    assert(await lab.worker.evaluate(() => globalThis.waitingForOpen), 'opening the panel opens the local engine')
    assert(await generate.isDisabled(), 'main button stays disabled during open')
    await lab.worker.evaluate(()=>{
      const [port] = localPanels
      localPanels.delete(port)
      port.disconnect()
    })
    await until(()=>lab.worker.evaluate(()=>localPanels.size), size=>size===1)
    assert(await generate.isDisabled(), 'reconnected panel still waits for the open acknowledgment')
    await lab.worker.evaluate(() => releaseOpen())
    await page.locator('#redub-youtube #generate:enabled').waitFor({timeout:8000})
    await page.evaluate(() => new Promise(resolve=>{
      const frame = document.createElement('iframe')
      frame.src = 'https://www.youtube.com/embed/abcdefghijk'
      frame.onload = resolve
      document.body.append(frame)
    }))
    const gate = await lab.worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({active:true,url:'https://www.youtube.com/watch?*'})
      return chrome.scripting.executeScript({target:{tabId:tab.id,allFrames:true},func:async()=>{
        const ask = (action,id) => chrome.runtime.sendMessage({service:'redub',ask:{action,id,source:'local'}})
        return [await ask('status','wrongvideo1'),await ask('voices','abcdefghijk')]
      }})
    })
    assert.equal(gate.length,2)
    for (const {frameId,result:[wrong,valid]} of gate) {
      assert.equal(wrong.stage,'rejected')
      if (frameId===0) assert.equal(valid.voices[0].id,'piper')
      else assert.equal(valid.stage,'rejected','nested frames cannot reach the engines')
    }
    console.log('PASS local panel waits for open and reconnects during open and refuses mismatched video IDs and nested frames')
  } finally { await lab.close() }
}


function watchAudio(dir) {
  replaceOnce(dir+'/youtube.js','  const audio = new Audio()', `
    const audio = globalThis.observedAudio = new Audio()
    const time = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,'currentTime')
    globalThis.audioSeeks = []
    Object.defineProperty(audio, 'currentTime', {
      get: () => time.get.call(audio),
      set: value => { audioSeeks.push({from:time.get.call(audio),to:value}); time.set.call(audio,value) },
    })
  `)
}

async function playbackState(worker, clear=false) {
  return worker.evaluate(async clear => {
    const [tab] = await chrome.tabs.query({active:true,url:'https://www.youtube.com/watch?*'})
    const [result] = await chrome.scripting.executeScript({target:{tabId:tab.id},args:[clear],func:clear=>{
      const audio = observedAudio
      if (clear) audioSeeks.length = 0
      return {time:audio.currentTime,paused:audio.paused,rate:audio.playbackRate,pitch:audio.preservesPitch,
        seeks:[...audioSeeks],src:audio.currentSrc.split(';')[0]}
    }})
    return result.result
  },clear)
}

async function until(read, matches) {
  for (let i=0; i<100; i++) {
    const result = await read()
    if (matches(result)) return result
    await new Promise(resolve=>setTimeout(resolve,80))
  }
  assert.fail('Condition did not become true: '+JSON.stringify(await read()))
}

function wav(seconds) {
  const rate = 22050, bytes = Math.round(rate * seconds) * 2
  const result = Buffer.alloc(44+bytes)
  result.write('RIFF'); result.writeUInt32LE(36+bytes,4)
  result.write('WAVEfmt ',8); result.writeUInt32LE(16,16)
  result.writeUInt16LE(1,20); result.writeUInt16LE(1,22)
  result.writeUInt32LE(rate,24); result.writeUInt32LE(rate*2,28)
  result.writeUInt16LE(2,32); result.writeUInt16LE(16,34)
  result.write('data',36); result.writeUInt32LE(bytes,40)
  return result.toString('base64')
}

async function playback() {
  const lab = await launch({port:18448,local:true,patchExtension:watchAudio})
  const {worker} = lab
  try {
    await worker.evaluate(audio=>{
      const dispatch = redubLocal
      globalThis.redubLocal = message => {
        if (message.action==='status') return {stage:'ready',pct:100,provider:'chrome',created:'2026-12-28',cues:[[0,2,'ไทย',0]]}
        if (message.action==='audio') return {audio,mime:'audio/wav',speed:1.5}
        return dispatch(message)
      }
    },wav(3))
    const page = await lab.open({mode:'dub'})
    const generate = page.locator('#redub-youtube #generate')
    await page.waitForFunction(()=>document.querySelector('video').readyState>=3)
    await generate.click()
    const read = () => playbackState(worker)
    const playing = await until(read, s=>!s.paused && s.time>.1)
    assert.equal(playing.src,'data:audio/wav')
    assert.equal(playing.pitch,true)
    assert.equal(playing.rate,1.5)
    const ended = await until(read, s=>s.paused && s.time>2.85)
    assert(ended.seeks.every(({from,to})=>to>=from), JSON.stringify(ended.seeks))
    await playbackState(worker,true)
    await page.evaluate(()=>{
      const video = document.querySelector('video')
      video.playbackRate=2
      video.currentTime=1
      return video.play()
    })
    const sought=await until(read,s=>!s.paused && s.time>1.45 && s.time<2.9)
    assert.equal(sought.rate,3)
    assert(sought.seeks.some(({to})=>to>=1.45 && to<1.9),JSON.stringify(sought.seeks))
    const afterSeek=await until(read,s=>s.paused && s.time>2.85)
    assert(afterSeek.seeks.slice(1).every(({from,to})=>to>=from),JSON.stringify(afterSeek.seeks))
    console.log('PASS scaled WAV playback finishes a 3 s clip in a 2 s slot, including after a seek at 2× video speed')
  } finally { await lab.close() }
}

async function journey() {
  const port = 18449
  const lab = await launch({port,local:true,patchExtension:dir=>{
    watchAudio(dir)
    replaceOnce(dir+'/local/offscreen.js','    async speak() {', `
      async speak() {
        const testSpeaks = Number(sessionStorage.getItem('testSpeaks'))
        sessionStorage.setItem('testSpeaks',String(testSpeaks+1))
        await chrome.runtime.sendMessage({testSpeaks:testSpeaks+1})
        if (testSpeaks>0) await new Promise(resolve=>setTimeout(resolve,12000))
    `)
  }})
  const {worker} = lab
  let service
  try {
    await worker.evaluate(() => {
      chrome.runtime.onMessage.addListener(message => {
        if (message.testSpeaks) globalThis.testSpeaks = message.testSpeaks
      })
      const dispatch = redubLocal
      globalThis.localCalls = []
      globalThis.redubLocal = message => { localCalls.push(message.action); return dispatch(message) }
    })
    const spec = {id:VIDEO,lang:'ja',track:'a.ja',provider:'chrome',voice:'piper',mode:'dub'}
    await worker.evaluate(spec => redubLocal({action:'captions',...spec,json:{events:[
      {tStartMs:0,dDurationMs:1000,segs:[{utf8:'Hello'}]},
      {tStartMs:3000,dDurationMs:1000,segs:[{utf8:'Goodbye'}]},
    ]}}),spec)
    const page = await lab.open({mode:'dub'})
    const panel = page.locator('#redub-youtube')
    await panel.locator('#generate').click()
    await panel.locator('#secondary [data-action=stop]').waitFor({timeout:8000}).catch(async error=>{
      console.error(await panel.locator('#view-title').textContent(),await panel.locator('#detail').textContent(),
        await worker.evaluate(spec=>redubLocal({action:'status',...spec}),spec))
      throw error
    })
    await until(()=>playbackState(worker), state=>state.src==='data:audio/wav' && state.time>0)
    service = await start({port})
    await panel.locator('[data-action=stop]').click()
    await panel.locator('[data-action=stop]').waitFor({state:'hidden'})
    assert.equal(await worker.evaluate(() => redubEngineFor()),'service')
    const speaks = () => worker.evaluate(() => globalThis.testSpeaks)
    const before = await speaks()
    assert.equal(before,2,'stop happened while the second synthesis was in flight')
    await page.close()
    const reopened = await lab.open({mode:'dub'})
    await reopened.locator('#redub-youtube #generate').click()
    await until(()=>playbackState(worker), state=>state.src==='data:audio/wav' && state.time>0)
    assert.equal(await speaks(),before,'reopening and playing requests no new synthesis')
    const reopenedPanel = reopened.locator('#redub-youtube')
    await reopenedPanel.locator('[data-action=mute]').click()
    await worker.evaluate(() => { localCalls.length=0 })
    await reopenedPanel.locator('[data-action=continue]').click()
    await until(()=>worker.evaluate(()=>localCalls), calls=>calls.includes('create'))
    await reopenedPanel.locator('.card[data-view=playing]').waitFor()   // the finished part plays on by itself
    await reopenedPanel.locator('[data-action=stop]').click()
    await until(()=>worker.evaluate(()=>localCalls), calls=>calls.includes('stop'))
    assert(!service.calls.some(call=>call.provider==='chrome'))
    assert.equal(await worker.evaluate(async ()=>(await chrome.storage.local.get('settings')).settings.voice),'edge-premwadee')
    console.log('PASS local panel creates, plays while running, stops, and replays saved audio while the service is selected')
  } finally { service?.close(); await lab.close() }
}

async function servicePlayback() {
  const port = 18450
  const service = await start({port})
  const lab = await launch({port,patchExtension:watchAudio})
  try {
    service.setScene(require('./uilab.cjs').SCENES.ready)
    const page = await lab.open({mode:'dub'})
    await page.evaluate(()=>{document.querySelector('video').playbackRate=2})
    await page.locator('#redub-youtube #generate').click()
    const playing = await until(()=>playbackState(lab.worker), s=>!s.paused && s.time>0)
    assert.equal(playing.rate,2)
    assert.equal(playing.src,'data:audio/mpeg')
    console.log('PASS service MP3 keeps the video rate')
  } finally { service.close(); await lab.close() }
}

async function serviceOffline() {
  const port = 18454
  const service = await start({port})
  const lab = await launch({port,patchExtension:watchAudio})
  try {
    service.setScene({status:{stage:'translate',pct:25}})
    await lab.worker.evaluate(()=>{
      const dispatch = redubLocal
      globalThis.localCalls = []
      globalThis.redubLocal = message => { localCalls.push(message.action); return dispatch(message) }
    })
    const page = await lab.open()
    const panel = page.locator('#redub-youtube')
    await panel.locator('#generate:is([data-action=stop],[data-action=cancel])').waitFor()
    await new Promise(resolve=>service.server.close(resolve))
    await panel.getByText('ต่อ Redub service ไม่ได้').waitFor()
    assert.equal(await panel.locator('[data-action=local]').count(),0,'an active service job is pinned to the service')
    await panel.locator('#generate').click()
    assert(await lab.worker.evaluate(()=>!localCalls.some(action=>['status','create','stop'].includes(action))))
    console.log('PASS a lost service job reports offline and stays on the service')
  } finally { service.close(); await lab.close() }
}

async function localPromptAndDownload() {
  const lab = await launch({port:18455,local:true})
  const {worker} = lab
  try {
    await worker.evaluate(async ()=>{
      await chrome.storage.local.set({serviceKnown:true})
      const route = redubRoute
      let refuseLocal = true
      globalThis.redubRoute = (message,options) => {
        if (message.action==='use-local' && refuseLocal) {
          refuseLocal = false
          throw Error('test failed local selection')
        }
        return route(message,options)
      }
      const dispatch = redubLocal
      let prepares = 0, downloading = false
      globalThis.localCalls = []
      globalThis.redubLocal = message => {
        localCalls.push(message)
        if (message.action==='prepare') {
          if (++prepares===3) return {stage:'error',failure:{code:'need-click'}}
          return {langReady:true,modelReady:false,failure:{code:'voice-download'}}
        }
        if (message.action==='voices') {
          return {voices:[{id:'piper',label:'Piper',free:true,ready:false,downloadable:true}]}
        }
        if (message.action==='create' && message.mode==='sub') return {stage:'idle',pct:0}
        if (message.action==='create' && message.mode==='dub') downloading=true
        if (downloading && ['status','create'].includes(message.action)) return {stage:'model',pct:42}
        return dispatch(message)
      }
    })
    const page = await lab.open()
    const panel = page.locator('#redub-youtube')
    await panel.getByText('ต่อ Redub service ไม่ได้').waitFor()
    assert.equal(await worker.evaluate(()=>localCalls.filter(m=>m.action==='create').length),0)
    await panel.locator('[data-action=local]').click()
    await panel.getByText('เปิดระบบพากย์ในเครื่องไม่ได้').waitFor()
    assert(await panel.locator('#generate').isEnabled(),'a failed local choice leaves reconnect usable')
    await panel.locator('[data-action=local]').click()
    await panel.locator('.card[data-view=first]').waitFor()   // the voice is not here yet: ask first
    assert.equal(await worker.evaluate(()=>localCalls.filter(m=>m.action==='create').length),0)
    await panel.locator('[data-action=later]').click()
    await panel.locator('[data-action=subs]').click()
    await panel.getByText('กดอีกครั้งเพื่อเริ่มแปล').waitFor()
    await panel.locator('#generate').click()
    await until(()=>worker.evaluate(()=>localCalls.find(m=>m.action==='create')), m=>m?.mode==='sub')
    await panel.locator('#generate',{hasText:'พากย์ไทย'}).click()
    await panel.locator('#generate',{hasText:'โหลดแล้วพากย์เลย'}).click()
    await panel.getByText('25 จาก 60 MB').waitFor()
    assert.deepEqual(await worker.evaluate(()=>localCalls.filter(m=>m.action==='create').map(m=>[m.mode,m.download ?? null])),
      [['sub',null],['dub',true]])
    assert(await worker.evaluate(()=>localCalls.some(m=>m.action==='voices' && m.lang==='ja')))
    assert(!(await panel.locator('#voice option[value=piper]').isDisabled()))
    console.log('PASS offline opt-in recovery, need-click retry, subtitle mode without a voice model, and dub download progress')
  } finally { await lab.close() }
}

async function lateHello(port, responds) {
  let heldProbes = 0, holdProbe = false, releaseHello
  const held = new Promise(resolve=>{ releaseHello = resolve })
  const calls = []
  const server = http.createServer(async (request,response)=>{
    let body = ''
    for await (const chunk of request) body += chunk
    const message = JSON.parse(body)
    calls.push(message.action)
    if (message.action==='hello' && holdProbe) {
      heldProbes++
      await held
      response.writeHead(responds ? 200 : 503,{'Content-Type':'application/json'})
      return response.end(JSON.stringify({protocol:2}))
    }
    response.writeHead(503).end()
  })
  await new Promise(resolve=>server.listen(port,'127.0.0.1',resolve))
  const lab = await launch({port,local:true})
  try {
    await lab.worker.evaluate(async ()=>{
      await chrome.storage.local.set({serviceKnown:true,connection:{url:REDUB_CONNECTION.url}})
      const route = redubRoute
      globalThis.engineAnswers = []
      globalThis.redubRoute = async (message,options) => {
        const result = await route(message,options)
        if (message.action==='engine') engineAnswers.push(result.engine)
        return result
      }
      const dispatch = redubLocal
      let running = false
      globalThis.actions = []
      globalThis.redubLocal = message => {
        actions.push(message.action)
        if (message.action==='prepare') return {langReady:true,modelReady:true}
        if (message.action==='create') running = true
        if (message.action==='stop') { running = false; return {stage:'idle'} }
        if (running && ['create','status'].includes(message.action)) return {stage:'voice',pct:40,cues:[]}
        return dispatch(message)
      }
    })
    const page = await lab.open({mode:'dub'}, {tracks:[
      {languageCode:'ja',vssId:'a.ja',name:'Japanese'},
      {languageCode:'en',vssId:'a.en',name:'English'},
    ]})
    const panel = page.locator('#redub-youtube')
    await panel.locator('[data-action=local]').waitFor()
    holdProbe = true
    await until(()=>heldProbes, n=>n>0)
    await panel.locator('[data-action=local]').click()
    await panel.locator('[data-action=stop]').waitFor()
    const before = await lab.worker.evaluate(()=>actions.filter(action=>action==='status').length)
    releaseHello()
    await until(()=>lab.worker.evaluate(()=>engineAnswers),
      answers=>answers.length>=2 && answers.at(-1)===(responds ? 'service' : 'ask'))
    if (responds) {
      await until(async ()=>({
        local:await lab.worker.evaluate(()=>actions.filter(action=>action==='status').length),
        service:calls.includes('status'),
      }), result=>result.local>before || result.service)
    }
    assert(!calls.includes('status'),'late probe cannot reroute a running local job')
    await panel.locator('[data-action=stop]').click()
    assert(await lab.worker.evaluate(()=>actions.includes('stop')))
    assert(!calls.includes('stop'))
    const afterStop = await lab.worker.evaluate(()=>({
      status:actions.filter(action=>action==='status').length, selections:engineAnswers.length,
    }))
    await choose(panel,'#track','a.en')
    await until(()=>lab.worker.evaluate(()=>actions.filter(action=>action==='status').length),
      count=>count>afterStop.status)
    assert.equal(await lab.worker.evaluate(()=>engineAnswers.length),afterStop.selections,
      'changing tracks keeps the chosen engine without another probe')
    console.log('PASS panel ignores a late '+(responds ? 'service' : 'ask')+' answer and stops locally')
  } finally {
    releaseHello()
    server.closeAllConnections()
    server.close()
    await lab.close()
  }
}
const lateService = () => lateHello(18456,true)
const lateAsk = () => lateHello(18457,false)

async function offlinePreferences() {
  const lab = await launch({port:18458,local:true})
  try {
    await lab.worker.evaluate(async ()=>{
      await chrome.storage.local.set({serviceKnown:true})
      const route = redubRoute
      const gate = new Promise(resolve=>{globalThis.releaseSelection = resolve})
      globalThis.redubRoute = async (message,options) => {
        if (message.action==='engine') await gate
        return route(message,options)
      }
    })
    const page = await lab.open({mode:'dub',provider:'openrouter'},{deferPanel:true})
    const panel = page.locator('#redub-youtube')
    await choose(panel,'#provider','gemini')
    await choose(panel,'#model','gemini-4-neon-high')
    await choose(panel,'#voice','edge-niwat')
    const read = () => lab.worker.evaluate(async ()=>(await chrome.storage.local.get('settings')).settings)
    await until(read, s=>s.provider==='gemini' && s.model==='gemini-4-neon-high' && s.voice==='edge-niwat')
    await lab.worker.evaluate(()=>releaseSelection())
    await panel.locator('[data-action=local]').waitFor()
    await choose(panel,'#provider','claude')
    await choose(panel,'#voice','edge-premwadee')
    await until(read, s=>s.provider==='claude' && s.voice==='edge-premwadee')
    console.log('PASS service translator, model and voice changes persist before hello and while offline')
  } finally { await lab.close() }
}

async function libraryAvailability() {
  const port = 18459
  const lab = await launch({port,local:true})
  let service
  try {
    const page = await lab.ctx.newPage()
    await page.route('https://i.ytimg.com/**',route=>route.abort())
    await page.goto(new URL('library.html',lab.worker.url()).href)
    await page.locator('#videos-empty').waitFor()
    assert(await page.locator('#offline').isHidden(),'fresh library does not report a missing service')
    service = await start({port})
    service.setScene({status:{stage:'idle'},videos:[{id:VIDEO,title:'Saved service video',items:[]}]})
    await lab.worker.evaluate(()=>{ globalThis.redubLocal = () => new Promise(()=>{}) })
    await page.reload()
    await page.getByText('Saved service video').waitFor({timeout:4500})
    await page.locator('#clips-error').getByText('อ่านคลิปในเครื่องไม่ได้').waitFor()
    await lab.worker.evaluate(async ()=>{
      await chrome.storage.local.set({connection:{url:REDUB_CONNECTION.url}})
      const call = redubCall
      globalThis.redubCall = (message,options) => {
        if (message.action==='hello') return Promise.reject(Object.assign(Error('forbidden'),{kind:'forbidden',status:403}))
        return call(message,options)
      }
    })
    const watch = await lab.open()
    await watch.locator('#redub-youtube .card[data-view=service] #view-detail').getByText('service ตอบ แต่ไม่รับคำขอ ตรวจที่อยู่ในตั้งค่า').waitFor({timeout:4000})
    console.log('PASS bounded local failure, fresh library and refusal of a known service')
  } finally { service?.close(); await lab.close() }
}

async function reconnecting() {
  const port = 18446
  const lab = await launch({port,local:true})
  let service
  try {
    await lab.worker.evaluate(()=>chrome.storage.local.set({serviceKnown:true}))
    const page = await lab.open({mode:'dub'})
    const panel = page.locator('#redub-youtube')
    await panel.locator('[data-action=local]').waitFor()
    await choose(panel,'#provider','claude')
    await choose(panel,'#provider','gemini')
    await choose(panel,'#model','gemini-4-neon-high')
    await panel.locator('.card[data-view=service]').waitFor()
    service = await start({port})
    await panel.locator('#generate',{hasText:'เชื่อมต่อใหม่'}).click()
    await panel.locator('.card[data-view=idle]').waitFor()
    assert.equal(await panel.locator('[data-action=local]').count(),0)
    await panel.locator('#tune').click()
    assert(await panel.locator('.menu [data-menu=voice]').isVisible())
    assert.equal(await panel.locator('.menu [data-menu=translate] .v').innerText(),'Gemini · ละเอียด')
    await panel.locator('.menu [data-menu=translate]').click()
    assert.equal(await panel.locator('.menu .opt',{hasText:'สมดุล'}).count(),1,'the models of the chosen translator are listed')
    console.log('PASS the reconnect button brings the service back with the choices made while offline')
  } finally { service?.close(); await lab.close() }
}

async function offlineTrackChange() {
  const lab = await launch({port:18451,local:true})
  try {
    await lab.worker.evaluate(async ()=>{
      await chrome.storage.local.set({serviceKnown:true})
      const dispatch = redubLocal
      globalThis.redubLocal = message => {
        if (message.action==='library') return {items:[{lang:'ja',track:'a.ja',provider:'chrome',voices:['piper']}],jobs:[]}
        if (message.action==='status') return {
          stage:'ready',pct:100,provider:'chrome',created:'2026-12-28',cues:[[0,2,'สวัสดี',0]],
        }
        return dispatch(message)
      }
    })
    const page = await lab.open({mode:'dub'}, {tracks:[
      {languageCode:'ja',vssId:'a.ja',name:'Japanese'},
      {languageCode:'en',vssId:'a.en',name:'English'},
    ]})
    const panel = page.locator('#redub-youtube')
    await panel.locator('.card[data-view=done]').waitFor()
    await choose(panel,'#track','a.en')
    await panel.locator('[data-action=local]').waitFor()
    assert.equal(await panel.locator('.card[data-view=done]').count(),0,'the old track no longer shows as ready')
    assert(!await panel.locator('#generate').getByText('เล่นเสียงไทย').isVisible(),'the old track is no longer playable')
    assert(await panel.locator('#provider').isEnabled(),'service translator choices are enabled again')
    console.log('PASS changing tracks offline clears the previous local track and unlocks service choices')
  } finally { await lab.close() }
}

async function choiceDuringLibrary() {
  await Promise.all([checkLibraryChoice(18453,'library'),checkLibraryChoice(18444,'open')])
}

// The first library lookup is still waiting (for its answer, or for the offscreen page) when the user picks.
async function checkLibraryChoice(port, held) {
  const service = await start({port})
  const lab = await launch({port,local:true})
  try {
    await lab.worker.evaluate(held=>{
      const dispatch = redubLocal, open = redubLocalOpen
      const gate = new Promise(resolve=>{globalThis.releaseLibrary = resolve})
      const hold = () => { globalThis.libraryHeld = true; return gate }
      if (held==='open') globalThis.redubLocalOpen = () => hold().then(open)
      globalThis.redubLocal = async message => {
        if (message.action==='library') {
          if (held==='library') await hold()
          return {items:[{lang:'ja',track:'a.ja',provider:'chrome',voices:['piper']}],jobs:[]}
        }
        if (message.action==='status') return {
          stage:'ready',pct:100,provider:'chrome',created:'2026-12-28',cues:[[0,2,'สวัสดี',0]],
        }
        return dispatch(message)
      }
    },held)
    const page = await lab.open({mode:'dub'},{deferPanel:true})
    const panel = page.locator('#redub-youtube')
    await until(()=>lab.worker.evaluate(()=>globalThis.libraryHeld), Boolean)
    await choose(panel,'#provider','claude')
    await choose(panel,'#voice','edge-niwat')
    await lab.worker.evaluate(()=>releaseLibrary())
    await panel.locator('#track option').first().waitFor({state:'attached'})
    await page.waitForTimeout(500)
    assert.equal(await panel.locator('.card[data-view=done]').count(),0,'the local item is not pinned over the choice')
    assert.equal(await panel.locator('#provider').inputValue(),'claude')
    assert(await panel.locator('#provider').isEnabled(),'the chosen translator stays selectable')
    assert.equal(await panel.locator('#voice').inputValue(),'edge-niwat')
    assert.equal(service.calls.filter(call=>call.action==='status').at(-1)?.provider,'claude')
    const saved = await lab.worker.evaluate(async ()=>(await chrome.storage.local.get('settings')).settings)
    assert.deepEqual([saved.provider,saved.voice],['claude','edge-niwat'])
    console.log('PASS a translator chosen while the first library lookup waits ('+held+') is kept whole')
  } finally { service.close(); await lab.close() }
}

// A dub whose clip plays under observation. hidden: only timeupdate drives sync(), as in a background
// tab. slow: play() stays pending until releaseStart(), and pause() rejects it, as the browser does.
async function playbackLab({port, clip, cues, hidden=false, slow=false}) {
  const lab = await launch({port,local:true,patchExtension:dir=>{
    watchAudio(dir)
    const file = dir+'/youtube.js'
    replaceOnce(file,'  audio.preservesPitch = true', `
      audio.preservesPitch = true
      globalThis.syncTicks = []
      globalThis.plays = []
      const play = audio.play.bind(audio), pause = audio.pause.bind(audio)
      const paused = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,'paused')
      let held = ${slow}, waitingStart = null
      globalThis.holdStart = () => { held = true }
      globalThis.releaseStart = () => {
        held = false
        const start = waitingStart
        waitingStart = null
        if (start) play().then(start.resolve,start.reject)
      }
      globalThis.rejectStart = () => { const start = waitingStart; waitingStart = null; start.reject(new DOMException('','NotSupportedError')) }
      Object.defineProperty(audio,'paused',{get:()=>!waitingStart && paused.get.call(audio)})
      audio.play = () => {
        plays.push({tick:syncTicks.length,at:audio.currentTime,video:video.currentTime,seeks:audioSeeks.length})
        return held ? new Promise((resolve,reject)=>{ waitingStart = {resolve,reject} }) : play()
      }
      audio.pause = () => {
        const start = waitingStart
        waitingStart = null
        pause()
        start?.reject(new DOMException('','AbortError'))
      }
    `)
    if (hidden) {
      replaceOnce(file,'    frame = requestAnimationFrame(tick)\n','')
      replaceOnce(file,'if (document.hidden && (dubActive || subsOn || heldStart || wantPlay)) sync()','if (dubActive || subsOn) { syncTicks.push(video.currentTime); sync() }')
    }
  }})
  await lab.worker.evaluate(({clip,cues})=>{
    const dispatch = redubLocal
    globalThis.redubLocal = message => {
      if (message.action==='status') return {stage:'ready',pct:100,provider:'chrome',created:'2026-12-28',cues}
      if (message.action==='audio') return clip
      return dispatch(message)
    }
  },{clip,cues})
  const page = await lab.open({mode:'dub'})
  await page.waitForFunction(()=>document.querySelector('video').readyState>=3)
  const read = (call='') => lab.worker.evaluate(async call=>{
    const [tab] = await chrome.tabs.query({active:true,url:'https://www.youtube.com/watch?*'})
    const [{result}] = await chrome.scripting.executeScript({target:{tabId:tab.id},args:[call],func:call=>{
      if (call) globalThis[call]()
      return {plays,seeks:audioSeeks,ticks:syncTicks,time:observedAudio.currentTime,paused:observedAudio.paused,
        seeking:observedAudio.seeking,ended:observedAudio.ended,duration:observedAudio.duration,video:document.querySelector('video').currentTime}
    }})
    return result
  },call)
  const video = (action,value) => page.evaluate(([action,value])=>{
    const video = document.querySelector('video')
    if (action==='seek') video.currentTime = value
    else if (action==='rate') video.playbackRate = value
    else return video[action]()
  },[action,value])
  return {lab,page,read,video,play:()=>page.locator('#redub-youtube #generate').click()}
}
const localWav = seconds => ({audio:wav(seconds),mime:'audio/wav',speed:1.5})
const serviceMp3 = () => ({audio:require('node:fs').readFileSync(__dirname+'/fixtures/line.mp3').toString('base64')})
const near = (actual,expected,within,message) =>
  assert(Math.abs(actual-expected)<=within,message+': '+actual+' is not within '+within+' of '+expected)

async function hiddenPlayback() {
  await Promise.all([
    checkHidden(18441,1,localWav(4.5)), checkHidden(18442,2,localWav(4.5)),
    checkHidden(18443,1,serviceMp3()), checkHidden(18452,2,serviceMp3()),
  ])
}

async function checkHidden(port, rate, clip) {
  const speed = clip.speed || 1, name = (clip.mime || 'audio/mpeg')+' at '+rate+'x'
  const {lab,read,video,play} = await playbackLab({port,clip,cues:[[2,6,'ไทย',0]],hidden:true})
  try {
    await video('rate',rate)
    await video('seek',1)
    await play()
    const state = await until(read, s=>s.video>3.9)
    assert.equal(state.plays.length,1,name+': one start for the line')
    const [start] = state.plays
    const due = state.ticks.findIndex(time=>time>=2)+1
    // one call loads the clip, the next one starts it
    assert(start.tick-due<=1,name+': the start waited '+(start.tick-due)+' ticks')
    near(start.at,(start.video-2)*speed,.151,name+': start position')
    assert.equal(state.seeks.length,start.seeks,name+': no jump inside the line '+JSON.stringify(state.seeks))
    near(state.time,(state.video-2)*speed,.3*rate,name+': position inside the line')
    // The clip ends before its line does. Seeking back must not replay it from zero.
    const ended = await until(read, s=>s.ended || s.video>5.9)
    // sync() ends a late clip where it is, so a slow machine may cut the last moment
    assert(ended.ended || ended.paused && ended.duration-ended.time<=.3*rate,name+': the clip played to its end '+JSON.stringify(ended))
    await video('seek',3)
    const again = await until(read, s=>s.plays.length>1 && !s.paused && !s.seeking && s.video>3.1)
    near(again.plays[1].at,(again.plays[1].video-3+1)*speed,.151,name+': restart position')
    near(again.time,(again.video-2)*speed,.3*rate,name+': position after the restart')
    console.log('PASS hidden tab starts '+name+' in one call, without a jump, and again after a seek back')
  } finally { await lab.close() }
}

async function slowPlayback() {
  await Promise.all([
    checkSlow(18441,localWav(4)), checkSlow(18442,serviceMp3()), checkLateStart(18443), checkPendingStart(18452),
  ])
}

async function checkSlow(port, clip) {
  const speed = clip.speed || 1, name = clip.mime || 'audio/mpeg'
  const {lab,read,play} = await playbackLab({port,clip,cues:[[0,4,'ไทย',0]],slow:true})
  try {
    await play()
    const initial = await until(read, s=>s.plays.length>0)
    const delayed = await until(read, s=>s.video>.7)
    assert.equal(delayed.plays.length,1,name+': a pending start gets no more play calls')
    assert.equal(delayed.seeks.length,initial.seeks.length,name+': a pending start gets no more seeks')
    await read('releaseStart')
    const state = await until(read, s=>!s.paused && !s.seeking && s.video>1.2)
    assert.equal(state.plays.length,1)
    assert.equal(state.seeks.length,initial.seeks.length+1,name+': one catch-up seek '+JSON.stringify(state.seeks))
    near(state.time,state.video*speed,.2,name+': aligned after the slow start')
    console.log('PASS a slow '+name+' start gets one play request and one catch-up seek')
  } finally { await lab.close() }
}

async function checkLateStart(port) {
  const {lab,read,play} = await playbackLab({port,clip:localWav(1),cues:[[0,4,'ไทย',0]],slow:true,hidden:true})
  try {
    await play()
    await until(read, s=>s.plays.length>0 && s.video*1.5>1)
    await read('releaseStart')
    const late = await until(read, s=>s.video>1.4)
    assert(late.paused,'a start that resolves past the end of the clip does not play on')
    assert(late.time<=late.plays[0].at+.16,'the late clip was not played from its old position: '+late.time)
    assert.equal(late.plays.length,1)
    console.log('PASS a start that resolves past the end of the clip is dropped')
  } finally { await lab.close() }
}

async function checkPendingStart(port) {
  const {lab,page,read,video,play} = await playbackLab({port,clip:localWav(9),cues:[[0,6,'ไทย',0],[6,12,'ไทย',1]],slow:true})
  const ad = on => page.evaluate(on=>document.querySelector('#movie_player').classList.toggle('ad-showing',on),on)
  const starts = n => until(read, s=>s.plays.length===n)
  try {
    await play()
    await starts(1)
    await video('pause')
    await video('play')
    await starts(2)
    await video('seek',2)
    near((await starts(3)).plays[2].at,3,.4,'restart after a video seek')
    await ad(true)
    await page.waitForTimeout(100)
    await ad(false)
    await starts(4)
    await video('seek',7)
    near((await starts(5)).plays[4].at,1.5,.4,'start of the next clip')
    await read('rejectStart')
    await page.locator('#redub-youtube .card:not(.playing)').waitFor()
    await play()
    await starts(6)
    await read('releaseStart')
    await until(read, s=>!s.paused && s.time>1.5)
    console.log('PASS a pending start ends with pause, seek, ad, clip change, refusal and reset')
  } finally { await lab.close() }
}

// A paid job needs the OpenRouter permission; only extension pages may say the key changed, and that
// message alone never opens the offscreen document.
async function paidGate() {
  const lab = await launch({port:18444,local:true})
  const {worker} = lab
  const documents = () => worker.evaluate(async () =>
    (await chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT']})).length)
  try {
    const paid = {action:'create',source:'local',id:VIDEO,lang:'th',provider:'openrouter',
      model:'google/gemini-3.8-flash',mode:'dub',voice:'gemini-kore',acceptedUsd:1}
    await worker.evaluate(() => { chrome.permissions.contains = async spec => {
      globalThis.asked = spec
      return false
    } })
    const refused = await worker.evaluate(message => redubRoute(message),paid)
    assert.equal(refused.failure?.code,'key-permission')
    assert.equal(refused.source,'local')
    assert.deepEqual(await worker.evaluate(() => asked),{origins:['https://openrouter.ai/*']})
    assert.equal(await documents(),0,'a refused job opens nothing')
    // without a price nothing paid can start: the engine may open a finished dub, so it gets the message
    const {acceptedUsd, ...unpriced} = paid
    const saved = await worker.evaluate(message => redubRoute(message),unpriced)
    assert.notEqual(saved.failure?.code,'key-permission')
    assert.equal(await documents(),1)
    await worker.evaluate(() => chrome.offscreen.closeDocument())

    await worker.evaluate(() => {
      const send = chrome.runtime.sendMessage.bind(chrome.runtime)
      globalThis.relayed = []
      chrome.runtime.sendMessage = message => {
        if (message.target==='redub-local' && message.message.action!=='ping') relayed.push(message.message)
        return send(message)
      }
    })
    const extension = await lab.ctx.newPage()
    // a page with no script of its own, so nothing else opens the offscreen document
    await extension.goto(new URL('manifest.json',worker.url()).href)
    const changed = () => extension.evaluate(() => chrome.runtime.sendMessage({service:'redub',ask:{action:'key-changed'}}))
    assert.equal(await documents(),0)
    assert.deepEqual(await changed(),{ok:true})
    assert.equal(await documents(),0,'no document for this message alone')
    assert.deepEqual(await worker.evaluate(() => relayed),[])
    await worker.evaluate(() => redubLocalOpen())
    await worker.evaluate(() => { relayed.length = 0 })
    assert.deepEqual(await changed(),{ok:true},'an engine that does not know the message is tolerated')
    const relayedChanges = () => worker.evaluate(() => relayed.filter(message => message.action==='key-changed'))
    assert.deepEqual(await relayedChanges(),[{action:'key-changed'}])

    await lab.open({},{injectPanel:false})
    const fromPage = await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({url:'https://www.youtube.com/watch?*'})
      const [{result}] = await chrome.scripting.executeScript({target:{tabId:tab.id},
        func:() => chrome.runtime.sendMessage({service:'redub',ask:{action:'key-changed'}})})
      return result
    })
    assert.equal(fromPage.stage,'rejected','a content script cannot send key-changed')
    assert.equal((await relayedChanges()).length,1)

    await worker.evaluate(() => { chrome.permissions.contains = async () => true })
    // the worker says whether prices may be read, whatever the message says; other messages stay as they are
    const relayedFor = async (message,contains) => {
      await worker.evaluate(contains => { relayed.length = 0; chrome.permissions.contains = async () => contains },contains)
      await worker.evaluate(message => redubLocal(message),message)
      return worker.evaluate(() => relayed)
    }
    const {acceptedUsd:_, ...opened} = paid
    for (const may of [true,false]) {
      for (const message of [{action:'voices',lang:'th'},opened]) {
        for (const said of [{},{mayFetchPrices:!may}]) {
          assert.deepEqual(await relayedFor({...message,...said},may),[{...message,mayFetchPrices:may}])
        }
      }
    }
    // an answer that fails counts as no: free work never waits for this permission
    await worker.evaluate(() => { relayed.length = 0; chrome.permissions.contains = async () => { throw Error('permissions') } })
    const free = {...opened,provider:'chrome',model:'chrome',voice:'piper'}
    for (const message of [{action:'voices',lang:'th'},free]) await worker.evaluate(message => redubLocal(message),message)
    assert.deepEqual(await worker.evaluate(() => relayed),[{action:'voices',lang:'th',mayFetchPrices:false},{...free,mayFetchPrices:false}])
    assert.equal((await worker.evaluate(message => redubLocal(message),paid)).failure.code,'key-permission')
    assert.deepEqual(await relayedFor({action:'queue'},true),[{action:'queue'}])
    const allowed = await worker.evaluate(message => redubRoute(message),paid)
    assert.notEqual(allowed.failure?.code,'key-permission')
    assert((await worker.evaluate(() => relayed)).some(message => message.action==='create' && message.provider==='openrouter'))
    console.log('PASS paid create needs the permission; key-changed only from an extension page')
  } finally { await lab.close() }
}

// One voice, or one set of subtitles, is deleted from the library page while tabs show and play the clip.
async function removePart() {
  const lab = await launch({port:18440,local:true})
  const {worker} = lab
  const url = page => new URL(page,worker.url()).href
  const free = 'ja~a.ja~chrome~chrome', paid = 'ja~a.ja~openrouter~google__gemini-3.8-flash'
  const [KORE,FLASH] = ['gemini-lite-kore','gemini-flash-kore']
  const errors = []
  try {
    const spec = {id:VIDEO,lang:'ja',track:'a.ja',provider:'chrome',voice:'piper',mode:'dub'}
    await worker.evaluate(async spec => {
      await redubLocal({action:'captions',...spec,json:{events:[
        {tStartMs:0,dDurationMs:7000,segs:[{utf8:'Hello'}]},{tStartMs:8000,dDurationMs:7000,segs:[{utf8:'Goodbye'}]}]}})
      await redubLocal({action:'create',...spec})
    },spec)
    await until(()=>worker.evaluate(spec=>redubLocal({action:'status',...spec}),spec), s=>s.stage==='ready')
    const library = await lab.ctx.newPage()
    await library.goto(url('library.html'))
    await library.addScriptTag({url:url('local/store.js')})
    // what the free pair made, stored as two paid voices too
    await library.evaluate(async ({id,free,paid,voices}) => {
      const store = globalThis.testStore = await redubStore.open()
      const subs = await store.getSubs(id+'/'+free), voice = await store.getVoice(id+'/'+free+'~piper')
      await store.putSubs(id+'/'+paid,{...subs,created:new Date(Date.now()+60000).toISOString()})
      for (const name of voices) for (const row of Object.keys(voice.clips)) {
        await store.putClip(id+'/'+paid+'~'+name,Number(row),await store.getClip(id+'/'+free+'~piper',Number(row)),{...voice,voice:name})
      }
    },{id:VIDEO,free,paid,voices:[KORE,FLASH]})
    const stored = () => library.evaluate(async id => {
      const {subs,voices} = await testStore.records(id)
      return {subs:subs.map(s=>s.key.slice(12)),voices:voices.map(v=>v.key.slice(12)),clips:Object.keys(await testStore.sizes(id))}
    },VIDEO)
    const all = {subs:[free,paid],voices:[free+'~piper',paid+'~'+FLASH,paid+'~'+KORE]}
    all.clips = all.voices
    assert.deepEqual(await stored(),all)

    // each tab marks its panel, plays, and hears of what was stored
    const show = async (localVoice,part,voice) => {
      const page = await lab.open({mode:'dub',localVoice})
      page.on('pageerror',error => errors.push(String(error)))
      await page.waitForFunction(([part,voice]) => {
        const host = document.querySelector('#redub-youtube')
        return host?.dataset.part===part && host.dataset.voice===voice && host.shadowRoot.querySelector('.card').dataset.view==='done'
      },[part,voice],{timeout:8000})
      await page.locator('#redub-youtube #generate').click()
      await page.locator('#redub-youtube .card.playing').waitFor()
      await page.evaluate(() => {
        const video = document.querySelector('video')
        video.loop = true
        document.querySelector('#redub-youtube').marked = true
        window.told = 0
        document.addEventListener('redub-stored',() => { told++ })
      })
      return page
    }
    const first = await show(KORE,paid,KORE), second = await show(FLASH,paid,FLASH)
    const state = page => page.evaluate(() => {
      const host = document.querySelector('#redub-youtube')
      return {same:host?.marked===true,playing:!!host?.shadowRoot.querySelector('.card.playing'),
        part:host?.dataset.part,voice:host?.dataset.voice,told}
    })
    const untouched = voice => ({same:true,playing:true,part:paid,voice,told:0})

    await worker.evaluate(() => {
      const dispatch = redubLocal
      globalThis.partCalls = []
      globalThis.redubLocal = async message => {
        if (['queue','remove-part','create'].includes(message.action)) partCalls.push(message.action)
        if (message.action==='queue' && globalThis.fakeQueue) return fakeQueue
        return dispatch(message)
      }
    })
    const calls = () => worker.evaluate(() => partCalls.splice(0))
    const ask = (page,message) => page.evaluate(message => chrome.runtime.sendMessage(message).then(r => r ?? null,() => null),message)
    const remove = message => ask(library,{action:'library-remove-part',id:VIDEO,...message})
    // the library page itself reads the queue now and then: only what comes from here counts
    await library.evaluate(() => { for (let i = setInterval(()=>{},1e6); i>0; i--) { clearInterval(i); clearTimeout(i) } })
    await calls()

    // only the library page may ask
    const options = await lab.ctx.newPage()
    await options.goto(url('options.html'))
    await ask(options,{action:'library-remove-part',id:VIDEO,name:paid,voice:KORE})
    const fromTab = message => worker.evaluate(async message => {
      const [tab] = await chrome.tabs.query({url:'https://www.youtube.com/watch?*'})
      const [{result}] = await chrome.scripting.executeScript({target:{tabId:tab.id},args:[message],
        func:message => chrome.runtime.sendMessage(message).then(r => r ?? null,() => null)})
      return result
    },message)
    assert.equal(await fromTab({action:'library-remove-part',id:VIDEO,name:paid,voice:KORE}),null)
    for (const source of [undefined,'local']) {
      assert.equal((await fromTab({service:'redub',ask:{action:'remove-part',id:VIDEO,name:paid,voice:KORE,source}})).stage,'rejected')
    }
    await options.close()
    // an incomplete request, or a name that is not stored
    for (const message of [{},{name:''},{name:paid,voice:null},{name:paid,voice:''},{name:paid,voice:7},{name:paid,voice:KORE,id:'x'}]) {
      assert.equal((await remove(message)).ok,false,JSON.stringify(message))
    }
    assert.deepEqual((await calls()).filter(call => call==='remove-part'),[])
    assert.deepEqual(await remove({name:paid,voice:'gemini-lite'}),{ok:false,reason:'unavailable'})
    assert.deepEqual(await stored(),all)
    for (const [page,voice] of [[first,KORE],[second,FLASH]]) assert.deepEqual({...await state(page),told:0},untouched(voice))
    await calls()

    // busy, or no answer: no panel is touched
    const job = name => ({jobs:[{id:VIDEO,key:VIDEO+':'+name+'~'+KORE,stage:'queued'}]})
    for (const [queue,reason] of [[job(paid),'busy'],[{kind:'offline'},'unavailable']]) {
      await worker.evaluate(queue => { globalThis.fakeQueue = queue },queue)
      const told = (await state(first)).told
      assert.deepEqual(await remove({name:paid,voice:KORE}),{ok:false,reason})
      assert.deepEqual(await calls(),['queue'])
      assert.deepEqual(await state(first),{...untouched(KORE),told})
    }
    // a job on subtitles whose name starts alike, on another clip, or one that failed is not in the way
    await worker.evaluate(queue => { globalThis.fakeQueue = queue },{jobs:[...job(paid+'-lite').jobs,...job(free).jobs,
      {...job(paid).jobs[0],id:'bbbbbbbbbbb',key:'bbbbbbbbbbb:'+paid+'~'+KORE},{...job(paid).jobs[0],stage:'error'}]})

    const before = await state(second)
    assert.deepEqual(await remove({name:paid,voice:KORE}),{ok:true})
    assert.deepEqual(await calls(),['queue','remove-part'])
    const left = {subs:all.subs,voices:[free+'~piper',paid+'~'+FLASH]}
    assert.deepEqual(await stored(),{...left,clips:left.voices})
    // the tab that played it has a new panel with what is left; the other plays on
    const opened = await until(()=>state(first), s=>s.voice===FLASH)
    assert.deepEqual([opened.same,opened.playing,opened.part],[false,false,paid])
    assert.deepEqual(await state(second),{...before,told:before.told+1})
    const at = () => second.evaluate(() => document.querySelector('video').paused)
    assert.equal(await at(),false)

    // the engine finds a job that the queue did not show yet: the panel comes back as it was stored
    await worker.evaluate(() => {
      const dispatch = redubLocal
      globalThis.redubLocal = message => message.action==='remove-part' ? {failure:{code:'clip-busy'}} : dispatch(message)
      globalThis.realLocal = dispatch
    })
    assert.deepEqual(await remove({name:paid,voice:FLASH}),{ok:false,reason:'busy'})
    assert.equal((await until(()=>state(second), s=>s.voice===FLASH)).same,false)
    await worker.evaluate(() => { globalThis.redubLocal = realLocal; globalThis.fakeQueue = null })

    // the set with its voices: both tabs show what is left of the clip
    assert.deepEqual(await remove({name:paid}),{ok:true})
    assert.deepEqual(await stored(),{subs:[free],voices:[free+'~piper'],clips:[free+'~piper']})
    for (const page of [first,second]) await until(()=>state(page), s=>s.part===free && s.voice==='piper')
    assert.deepEqual((await calls()).filter(call => call==='create'),[],'an opened panel makes nothing')
    assert.deepEqual(errors,[])
    console.log('PASS one voice or one set of subtitles is deleted from the library page only, and only its panels are closed')
  } finally { await lab.close() }
}

const cases = {removePart,paidGate,routing,readiness,playback,journey,servicePlayback,serviceOffline,localPromptAndDownload,lateService,lateAsk,offlinePreferences,libraryAvailability,reconnecting,offlineTrackChange,choiceDuringLibrary,hiddenPlayback,slowPlayback}
const selected = process.argv.slice(2)
// The last two measure milliseconds of playback: they run when the other browsers are gone.
const timed = new Set(['hiddenPlayback','slowPlayback'])
;(async () => {
  const names = selected.length ? selected : Object.keys(cases)
  for (const group of [names.filter(name=>!timed.has(name)),...names.filter(name=>timed.has(name)).map(name=>[name])]) {
    for (const result of await Promise.allSettled(group.map(name=>cases[name]()))) if (result.status==='rejected') {
      console.error(result.reason)
      process.exitCode = 1
    }
  }
})()
