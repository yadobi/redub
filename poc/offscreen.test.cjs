// offscreen.js in a fake page: what it asks of the voice worker, and when it lets the worker go.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ext = path.join(__dirname,'extension')
const id = 'aaaaaaaaaaa'

function open({files = new Set(['runtime/cmudict.txt']), engineIdle, key, openrouter, localStorage} = {}) {
  const workers = [], timers = new Map(), listeners = [], started = [], requests = [], listed = [], logged = []
  let now = 0, serial = 0, answer = true
  const base = 'chrome-extension://test/'
  const box = {
    console:Object.fromEntries(['log','info','debug','warn','error'].map(level => [level,(...line) => logged.push(line)])), URL, AbortController, AbortSignal, Blob, structuredClone, DOMException, btoa,
    setTimeout(run, ms) { timers.set(++serial, {run, at:now + ms}); return serial },
    clearTimeout:key => { timers.delete(key) },
    fetch:async (url, options) => {
      if (String(url).startsWith('https://openrouter.ai/')) {
        if (String(url).endsWith('/endpoints')) {
          listed.push({url:String(url), options})
          return {status:200, json:async () => ({data:{endpoints:[{tag:'x', pricing:{prompt:'0.000001', completion:'0.000012'}}]}})}
        }
        requests.push({url:String(url), options})
        return openrouter(String(url), JSON.parse(options.body))
      }
      const name = String(url).replace(base,'')
      if (!files.has(name)) throw TypeError('Failed to fetch')
      return {ok:true, body:{cancel:async () => {}}}
    },
    Worker:class {
      constructor(file) { this.file = file; this.alive = true; workers.push(this) }
      postMessage() { if (answer) queueMicrotask(() => this.reply()) }
      reply() { this.onmessage({data:{pcm:new Float32Array(2205), rate:22050}}) }
      terminate() { this.alive = false }
    },
    chrome:{runtime:{id:'test', getURL:name => base + name, sendMessage:async message => { started.push(message) },
      getManifest:() => ({version:'0'}),
      onConnect:{addListener() {}}, onMessage:{addListener:listener => listeners.push(listener)}}},
  }
  if (localStorage) box.localStorage = localStorage
  box.globalThis = box
  vm.createContext(box)
  for (const file of ['i18n.js','local/openrouter.js','local/paid-data.js','local/prices.js','local/paid.js','local/core.js','local/store.js','local/engine.js'])
    vm.runInContext(fs.readFileSync(path.join(ext,file),'utf8'),box,{filename:file})
  if (engineIdle) {
    const createEngine = box.redubEngine
    box.redubEngine = options => ({...createEngine(options),idle:engineIdle})
  }
  let downloads = 0
  box.redubKey = {ready:async () => key !== undefined, get:async () => key ?? null}
  box.redubStore.open = box.redubStore.memory
  box.redubVoiceModel = () => ({ready:async () => true, size:async () => 1, remove:async () => {}, download:async () => { downloads++ }})
  vm.runInContext(fs.readFileSync(path.join(ext,'local/offscreen.js'),'utf8'),box,{filename:'local/offscreen.js'})
  return {
    workers, files, requests, listed, logged, get downloads() { return downloads },
    hold() { answer = false },
    async pass(ms) {
      now += ms
      for (const [key, timer] of [...timers]) if (timer.at <= now) { timers.delete(key); timer.run() }
      await new Promise(resolve => setImmediate(resolve))
    },
    send:message => new Promise(resolve => listeners[0]({target:'redub-local', message},
      {id:'test', url:base + 'worker.js'},resolve)),
  }
}

