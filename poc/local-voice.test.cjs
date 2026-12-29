const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const {chromium} = require('playwright-core')
const {patchDefaults, replaceOnce} = require('./testlib.cjs')

const ext = path.join(__dirname, 'extension')
const modelName = 'th_TH-tsync2-medium.onnx'
const modelDir = path.join(os.homedir(), '.cache', 'redub')
const source = 'https://huggingface.co/rhasspy/piper-voices/resolve/6992629d6fdfcf57cbf19cae34e747a532a390f6/th/th_TH/tsync2/medium/'
const url = 'http://127.0.0.1:18442/' + modelName
const fixtures = require('./fixtures/g2p.json')

async function until(check) {
  for (let i = 0; i < 200; i++) {
    const result = await check()
    if (result) return result
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.fail('condition did not become true')
}

async function fakeBrowser() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'redub-local-fake-'))
  const dir = path.join(tmp, 'extension')
  let ctx
  try {
    fs.cpSync(ext, dir, {recursive:true, filter:file => path.basename(file) !== 'runtime'})
    patchDefaults(dir, 18444)
    fs.appendFileSync(path.join(dir, 'defaults.js'), '\nglobalThis.REDUB_LOCAL_FAKE = true\n')
    fs.writeFileSync(path.join(dir, 'test.html'), '<!doctype html><meta charset="utf-8">')
    const manifestFile = path.join(dir, 'manifest.json')
    const manifest = JSON.parse(fs.readFileSync(manifestFile))
    manifest.content_scripts = [{
      matches:['http://127.0.0.1/*', 'https://www.youtube.com/*'], js:['test-content.js'],
    }]
    fs.writeFileSync(manifestFile, JSON.stringify(manifest))
    fs.writeFileSync(path.join(dir, 'test-content.js'), `
      window.addEventListener('message', async ({source, data}) => {
        if (source !== window || !data?.request) return
        try {
          if (data.request === 'test-panel') {
            const port = chrome.runtime.connect({name:'redub-local-panel'})
            const timer = setTimeout(() => window.postMessage({result:'connected'}, '*'), 250)
            port.onDisconnect.addListener(() => {
              clearTimeout(timer)
              window.postMessage({result:'disconnected'}, '*')
            })
            return
          }
          const result = await chrome.runtime.sendMessage(data.request)
          window.postMessage({result:result ?? null}, '*')
        } catch { window.postMessage({result:null}, '*') }
      })
    `)
    ctx = await chromium.launchPersistentContext(path.join(tmp, 'profile'), {
      executablePath:process.env.CHROME, headless:true,
      args:['--disable-extensions-except=' + dir, '--load-extension=' + dir, require('./testlib.cjs').OFFLINE],
    })
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', {timeout:10_000})
    const extensionPage = await ctx.newPage()
    await extensionPage.goto(new URL('test.html', worker.url()).href)
    const open = {service:'redub', ask:{action:'open'}}
    const extSend = request => extensionPage.evaluate(request => chrome.runtime.sendMessage(request), request)
    const count = () => worker.evaluate(async () =>
      (await chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT']})).length)
    assert.deepEqual(await extSend(open), {ready:true,engine:'local',source:'local'})
    await worker.evaluate(() => chrome.offscreen.closeDocument())
    assert.deepEqual(await extSend(open), {ready:true,engine:'local',source:'local'})
    assert.equal(await count(), 1, 'open recreates a document closed outside redubLocal')
    const page = await ctx.newPage()
    await page.route('**/*', route => route.fulfill({contentType:'text/html', body:'<!doctype html>'}))
    const request = (action, fields) => ({service:'redub', ask:{action, source:'local', ...fields}})
    const send = request => page.evaluate(request => new Promise(resolve => {
      const receive = ({data}) => {
        if (!Object.hasOwn(data ?? {}, 'result')) return
        clearTimeout(timer)
        window.removeEventListener('message', receive)
        resolve(data.result)
      }
      const timer = setTimeout(() => { window.removeEventListener('message', receive); resolve(null) }, 5000)
      window.addEventListener('message', receive)
      window.postMessage({request}, '*')
    }), request)
    const id = 'aaaaaaaaaaa'
    await page.goto('http://127.0.0.1:18444/')
    assert.equal((await send(open)).stage, 'rejected', 'a non-YouTube content script cannot open the engine')
    assert.equal(await send('test-panel'), 'disconnected')
    for (const action of ['videos', 'remove', 'delete-model', 'queue']) {
      assert.equal((await send(request(action, {id}))).stage, 'rejected', action)
    }
    await worker.evaluate(async () => {
      await chrome.offscreen.closeDocument()
      const create = chrome.offscreen.createDocument.bind(chrome.offscreen)
      chrome.offscreen.createDocument = () => {
        chrome.offscreen.createDocument = create
        return Promise.reject(Error('test transient open failure'))
      }
    })
    await page.goto('https://www.youtube.com/watch?v=' + id)
    assert.equal(await send('test-panel'), 'connected')
    await until(async () => (await count()) === 1)
    assert.deepEqual(await send(open), {ready:true,engine:'local',source:'local'})
    for (const action of ['videos', 'storage', 'delete-model', 'sample']) {
      assert.equal((await send(request(action))).stage, 'rejected', action)
    }
    assert.equal((await send(request('remove', {id:'bbbbbbbbbbb'}))).stage, 'rejected')
    assert.equal((await send(request('status', {id:'bbbbbbbbbbb'}))).stage, 'rejected')
    assert.equal((await send(request('hello'))).engine, 'local')
    assert.deepEqual((await send(request('queue'))).jobs, [])
    assert.equal((await send(request('remove', {key:'missing'})))?.failure.code, 'local-error')
    assert.equal((await send(request('prepare', {lang:'en'}))).modelReady, true)
    const job = {id, lang:'en', mode:'dub'}
    await send(request('captions', {...job, json:{events:[{
      tStartMs:0, dDurationMs:1500, segs:[{utf8:'Hello'}],
    }]}}))
    await send(request('create', job))
    await until(async () => (await send(request('status', job)))?.stage === 'ready')
    assert.ok((await send(request('audio', {...job, row:0}))).audio)
    assert.equal((await extSend(request('videos'))).videos[0].id, id)
    // the panel of the clip itself may delete it, on this device only
    assert.equal((await send(request('remove', {id, source:undefined}))).stage, 'rejected')
    assert.equal((await send(request('remove', {id}))).removed, true)
    assert.deepEqual((await extSend(request('videos'))).videos, [])
    console.log('PASS local-voice fake dub, open recovery and sender restrictions')
  } finally {
    await ctx?.close()
    fs.rmSync(tmp, {recursive:true, force:true})
  }
}

async function main() {
  if (!process.env.CHROME || !fs.existsSync(process.env.CHROME)) return console.log('SKIP local-voice (CHROME missing)')
  await fakeBrowser()
  const required = [[path.join(ext, 'runtime/g2p.tgz'), 'runtime'],
    ...['', '.json'].map(suffix => [path.join(modelDir, modelName + suffix), 'voice model'])]
  const missing = required.find(([file]) => !file || !fs.existsSync(file))
  if (missing) return console.log('SKIP local-voice real voice (' + missing[1] + ' missing)')

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'redub-local-voice-'))
  const dir = path.join(tmp, 'extension')
  let damage = 'truncated'
  const server = http.createServer((req, res) => {
    if (!['/' + modelName, '/' + modelName + '.json'].includes(req.url)) {
      res.writeHead(404).end()
      return
    }
    res.setHeader('Access-Control-Allow-Origin', '*')
    const file = path.join(modelDir, req.url.slice(1))
    if (damage === 'truncated' && req.url.endsWith('.onnx')) return res.end('truncated')
    if (damage === 'json' && req.url.endsWith('.json')) {
      const bytes = fs.readFileSync(file)
      bytes[0] ^= 1
      return res.end(bytes)
    }
    fs.createReadStream(file).pipe(res)
  })
  let ctx
  try {
    fs.cpSync(ext, dir, {recursive:true})
    patchDefaults(dir, 18441)
    replaceOnce(path.join(dir, 'defaults.js'), source + modelName, url)
    assert.ok(!fs.readFileSync(path.join(dir, 'defaults.js'), 'utf8').includes(source))
    replaceOnce(path.join(dir, 'local/offscreen.js'), '5 * 60_000', '800')
    fs.writeFileSync(path.join(dir, 'test.html'),
      '<!doctype html><meta charset="utf-8"><script src="local/model.js"></script>')
    await new Promise((resolve, reject) => server.once('error', reject).listen(18442, '127.0.0.1', resolve))
    ctx = await chromium.launchPersistentContext(path.join(tmp, 'profile'), {
      executablePath:process.env.CHROME, headless:true,
      args:['--disable-extensions-except=' + dir, '--load-extension=' + dir, require('./testlib.cjs').OFFLINE],
    })
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', {timeout:10_000})
    const page = await ctx.newPage()
    await page.goto(new URL('test.html', worker.url()).href)
    const send = message => worker.evaluate(message => redubLocal(message), message)
    const count = () => worker.evaluate(async () =>
      (await chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT']})).length)
    const open = await worker.evaluate(async () => {
      await Promise.all([redubLocalOpen(), redubLocalOpen()])
      return chrome.runtime.sendMessage({target:'redub-local', message:{action:'hello'}})
    })
    assert.equal(open.engine, 'local', 'open then click: listener ready when open resolves')
    assert.equal(await count(), 1, 'two callers open one offscreen document')
    await page.evaluate(() => { globalThis.panel = chrome.runtime.connect({name:'redub-local-panel'}) })
    await page.waitForTimeout(1300)
    assert.equal(await count(), 1, 'panel port keeps the document open')
    const documentId = () => worker.evaluate(async () =>
      (await chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT']}))[0]?.documentId)
    const original = await documentId()
    await worker.evaluate(() => chrome.offscreen.closeDocument())
    await until(async () => { const id = await documentId(); return id && id !== original })
    await page.waitForTimeout(1300)
    assert.equal(await count(), 1, 'the panel bridge reopens and holds the replacement document')
    const prepare = (download = false) => send({action:'prepare', lang:'th', download})
    for (const kind of ['truncated', 'json']) {
      damage = kind
      assert.deepEqual(await prepare(true), {langReady:true, modelReady:false, pct:0})
      assert.equal(await until(async () => (await prepare()).failure?.code), 'voice-download')
      assert.equal((await send({action:'voices', lang:'th'})).voices[0].ready, false)
    }
    // a voice stored by an earlier version, under the address of that time, still counts
    await page.evaluate(async () => {
      const old = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/th/th_TH/tsync2/medium/th_TH-tsync2-medium.onnx'
      await (await caches.open('redub-voice-1')).put(old,new Response('earlier voice'))
    })
    assert.equal((await send({action:'voices', lang:'th'})).voices[0].ready, true, 'an earlier download is kept')
    assert.equal((await send({action:'delete-model'})).removed, true)
    damage = null
    await prepare(true)
    await until(async () => (await prepare()).modelReady)
    assert.equal((await send({action:'storage'})).model, 63221984 + 6013)
    assert.ok((await send({action:'sample'})).audio, 'real voice through offscreen engine')

    const result = await page.evaluate(async texts => {
      const worker = new Worker('local/voice-worker.js', {type:'module'})
      const call = data => new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(Error('voice worker timed out')), 30_000)
        worker.onmessage = ({data}) => { clearTimeout(timeout); resolve(data) }
        worker.onerror = () => { clearTimeout(timeout); reject(Error('voice worker error')) }
        worker.postMessage(data)
      })
      try {
        const ids = []
        for (const text of texts) ids.push((await call({action:'ids', text})).ids)
        const {pcm, rate, failure} = await call({action:'speak', text:texts[0], noise:0, plain:true})
        const seconds = async text => { const {pcm, rate} = await call({action:'speak', text, noise:0}); return pcm.length / rate }
        const spoken = [await seconds('เราใช้ และ ทุกวัน'), await seconds('เราใช้ iPhone และ Google ทุกวัน'),
          await seconds('วันนี้ฝนตกหนักแต่พรุ่งนี้แดดออก'), await seconds('วันนี้ฝนตกหนัก แต่พรุ่งนี้แดดออก'), await seconds('♪')]
        return {ids, rate, failure, spoken, pcm:pcm && Array.from(pcm)}
      } finally { worker.terminate() }
    }, fixtures.map(row => row.text))
    assert.deepEqual(result.ids, fixtures.map(row => row.ids), 'all six Piper phoneme ID fixtures')
    assert.equal(result.failure, undefined)
    assert.equal(result.rate, 22050)
    const [without, english, joined, paused, nothing] = result.spoken
    assert(english > without + .5, `English words are spoken: ${english} s, without them ${without} s`)
    assert(paused > joined + .15, `a space is a pause: ${paused} s, without it ${joined} s`)
    assert.equal(nothing, 0)
    const ref = fs.readFileSync(path.join(__dirname, 'fixtures/voice0.pcm'))
    assert.equal(result.pcm.length, ref.length / 4)
    let xy = 0, xx = 0, yy = 0
    for (const [i, x] of result.pcm.entries()) {
      const y = ref.readFloatLE(4 * i)
      xy += x * y
      xx += x * x
      yy += y * y
    }
    const correlation = xy / Math.sqrt(xx * yy)
    assert.ok(correlation >= 0.9999, 'voice equals Python: ' + correlation)
    console.log('PASS voice equals Python (' + result.pcm.length + ' samples, correlation ' + correlation + ')')
    // Hold the close call after the worker has committed to closing. A concurrent dispatch
    // must wait, reopen, and reach the replacement document.
    await worker.evaluate(() => {
      const close = globalThis.realClose = chrome.offscreen.closeDocument.bind(chrome.offscreen)
      chrome.offscreen.closeDocument = () => new Promise(resolve => {
        globalThis.releaseClose = () => resolve(close())
      })
    })
    await page.evaluate(() => panel.disconnect())
    await until(() => worker.evaluate(() => Boolean(globalThis.releaseClose)))
    const reopened = send({action:'hello'})
    await until(() => worker.evaluate(() => localRequests > 0))
    await worker.evaluate(() => releaseClose())
    assert.equal((await reopened).engine, 'local')
    await worker.evaluate(() => releaseClose = null)
    await until(() => worker.evaluate(() => Boolean(globalThis.releaseClose)))
    await worker.evaluate(() => {
      releaseClose()
      chrome.offscreen.closeDocument = globalThis.realClose
    })
    await until(async () => (await count()) === 0)
    fs.renameSync(path.join(dir, 'runtime'), path.join(tmp, 'runtime'))
    assert.equal((await send({action:'sample'})).failure?.code, 'runtime-missing')
    fs.renameSync(path.join(tmp, 'runtime'), path.join(dir, 'runtime'))
    assert.ok((await send({action:'sample'})).audio, 'a fresh worker recovers from missing runtime')
    await worker.evaluate(() => chrome.offscreen.closeDocument())
    const voiceWorker = path.join(dir, 'local/voice-worker.js')
    const voiceCode = fs.readFileSync(voiceWorker)
    fs.writeFileSync(voiceWorker, "self.onmessage = () => { throw Error('test crash') }")
    assert.equal((await send({action:'sample'})).failure?.code, 'local-error')
    fs.writeFileSync(voiceWorker, voiceCode)
    assert.ok((await send({action:'sample'})).audio, 'a fresh worker recovers from a crash')
    const races = await page.evaluate(async () => {
      const gate = () => {
        let resolve
        const promise = new Promise(done => { resolve = done })
        return {promise, resolve}
      }
      const bytes = new TextEncoder().encode('abc')
      const spec = {size:3, sha256:'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'}
      globalThis.REDUB_VOICE_MODEL = {url:'http://127.0.0.1:18442/race', onnx:spec, json:spec}
      const model = redubVoiceModel()
      const first = gate(), started = gate()
      globalThis.fetch = async () => {
        started.resolve()
        await first.promise
        return new Response(bytes)
      }
      const controller = new AbortController()
      const abandoned = model.download(() => {}, controller.signal).catch(error => error.code)
      await started.promise
      controller.abort()
      globalThis.fetch = async () => new Response(bytes)
      const progress = []
      await model.download(value => progress.push(value))
      first.resolve()
      const aborted = await abandoned
      const retained = await model.ready()

      const put = Cache.prototype.put
      const writing = gate(), release = gate()
      Cache.prototype.put = async function (...args) {
        // Consume and write the bytes before letting put() return to the model.
        await put.apply(this, args)
        writing.resolve()
        await release.promise
      }
      const late = model.download(() => {}).catch(error => error.code)
      await writing.promise
      const removed = model.remove()
      release.resolve()
      await removed
      const lateResult = await late
      Cache.prototype.put = put
      return {aborted, retained, progress, lateResult, ready:await model.ready(),
        cacheExists:await caches.has('redub-voice-1')}
    })
    assert.deepEqual(races, {aborted:'voice-download', retained:true, progress:[50, 100],
      lateResult:'voice-download', ready:false, cacheExists:false}, 'aborted and late writes cannot win')
    console.log('PASS local-voice')
  } finally {
    await ctx?.close()
    server.close()
    fs.rmSync(tmp, {recursive:true, force:true})
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