;(async () => {
  // a minute without speech ends the worker (it holds the voice in memory); the next line starts another
  const page = open()
  assert((await page.send({action:'sample'})).audio)
  assert.equal(page.workers.length,1)
  await page.pass(40_000)
  assert((await page.send({action:'sample'})).audio)
  await page.pass(40_000)
  assert.equal(page.workers.length,1)
  assert.equal(page.workers[0].alive,true,'speech starts the minute again')
  await page.pass(30_000)
  assert.equal(page.workers[0].alive,false,'gone after a minute without speech')
  assert((await page.send({action:'sample'})).audio)
  assert.equal(page.workers.length,2)
  // a line that takes longer than a minute is not cut off
  page.hold()
  const slow = page.send({action:'sample'})
  await page.pass(1)
  await page.pass(70_000)
  assert.equal(page.workers[1].alive,true,'not in the middle of a line')
  page.workers[1].reply()
  assert((await slow).audio)

  let idle = false
  const busy = open({engineIdle:() => idle})
  assert((await busy.send({action:'sample'})).audio)
  await busy.pass(60_000)
  assert.equal(busy.workers[0].alive,true,'the engine still needs the worker')
  idle = true
  await busy.pass(59_999)
  assert.equal(busy.workers[0].alive,true,'the timer re-armed for a full minute')
  await busy.pass(1)
  assert.equal(busy.workers[0].alive,false,'the re-armed timer closes an idle worker')

  // a source checkout: no runtime folder
  const bare = open({files:new Set()})
  const [voice] = (await bare.send({action:'voices',lang:'th'})).voices
  assert.deepEqual([voice.ready,voice.downloadable,voice.runtimeMissing],[false,false,true])
  assert.equal((await bare.send({action:'prepare',id,lang:'th',download:true})).failure.code,'runtime-missing')
  assert.equal((await bare.send({action:'sample'})).failure.code,'runtime-missing')
  assert.equal(bare.downloads,0)
  assert.equal(bare.workers.length,0)
  bare.files.add('runtime/cmudict.txt')
  assert.equal((await bare.send({action:'voices',lang:'th'})).voices[0].ready,true,'seen again without a restart')
  const spec = {id,lang:'th',track:'.th',mode:'dub',voice:'piper'}
  await bare.send({...spec,action:'captions',json:{events:['สวัสดี','ครับ.'].map((utf8,i) => ({
    tStartMs:i * 1000,dDurationMs:1000,segs:[{utf8}],
  }))}})
  await bare.send({...spec,action:'create'})
  await bare.pass(0)
  const status = await bare.send({...spec,action:'status'})
  assert.equal(status.stage,'ready')
  assert.equal(status.cues.length,1)
  assert.equal(status.cues[0].length,4)
  assert.equal(status.cues[0][2],'สวัสดี ครับ.')
  assert.equal(status.speeds[0],1)

  // the engine learns only whether a key is saved
  const secret = 'sk-or-' + 'test'.repeat(5)
  for (const key of [undefined, secret]) {
    const paid = open({key,openrouter:() => ({status:401})})
    const answer = await paid.send({action:'voices',id,lang:'en',track:'.en',duration:900})
    assert.equal(answer.translators.openrouter.ready,key !== undefined)
    assert.deepEqual([answer.voices[1].ready,answer.voices[1].usd],[key !== undefined,0.14])
    if (key === undefined) {
      const create = await paid.send({action:'create',id,lang:'en',track:'.en',provider:'openrouter',
        voice:'gemini-lite-kore',duration:900,acceptedUsd:0.19})
      assert.equal(create.failure.code,'key-removed')
      assert.equal(paid.requests.length,0)
    }
    assert.equal(paid.listed.length,0,'the worker did not allow it')
    assert(!JSON.stringify(answer).includes(secret))
    assert.equal(paid.workers.length + paid.downloads,0)
  }

  // the price list: asked without the key, and kept in localStorage for the next document. A page whose
  // localStorage cannot be used has prices too.
  const kept = new Map(), ask = {action:'voices',id,lang:'en',track:'.en',duration:900,mayFetchPrices:true}
  const usable = {getItem:name => kept.get(name) ?? null,setItem:(name,text) => { kept.set(name,text) }}
  const blocked = {getItem() { throw Error('blocked') },setItem() { throw Error('blocked') }}
  for (const [localStorage,asked] of [[usable,3],[usable,0],[blocked,3],[undefined,3]]) {
    const priced = open({key:secret,localStorage})
    const answer = await priced.send(ask)
    assert.deepEqual([answer.voices[1].usd,answer.priceChecked,priced.listed.length],[0.27,true,asked])
    assert(!JSON.stringify(priced.listed).includes(secret))
    assert(priced.listed.every(({options}) => !options.headers && options.credentials==='omit' && options.redirect==='error'))
    assert.equal(priced.requests.length,0)
  }
  assert.deepEqual([...kept.keys()],['redub-prices'])

  // a paid dub through the real client: two sentences, and the key only in the request header
  const pcm = new Int16Array(24000).fill(8000)
  const wav = new ArrayBuffer(44 + pcm.byteLength), view = new DataView(wav)
  ;[[0,0x52494646],[8,0x57415645],[12,0x666d7420],[36,0x64617461]].forEach(([at,tag]) => view.setUint32(at,tag))
  ;[[4,36 + pcm.byteLength],[16,16],[24,24000],[28,48000],[40,pcm.byteLength]].forEach(([at,n]) => view.setUint32(at,n,true))
  ;[[20,1],[22,1],[32,2],[34,16]].forEach(([at,n]) => view.setUint16(at,n,true))
  new Int16Array(wav,44).set(pcm)
  const paid = open({key:secret,openrouter:url => url.endsWith('audio/speech')
    ? {status:200,arrayBuffer:async () => wav.slice(0)}
    : {status:200,json:async () => ({choices:[{message:{content:'{"0":"สวัสดี","1":"ครับ"}'}}]})}})
  const gemini = {id,lang:'en',track:'.en',provider:'openrouter',voice:'gemini-lite-kore',mode:'dub'}
  await paid.send({...gemini,action:'captions',json:{events:['Hello.','Sir.'].map((utf8,i) => ({
    tStartMs:i * 2000,dDurationMs:1000,segs:[{utf8}],
  }))}})
  const answers = [await paid.send({...gemini,action:'create',duration:4,acceptedUsd:0.02})]
  for (let i = 0; i < 20; i++) await paid.pass(0)
  answers.push(await paid.send({...gemini,action:'status'}))
  assert.equal(answers[1].stage,'ready')
  assert.equal(answers[1].cues.length,2)
  const sound = (await paid.send({...gemini,action:'audio',row:0})).audio
  assert.equal(Buffer.from(sound,'base64').readUInt32LE(24),24000)
  assert.deepEqual(paid.requests.map(({url}) => url.split('/v1/')[1]),['chat/completions','audio/speech','audio/speech'])
  assert(paid.requests.every(({options}) => options.headers.Authorization === 'Bearer ' + secret &&
    !options.body.includes(secret)))
  assert(!JSON.stringify(answers).includes(secret))
  assert.equal(paid.workers.length + paid.downloads,0)

  // a failure leaves one line for whoever looks into it: the path and what came back, no text and no key
  const bad = wav.slice(0)
  new DataView(bad).setUint16(22,2,true)
  const caption = 'Hello.', told = body => secret+' '+caption+' '+body
  const chat = content => ({status:200,json:async () => ({choices:[{message:{content}}]})})
  const thai = chat('{"0":"สวัสดี","1":"ครับ"}')
  for (const [code,line,answer] of [
    ['credit',['speech',403],speech => speech ? {status:403,text:async () => told('Key limit exceeded')} : thai],
    ['key-bad',['chat',401],() => ({status:401,text:async () => told('')})],
    ['provider',['chat',403],() => ({status:403,text:async () => told('flagged')})],
    ['provider',['speech','wav'],speech => speech ? {status:200,arrayBuffer:async () => bad.slice(0)} : thai],
    ['provider',['chat','reply'],() => chat(told('not JSON'))],
  ]) {
    const failing = open({key:secret,openrouter:url => answer(url.endsWith('audio/speech'))})
    await failing.send({...gemini,action:'captions',json:{events:[caption,'Sir.'].map((utf8,i) => ({
      tStartMs:i * 2000,dDurationMs:1000,segs:[{utf8}],
    }))}})
    await failing.send({...gemini,action:'create',duration:4,acceptedUsd:0.02})
    for (let i = 0; i < 20; i++) await failing.pass(0)
    const status = await failing.send({...gemini,action:'status'})
    assert.equal(status.failure?.code,code,line.join(' '))
    assert(failing.logged.length>=1)
    for (const entry of failing.logged) assert.deepEqual(entry,['Redub',...line])
    for (const text of [secret,caption,'สวัสดี','flagged','limit exceeded']) assert(!JSON.stringify([failing.logged,status.failure]).includes(text))
  }
  assert.deepEqual(paid.logged,[],'nothing when all went well')
  console.log('PASS offscreen')
})().catch(error => { console.error(error); process.exitCode = 1 })
