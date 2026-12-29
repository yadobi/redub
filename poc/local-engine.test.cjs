const assert = require('node:assert/strict')
const core = require('./extension/local/core.js')
const {memory} = require('./extension/local/store.js')
const redubEngine = require('./extension/local/engine.js')
require('./extension/local/paid-data.js')
require('./extension/local/paid.js')
require('./extension/local/prices.js')

const A = 'aaaaaaaaaaa', B = 'bbbbbbbbbbb', C = 'ccccccccccc'
const spec = {id:A, lang:'en', track:'.en', provider:'chrome', model:'chrome', mode:'dub', voice:'piper'}
const paidSpec = {provider:'openrouter', model:undefined, voice:'gemini-lite-kore'}
const pcm = (seconds = 1) => ({pcm:new Float32Array(22050 * seconds), rate:22050})
function gate() {
  let release
  const promise = new Promise(resolve => { release = resolve })
  return {promise, release}
}

const coded = code => Object.assign(new Error(code), {code})
const subKey = `${A}/en~.en~openrouter~google__gemini-3.8-flash`
// What OpenRouter answers: 16-bit mono WAV at 24 kHz.
function geminiWav(seconds = 1, level = 8000) {
  const n = Math.round(24000 * seconds), wav = Buffer.alloc(44 + n * 2)
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + n * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(24000, 24); wav.writeUInt32LE(48000, 28)
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(n * 2, 40)
  for (let i = 0; i < n; i++) wav.writeInt16LE(i % 2 ? level : -level, 44 + i * 2)
  return new Uint8Array(wav).buffer
}
const TRANSLATOR = 'google/gemini-3.8-flash', LITE = 'google/gemini-3.8-flash-lite-tts', FLASH = 'google/gemini-3.8-flash-tts'
const HOUR = 3600000
// What a press accepts: the prices of the voice and of the translation, both rounded, as the panel adds them.
const total = (answer, redo = false, id = paidSpec.voice) => {
  const voice = answer.voices.find(v => v.id === id)
  return Math.round(((redo ? voice.redoUsd : voice.usd) + (redo ? answer.redoTranslateUsd : answer.translateUsd)) * 100) / 100
}
// As the real client: a stop rejects the request at once.
const abortable = (signal, promise) => new Promise((resolve, reject) => {
  const abort = () => reject(new DOMException('Aborted', 'AbortError'))
  if (signal.aborted) return abort()
  signal.addEventListener('abort', abort, {once:true})
  Promise.resolve(promise).then(resolve, reject)
})

async function fixture(options = {}) {
  const store = await memory()
  const translated = [], spoken = [], ops = [], chats = [], sent = []
  const load = {now:0, most:0}
  let ready = options.ready ?? true
  let time = 0
  // OpenRouter's price list: what it says now, and each request for it
  const list = {...globalThis.redubPrices.base}, asked = []
  const now = () => 1760000000000 + time
  const deps = {
    core, store, graceMs:options.graceMs, now,
    prices:globalThis.redubPrices({now, async fetch(url) {
      const model = url.split('/models/')[1].replace('/endpoints', '')
      asked.push(model)
      await options.list?.()
      const {prompt, completion} = list[model]
      return {status:200, json:async () => ({data:{endpoints:[{tag:'x', pricing:{prompt:String(prompt), completion:String(completion)}}]}})}
    }}),
    paid:globalThis.REDUB_PAID, gemini:globalThis.redubPaid,
    openrouter:{
      async chat({model, text, signal, onCost}) {
        const data = JSON.parse(text.slice(globalThis.REDUB_PAID.prompt.length))
        const ids = Object.keys(data.lines).map(Number)
        chats.push({model, video:data.video, ids})
        await abortable(signal, options.chat?.(ids))
        onCost?.(options.cost ? options.cost(ids) : null)
        return JSON.stringify(Object.fromEntries(ids.map(id => [id, options.thai ? options.thai(id) : 'ไทย ' + id])))
      },
      async speech({model, voice, text, signal}) {
        const n = Number(text.split(' ').at(-1))
        sent.push({model, voice, text, n})
        load.most = Math.max(load.most, ++load.now)
        try { return await abortable(signal, options.speech ? options.speech(n) : geminiWav()) } finally { load.now-- }
      },
    },
    async keyReady() { ops.push(['key']); return options.key ? options.key() : false },
    translator:{
      async ready(lang) { ops.push(['ready', lang]); return true },
      async open(lang) {
        ops.push(['open', lang])
        return {
          async translate(text) {
            const n = Number.parseInt(text, 10)
            translated.push(n)
            await options.translate?.(n)
            return options.result ? options.result(text) : 'ไทย ' + n
          },
          close() { ops.push(['close', lang]) },
        }
      },
    },
    voice:{async speak(text) {
      ops.push(['speak', text])
      const n = Number(text.split(' ').at(-1))
      spoken.push(n)
      return options.speak ? options.speak(n) : pcm()
    }},
    model:{
      async ready() { ops.push(['model-ready']); return ready },
      async download(progress, signal) {
        ops.push(['download'])
        await options.download(progress, signal)
        ready = true
      },
      async size() { return ready ? 42 : 0 },
      async remove() { ready = false },
    },
  }
  const engine = redubEngine(deps)
  const send = (action, extra) => engine.dispatch({...spec, action, ...extra})
  const captions = (n, overrides = {}, spacing = 3) => send('captions', {
    ...overrides, meta:{title:'Clip'}, json:{events:Array.from({length:n}, (_, i) => ({
      tStartMs:i * spacing * 1000, dDurationMs:1000, segs:[{utf8:overrides.lang === 'th' ? 'ไทย ' + i : String(i) + (overrides.punctuated ? '.' : '')}],
    }))},
  })
  const paid = (action, extra) => send(action, {...paidSpec, duration:900, acceptedUsd:1, ...extra})
  const voice = async (id = paidSpec.voice) => store.getVoice(subKey + '~' + id)
  // Whether a paid create passes every check. It is stopped before it sends anything.
  const passes = async extra => {
    const answer = await send('create', {...paidSpec, ...extra})
    await send('stop', {...paidSpec, ...extra})
    await until(engine.idle)
    assert.deepEqual([chats, sent], [[], []])
    return answer.failure?.code ?? answer.stage
  }
  return {engine, send, captions, translated, spoken, ops, deps, chats, sent, load, paid, voice, passes, list, asked,
    numbers:() => sent.map(s => s.n), advance:ms => { time += ms }}
}

// N9GfS0Xrl5I at 6:56-7:15, as in sentences_test.py: the captions cut after "on my".
const WRIST = [[413.195, 418.495, 'my regular watches, and it [music]\nstayed in that drawer for about a month'],
  [416.595, 423.155, "until the battery died.\nWhat's interesting is that the whole"],
  [420.595, 428.355, 'time it kept giving me notifications and\ndata as if I had been wearing it all'],
  [426.555, 432.155, 'day, and that really made me doubt\neverything it told me while it was on my'],
  [431.275, 437.155, 'wrist.\nA long time ago, I had a regular sized'],
  [435.115, 443.355, 'gold Apple Watch, which I featured in\nepisodes from way [music] back, and that'],
  [439.395, 443.355, 'specific watch kept coming back to me.']]

// One sentence that is too long for a clip: the older rule cuts it after "and", the new one at the comma.
const LONG = ['when I first tried it on', 'and saw how it looked,', 'I wanted to keep it on my', 'wrist for the whole day and', 'never take it off.']
const long = from => LONG.map((text, i) => [from + i * 3, from + i * 3 + 3, text])

// Captions whose sentences end inside the lines, over three windows. Each window has ends of its own.
const middles = [...long(0), ...Array.from({length:90}, (_, i) => [20 + i * 4, 24 + i * 4, `and this is said last. Then line ${i} goes on`])]
const pairs = {free:{}, paid:{...paidSpec, duration:900, acceptedUsd:1}}

// What the version before the new lines stored for these captions: no "lines", the old lines and cuts.
async function older(f, extra, rows = middles) {
  await f.deps.store.putSource(A, extra.lang ?? 'en', extra.track ?? '.en', rows)
  const before = redubEngine({...f.deps, core:{...core, relines:x => x, sentenceGroups:(cues, rows) => core.sentenceGroups(cues, rows)}})
  await before.dispatch({...spec, action:'create', ...extra})
  await until(before.idle)
  for (const {key, value} of (await f.deps.store.records(A)).subs) {
    delete value.lines
    await f.deps.store.putSubs(key, value)
  }
  return f.deps.store.records(A)
}

async function until(check) {
  for (let i = 0; i < 350; i++) {
    const found = await check()
    if (found) return found
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.fail('condition did not become true')
}

// What the clip's record says was spent, and the numbers it should be made of.
const spentOf = async (f, id = A) => (await f.deps.store.getMeta(id))?.spent ?? {}
const subsName = subKey.slice(A.length + 1)
const [KORE, FLASH_KORE] = ['gemini-lite-kore', 'gemini-flash-kore'].map(id => `${subsName}~${id}`)
const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1e-9, `${label ?? ''} ${actual} is not ${expected}`)
const sum = list => list.reduce((a, b) => a + b, 0)
const soundUsd = (f, sent, seconds = 1) => sum(sent.map(({model, text}) => f.deps.prices.speechUsd(model, seconds, text.length)))

const tests = {
  async 'sentences translate once with language-specific spacing and speak once'() {
    for (const [lang, lines, joined] of [
      ['en', ['All right,', 'so for all the shakeups', 'going on now.'], 'All right, so for all the shakeups going on now.'],
      ['ja', ['あ\nい', 'う', 'え。'], 'あ いうえ。'],
      ['zh', ['你\n好', '世', '界。'], '你 好世界。'],
      ['th', ['สวัสดี', 'ครับ', 'ทุกคน.'], 'สวัสดี ครับ ทุกคน.'],
    ]) {
      const inputs = []
      const f = await fixture({result:text => { inputs.push(text); return 'ไทย' }})
      await f.send('captions', {lang, track:'.' + lang, json:{events:lines.map((utf8, i) => ({
        tStartMs:i * 1000, dDurationMs:1000, segs:[{utf8}],
      }))}})
      await f.send('create', {lang, track:'.' + lang})
      await until(f.engine.idle)
      assert.deepEqual(inputs, lang === 'th' ? [] : [joined])
      assert.deepEqual(f.ops.filter(([op]) => op === 'speak'), [['speak', lang === 'th' ? joined : 'ไทย']])
      if (lang === 'th') assert.equal(f.ops.some(([op]) => op === 'open'), false)
      assert.deepEqual((await f.deps.store.records(A)).voices[0].value.clips[0].rows, [0,2])
      const status = await f.send('status', {lang, track:'.' + lang})
      assert.equal(status.cues[0].length, 4)
      assert.deepEqual(status.subs[0].slice(3), [0,2])
    }
  },

  async 'empty and non-Thai translations finish with no cues'() {
    for (const result of ['', 'English']) {
      const f = await fixture({result:() => result})
      await f.captions(3, {}, 1)
      await f.send('create')
      await until(f.engine.idle)
      const status = await f.send('status')
      assert.equal(status.stage, 'ready')
      assert.deepEqual(status.cues, [])
      assert.deepEqual(status.subs, [])
      assert.deepEqual(f.spoken, [])
    }
  },

  async 'one sentence with an empty translation among spoken ones is skipped and the job completes'() {
    const f = await fixture({result:text => text === '1.' ? '' : 'ไทย ' + Number.parseInt(text, 10)})
    await f.captions(3, {punctuated:true})
    await f.send('create')
    await until(f.engine.idle)
    const status = await f.send('status')
    assert.equal(status.stage, 'ready')
    assert.equal(status.complete, true)
    assert.deepEqual(status.subs.map(c => c[3]), [0, 2])
    assert.deepEqual(status.cues.map(c => c[3]), [0, 2])
    assert.deepEqual(f.spoken, [0, 2])
  },

  async 'a stored clip is not reused when only its rows differ'() {
    const f = await fixture({result:text => 'ไทย ' + Number.parseInt(text, 10)})
    await f.send('captions', {json:{events:['0', '1.'].map((utf8, i) => ({
      tStartMs:i * 1000, dDurationMs:1000, segs:[{utf8}],
    }))}})
    await f.send('create', {mode:'sub'})
    await until(f.engine.idle)
    const voiceKey = `${A}/${spec.lang}~${spec.track}~${spec.provider}~${spec.model}~${spec.voice}`
    await f.deps.store.putClip(voiceKey, 0, new Blob([new Uint8Array(44)], {type:'audio/wav'}), {
      format:2, voice:'piper',
      clips:{0:{start:0, end:2, text:'ไทย 0', rows:[0, 0], via:'piper', speed:1}},
      done:[], complete:false,
    })
    await f.send('create')
    await until(f.engine.idle)
    assert.deepEqual(f.spoken, [0])
    assert.deepEqual((await f.deps.store.getVoice(voiceKey)).clips[0].rows, [0, 1])
    assert.equal((await f.send('status')).stage, 'ready')
  },

  async 'stop and resume reuses the completed sentence'() {
    const pending = gate()
    let block = true
    const f = await fixture({result:text => 'ไทย ' + Number.parseInt(text, 10),
      speak:n => n === 2 && block ? pending.promise : pcm()})
    await f.send('captions', {json:{events:['0', '1.', '2', '3.'].map((utf8, i) => ({
      tStartMs:i * 1000, dDurationMs:1000, segs:[{utf8}],
    }))}})
    await f.send('create')
    await until(() => f.spoken.includes(2))
    assert.deepEqual((await f.send('stop')).cues.map(c => c[3]), [0])
    block = false
    await f.send('create')
    await until(f.engine.idle)
    pending.release(pcm())
    assert.deepEqual(f.spoken, [0,2,2])
    assert.equal((await f.send('status')).stage, 'ready')
  },

  async 'first window plays early'() {
    const third = gate(), second = gate()
    const f = await fixture({translate:n => n === 40 ? second.promise : n === 80 ? third.promise : undefined})
    await f.captions(95)
    await f.send('create')
    await until(() => f.translated.includes(40))
    assert.deepEqual(f.spoken, [])
    second.release()
    const status = await until(async () => {
      const s = await f.send('status')
      return s.cues.length && s
    })
    assert.equal(status.subs.length, 80)
    assert.equal(status.cues[0][3], 0)
    assert.equal(f.translated.includes(81), false)
    f.advance(2000)
    assert.equal((await f.send('status')).seconds, 2)
    third.release()
    await until(f.engine.idle)
    assert.equal((await f.send('status')).cues.length, 95)
    assert.deepEqual(f.ops.filter(([event]) => event === 'close'), [['close','en']])
  },

  async 'download starts together with translation'() {
    const download = gate()
    let progress
    const f = await fixture({ready:false, async download(cb) { progress = cb; await download.promise }})
    await f.captions(95)
    await f.send('create', {download:true})
    await until(() => progress)
    progress(13)
    assert.equal((await f.send('status')).pct, 13)
    progress(49)
    const s = await until(async () => {
      const x = await f.send('status')
      return x.subs.length === 95 && x
    })
    assert.equal(s.stage, 'model')
    assert.equal(s.pct, 49)
    assert.deepEqual(f.spoken, [])
    assert.equal((await f.send('delete-model')).stage, 'error')
    download.release()
    await until(f.engine.idle)
    assert.equal((await f.send('status')).stage, 'ready')
  },

  async 'range, second range reuses clips, and force redoes only the range'() {
    const f = await fixture()
    await f.captions(95)
    const range = {from:0,to:5}
    await f.send('create', {range})
    await until(f.engine.idle)
    assert.equal(f.spoken.length, 40)
    assert.equal((await f.send('status', {range})).complete, false)
    await f.send('create', {range:{from:0,to:125}})
    await until(f.engine.idle)
    assert.deepEqual(f.spoken, Array.from({length:80}, (_, i) => i))
    await f.send('create', {range,force:true})
    await until(f.engine.idle)
    assert.deepEqual(f.spoken.slice(80), Array.from({length:40}, (_, i) => i))
    assert.equal((await f.send('status')).cues.length, 80)
  },

  async 'stop keeps finished lines and ignores late speech'() {
    const pending = gate()
    let block = true
    const f = await fixture({speak:n => n === 1 && block ? pending.promise : pcm()})
    await f.captions(3)
    await f.send('create')
    await until(() => f.spoken.includes(1))
    const s = await f.send('stop')
    assert.equal(s.stage, 'idle')
    assert.deepEqual(s.cues.map(c => c[3]), [0])
    await until(f.engine.idle)
    block = false
    await f.send('create')
    await until(f.engine.idle)
    pending.release(pcm(3))
    assert.deepEqual(f.spoken, [0,1,1,2])
    assert.equal((await f.send('audio', {index:1})).speed, 1)
  },

  async 'queue runs in order and remove drops a queued job'() {
    const pending = gate()
    const f = await fixture({speak:async () => { await pending.promise; return pcm() }})
    for (const id of [A,B,C]) await f.captions(1, {id})
    await f.send('create')
    await f.send('create', {id:B})
    await f.send('create', {id:C})
    const q = (await f.send('queue')).jobs
    assert.deepEqual(q.slice(1).map(j => [j.id,j.stage,j.position]), [[B,'queued',1],[C,'queued',2]])
    assert.deepEqual(await f.send('remove', {key:q[2].key}), {removed:true})
    pending.release()
    await until(f.engine.idle)
    assert.equal((await f.send('status', {id:B})).stage, 'ready')
    assert.equal((await f.send('status', {id:C})).stage, 'idle')
  },

  async 'same video with other settings replaces pending translation'() {
    const pending = gate()
    let block = true
    const f = await fixture({translate:() => block ? pending.promise : undefined})
    await f.captions(3)
    await f.send('create')
    await until(() => f.translated.length)
    block = false
    await f.send('create', {mode:'sub'})
    await until(f.engine.idle)
    pending.release()
    assert.equal((await f.send('status', {mode:'sub'})).stage, 'ready')
    assert.equal((await f.send('status')).stage, 'idle')
    assert.equal(f.ops.filter(([event]) => event === 'close').length, 2)
    assert.deepEqual(f.spoken, [])
  },

  async 'sub mode never touches voice or model and Thai skips translator'() {
    const f = await fixture({ready:false})
    const thai = {lang:'th',track:'.th',mode:'sub',download:true}
    await f.captions(2, thai)
    await f.send('create', thai)
    await until(f.engine.idle)
    assert.equal((await f.send('status', thai)).stage, 'ready')
    assert.deepEqual(f.ops, [])
    assert.deepEqual(f.spoken, [])
    assert.deepEqual(f.translated, [])
  },

  async 'unspeakable line is silent and ready'() {
    const f = await fixture({speak:() => pcm(0)})
    await f.captions(1)
    await f.send('create')
    await until(f.engine.idle)
    assert.equal((await f.send('status')).stage, 'ready')
    assert.deepEqual((await f.send('status')).cues, [])
    assert.equal((await f.deps.store.records(A)).voices[0].value.clips[0].silent, true)
  },

  async 'quota preserves earlier audio'() {
    const f = await fixture()
    const put = f.deps.store.putClip
    f.deps.store.putClip = (key, row, ...args) => {
      if (row === 1) throw new DOMException('quota', 'QuotaExceededError')
      return put(key, row, ...args)
    }
    await f.captions(3)
    await f.send('create')
    await until(f.engine.idle)
    assert.equal((await f.send('status')).failure.code, 'storage-full')
    assert.ok((await f.send('audio', {row:0})).audio)
    assert.deepEqual(await f.send('audio', {row:1}), {audio:null,pending:true})
  },

  async 'a full disk on changed captions keeps the previous dub'() {
    for (const mode of ['dub','sub']) {
      const f = await fixture()
      await f.captions(3)
      await f.send('create')
      await until(f.engine.idle)
      const previous = await f.send('status')
      const audio = await f.send('audio', {row:0})
      await f.send('captions', {replace:true, json:{events:Array.from({length:3}, (_, i) => ({
        tStartMs:10000 + i * 3000, dDurationMs:1000, segs:[{utf8:String(i)}],
      }))}})
      f.deps.store.putSubs = async () => { throw new DOMException('quota', 'QuotaExceededError') }
      await f.send('create', {mode,force:true})
      await until(f.engine.idle)
      assert.equal((await f.send('status', {mode})).failure.code, 'storage-full', mode)
      const dub = await f.send('status')
      assert.equal(dub.stage, 'ready', mode)
      assert.deepEqual(dub.cues, previous.cues, mode)
      assert.deepEqual(await f.send('audio', {row:0}), audio, mode)
    }
  },

  async 'a copy without the Thai voice part offers no download and still makes subtitles'() {
    const f = await fixture({ready:false, async download() { assert.fail('nothing may be downloaded') }})
    f.deps.voice.installed = async () => installed
    let installed = false
    const voices = await f.send('voices')
    assert.deepEqual([voices.voices[0].ready, voices.voices[0].downloadable, voices.voices[0].runtimeMissing], [false,false,true])
    assert.equal((await f.send('storage')).runtimeMissing, true)
    assert.deepEqual(await f.send('prepare', {download:true}), {langReady:true,modelReady:false,pct:0,failure:{code:'runtime-missing'}})
    assert.equal((await f.send('sample')).failure.code, 'runtime-missing')
    await f.captions(2)
    const refused = await f.send('create', {download:true})
    assert.equal(refused.stage, 'error')
    assert.equal(refused.failure.code, 'runtime-missing')
    assert.deepEqual(f.translated, [], 'no work before the refusal')
    await f.send('create', {mode:'sub'})
    await until(f.engine.idle)
    assert.equal((await f.send('status', {mode:'sub'})).stage, 'ready')
    // a voice that is already stored does not help without the part that speaks
    f.deps.model.ready = async () => true
    assert.equal((await f.send('voices')).voices[0].ready, false)
    assert.equal((await f.send('create')).failure.code, 'runtime-missing')
    installed = true
    assert.equal((await f.send('voices')).voices[0].ready, true)
    await f.send('create')
    await until(f.engine.idle)
    assert.equal((await f.send('status')).stage, 'ready')
    installed = false
    assert.equal((await f.send('create')).stage, 'ready', 'a finished dub stays playable')
  },

  async 'a very short slot counts as a quarter second, as in the service'() {
    const f = await fixture()
    await f.captions(2, {punctuated:true}, 0.26)
    await f.send('create')
    await until(f.engine.idle)
    const status = await f.send('status')
    assert.equal(status.stage, 'ready')
    assert.equal(status.speeds[0], 4)
  },

  async 'speed and WAV format'() {
    const f = await fixture({speak:() => pcm(3)})
    await f.captions(2, {}, 2.06)
    await f.send('create')
    await until(f.engine.idle)
    const a = await f.send('audio', {row:0})
    assert.equal(a.speed, 1.5)
    const status = await f.send('status')
    assert.deepEqual(status.speeds, {0:1.5,1:3 / 2.3})
    assert.ok(status.cues.every(c => c.length === 4))
    assert.equal((await f.send('audio', {row:1})).speed, 3 / 2.3)
    assert.equal(a.mime, 'audio/wav')
    assert.deepEqual((await f.send('status')).cues.map(c => c[1]), [2,4.36])
    const wav = Buffer.from(a.audio, 'base64')
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
    assert.equal(wav.readUInt16LE(22), 1)
    assert.equal(wav.readUInt32LE(24), 22050)
    assert.equal(wav.readUInt16LE(34), 16)
    assert.equal(wav.readUInt32LE(40), 3 * 22050 * 2)
  },

  async 'reopened engine reports saved partial and complete clips'() {
    const f = await fixture()
    await f.captions(45)
    await f.send('create', {range:{from:0,to:2}})
    await until(f.engine.idle)
    const reopened = redubEngine(f.deps)
    const read = action => reopened.dispatch({...spec,action})
    assert.equal((await read('library')).items[0].rangeVoices[0].voice, 'piper')
    assert.equal((await read('status')).stage, 'idle')
    assert.equal((await read('status')).cues.length, 40)
    await f.send('create')
    await until(f.engine.idle)
    assert.equal((await read('status')).stage, 'ready')
    assert.equal(f.spoken.length, 45)
  },

  async 'store errors release the queue and stopped downloads abort'() {
    const pending = gate()
    let signal
    const f = await fixture({ready:false, async download(_progress, s) { signal = s; await pending.promise }})
    await f.captions(2)
    await f.captions(1, {id:B})
    await f.send('create', {download:true})
    await until(() => signal)
    await f.send('stop')
    assert.equal(signal.aborted, true)
    pending.release()
    await until(f.engine.idle)
    const read = f.deps.store.getSource
    f.deps.store.getSource = (id, ...args) => id === A
      ? Promise.reject(new DOMException('closed', 'InvalidStateError'))
      : read(id, ...args)
    await f.send('create')
    await f.send('create', {id:B})
    await until(f.engine.idle)
    assert.equal((await f.send('status')).failure.code, 'local-error')
    assert.equal((await f.send('status', {id:B})).stage, 'ready')
  },

  async 'subtitle redo invalidates speech from changed source timing'() {
    const f = await fixture()
    await f.captions(3)
    await f.send('create')
    await until(f.engine.idle)
    await f.send('captions', {replace:true, json:{events:Array.from({length:3}, (_, i) => ({
      tStartMs:10000 + i * 3000, dDurationMs:1000, segs:[{utf8:String(i)}],
    }))}})
    await f.send('create', {mode:'sub',force:true})
    await until(f.engine.idle)
    const stale = await f.send('status')
    assert.equal(stale.stage, 'idle')
    assert.deepEqual(stale.cues, [])
    await f.send('create')
    await until(f.engine.idle)
    assert.deepEqual((await f.send('status')).cues.map(c => c[0]), [10,13,16])
    assert.deepEqual(f.spoken, [0,1,2,0,1,2])
  },

  async 'translation failure on shifted captions keeps the previous dub in both modes'() {
    for (const mode of ['dub','sub']) {
      let fail = false
      const f = await fixture({translate:() => {
        if (fail) throw Object.assign(new Error('translate failed'), {code:'translate-unavailable'})
      }})
      await f.captions(3)
      await f.send('create')
      await until(f.engine.idle)
      const previous = await f.send('status')
      const audio = await f.send('audio', {row:0})
      await f.send('captions', {replace:true, json:{events:Array.from({length:3}, (_, i) => ({
        tStartMs:10000 + i * 3000, dDurationMs:1000, segs:[{utf8:String(i)}],
      }))}})
      fail = true
      await f.send('create', {mode,force:true})
      await until(f.engine.idle)
      const redo = await f.send('status', {mode})
      assert.equal(redo.stage, 'ready', mode)
      assert.equal(redo.lastError, 'translate', mode)
      assert.deepEqual(redo.failure, {code:'translate-unavailable'}, mode)
      const dub = await f.send('status')
      assert.equal(dub.stage, 'ready', mode)
      assert.deepEqual(dub.cues, previous.cues, mode)
      assert.deepEqual(dub.subs, previous.subs, mode)
      assert.deepEqual(await f.send('audio', {row:0}), audio, mode)
    }
  },

  async 'stopping before the first shifted window preserves the previous dub'() {
    const held = gate()
    let redo = false
    for (const mode of ['dub','sub']) {
      redo = false
      const pending = gate()
      const f = await fixture({translate:() => {
        if (redo) {
          pending.release()
          return held.promise
        }
      }})
      await f.captions(3)
      await f.send('create')
      await until(f.engine.idle)
      const previous = await f.send('status')
      const audio = await f.send('audio', {row:0})
      await f.send('captions', {replace:true, json:{events:Array.from({length:3}, (_, i) => ({
        tStartMs:10000 + i * 3000, dDurationMs:1000, segs:[{utf8:String(i)}],
      }))}})
      redo = true
      await f.send('create', {mode,force:true})
      await pending.promise
      await f.send('stop', {mode})
      await until(f.engine.idle)
      const dub = await f.send('status')
      assert.equal(dub.stage, 'ready', mode)
      assert.deepEqual(dub.cues, previous.cues, mode)
      assert.deepEqual(dub.subs, previous.subs, mode)
      assert.deepEqual(await f.send('audio', {row:0}), audio, mode)
    }
    held.release()
  },

  async 'range boundary uses the next source row and is reused by a full dub'() {
    const f = await fixture({speak:() => pcm(12)})
    await f.captions(60, {punctuated:true}, 1)
    await f.send('create', {range:{from:0,to:5}})
    await until(f.engine.idle)
    assert.deepEqual(f.spoken, Array.from({length:40}, (_, i) => i))
    const speed = 12 / 0.94
    assert.ok(Math.abs((await f.send('audio', {row:39})).speed - speed) < 1e-9)
    assert.equal((await f.send('status')).cues.at(-1)[1], 39.94)
    await f.send('create')
    await until(f.engine.idle)
    assert.equal(f.spoken.length, 60)
    assert.equal(f.spoken.filter(row => row === 39).length, 1)
    assert.ok(Math.abs((await f.send('audio', {row:39})).speed - speed) < 1e-9)
  },

  async 'unusable captions are refused and cannot block good captions'() {
    const f = await fixture()
    const malformed = await f.send('captions', {json:{events:[{segs:[{utf8:'missing timestamp'}]}]}})
    assert.equal(malformed.stage, 'error')
    assert.deepEqual(await f.captions(3), {stored:true,events:3})
  },

  async 'cached range stays ready across unscoped polling'() {
    const f = await fixture()
    await f.captions(60)
    const range = {from:0,to:5}
    await f.send('create', {range})
    await until(f.engine.idle)
    const reopened = redubEngine(f.deps)
    assert.equal((await reopened.dispatch({...spec, action:'create', range})).stage, 'ready')
    const status = await reopened.dispatch({...spec, action:'status'})
    assert.equal(status.stage, 'ready')
    assert.deepEqual(status.range, range)
    assert.equal(status.complete, false)
  },

  async 'failed forced redo keeps complete speech and reports lastError'() {
    let failed = false
    const f = await fixture({speak:() => {
      if (failed) throw Object.assign(new Error('voice failed'), {code:'runtime-missing'})
      return pcm()
    }})
    await f.captions(3)
    await f.send('create')
    await until(f.engine.idle)
    failed = true
    await f.send('create', {force:true})
    await until(f.engine.idle)
    const status = await f.send('status')
    assert.equal(status.stage, 'ready')
    assert.equal(status.lastError, 'voice')
    assert.equal(status.force, true, 'the panel can offer the same redo after a reload')
    assert.deepEqual(status.failure, {code:'runtime-missing'})
    assert.deepEqual(status.cues.map(c => c[3]), [0,1,2])
    await f.send('delete-model')
    const missing = await f.send('create', {force:true})
    assert.equal(missing.stage, 'ready')
    assert.equal(missing.lastError, 'model')
    assert.equal(missing.force, true)
    assert.deepEqual(missing.failure, {code:'voice-missing'})
  },

  async 'queued dub reports subtitle reuse and service job row fields'() {
    const held = gate()
    const f = await fixture({speak:async () => { await held.promise; return pcm() }})
    await f.captions(3, {id:B})
    await f.send('create', {id:B,mode:'sub'})
    await until(f.engine.idle)
    await f.captions(3)
    await f.send('create')
    const status = await f.send('create', {id:B})
    assert.equal(status.stage, 'queued')
    assert.equal(status.reuse, true)
    const queue = (await f.send('queue')).jobs.find(j => j.id === B)
    const library = (await f.send('library', {id:B})).jobs[0]
    assert.equal(Object.hasOwn(queue, 'replacing'), true)
    assert.equal(Object.hasOwn(library, 'replacing'), true)
    held.release()
    await until(f.engine.idle)
  },

  async 'local error diagnostics exclude caption text and exception messages'() {
    const f = await fixture({speak() { throw new TypeError('private caption text') }})
    await f.captions(1)
    const logged = []
    const original = console.error
    console.error = (...args) => logged.push(args)
    try {
      await f.send('create')
      await until(f.engine.idle)
      assert.equal((await f.send('status')).failure.code, 'local-error')
    } finally {
      console.error = original
    }
    assert.deepEqual(logged, [['TypeError', 'voice']])
  },

  async 'failed downloads close a pending translator'() {
    const pending = gate(), translating = gate()
    const f = await fixture({ready:false, translate:() => translating.promise, async download() {
      await pending.promise
      throw new Error('download failed')
    }})
    await f.captions(3)
    await f.send('create', {download:true})
    await until(() => f.translated.length)
    pending.release()
    await until(f.engine.idle)
    assert.equal((await f.send('status')).failure.code, 'voice-download')
    assert.deepEqual(f.ops.filter(([event]) => event === 'close'), [['close','en']])
    translating.release()
    assert.deepEqual((await f.send('status')).subs, [])
  },

  async 'prepare reports background progress and create joins'() {
    const pending = gate()
    let progress
    const f = await fixture({ready:false, async download(cb) { progress = cb; await pending.promise }})
    const prepared = await Promise.race([f.send('prepare', {download:true}),
      new Promise(resolve => setImmediate(() => resolve('prepare is still waiting for the download')))])
    assert.deepEqual(prepared, {langReady:true,modelReady:false,pct:0})
    assert.ok(f.ops.findIndex(([op]) => op === 'open') < f.ops.findIndex(([op]) => op === 'download'))
    progress(42)
    assert.deepEqual(await f.send('prepare'), {langReady:true,modelReady:false,pct:42})
    await f.captions(1)
    await f.send('create')
    await until(async () => (await f.send('status')).stage === 'model')
    pending.release()
    await until(f.engine.idle)
    assert.equal((await f.send('status')).stage, 'ready')
    assert.equal(f.ops.filter(([op]) => op === 'download').length, 1)
    assert.deepEqual(await f.send('prepare'), {langReady:true,modelReady:true,pct:100})
  },

  async 'prepare reports a failed download and supports a retry'() {
    let attempts = 0
    const f = await fixture({ready:false, async download() {
      if (!attempts++) throw new Error('test download failure')
    }})
    assert.equal((await f.send('prepare', {download:true})).modelReady, false)
    await until(f.engine.idle)
    assert.deepEqual(await f.send('prepare'), {langReady:true,modelReady:false,pct:0,failure:{code:'voice-download'}})
    await f.send('prepare', {download:true})
    await until(f.engine.idle)
    assert.equal((await f.send('prepare')).modelReady, true)
  },

  async 'guarded clip deletion protects running and queued jobs'() {
    const blocked = gate()
    const f = await fixture({speak:() => blocked.promise})
    await f.captions(1)
    await f.captions(1,{id:B})
    await f.send('create')
    await until(() => f.spoken.length)
    await f.send('create',{id:B})
    assert.equal((await f.send('queue')).jobs.find(job=>job.id===B).stage,'queued')
    for (const id of [A,B]) {
      assert.equal((await f.send('remove',{id,ifIdle:true})).failure.code,'clip-busy')
      assert.ok((await f.send('videos')).videos.some(clip=>clip.id===id))
    }
    blocked.release(pcm())
    await until(f.engine.idle)
  },

  async 'sample cancellation preserves a download shared with a dub'() {
    const blocked = gate()
    let signal
    const f = await fixture({ready:false,async download(progress,s) {
      signal = s
      progress(25)
      await blocked.promise
    }})
    await f.send('prepare',{lang:'th',download:true,sampleDownload:true})
    await until(() => signal)
    await f.captions(1)
    await f.send('create',{download:true})
    assert.equal((await f.send('prepare',{lang:'th',sampleDownload:true})).downloading,true)
    await f.send('cancel-sample-download')
    assert.equal(signal.aborted,false)
    blocked.release()
    await until(f.engine.idle)
    assert.equal((await f.send('status')).stage,'ready')
    assert.equal((await f.send('prepare',{lang:'th',sampleDownload:true})).downloading,false)
  },

  async 'cancel-sample-download keeps the download going when a dub is queued behind another job'() {
    const translating = gate(), downloading = gate()
    let signal
    const f = await fixture({
      ready:false,
      translate:() => translating.promise,
      async download(progress, s) {
        signal = s
        progress(25)
        await downloading.promise
      },
    })
    await f.send('prepare', {lang:'th', download:true, sampleDownload:true})
    await until(() => signal)
    await f.captions(1, {id:B})
    await f.send('create', {id:B, mode:'sub'})
    await until(() => f.translated.length === 1)
    await f.captions(1)
    const queued = await f.send('create', {download:true})
    assert.equal(queued.stage, 'queued')
    await f.send('cancel-sample-download')
    assert.equal(signal.aborted, false, 'queued dub must keep sample-owned download alive')
    translating.release()
    downloading.release()
    await until(f.engine.idle)
    assert.equal((await f.send('status')).stage, 'ready')
    assert.equal(f.ops.filter(([op]) => op === 'download').length, 1)
  },

  async 'a prepare joins a dub download and keeps it alive after stop'() {
    const pending = gate()
    let signal
    const f = await fixture({ready:false, async download(progress, s) {
      signal = s
      progress(25)
      await pending.promise
    }})
    await f.captions(1)
    await f.send('create',{download:true})
    await until(() => signal)
    assert.equal((await f.send('prepare',{download:true})).pct,25)
    await f.send('prepare',{download:true,sampleDownload:true})
    await f.send('stop')
    assert.equal(signal.aborted,false)
    await f.send('cancel-sample-download')
    await f.send('cancel-sample-download')
    assert.equal(signal.aborted,false,'repeated cancellation only releases the sample owner')
    assert.equal(f.engine.idle(),false)
    pending.release()
    await until(f.engine.idle)
    assert.equal((await f.send('prepare')).modelReady,true)
    assert.equal(f.ops.filter(([op]) => op === 'download').length,1)
    assert.equal(signal.aborted,false,'settlement does not abort the completed transfer')
  },

  async 'a sample joins a dub download, and the last of them to leave stops it'() {
    for (const order of [['stop','cancel-sample-download'],['cancel-sample-download','stop']]) {
      let signal
      const f = await fixture({ready:false, download(progress, s) {
        signal = s
        return new Promise((resolve,reject) => s.addEventListener('abort',() => reject(Error('stopped')),{once:true}))
      }})
      await f.captions(1)
      await f.send('create',{download:true})
      await until(() => signal)
      await f.send('prepare',{lang:'th',download:true,sampleDownload:true})
      await f.send(order[0])
      assert.equal(signal.aborted,false,order[0]+' leaves the other owner')
      await f.send(order[1])
      assert.equal(signal.aborted,true,order[1]+' was the last owner')
      await until(f.engine.idle)
    }
  },

  async 'a sample asked for right after a cancel starts a new download'() {
    const signals = [], first = gate()
    const f = await fixture({ready:false, async download(progress, s) {
      signals.push(s)
      if (signals.length === 1) { await first.promise; throw Error('stopped late') }
      return new Promise(() => {})
    }})
    await f.send('prepare',{lang:'th',download:true,sampleDownload:true})
    await until(() => signals.length === 1)
    await f.send('cancel-sample-download')
    assert.equal((await f.send('prepare',{lang:'th',download:true,sampleDownload:true})).downloading,true)
    await until(() => signals.length === 2)
    first.release()
    await new Promise(resolve => setTimeout(resolve,20))
    const now = await f.send('prepare',{lang:'th',sampleDownload:true})
    assert.equal(now.downloading,true)
    assert.equal(now.failure,undefined,'the cancelled one leaves no failure')
    assert.equal(signals[1].aborted,false)
  },

  async 'prepare reports when a dub-owned download stops'() {
    const f = await fixture({ready:false, download(progress,signal) {
      return new Promise((resolve,reject) => {
        signal.addEventListener('abort',() => reject(Error('stopped')),{once:true})
        progress(25)
      })
    }})
    await f.captions(1)
    await f.send('create',{download:true})
    await until(async () => (await f.send('prepare',{lang:'th',sampleDownload:true})).downloading)
    assert.equal((await f.send('prepare',{lang:'th',sampleDownload:true})).pct,25)
    await f.send('stop')
    const result = await f.send('prepare',{lang:'th',sampleDownload:true})
    assert.equal(result.downloading,false)
    assert.equal(result.modelReady,false)
    assert.equal(result.failure,undefined)
  },

  async 'the free pair never reads the key and needs no paid data'() {
    const f = await fixture()
    const engine = redubEngine({...f.deps, paid:undefined})
    const send = (action, extra) => engine.dispatch({...spec, action, ...extra})
    await f.captions(2)
    for (const mode of ['sub','dub']) {
      await send('create', {mode})
      await until(engine.idle)
      assert.equal((await send('status', {mode})).stage, 'ready')
    }
    assert.deepEqual((await send('voices')).voices.map(v => v.id), ['piper'])
    assert.equal(f.ops.some(([op]) => op === 'key'), false)
    await f.send('create', {force:true})
    await until(f.engine.idle)
    assert.equal(f.ops.some(([op]) => op === 'key'), false)
  },

  async 'only two pairs exist, and paid records are named as in the service library'() {
    const f = await fixture()
    const code = async extra => (await f.send('status', extra)).failure?.code
    const logged = console.error
    console.error = () => {}
    try {
      for (const extra of [
        {...paidSpec, voice:'piper'}, {voice:'gemini-lite-kore'}, {...paidSpec, voice:'gemini-none'},
        {...paidSpec, voice:undefined}, {provider:'gemini', voice:'gemini-lite-kore'},
        ...['chrome', 'Google/x', 'google/a/b', 'google/a__b', 'google/a_-b', 'google/a~b', 'google/x\n',
          'google/' + 'x'.repeat(94), 7].map(model => ({...paidSpec, model})),
      ]) assert.equal(await code(extra), 'local-error', JSON.stringify(extra))
    } finally {
      console.error = logged
    }
    assert.equal(await code(paidSpec), undefined)
    assert.equal(await code({...paidSpec, mode:'sub', voice:undefined}), undefined)

    const {encode} = require('./library.cjs')
    for (const model of [undefined, 'google/gemini-3.8-flash:free']) {
      const subKey = `${A}/en~.en~openrouter~${encode(model ?? 'google/gemini-3.8-flash')}`
      await f.deps.store.putSubs(subKey, {format:2, rows:[[0,1,'a']], bounds:[[0,0]], windows:[0],
        cues:[[0,1,'ไทย',0]], complete:true, created:'x'})
      await f.deps.store.putClip(subKey + '~gemini-lite-kore', 0, new Blob(['x']), {format:2,
        clips:{0:{start:0, end:1, text:'ไทย', rows:[0,0], via:'main', speed:1}}, done:[0], complete:true})
      const status = await f.send('status', {...paidSpec, model})
      assert.deepEqual([status.stage, status.provider, status.model, status.voice],
        ['ready', 'openrouter', model ?? 'google/gemini-3.8-flash', 'gemini-lite-kore'])
      assert.ok((await f.send('audio', {...paidSpec, model, row:0})).audio)
      assert.equal((await f.send('status', {...paidSpec, model, voice:'gemini-lite-zephyr'})).stage, 'idle')
      // a finished dub opens without a key or a price: nothing is sent
      assert.equal((await f.send('create', {...paidSpec, model})).stage, 'ready')
    }
    assert.equal(f.ops.length, 0)
  },

  async 'voices price the paid voices by the length and never hold a key'() {
    const key = 'sk-or-' + 'test'.repeat(5)
    let saved = null
    const f = await fixture({key:() => saved})
    const ask = extra => f.send('voices', {duration:900, ...extra})
    const none = await ask({uiLang:'th'})
    assert.equal(none.chars, 11250)
    assert.deepEqual(none.voices.map(v => v.id), ['piper', ...globalThis.REDUB_PAID.voices.map(v => v.id)])
    assert.deepEqual(none.voices[1], {id:'gemini-lite-zephyr', provider:'openrouter',
      label:globalThis.REDUB_PAID.voices[0].label.th, gender:'f', free:false, ready:false, usd:0.14, redoUsd:0.14, skippedUsd:null})
    assert.deepEqual(none.translators, {chrome:{ready:true}, openrouter:{ready:false}})
    saved = key
    const some = await ask({uiLang:'en'})
    assert.equal(some.voices[1].label, globalThis.REDUB_PAID.voices[0].label.en)
    assert.ok(some.voices.slice(1).every(v => v.ready === true))
    assert.deepEqual(some.translators.openrouter, {ready:true})
    assert.equal(JSON.stringify(some).includes(key), false)
    for (const duration of [undefined, 0, -5, NaN, Infinity, '900']) {
      const answer = await ask({duration})
      assert.equal(answer.chars, 0)
      assert.ok(answer.voices.slice(1).every(v => v.usd === null && v.redoUsd === null), String(duration))
      assert.equal(answer.voices[0].usd, 0)
    }
    f.deps.keyReady = async () => { throw Error(key) }
    const broken = await redubEngine(f.deps).dispatch({...spec, action:'voices', duration:900})
    assert.equal(broken.voices[1].ready, false)
    assert.equal(broken.voices[0].ready, true)
  },

  async 'the characters are those of the service, and the price follows from them'() {
    const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'redub-price-'))
    const before = process.env.REDUB_LIBRARY
    process.env.REDUB_LIBRARY = tmp
    try {
      const library = require('./library.cjs'), service = require('./voices.cjs')
      const duration = 3000
      const item = {id:A, lang:'en', track:'.en', provider:'openrouter', model:'google/gemini-3.8-flash'}
      const f = await fixture()
      const compare = async (label, ranges = []) => {
        for (const range of [null, ...ranges]) {
          const chars = service.charsFor({...item, ...range})
          const answer = await f.send('voices', {duration, ...range})
          assert.equal(answer.chars, chars, label + JSON.stringify(range))
          if (label === 'part translated ') continue   // only a part of the characters is known: see 'going on is priced'
          const {speechUsd, secondsOf} = f.deps.prices
          for (const {id, model} of globalThis.REDUB_PAID.voices) {
            const usd = Math.max(0.01, Math.round(speechUsd(model, secondsOf(chars), chars) * 100) / 100)
            assert.equal(answer.voices.find(v => v.id === id).usd, usd, label + id)
          }
        }
      }
      library.writeJsonAtomic(library.paths({id:A}).meta, {format:1, id:A, title:'t', duration})
      await compare('length ')
      await f.captions(1000)
      const rows = core.readSource(await f.deps.store.getSource(A, 'en', '.en'))
      const bounds = core.split(rows)
      const subs = {format:2, rows, bounds, windows:bounds.slice(0, 10).map(b => b[0]), complete:false,
        cues:rows.slice(0, bounds[9][1] + 1).map(([start, end], i) => [start, end, 'ไทย'.repeat(20), i])}
      const put = async () => {
        library.writeJsonAtomic(library.paths(item).subs, subs)
        await f.deps.store.putSubs(`${A}/en~.en~openrouter~google__gemini-3.8-flash`, subs)
      }
      await put()
      await compare('part translated ')
      Object.assign(subs, {complete:true, windows:bounds.map(b => b[0]),
        cues:rows.map(([start, end], i) => [start, end, 'ไทย'.repeat(20), i])})
      await put()
      await compare('translated ')
      // Thai made from other captions is not what would be spoken
      await f.captions(900, {replace:true})
      assert.equal((await f.send('voices', {duration:2700})).chars, 33750)
    } finally {
      if (before === undefined) delete process.env.REDUB_LIBRARY
      else process.env.REDUB_LIBRARY = before
      fs.rmSync(tmp, {recursive:true, force:true})
    }
  },

  async 'the length is never less than the stored captions'() {
    const f = await fixture({key:() => true})
    await f.captions(300)   // the last row ends at 898 s
    const at = async extra => (await f.send('voices', extra)).chars
    const captions = Math.round(898 * 11250 / 900)
    for (const duration of [undefined, 0, -1, NaN, 10]) assert.equal(await at({duration}), captions)
    assert.equal(await at({duration:1800}), 22500)
    assert.equal(await at({duration:10, from:800, to:2000}), Math.round((898 - 720) * 11250 / 900), 'whole windows')
    const outside = await f.send('voices', {duration:900, from:950, to:1000})
    assert.equal(outside.voices[1].usd, null, 'a range outside the clip has no price')
    const refused = await f.send('create', {...paidSpec, duration:10, acceptedUsd:0})
    assert.equal(refused.failure.code, 'price')
  },

  async 'a paid create is refused without a seen price, a length or a key'() {
    let key = true
    const f = await fixture({ready:false, key:() => key, async download() { assert.fail('no voice download') }})
    f.deps.voice.installed = async () => assert.fail('no local voice')
    const code = async extra => {
      const answer = await f.send('create', {...paidSpec, download:true, ...extra})
      assert.equal(answer.stage, 'error')
      assert.deepEqual((await f.send('queue')).jobs, [], 'nothing is queued')
      assert.equal(f.engine.idle(), true)
      return answer.failure.code
    }
    assert.equal(await code({acceptedUsd:1}), 'price', 'no length')
    assert.equal(await code({acceptedUsd:0, mode:'sub'}), 'price', 'no length for subtitles')
    for (const duration of [0, -1, NaN, Infinity]) assert.equal(await code({acceptedUsd:1, duration}), 'price')
    await f.captions(300)
    const duration = 900   // $0.14 for the voice and $0.05 for the translation
    for (const acceptedUsd of [undefined, null, '0.19', NaN, Infinity, -0.01, 0, 0.14, 0.16]) {
      assert.equal(await code({duration, acceptedUsd}), 'price', String(acceptedUsd))
    }
    for (const acceptedUsd of [undefined, -1, 0, 0.03]) assert.equal(await code({duration, acceptedUsd, mode:'sub'}), 'price')
    assert.equal(f.ops.some(([op]) => op === 'key'), false)
    for (const extra of [{acceptedUsd:0.17}, {acceptedUsd:0.19}, {acceptedUsd:5}, {acceptedUsd:0.04, mode:'sub'}, {acceptedUsd:0.05, mode:'sub'}]) {
      assert.equal(await f.passes({duration, ...extra}), 'captions')
    }
    key = false
    assert.equal(await code({duration, acceptedUsd:0.19}), 'key-removed')
    assert.equal(await code({duration, acceptedUsd:0.05, mode:'sub'}), 'key-removed')
    assert.deepEqual(f.ops.filter(([op]) => op !== 'key'), [], 'no translator, voice or model')
  },

  async 'a refused paid create leaves the running free job alone'() {
    const held = gate()
    const f = await fixture({key:() => false, speak:() => held.promise})
    await f.captions(2)
    await f.send('create')
    await until(() => f.spoken.length)
    assert.equal((await f.send('create', {...paidSpec, duration:900})).failure.code, 'price')
    assert.equal((await f.send('create', {...paidSpec, duration:900, acceptedUsd:1})).failure.code, 'key-removed')
    held.release(pcm())
    await until(f.engine.idle)
    assert.equal((await f.send('status')).stage, 'ready')
  },

  async 'prepare for a paid job opens no translator and downloads no voice'() {
    const f = await fixture({ready:false, async download() { assert.fail('no voice download') }})
    f.deps.voice.installed = async () => assert.fail('no local voice')
    assert.deepEqual(await f.send('prepare', {...paidSpec, download:true}), {langReady:true, modelReady:true, pct:100})
    assert.deepEqual(f.ops, [])
  },

  async 'a range is priced by the whole windows it makes'() {
    const f = await fixture({key:() => true})
    await f.captions(300)   // windows of 40 rows, 120 s apart
    const window = Math.round(118 * 11250 / 900)
    for (const [range, chars, usd] of [
      [{from:115,to:125}, Math.round(238 * 11250 / 900), 0.04], [{from:0,to:0.001}, window, 0.02],
      [{from:118.2,to:118.8}, window, 0.02],   // between two rows: the next window is made
    ]) {
      const answer = await f.send('voices', {duration:900, ...range})
      assert.deepEqual([answer.chars, answer.voices[1].usd], [chars, usd], JSON.stringify(range))
      const create = acceptedUsd => f.send('create', {...paidSpec, duration:900, range, acceptedUsd})
      assert.equal((await create(0)).failure.code, 'price')
      assert.equal(await f.passes({duration:900, range, acceptedUsd:total(answer)}), 'captions')
    }
    // the Thai of those windows, when all of them are translated
    const rows = core.readSource(await f.deps.store.getSource(A, 'en', '.en'))
    const subs = {format:2, rows, bounds:core.split(rows), windows:[0], complete:false,
      cues:rows.slice(0, 40).map(([start, end], i) => [start, end, 'ก'.repeat(200), i])}
    await f.deps.store.putSubs(`${A}/en~.en~openrouter~google__gemini-3.8-flash`, subs)
    const at = async range => (await f.send('voices', {duration:900, ...range})).chars
    assert.equal(await at({from:0,to:0.001}), 8000)
    assert.equal(await at({from:115,to:125}), Math.round(238 * 11250 / 900), 'one of the two is not translated')
  },

  async 'a redo is priced at the larger of the length and the stored Thai'() {
    const f = await fixture({key:() => true})
    await f.captions(300)
    const rows = core.readSource(await f.deps.store.getSource(A, 'en', '.en'))
    const bounds = core.split(rows)
    for (const [size, usd, redoUsd] of [[1, 0.01, 0.14], [300, 1.1, 1.1]]) {
      await f.deps.store.putSubs(`${A}/en~.en~openrouter~google__gemini-3.8-flash`, {format:2, rows, bounds,
        windows:bounds.map(b => b[0]), complete:true, cues:rows.map(([start, end], i) => [start, end, 'ก'.repeat(size), i])})
      const answer = await f.send('voices', {duration:900}), [, voice] = answer.voices
      assert.deepEqual([voice.usd, voice.redoUsd], [usd, redoUsd])
      const again = total(answer, true)
      assert.equal(again, Math.round((redoUsd + 0.05) * 100) / 100, 'made again: translated again')
      const code = async (acceptedUsd, force) => f.passes({duration:900, acceptedUsd, force})
      assert.equal(await code(usd), 'captions')
      assert.equal(await code(again, true), 'captions')
      assert.equal(await code(again - 0.03, true), 'price')
    }
  },

  async 'going on is priced by what is left: missing windows and unspoken sentences, for each voice'() {
    let stop = 280, refuse = 5
    const f = await fixture({key:() => true, thai:id => 'ก'.repeat(33) + ' ' + id, speech:n => {
      if (n === refuse) throw coded('refused')
      if (n >= stop) throw coded('credit')
      return geminiWav(.1)
    }})
    await f.captions(300, {punctuated:true})   // 8 windows of 118 s
    const ask = async (extra, id = paidSpec.voice) => {
      const answer = await f.send('voices', {duration:900, ...extra}), voice = answer.voices.find(v => v.id === id)
      return [voice.usd, answer.translateUsd, voice.redoUsd, answer.redoTranslateUsd]
    }
    const full = await ask()
    assert.deepEqual(full, [.14, .05, .14, .05])
    // the translation stops after two windows: subtitles only
    let chats = 0
    f.deps.openrouter.chat = (chat => input => { if (++chats > 2 && stop) throw coded('credit'); return chat(input) })(f.deps.openrouter.chat)
    await f.paid('create', {mode:'sub'})
    await until(f.engine.idle)
    assert.deepEqual(await ask(), [.13, .03, .14, .05])
    assert.deepEqual(await ask({from:0, to:200}), [.04, 0, .04, .01])
    assert.deepEqual(await ask({from:0, to:300}), [.05, .01, .05, .02])
    chats = -100
    await f.paid('create')
    await until(f.engine.idle)
    assert.equal((await f.paid('status')).failure.code, 'credit')
    assert.deepEqual(await ask(), [.01, 0, .14, .05], 'twenty sentences of 300')
    assert.deepEqual(await ask({}, 'gemini-lite-zephyr'), [.13, 0, .14, .05], 'a voice with nothing made')
    assert.deepEqual(await ask({from:0, to:200}), [0, 0, .04, .01], 'nothing left in this part; a skipped sentence is not tried again')
    const code = async extra => (await f.paid('create', extra)).failure?.code
    assert.equal(await code({acceptedUsd:0}), 'price')
    assert.equal(await code({acceptedUsd:.02, voice:'gemini-lite-zephyr'}), 'price')
    assert.equal(await code({acceptedUsd:.02, force:true}), 'price')
    const sent = f.sent.length
    refuse = null
    stop = Infinity
    assert.equal(await code({acceptedUsd:.01}), undefined)
    await until(f.engine.idle)
    assert.equal(f.sent.length - sent, 20)
    assert.deepEqual(await ask(), [0, 0, .14, .05])
    // other captions: all of it is new
    await f.captions(299, {punctuated:true, replace:true})
    assert.deepEqual(await ask(), full)
    // unknown stays unknown
    const broken = await f.deps.store.getSubs(subKey)
    await f.captions(300, {punctuated:true, replace:true})
    broken.cues[3][2] = null
    await f.deps.store.putSubs(subKey, broken)
    assert.equal((await ask())[0], null)
  },

  async 'random stops, ranges and voices: the price shown is what is then spent'() {
    let seed = 11
    const random = () => (seed = seed * 48271 % 2147483647) / 2147483647
    const pick = list => list[Math.floor(random() * list.length)]
    let finished = 0, small = 0
    for (let clip = 0; clip < 8; clip++) {
      let left = Infinity, prices
      const cut = () => { if (left-- <= 0) throw coded('credit') }
      const f = await fixture({key:() => true, thai:id => 'ก'.repeat(24 + id * 7 % 23) + ' ' + id, chat:cut,
        cost:ids => prices.translateUsd(TRANSLATOR, ids.length * 3)})
      prices = f.deps.prices
      f.deps.openrouter.speech = async ({text}) => { cut(); return geminiWav(prices.secondsOf(text.length)) }
      const rows = 150 + Math.floor(random() * 100), duration = rows * 3
      await f.send('captions', {json:{events:Array.from({length:rows}, (_, i) => ({tStartMs:i * 3000, dDurationMs:3000,
        segs:[{utf8:'line' + (random() < .5 ? '.' : '')}]}))}})
      const total = async () => sum(Object.values(await spentOf(f)))
      for (let step = 0; step < 7; step++) {
        const from = Math.floor(random() * duration * .7)
        const extra = {duration, voice:pick([paidSpec.voice, 'gemini-flash-kore']), mode:random() < .2 ? 'sub' : 'dub',
          range:random() < .5 ? {from, to:Math.min(duration, from + 40 + random() * 300)} : null}
        if (random() < .15) {   // made again, and cut off: what is stored is then part old, part new
          left = 5 + Math.floor(random() * 20)
          await f.paid('create', {...extra, mode:'dub', force:true, acceptedUsd:9})
          while (!f.engine.idle()) await new Promise(resolve => setImmediate(resolve))
        }
        const answer = await f.send('voices', extra), before = await total()
        const voice = extra.mode === 'sub' ? 0 : answer.voices.find(v => v.id === extra.voice).usd
        const shown = voice + answer.translateUsd
        left = random() < .6 ? Math.floor(random() * 50) : Infinity
        const created = await f.paid('create', {...extra, acceptedUsd:shown})
        assert.equal(created.failure, undefined, 'the price shown is accepted')
        while (!f.engine.idle()) await new Promise(resolve => setImmediate(resolve))
        const cost = await total() - before, label = JSON.stringify({clip, step, ...extra, shown, cost})
        const stopped = (await f.paid('status', extra)).failure
        assert.ok(cost <= shown + .02, label)
        if (cost > 0) assert.ok(shown > 0, label)
        if (stopped) continue
        finished++
        assert.ok(shown <= cost + .02, label)
        if (shown < .05) small++
      }
    }
    assert.ok(finished > 15 && small > 3, finished + ' ' + small)
  },

  async 'the translation is priced by the seconds the voice is priced by'() {
    const f = await fixture({key:() => true})
    const costs = async extra => {
      const {translateUsd, redoTranslateUsd} = await f.send('voices', extra)
      return [translateUsd, redoTranslateUsd]
    }
    assert.deepEqual(await costs({duration:900}), [0.05, 0.05])
    assert.deepEqual(await costs({duration:527}), [0.03, 0.03], 'the measured job: $0.082 for the voice, $0.027 for this')
    assert.deepEqual(await costs({duration:3600}), [0.18, 0.18])
    assert.deepEqual(await costs({duration:5}), [0.01, 0.01], 'never nothing')
    assert.deepEqual(await costs({duration:3600, from:600, to:1140}), [0.04, 0.04], 'a margin on each side before the captions')
    for (const duration of [undefined, 0, NaN]) assert.deepEqual(await costs({duration}), [null, null])
    for (const duration of [undefined, 900]) assert.deepEqual(await costs({duration, lang:'th', track:'.th'}), [0, 0], 'Thai is not translated')

    await f.captions(300)   // windows of 40 rows, 120 s apart
    assert.deepEqual(await costs({duration:900, from:115, to:125}), [0.01, 0.01])
    assert.deepEqual(await costs({duration:900, from:115, to:500}), [0.03, 0.03], 'whole windows')
    const rows = core.readSource(await f.deps.store.getSource(A, 'en', '.en'))
    const bounds = core.split(rows), windows = bounds.map(b => b[0])
    const put = (windows, size) => f.deps.store.putSubs(`${A}/en~.en~openrouter~google__gemini-3.8-flash`, {format:2, rows, bounds,
      windows, complete:windows.length===bounds.length, cues:rows.map(([start, end], i) => [start, end, 'ก'.repeat(size), i])})
    await put(windows.slice(0, 2), 300)
    assert.deepEqual(await costs({duration:900, from:0, to:200}), [0, 0.01], 'these windows are translated')
    assert.deepEqual(await costs({duration:900}), [0.03, 0.05], 'the other windows are left')
    for (const size of [1, 300]) {
      await put(windows, size)
      assert.deepEqual(await costs({duration:900}), [0, 0.05], 'the length of the Thai does not matter')
    }
  },

  async 'prices are waited for only with a key, the permission and a length'() {
    let key = true
    const held = gate()
    const f = await fixture({key:() => key, list:() => held.promise})
    const ask = extra => f.send('voices', {duration:900, mayFetchPrices:true, ...extra})
    // the popup and the settings page send no length
    for (const duration of [undefined, null, NaN, Infinity, '900']) assert.equal((await ask({duration})).voices[1].usd, null)
    for (const mayFetchPrices of [undefined, false, 1, 'true']) {
      const answer = await ask({mayFetchPrices})
      assert.deepEqual([answer.voices[1].usd, answer.priceChecked], [0.14, false], 'the built-in price')
    }
    key = false
    assert.equal((await ask()).priceChecked, false)
    assert.deepEqual(f.asked, [])
    key = true
    let answered = false
    const waiting = ask().finally(() => { answered = true })
    await until(() => f.asked.length === 3)
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(answered, false)
    assert.equal((await ask({duration:undefined})).voices[1].usd, null, 'never behind a request of another')
    f.list[LITE] = {prompt:1e-6, completion:12e-6}
    f.list[TRANSLATOR] = {prompt:15e-7, completion:75e-7}
    held.release()
    const answer = await waiting
    const usd = id => answer.voices.find(v => v.id === id).usd
    assert.deepEqual([usd('gemini-lite-kore'), usd('gemini-flash-kore'), answer.translateUsd, answer.priceChecked], [0.27, 0.2, 0.09, true])
    // the permission is taken back: the last prices, and nobody checked them
    f.advance(2 * HOUR)
    const last = await ask({mayFetchPrices:false})
    assert.deepEqual([last.voices[1].usd, last.priceChecked, f.asked.length], [0.27, false, 3])
  },

  async 'checked: every model that has a price in the answer'() {
    const f = await fixture({key:() => true})
    const ask = extra => f.send('voices', {duration:900, mayFetchPrices:true, ...extra})
    assert.equal((await ask()).priceChecked, true)
    const other = {provider:'openrouter', model:'acme/other'}
    assert.equal((await ask(other)).priceChecked, false, 'a translator without a price of its own')
    assert.equal((await ask({...other, lang:'th', track:'.th'})).priceChecked, true, 'Thai is not translated')
    f.list[FLASH] = {prompt:0, completion:0}
    f.advance(2 * HOUR)
    const answer = await ask()
    assert.deepEqual([answer.priceChecked, answer.voices.find(v => v.id === 'gemini-flash-kore').usd], [false, 0.2], 'one voice has no new price')
  },

  async 'an accepted price may be a cent too low for each part that costs something'() {
    const f = await fixture({key:() => true})
    await f.captions(200)   // 598 s: voice 0.09, translation 0.03
    const code = extra => f.passes({duration:598, ...extra})
    assert.equal(total(await f.send('voices', {duration:598})), 0.12)
    assert.equal(await code({acceptedUsd:0.1}), 'captions')
    assert.equal(await code({acceptedUsd:0.09}), 'price')
    assert.equal(await code({mode:'sub', acceptedUsd:0.03}), 'captions')
    f.list[TRANSLATOR] = {prompt:15e-7, completion:75e-7}
    assert.equal(await code({mode:'sub', acceptedUsd:0.03, mayFetchPrices:true}), 'price', 'from 0.03 to 0.06')
    assert.equal(await code({acceptedUsd:0.12, mayFetchPrices:true}), 'price', 'the translation alone went up')
    assert.equal(await code({mode:'sub', acceptedUsd:0.06}), 'captions')
    // Thai has one part
    await f.captions(200, {lang:'th', track:'.th'})
    const thai = {lang:'th', track:'.th'}
    assert.equal(await code({...thai, acceptedUsd:0.08}), 'captions')
    assert.equal(await code({...thai, acceptedUsd:0.07}), 'price')
  },

  async 'create reads old prices again, and only what may be paid for does'() {
    let key = true
    const f = await fixture({key:() => key})
    await f.captions(300)
    const code = extra => f.passes({duration:900, acceptedUsd:0.19, mayFetchPrices:true, ...extra})
    assert.equal(await code({mayFetchPrices:false}), 'captions')
    assert.equal(await code({acceptedUsd:undefined}), 'price')
    key = false
    assert.equal(await code(), 'key-removed')
    assert.deepEqual(f.asked, [])
    key = true
    assert.equal(await code(), 'captions')
    f.list[LITE] = {prompt:1e-6, completion:12e-6}
    assert.equal(await code(), 'captions', 'under an hour old')
    assert.equal(f.asked.length, 3)
    f.advance(HOUR)
    assert.equal(await code(), 'price')
    assert.equal(f.asked.length, 6)
  },

  async 'a job that waited reads old prices again before its first paid request'() {
    for (const rises of [true, false]) {
      const held = gate()
      const f = await fixture({key:() => true, speak:() => held.promise})
      await f.captions(1, {id:B})
      await f.send('create', {id:B})
      await until(() => f.spoken.length)
      await f.captions(3, {punctuated:true})
      assert.equal((await f.paid('create', {duration:9, acceptedUsd:0.02, mayFetchPrices:true})).stage, 'queued')
      f.advance(3 * HOUR)
      if (rises) f.list[LITE] = {prompt:1e-6, completion:1e-3}
      held.release(pcm())
      await until(f.engine.idle)
      const status = await f.paid('status')
      assert.equal(f.asked.length, 6)
      if (rises) assert.deepEqual([status.stage, status.failure, f.chats, f.sent], ['error', {code:'price'}, [], []])
      else assert.deepEqual([status.stage, f.sent.length], ['ready', 3])
    }
  },

  async 'a price that changes while the job runs does not stop it'() {
    const held = gate()
    const f = await fixture({key:() => true, speech:async () => { await held.promise; return geminiWav() }})
    await f.captions(3, {punctuated:true})
    await f.paid('create', {duration:9, acceptedUsd:0.02, mayFetchPrices:true})
    await until(() => f.sent.length)
    f.advance(2 * HOUR)
    f.list[LITE] = {prompt:1e-3, completion:1e-3}
    assert.ok((await f.send('voices', {duration:9, mayFetchPrices:true})).voices[1].usd > 0.02)
    held.release()
    await until(f.engine.idle)
    assert.deepEqual([(await f.paid('status')).stage, f.sent.length], ['ready', 3])
  },

  async 'a cost is never shown as nothing, and accepting nothing does not pay for it'() {
    const f = await fixture({key:() => true})
    for (const extra of [{duration:5}, {duration:5, from:0, to:0.001}]) {
      const answer = await f.send('voices', extra)
      assert.ok(answer.chars > 0)
      assert.equal(answer.voices[1].usd, 0.01)
      assert.equal(answer.voices[1].redoUsd, 0.01)
    }
    assert.equal((await f.send('create', {...paidSpec, duration:5, acceptedUsd:0})).failure.code, 'price')
    assert.equal(await f.passes({duration:5, acceptedUsd:0.02}), 'captions')
  },

  async 'a price that is not a number is refused'() {
    const f = await fixture({key:() => true})
    const refused = async (label, extra) => {
      const [, voice] = (await f.send('voices', extra)).voices
      assert.deepEqual([voice.usd, voice.redoUsd], [null, null], label)
      for (const mode of ['dub','sub']) {
        assert.equal((await f.send('create', {...paidSpec, ...extra, mode, acceptedUsd:1e9})).failure.code, 'price', label)
      }
    }
    await refused('too large', {duration:1e308})
    await f.deps.store.putSource(A, 'en', '.en', [[0, NaN, 'a'], [3, 4, 'b']])
    await refused('broken row', {duration:900})
    const rows = [[0, 1, 'a']]
    await f.deps.store.putSource(A, 'en', '.en', rows)
    await f.deps.store.putSubs(`${A}/en~.en~openrouter~google__gemini-3.8-flash`,
      {format:2, rows, bounds:[[0,0]], windows:[0], complete:false, cues:[[0, 1, null, 0]]})
    await refused('broken Thai', {duration:900})
  },

  async 'a job is priced again on the rows it really reads'() {
    const f = await fixture()
    const rows = n => Array.from({length:n}, (_, i) => [i * 3, i * 3 + 1, String(i)])
    const job = {...paidSpec, mode:'dub', range:null, duration:900, acceptedUsd:0.19, force:false}
    const check = (extra, ...read) => f.engine.checkPrice({...job, ...extra}, ...read)
    check({}, rows(300), null)
    assert.throws(() => check({}, rows(600), null), {code:'price'}, 'longer captions arrived')
    check({mode:'sub', acceptedUsd:0.09}, rows(600), null)
    assert.throws(() => check({mode:'sub', acceptedUsd:0.05}, rows(600), null), {code:'price'}, 'longer subtitles')
    const range = {from:0,to:5}
    assert.throws(() => check({range, acceptedUsd:0.001}, rows(300), null), {code:'price'})
    const read = rows(300), bounds = core.split(read)
    const subs = {format:2, rows:read, bounds, windows:bounds.map(b => b[0]), complete:true,
      cues:read.map(([start, end], i) => [start, end, 'ก', i])}
    check({acceptedUsd:0.01}, read, subs)
    check({mode:'sub', acceptedUsd:0}, read, subs)   // translated already
    assert.throws(() => check({mode:'sub', acceptedUsd:0, force:true}, read, subs), {code:'price'})
    assert.throws(() => check({acceptedUsd:0.01, force:true}, read, subs), {code:'price'})
    assert.throws(() => check({acceptedUsd:0.01}, rows(299), subs), {code:'price'}, 'Thai of other captions')
    for (const acceptedUsd of [undefined, NaN]) assert.throws(() => check({acceptedUsd}, read, subs), {code:'price'})
  },

  async 'a paid dub: one cue per row, one request per sentence, no Piper and no Chrome translator'() {
    const f = await fixture({ready:false, key:() => true, async download() { assert.fail('no voice download') },
      speech:() => geminiWav(1.5)})
    f.deps.voice.installed = async () => assert.fail('no local voice')
    await f.send('captions', {meta:{title:'Clip', channel:'Someone'}, json:{events:['a', 'b.', 'c.'].map((utf8, i) => ({
      tStartMs:i * 1000, dDurationMs:1000, segs:[{utf8}]}))}})
    assert.equal((await f.paid('create')).failure, undefined)
    await until(f.engine.idle)
    const status = await f.paid('status')
    assert.deepEqual([status.stage, status.complete, status.skipped, status.voice], ['ready', true, 0, paidSpec.voice])
    assert.deepEqual(status.subs.map(c => [c[2], c[3]]), [['ไทย 0',0], ['ไทย 1',1], ['ไทย 2',2]])
    assert.deepEqual(f.sent.map(({model, voice, text}) => [model, voice, text]),
      ['ไทย 0 ไทย 1', 'ไทย 2'].map(text => ['google/gemini-3.8-flash-lite-tts', 'Kore', text]))
    assert.deepEqual(f.chats, [{model:'google/gemini-3.8-flash', video:{title:'Clip', channel:'Someone'}, ids:[0,1,2]}])
    const saved = await f.voice()
    assert.equal(saved.voice, paidSpec.voice)
    assert.deepEqual([saved.clips[0].rows, saved.clips[0].via, saved.clips[2].rows], [[0,1], 'main', [2,2]])
    assert.ok(Math.abs(status.speeds[0] - 1.5 / 1.94 / 0.85) < 1e-9, 'a short sentence is spoken a little slower')
    const wav = Buffer.from((await f.paid('audio', {row:0})).audio, 'base64')
    assert.deepEqual([wav.readUInt32LE(24), wav.readUInt32LE(28)], [24000, 48000])
    const [item] = (await f.send('library')).items
    assert.deepEqual([item.voices, item.partialVoices], [[paidSpec.voice], []])
    assert.deepEqual(f.ops.filter(([op]) => op !== 'key'), [])
    // opened again with the key gone
    f.deps.voice.installed = async () => false
    f.deps.keyReady = async () => false
    const again = redubEngine(f.deps)
    const ask = (action, extra) => again.dispatch({...spec, ...paidSpec, action, ...extra})
    assert.equal((await ask('status')).stage, 'ready')
    assert.ok((await ask('audio', {row:2})).audio)
    assert.ok((await ask('storage')).clips > 0)
    assert.equal((await ask('videos')).videos[0].items.length, 1)
  },

  async 'a Thai source is copied, not sent to translation'() {
    const f = await fixture({key:() => true})
    const thai = {lang:'th', track:'.th'}
    await f.captions(3, {...thai})
    await f.paid('create', thai)
    await until(f.engine.idle)
    const status = await f.paid('status', thai)
    assert.equal(status.stage, 'ready')
    assert.deepEqual(status.subs.map(c => c[2]), ['ไทย 0', 'ไทย 1', 'ไทย 2'])
    assert.deepEqual(f.chats, [])
    assert.equal(f.sent.length, 3)
  },

  async 'rows without Thai have no sound and do not stop a paid dub'() {
    const f = await fixture({key:() => true, thai:id => id === 1 ? '' : 'ไทย ' + id})
    await f.captions(3, {}, 1)
    await f.paid('create')
    await until(f.engine.idle)
    const status = await f.paid('status')
    assert.deepEqual([status.stage, status.subs.map(c => c[3])], ['ready', [0,2]])
  },

  async 'two sentences at once, each stored when done, and going on sends only the missing ones'() {
    const held = new Map()
    let hold = true
    const f = await fixture({key:() => true, speech:n => {
      if (!hold) return geminiWav()
      held.set(n, gate())
      return held.get(n).promise
    }})
    await f.captions(6, {punctuated:true})
    await f.paid('create')
    await until(() => held.size === 2)
    held.get(1).release(geminiWav())
    await until(async () => (await f.paid('status')).cues.length === 1 && held.size === 3)
    assert.deepEqual((await f.paid('status')).cues.map(c => c[3]), [1])
    const stopped = await f.paid('stop')
    assert.deepEqual([stopped.stage, stopped.cues.map(c => c[3])], ['idle', [1]])
    await until(f.engine.idle)
    assert.deepEqual([f.numbers(), f.load.most], [[0,1,2], 2])
    hold = false
    await f.paid('create')
    await until(f.engine.idle)
    assert.deepEqual(f.numbers(), [0,1,2,0,2,3,4,5])
    assert.equal(f.chats.length, 1)
    assert.equal((await f.paid('status')).stage, 'ready')
  },

  async 'an answer that has arrived is stored although the job is stopped, but not after a removal'() {
    for (const action of ['stop', 'remove']) {
      const f = await fixture({key:() => true})
      await f.captions(3, {punctuated:true})
      const put = f.deps.store.putClip, writing = gate(), go = gate()
      f.deps.store.putClip = async (...args) => { writing.release(); await go.promise; return put(...args) }
      await f.paid('create')
      await writing.promise   // both answers are here, the first is being written
      const done = f.paid(action)
      go.release()
      await done
      await until(f.engine.idle)
      assert.equal(f.sent.length, 2, action)
      const status = await f.paid('status')
      assert.deepEqual(status.cues.map(c => c[3]), action === 'stop' ? [0,1] : [])
      if (action === 'remove') assert.deepEqual((await f.deps.store.records(A)).voices, [])
    }
  },

  async 'an answer that comes in just as the job is stopped is kept for the next job, and dropped by a removal'() {
    for (const action of ['stop', 'remove']) {
      const f = await fixture({key:() => true})
      await f.captions(4, {punctuated:true})
      const late = gate(), speech = f.deps.openrouter.speech
      let first = true
      // the client gives an answer it has read in full even when the stop comes at the same moment
      f.deps.openrouter.speech = async request => {
        if (!first || !request.text.endsWith('1')) return speech(request)
        first = false
        f.sent.push({n:1})
        return late.promise
      }
      await f.paid('create')
      await until(() => f.numbers().includes(1))
      const stopping = f.paid(action)
      if (action === 'remove') await stopping
      else await f.paid('create')
      late.release(geminiWav())
      await stopping
      await until(f.engine.idle)
      if (action === 'remove') assert.deepEqual((await f.deps.store.records(A)).voices, [])
      else {
        assert.equal((await f.paid('status')).stage, 'ready')
        assert.equal(f.numbers().filter(n => n === 1).length, 1, 'not paid for twice')
      }
    }
  },

  async 'removing a clip also stops the presses on it that are still being checked'() {
    const wait = Promise.withResolvers()
    let asked = false
    const f = await fixture({key:async () => { asked = true; await wait.promise; return true }})
    await f.captions(3)
    const pressed = f.paid('create')
    await until(() => asked)
    assert.deepEqual(await f.send('remove', {ifIdle:true}), {removed:true})
    wait.resolve()
    assert.equal((await pressed).stage, 'idle')
    await until(f.engine.idle)
    assert.deepEqual((await f.send('queue')).jobs, [], 'no job is left for a clip that is gone')
    assert.deepEqual([f.chats, f.sent], [[], []])
  },

  async 'a second press that is checked slowly does not start the job again'() {
    const slow = gate(), voice = gate()
    let presses = 0
    const f = await fixture({key:() => ++presses === 1 ? slow.promise.then(() => true) : true, speech:() => voice.promise})
    await f.captions(2, {punctuated:true})
    const first = f.paid('create')
    await until(() => presses)
    await f.paid('create')
    await until(() => f.sent.length === 2)
    slow.release()
    assert.equal((await first).stage, 'voice')
    voice.release(geminiWav())
    await until(f.engine.idle)
    assert.deepEqual([f.chats.length, f.numbers()], [1, [0,1]])
  },

  async 'stopping early does not translate the whole clip'() {
    const held = gate()
    const f = await fixture({key:() => true, speech:() => held.promise})
    await f.captions(200)
    await f.paid('create')
    await until(() => f.sent.length === 2)
    for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve))
    assert.equal(f.chats.length, 2)
    await f.paid('stop')
    await until(f.engine.idle)
    assert.equal(f.chats.length, 2)
  },

  async 'a refused sentence is skipped, and only it is tried again for its own price'() {
    let refuse = true
    const f = await fixture({key:() => true, speech:n => { if (n === 2 && refuse) throw coded('refused'); return geminiWav() }})
    await f.captions(5, {punctuated:true})
    const price = async () => (await f.send('voices', {duration:900})).voices.find(v => v.id === paidSpec.voice).skippedUsd
    assert.equal(await price(), null)
    await f.paid('create')
    await until(f.engine.idle)
    const status = await f.paid('status')
    assert.deepEqual([status.stage, status.complete, status.skipped, status.cues.map(c => c[3])], ['ready', true, 1, [0,1,3,4]])
    assert.equal(status.subs.length, 5)
    const {silent, skipped, via} = (await f.voice()).clips[2]
    assert.deepEqual([silent, skipped, via], [true, true, 'main'])
    assert.equal(await price(), 0.01)
    assert.equal((await f.send('voices', {duration:900})).voices[1].skippedUsd, null, 'another voice')
    await f.paid('create')   // finished: nothing is sent
    for (const acceptedUsd of [undefined, 0]) {
      assert.equal((await f.paid('create', {retrySkipped:true, acceptedUsd})).failure.code, 'price')
    }
    assert.equal(f.sent.length, 5)
    const retry = async () => {
      await f.paid('create', {retrySkipped:true, acceptedUsd:0.01})
      await until(f.engine.idle)
      return f.paid('status')
    }
    const still = await retry()
    assert.deepEqual([still.stage, still.skipped, still.failure], ['ready', 1, undefined], 'refused again: still skipped')
    refuse = false
    const done = await retry()
    assert.deepEqual([done.stage, done.skipped, done.cues.length], ['ready', 0, 5])
    assert.deepEqual(f.numbers().slice(5), [2,2])
    assert.equal(f.chats.length, 1)
    assert.equal(await price(), null)
    await retry()   // none left
    assert.equal(f.sent.length, 7)
  },

  async 'a retry of skipped sentences that fails leaves the dub ready'() {
    let code = 'refused'
    const f = await fixture({key:() => true, speech:n => { if (n === 1) throw coded(code); return geminiWav() }})
    await f.captions(3, {punctuated:true})
    await f.paid('create')
    await until(f.engine.idle)
    code = 'credit'
    await f.paid('create', {retrySkipped:true})
    await until(f.engine.idle)
    const status = await f.paid('status')
    assert.deepEqual([status.stage, status.skipped, status.failure], ['ready', 1, {code:'credit'}])
  },

  async 'when every answer is a refusal the job fails and nothing is saved as skipped'() {
    for (const [lines, sends] of [[10, 3], [2, 2], [1, 1]]) {
      const f = await fixture({key:() => true, speech() { throw coded('refused') }})
      await f.captions(lines, {punctuated:true})
      await f.paid('create')
      await until(f.engine.idle)
      const status = await f.paid('status')
      assert.deepEqual([status.stage, status.failure, status.skipped], ['error', {code:'provider'}, 0], String(lines))
      assert.ok(f.sent.length >= sends && f.sent.length <= sends + 1)
      assert.deepEqual(Object.keys((await f.voice())?.clips ?? {}), [])
    }
  },

  async 'refusals are held until another sentence is spoken'() {
    const third = gate()
    const f = await fixture({key:() => true, speech:n => {
      if (n < 2) throw coded('refused')
      return n === 2 ? third.promise : geminiWav()
    }})
    await f.captions(3, {punctuated:true})
    await f.paid('create')
    await until(() => f.sent.length === 3)
    assert.equal((await f.paid('status')).skipped, 0)
    third.release(geminiWav())
    await until(f.engine.idle)
    const status = await f.paid('status')
    assert.deepEqual([status.stage, status.skipped], ['ready', 2])
  },

  async 'a resumed job may skip its last sentence; three refusals first stop it, and the next press gets past them'() {
    for (const [lines, stage, skipped] of [[3, 'ready', 1], [9, 'error', 3]]) {
      let credit = true
      const f = await fixture({key:() => true, speech:n => {
        if (n < 2) return geminiWav()
        throw coded(credit ? 'credit' : 'refused')
      }})
      await f.captions(lines, {punctuated:true})
      await f.paid('create')
      await until(f.engine.idle)
      assert.equal((await f.paid('status')).failure.code, 'credit')
      credit = false
      await f.paid('create')
      await until(f.engine.idle)
      const status = await f.paid('status')
      assert.deepEqual([status.stage, status.skipped, status.cues.length], [stage, skipped, 2])
      if (stage === 'ready') continue
      assert.equal(status.failure.code, 'provider')
      const sent = f.sent.length
      await f.paid('create')
      await until(f.engine.idle)
      assert.ok(f.numbers().slice(sent).every(n => n > 4), 'the skipped ones are not sent again')
      assert.equal((await f.paid('status')).skipped, 6)
    }
  },

  async 'a redo does not replace a spoken sentence with a skipped one'() {
    let refuse = false
    const f = await fixture({key:() => true, speech:n => { if (refuse && n === 1) throw coded('refused'); return geminiWav() }})
    await f.captions(3, {punctuated:true})
    await f.paid('create')
    await until(f.engine.idle)
    refuse = true
    await f.paid('create', {force:true})
    await until(f.engine.idle)
    const status = await f.paid('status')
    assert.deepEqual([status.stage, status.skipped, status.cues.length, f.sent.length], ['ready', 0, 3, 6])
  },

  async 'a silent answer is an ordinary silent line; an unreadable one fails without another request'() {
    const quiet = await fixture({key:() => true, speech:n => geminiWav(1, n === 1 ? 0 : 8000)})
    await quiet.captions(3, {punctuated:true})
    await quiet.paid('create')
    await until(quiet.engine.idle)
    const status = await quiet.paid('status')
    assert.deepEqual([status.stage, status.skipped, status.cues.length], ['ready', 0, 2])
    assert.equal((await quiet.voice()).clips[1].silent, true)
    for (const answer of [new ArrayBuffer(0), geminiWav(0)]) {
      const f = await fixture({key:() => true, speech:n => n === 2 ? answer : geminiWav()})
      await f.captions(3, {punctuated:true})
      await f.paid('create')
      await until(f.engine.idle)
      const broken = await f.paid('status')
      assert.deepEqual([broken.stage, broken.failure.code, broken.cues.length], ['error', 'provider', 2])
      assert.deepEqual(f.numbers(), [0,1,2])
    }
  },

  async 'a failure in the middle keeps the finished sentences and the one still on its way'() {
    for (const code of ['key-bad', 'credit', 'model-missing', 'provider']) {
      const other = gate()
      let fail = true
      const f = await fixture({key:() => true, speech:n => {
        if (fail && n === 1) throw coded(code)
        return fail && n === 2 ? other.promise : geminiWav()
      }})
      // 0 is done first, then 2 is on its way when 1 fails
      const speech = f.deps.openrouter.speech
      f.deps.openrouter.speech = async request => {
        if (fail && request.text.endsWith('1')) await until(() => f.numbers().includes(2))
        return speech(request)
      }
      await f.captions(6, {punctuated:true})
      await f.paid('create')
      await until(() => f.numbers().includes(1))
      for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve))
      other.release(geminiWav())
      await until(f.engine.idle)
      const status = await f.paid('status')
      assert.deepEqual([status.stage, status.failure, status.cues.map(c => c[3])], ['error', {code}, [0,2]])
      assert.ok((await f.paid('audio', {row:2})).audio)
      assert.deepEqual(f.numbers(), [0,2,1], 'nothing more is sent')
      fail = false
      await f.paid('create')
      await until(f.engine.idle)
      assert.deepEqual(f.numbers().slice(3), [1,3,4,5])
      assert.equal((await f.paid('status')).stage, 'ready')
    }
  },

  async 'a full disk for one sentence does not record it as done with the next'() {
    const f = await fixture({key:() => true})
    const put = f.deps.store.putClip
    f.deps.store.putClip = async (key, row, ...args) => {
      if (row === 0) throw new DOMException('quota', 'QuotaExceededError')
      return put(key, row, ...args)
    }
    await f.captions(3, {punctuated:true})
    await f.paid('create')
    await until(f.engine.idle)
    assert.equal((await f.paid('status')).failure.code, 'storage-full')
    assert.deepEqual(Object.keys((await f.voice()).clips), ['1'])
  },

  async 'key-changed stops paid jobs only, running and queued'() {
    const held = gate()
    const f = await fixture({key:() => true, speech:() => held.promise})
    for (const id of [A,B,C]) await f.captions(2, {id, punctuated:true})
    await f.paid('create')
    await f.paid('create', {id:B})
    await f.send('create', {id:C})
    await until(() => f.sent.length)
    const sent = f.sent.length
    assert.deepEqual(await f.send('key-changed'), {stopped:2})
    await until(f.engine.idle)
    assert.equal(f.sent.length, sent)
    assert.equal((await f.paid('status')).stage, 'idle')
    assert.equal((await f.paid('status', {id:B})).stage, 'idle')
    assert.equal((await f.send('status', {id:C})).stage, 'ready')
    assert.deepEqual(await f.send('key-changed'), {stopped:0})
  },

  async 'removing the key says so on every stopped job, and a new key clears it'() {
    let key = true
    const held = gate()
    const f = await fixture({key:() => key, speech:n => n === 0 ? geminiWav() : held.promise})
    for (const id of [A,B]) await f.captions(3, {id, punctuated:true})
    await f.paid('create')
    await f.paid('create', {id:B})
    await until(async () => (await f.paid('status')).cues.length)
    key = false
    assert.deepEqual(await f.send('key-changed'), {stopped:2})
    for (const [id, cues] of [[A,1], [B,0]]) {
      const status = await f.paid('status', {id})
      assert.deepEqual([status.stage, status.failure, status.cues.length], ['error', {code:'key-removed'}, cues])
    }
    assert.equal((await f.paid('create')).failure.code, 'key-removed')
    key = true
    assert.deepEqual(await f.send('key-changed'), {stopped:0})
    assert.equal((await f.paid('status')).stage, 'idle')
    held.release(geminiWav())
    await f.paid('create')
    await until(f.engine.idle)
    assert.equal((await f.paid('status')).stage, 'ready')
    // a dub that is finished stays one when making it again is cut off
    const again = gate()
    f.deps.openrouter.speech = ({signal}) => abortable(signal, again.promise)
    await f.paid('create', {force:true})
    await until(async () => (await f.paid('status')).stage === 'voice')
    key = false
    await f.send('key-changed')
    const status = await f.paid('status')
    assert.deepEqual([status.stage, status.failure, Boolean(status.lastError)], ['ready', {code:'key-removed'}, true])
  },

  async 'before captions are stored a range is priced with 120 s more on each side'() {
    const f = await fixture()
    const at = async (from, to, duration = 3600) => (await f.send('voices', {duration, from, to})).chars
    const chars = seconds => Math.round(seconds * 11250 / 900)
    assert.equal(await at(1200, 1740), chars(780))
    assert.equal(await at(60, 600), chars(720), 'from the start')
    assert.equal(await at(3000, 3540), chars(720), 'to the end')
    assert.equal(await at(0, 3600), chars(3600), 'the whole clip')
    assert.equal(await at(3700, 3800), 0, 'outside the clip')
    assert.equal((await f.send('voices', {from:100, to:200})).chars, 0, 'no length')
    // windows longer than the margin still cost more than what was shown, and are not started
    const slow = await fixture({key:() => true}), range = {from:1000, to:1540}
    const usd = total(await slow.send('voices', {duration:3600, ...range}))
    await slow.captions(200, {}, 18)
    assert.equal(await slow.passes({duration:3600, range, acceptedUsd:usd}), 'price')
  },

  async 'the first press on a long clip starts at the price shown before its captions were stored'() {
    // the same clips each run: rows of 1.5 to 6 s, a sentence end now and then, pauses between some
    let seed = 7
    const random = () => (seed = seed * 48271 % 2147483647) / 2147483647
    let refused = 0, presses = 0
    for (let clip = 0; clip < 60; clip++) {
      const f = await fixture({key:() => true})
      const duration = 1200 + Math.round(random() * 3600), events = []
      const longest = 3 + random() * 3
      for (let at = random() * 5; at < duration - 6;) {
        const seconds = 1.5 + random() * (longest - 1.5)
        events.push({tStartMs:Math.round(at * 1000), dDurationMs:Math.round(seconds * 1000), segs:[{utf8:'line' + (random() < .3 ? '.' : '')}]})
        at += seconds + (random() < .15 ? random() * 3 : 0)
      }
      const from = clip % 4 ? Math.floor(random() * (duration - 600)) : 0
      const range = {from, to:from + 540}
      const usd = total(await f.send('voices', {duration, ...range}))
      await f.send('captions', {json:{events}})
      const code = await f.passes({duration, range, acceptedUsd:usd})
      presses++
      if (code === 'price') refused++
      else assert.equal(code, 'captions')
    }
    assert.ok(refused <= presses * .05, refused + ' of ' + presses + ' first presses were refused')
  },

  async 'the same paid create twice is one job'() {
    const f = await fixture({key:() => true})
    await f.captions(4, {punctuated:true})
    const answers = await Promise.all([f.paid('create'), f.paid('create'), f.paid('create')])
    assert.ok(answers.every(a => !a.failure))
    assert.equal((await f.send('queue')).jobs.length, 1)
    await f.paid('create')
    await until(f.engine.idle)
    assert.deepEqual([f.chats.length, f.numbers()], [1, [0,1,2,3]])
  },

  async 'longer captions while a paid job waits end it in price with nothing sent'() {
    const held = gate()
    const f = await fixture({key:() => true, speak:() => held.promise})
    await f.captions(1, {id:B})
    await f.send('create', {id:B})
    await until(() => f.spoken.length)
    await f.captions(300)
    assert.equal((await f.paid('create', {acceptedUsd:0.19})).stage, 'queued')
    await f.captions(900, {replace:true})
    held.release(pcm())
    await until(f.engine.idle)
    const status = await f.paid('status')
    assert.deepEqual([status.stage, status.failure], ['error', {code:'price'}])
    assert.deepEqual([f.chats, f.sent], [[], []])
  },

  async 'new captions reset every voice that spoke the old ones'() {
    const f = await fixture({key:() => true})
    await f.captions(3, {punctuated:true})
    const other = {voice:'gemini-flash-orus'}
    for (const extra of [{}, other]) {
      await f.paid('create', extra)
      await until(f.engine.idle)
    }
    await f.send('captions', {replace:true, json:{events:Array.from({length:3}, (_, i) => ({
      tStartMs:10000 + i * 3000, dDurationMs:1000, segs:[{utf8:i + '.'}]}))}})
    await f.paid('create', {mode:'sub', force:true})
    await until(f.engine.idle)
    for (const extra of [{}, other]) {
      const status = await f.paid('status', extra)
      assert.deepEqual([status.stage, status.cues], ['idle', []])
      assert.equal((await f.voice(extra.voice)).voice, extra.voice ?? paidSpec.voice)
    }
  },

  async 'a paid dub does not keep the voice on this device'() {
    const held = gate()
    const f = await fixture({key:() => true, speech:() => held.promise})
    await f.captions(1)
    await f.paid('create')
    await until(() => f.sent.length)
    assert.deepEqual(await f.send('delete-model'), {removed:true})
    held.release(geminiWav())
    await until(f.engine.idle)
    assert.equal((await f.paid('status')).stage, 'ready')
  },

  async 'subtitles only: a stopped job goes on, and a range grows to the whole clip, for both pairs'() {
    for (const [pair, extra] of [['free', {}], ['paid', {...paidSpec, duration:900, acceptedUsd:1}]]) {
      const held = gate()
      let hold = true
      const f = await fixture({key:() => true, translate:n => hold && n === 40 ? held.promise : undefined,
        chat:ids => hold && ids[0] === 40 ? held.promise : undefined})
      const sub = {...extra, mode:'sub'}
      const count = () => pair === 'free' ? f.translated.length : f.chats.length
      await f.captions(95)
      await f.send('create', sub)
      await until(() => count() === (pair === 'free' ? 41 : 2))
      assert.equal((await f.send('stop', sub)).subs.length, 40, pair)
      hold = false
      await f.send('create', sub)
      await until(f.engine.idle)
      assert.equal((await f.send('status', sub)).stage, 'ready', pair)
      assert.equal(count(), pair === 'free' ? 96 : 4, pair)

      await f.captions(95, {id:B})
      await f.send('create', {...sub, id:B, range:{from:0,to:5}})
      await until(f.engine.idle)
      await f.send('create', {...sub, id:B})
      await until(f.engine.idle)
      const whole = await f.send('status', {...sub, id:B})
      assert.deepEqual([whole.stage, whole.complete, whole.subs.length], ['ready', true, 95], pair)
    }
  },

  async 'a paid redo keeps the old sentences of a window until its first new one is stored'() {
    for (const changed of [false, true]) for (const ending of ['credit', 'stop', 'refused', 'storage-full']) {
      let round = '', fail = false
      const held = gate()
      const f = await fixture({key:() => true, thai:id => 'ไทย' + round + ' ' + id, speech:() => {
        if (fail && ending === 'stop') return held.promise
        if (fail && ending !== 'storage-full') throw coded(ending)
        return geminiWav()
      }})
      await f.captions(95, {punctuated:true})
      await f.paid('create')
      await until(f.engine.idle)
      const before = await f.paid('status'), sound = await f.paid('audio', {row:0})
      if (changed) await f.captions(96, {punctuated:true, replace:true})
      round = 'ใหม่'
      fail = true
      const sent = f.sent.length, put = f.deps.store.putClip
      if (ending === 'storage-full') f.deps.store.putClip = async () => { throw new DOMException('quota', 'QuotaExceededError') }
      await f.paid('create', {force:true})
      await until(() => f.sent.length > sent)
      if (ending === 'stop') await f.paid('stop')
      await until(f.engine.idle)
      const label = ending + changed
      const status = await f.paid('status')
      assert.equal(status.stage, 'ready', label)
      if (ending !== 'stop') assert.equal(status.failure.code, ending === 'refused' ? 'provider' : ending, label)
      assert.deepEqual([status.cues, status.subs], [before.cues, before.subs], label)
      assert.deepEqual(await f.paid('audio', {row:0}), sound, label)
      // and a redo that works replaces everything
      f.deps.store.putClip = put
      fail = false
      await f.paid('create', {force:true})
      await until(f.engine.idle)
      const redone = await f.paid('status')
      assert.deepEqual([redone.stage, redone.complete, redone.lastError], ['ready', true, undefined], label)
      assert.equal(redone.cues.length, changed ? 96 : 95)
      assert.ok(redone.cues.every(c => c[2].startsWith('ไทยใหม่')), label)
    }
  },

  async 'a paid redo that fails later loses no window it had not begun to speak'() {
    let round = '', fail = false
    const f = await fixture({key:() => true, thai:id => 'ไทย' + round + ' ' + id, speech:n => {
      if (fail && n >= 40) throw coded('credit')
      return geminiWav()
    }})
    await f.captions(95, {punctuated:true})
    await f.paid('create')
    await until(f.engine.idle)
    round = 'ใหม่'
    fail = true
    await f.paid('create', {force:true})
    await until(f.engine.idle)
    const status = await f.paid('status')
    assert.deepEqual([status.stage, status.complete, status.cues.length], ['ready', true, 95])
    assert.equal(status.cues.filter(c => c[2].startsWith('ไทยใหม่')).length, 40)
    assert.equal((await f.voice()).complete, true)
  },

  async 'a paid redo keeps a window whose sentences were only refused when the job fails after it'() {
    let redo = false
    const f = await fixture({key:() => true, thai:id => !redo ? 'ไทย ' + id : id > 1 && id < 40 ? '' : 'ไทยใหม่ ' + id,
      speech:n => { if (redo) throw coded(n < 2 ? 'refused' : 'credit'); return geminiWav() }})
    await f.captions(60, {punctuated:true})
    await f.paid('create')
    await until(f.engine.idle)
    const before = await f.paid('status')
    redo = true
    await f.paid('create', {force:true})
    await until(f.engine.idle)
    const status = await f.paid('status')
    assert.deepEqual([status.stage, status.failure, status.skipped], ['ready', {code:'credit'}, 0])
    assert.deepEqual([status.cues, status.subs], [before.cues, before.subs])
  },

  async 'changed captions: no voice is dropped before a new sentence sounds or the redo completes'() {
    const thaiOf = (id, some) => some(id) ? 'ไทยใหม่ ' + id : ''
    for (const [label, lines, some, answer, code] of [
      ['first window refused', 95, id => id < 2 || id > 39, n => { throw coded(n < 2 ? 'refused' : 'credit') }, 'credit'],
      ['all refused', 2, () => true, () => { throw coded('refused') }, 'provider'],
      ['first window has no Thai', 95, id => id > 39, () => { throw coded('credit') }, 'credit'],
      ['first window silent', 95, id => id < 2 || id > 39, n => { if (n < 2) return geminiWav(1, 0); throw coded('credit') }, 'credit'],
      ['no Thai at all', 3, () => false, () => assert.fail('nothing to speak'), null],
      ['all silent', 3, () => true, () => geminiWav(1, 0), null],
    ]) {
      let redo = false
      const f = await fixture({key:() => true, thai:id => redo ? thaiOf(id, some) : 'ไทย ' + id,
        speech:n => redo ? answer(n) : geminiWav()})
      await f.captions(lines, {punctuated:true})
      const other = {voice:'gemini-flash-orus'}
      for (const extra of [{}, other]) {
        await f.paid('create', extra)
        await until(f.engine.idle)
      }
      const before = await f.paid('status'), records = await f.deps.store.records(A)
      await f.captions(lines, {punctuated:true, replace:true}, 3.1)
      redo = true
      await f.paid('create', {force:true})
      await until(f.engine.idle)
      const status = await f.paid('status')
      assert.equal(status.stage, 'ready', label)
      if (code) {
        assert.equal(status.failure.code, code, label)
        assert.deepEqual([status.cues, status.subs], [before.cues, before.subs], label)
        assert.equal(status.cues.length, lines)
        const {subs, voices} = await f.deps.store.records(A)
        assert.deepEqual([subs, voices], [records.subs, records.voices], label)
      } else {
        assert.deepEqual([status.failure, status.complete, status.cues], [undefined, true, []], label)
        assert.deepEqual((await f.voice(other.voice)).clips, {}, label)
      }
    }
  },

  async 'a paid redo stores the new subtitles of a window that has nothing to speak'() {
    let round = 0
    const f = await fixture({key:() => true, thai:id => round && id < 40 ? '' : 'ไทย ' + id})
    await f.captions(45, {punctuated:true})
    await f.paid('create')
    await until(f.engine.idle)
    round = 1
    await f.paid('create', {force:true})
    await until(f.engine.idle)
    const status = await f.paid('status')
    assert.deepEqual([status.stage, status.complete, status.subs.length, status.cues.length], ['ready', true, 5, 5])
  },

  async 'after a failure the other request gets a limited time'() {
    const f = await fixture({key:() => true, graceMs:20, speech:n => {
      if (n === 1) throw coded('credit')
      return new Promise(() => {})
    }})
    await f.captions(3, {punctuated:true})
    await f.paid('create')
    await until(() => f.sent.length === 2)
    await new Promise(resolve => setTimeout(resolve, 60))
    await until(f.engine.idle)
    assert.deepEqual((await f.paid('status')).failure, {code:'credit'})
    assert.equal(f.load.now, 0, 'the other request is aborted')
  },

  async 'a stop and a removal while the end of a paid dub is stored write nothing back'() {
    for (const lines of [3, 1]) {   // the end of a window, and a held refusal at the end of the job
      let credit = lines === 1
      const f = await fixture({key:() => true, speech:n => {
        if (lines === 1 && n === 1) throw coded(credit ? 'credit' : 'refused')
        return geminiWav()
      }})
      await f.captions(lines === 1 ? 2 : lines, {punctuated:true})
      if (lines === 1) {
        await f.paid('create')
        await until(f.engine.idle)
        credit = false
      }
      const put = f.deps.store.putClip, writing = gate(), go = gate()
      let at = 0
      f.deps.store.putClip = async (key, row, ...args) => {
        // the write of the skipped sentence, or of the end of the window
        if ((lines === 1 ? row === 1 : row === -1) && !at++) { writing.release(); await go.promise }
        return put(key, row, ...args)
      }
      await f.paid('create')
      await writing.promise
      const stopped = f.paid('stop')
      const removed = f.paid('remove')
      go.release()
      await stopped
      await removed
      await until(f.engine.idle)
      for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve))
      const {subs, voices} = await f.deps.store.records(A)
      assert.deepEqual([subs, voices], [[], []])
    }
  },

  async 'a stop while a create is checked keeps the job from starting, for both pairs'() {
    let slow, asked = 0
    const f = await fixture({key:() => { asked++; return slow.promise.then(() => true) }})
    await f.captions(2)
    for (const action of ['stop', 'key-changed']) {
      slow = gate()
      const before = asked, creating = f.paid('create')
      await until(() => asked > before)
      const acting = f.paid(action)   // key-changed asks for the key too
      slow.release()
      assert.equal((await creating).stage, 'idle', action)
      await acting
    }
    const ready = f.deps.model.ready, checking = gate()
    f.deps.model.ready = async () => { await checking.promise; return ready() }
    const creating = f.send('create')
    await new Promise(resolve => setImmediate(resolve))
    await f.send('stop')
    checking.release()
    assert.equal((await creating).stage, 'idle')
    await until(f.engine.idle)
    assert.deepEqual([f.chats, f.sent, f.translated], [[], [], []])
    await f.paid('create')   // a later press starts it
    await until(f.engine.idle)
    assert.equal((await f.paid('status')).stage, 'ready')
  },

  async 'a sentence that the captions cut in two is one clip, and is reused after a reload, for both pairs'() {
    for (const [pair, extra] of Object.entries(pairs)) {
      const inputs = [], source = [...WRIST, ...long(450)]
      const f = await fixture({key:() => true, result:text => { inputs.push(text); return 'ไทย ' + inputs.length }})
      await f.deps.store.putSource(A, 'en', '.en', source)
      await f.send('create', extra)
      await until(f.engine.idle)
      const {subs:[{value:subs}], voices:[{value:voice}]} = await f.deps.store.records(A)
      assert.equal(subs.lines, 2, pair)
      assert.deepEqual(subs.rows, core.relines(source), pair)
      const said = Object.values(voice.clips).map(({rows:[a, b]}) => subs.rows.slice(a, b + 1).map(r => r[2].replace(/\s+/g, ' ')).join(' '))
      const clip = said.find(text => text.includes('on my'))
      assert.ok(clip.startsWith("What's interesting") && clip.endsWith('on my wrist.'), pair + clip)
      if (pair === 'free') assert.deepEqual(inputs, said)
      assert.ok(said.includes('when I first tried it on and saw how it looked,'), pair)
      const count = () => [f.translated.length, f.spoken.length, f.chats.length, f.sent.length]
      const sent = count(), again = redubEngine(f.deps)
      for (const range of [null, {from:414, to:416}]) {
        assert.equal((await again.dispatch({...spec, ...extra, range, action:'create'})).stage, 'ready', pair)
      }
      await again.dispatch({...spec, ...extra, action:'create', mode:'sub'})
      await until(again.idle)
      assert.deepEqual(count(), sent, pair)
      if (pair === 'paid') assert.equal((await f.send('voices', {duration:900})).translateUsd, 0, 'priced as translated')
    }
  },

  async 'a new record goes on after a stop without sending a finished sentence again'() {
    const held = gate()
    let hold = true
    const f = await fixture({key:() => true, speech:n => hold && n > 45 ? held.promise : geminiWav()})
    await f.deps.store.putSource(A, 'en', '.en', middles)
    await f.paid('create')
    await until(() => f.numbers().some(n => n > 46))
    await f.paid('stop')
    const done = (await f.paid('status')).cues.length, sent = f.sent.length
    assert.ok(done > 10)
    hold = false
    await f.paid('create')
    await until(f.engine.idle)
    const status = await f.paid('status')
    assert.equal(status.stage, 'ready')
    assert.equal(f.sent.length, sent + status.cues.length - done)
    assert.equal(f.chats.length, (await f.deps.store.getSubs(subKey)).bounds.length, 'no window is translated twice')
  },

  async 'an older dub plays, goes on and costs as before, and keeps its lines, for both pairs'() {
    for (const [pair, extra] of Object.entries(pairs)) {
      const f = await fixture({key:() => true})
      const range = {from:0, to:5}
      const records = await older(f, {...extra, range})
      const subs = records.subs[0].value, voice = records.voices[0].value
      assert.deepEqual([subs.rows, subs.lines, subs.windows.length], [middles, undefined, 1], pair)
      const status = await f.send('status', {...extra, range})
      assert.equal(status.cues.length, Object.keys(voice.clips).length, pair)
      for (const [, , , row] of status.cues) assert.ok((await f.send('audio', {...extra, row})).audio, pair)
      const count = () => pair === 'free' ? [f.translated.length, f.spoken.length] : [f.chats.length, f.sent.length]
      const [asked, spoken] = count()
      assert.equal((await f.send('create', {...extra, range})).stage, 'ready')
      assert.deepEqual(count(), [asked, spoken], pair)
      if (pair === 'paid') {
        const thai = subs.cues.reduce((n, c) => n + c[2].length, 0)
        const price = await f.send('voices', {duration:900, ...range})
        assert.deepEqual([price.chars, price.translateUsd], [thai, 0], 'the stored Thai is what is priced')
      }
      await f.send('create', extra)
      await until(f.engine.idle)
      const after = await f.deps.store.records(A)
      const whole = after.subs[0].value, clips = after.voices[0].value.clips
      assert.deepEqual([whole.rows, whole.lines, whole.complete], [middles, undefined, true], pair)
      for (const [row, clip] of Object.entries(voice.clips)) assert.deepEqual(clips[row], clip, pair)
      assert.equal(count()[1], Object.keys(clips).length, pair + ': no finished sentence is sent again')
      assert.equal((await f.send('status', extra)).stage, 'ready', pair)
      const groups = whole.bounds.flatMap(([a, b]) => core.sentenceGroups(
        middles.slice(a, b + 1).map(([s, e, t], i) => [s, e, t, a + i]), middles).map(([x, y]) => [a + x, a + y]))
      assert.deepEqual(Object.values(clips).map(c => c.rows), groups, pair + ': the old cuts')
    }
  },

  async 'a redo of a range of an older dub keeps its lines; of the whole clip it moves to the new ones'() {
    for (const [pair, extra] of Object.entries(pairs)) {
      const f = await fixture({key:() => true})
      const records = await older(f, extra)
      const range = {from:0, to:5}
      await f.send('create', {...extra, range, force:true})
      await until(f.engine.idle)
      const same = await f.deps.store.records(A)
      assert.deepEqual([same.subs[0].value.rows, same.subs[0].value.lines], [middles, undefined], pair)
      assert.deepEqual(Object.keys(same.voices[0].value.clips), Object.keys(records.voices[0].value.clips), pair)
      assert.equal((await f.send('status', extra)).stage, 'ready', pair)
      await f.send('create', {...extra, force:true})
      await until(f.engine.idle)
      const {subs:[{value:subs}], voices:[{value:voice}]} = await f.deps.store.records(A)
      assert.deepEqual([subs.lines, subs.complete, voice.complete], [2, true, true], pair)
      assert.deepEqual(subs.rows, core.relines(middles), pair)
      const status = await f.send('status', extra)
      assert.deepEqual([status.stage, status.lastError, status.cues.length], ['ready', undefined, Object.keys(voice.clips).length], pair)
      for (const {rows:[, last]} of Object.values(voice.clips)) {
        assert.ok(/[.,]$/.test(subs.rows[last][2]) || subs.bounds.some(b => b[1] === last), pair + ': ' + subs.rows[last][2])
      }
    }
  },

  async 'moving to the new lines keeps the older dub until the first new sentence with sound, for both pairs'() {
    for (const [pair, extra] of Object.entries(pairs)) for (const ending of ['translate', 'first sentence', 'silent', 'stop', 'storage-full']) {
      let redo = false, asked = 0
      const held = gate(), label = `${pair} ${ending}`
      const answer = (n, sound, quiet) => {
        if (!redo) return sound
        asked++
        if (ending === 'stop') return held.promise
        if (ending === 'silent' && asked === 1) return quiet
        if (ending !== 'storage-full') throw coded(pair === 'free' ? 'runtime-missing' : 'credit')
        return sound
      }
      const translate = () => { if (redo && ending === 'translate') throw coded(pair === 'free' ? 'translate-unavailable' : 'credit') }
      const f = await fixture({key:() => true, thai:id => (redo ? 'ไทยใหม่ ' : 'ไทย ') + id, chat:translate, translate,
        speech:n => answer(n, geminiWav(), geminiWav(1, 0)), speak:n => answer(n, pcm(), pcm(0))})
      const before = await older(f, extra)
      const status = await f.send('status', extra), sound = await f.send('audio', {...extra, row:0})
      assert.deepEqual([status.stage, Boolean(sound.audio)], ['ready', true], label)
      const put = f.deps.store.putClip
      if (ending === 'storage-full') f.deps.store.putClip = async () => { throw new DOMException('quota', 'QuotaExceededError') }
      redo = true
      await f.send('create', {...extra, force:true})
      if (ending === 'stop') {
        await until(() => asked)
        await f.send('stop', extra)
      }
      await until(f.engine.idle)
      const after = await f.send('status', extra)
      assert.equal(after.stage, 'ready', label)
      if (ending !== 'stop') assert.ok(after.failure?.code, label)
      assert.deepEqual([after.cues, after.subs], [status.cues, status.subs], label)
      assert.deepEqual(await f.send('audio', {...extra, row:0}), sound, label)
      assert.deepEqual(await f.deps.store.records(A), before, label)
      redo = false
      f.deps.store.putClip = put
      await f.send('create', {...extra, force:true})
      await until(f.engine.idle)
      assert.deepEqual([(await f.send('status', extra)).stage, (await f.deps.store.records(A)).subs[0].value.lines], ['ready', 2], label)
    }
  },

  async 'the price of an older dub does not change, and what is shown for a redo is accepted'() {
    const f = await fixture({key:() => true, thai:id => 'ก'.repeat(300) + ' ' + id, speech:n => { if (n === 94) throw coded('refused'); return geminiWav() }})
    await older(f, pairs.paid)
    const thai = (await f.deps.store.getSubs(subKey)).cues.reduce((n, c) => n + c[2].length, 0)
    const price = await f.send('voices', {duration:380})
    const voice = price.voices.find(v => v.id === paidSpec.voice)
    assert.deepEqual([price.chars, price.translateUsd, price.redoTranslateUsd], [thai, 0, 0.02])
    assert.ok(voice.redoUsd > .3)
    assert.deepEqual([voice.usd, voice.skippedUsd], [0, 0.01], 'nothing is left but the skipped sentence')
    assert.equal(price.voices.find(v => v.id === 'gemini-lite-zephyr').usd, voice.redoUsd, 'another voice speaks it all')
    const chats = f.chats.length, sent = f.sent.length
    await f.paid('create', {duration:380, retrySkipped:true, acceptedUsd:0.01})
    await until(f.engine.idle)
    assert.deepEqual([f.chats.length, f.sent.length, (await f.deps.store.getSubs(subKey)).lines], [chats, sent + 1, undefined])
    assert.equal((await f.paid('create', {duration:380, force:true, acceptedUsd:total(price, true) - 0.03})).failure.code, 'price')
    await f.paid('create', {duration:380, force:true, acceptedUsd:total(price, true)})
    await until(f.engine.idle)
    assert.equal((await f.paid('status')).failure, undefined)
    assert.equal((await f.deps.store.getSubs(subKey)).lines, 2)
  },

  async 'new subtitles alone keep the lines of an older record, also when they fail part-way'() {
    for (const [pair, extra] of Object.entries(pairs)) for (const mode of ['dub', 'sub']) {
      let chats = 0, fail = true
      const f = await fixture({key:() => true,
        chat:() => { if (fail && ++chats === 2) throw coded('credit') },
        translate:n => { if (fail && f.translated.length > 25) throw coded('translate-unavailable') }})
      fail = false
      await older(f, {...extra, mode})
      const sub = {...extra, mode:'sub'}, before = await f.send('status', extra)
      const cues = (await f.send('status', sub)).subs.length
      f.translated.length = 0
      fail = true
      await f.send('create', {...sub, force:true})
      await until(f.engine.idle)
      const status = await f.send('status', sub)
      assert.deepEqual([status.stage, Boolean(status.failure), status.subs.length], ['ready', true, cues], pair + mode)
      fail = false
      await f.send('create', {...sub, force:true})
      await until(f.engine.idle)
      const after = await f.send('status', extra), [{value:subs}] = (await f.deps.store.records(A)).subs
      assert.deepEqual([subs.rows, subs.lines, subs.complete], [middles, undefined, true], pair + mode)
      assert.deepEqual([after.stage, after.cues], [before.stage, before.cues], pair + mode)
    }
  },

  async 'a clip is given only for the text the panel shows'() {
    const f = await fixture()
    await f.captions(2, {punctuated:true})
    await f.send('create')
    await until(f.engine.idle)
    assert.ok((await f.send('audio', {row:0})).audio)
    assert.ok((await f.send('audio', {row:0, text:'ไทย 0'})).audio)
    assert.deepEqual(await f.send('audio', {row:0, text:'ไทยเก่า'}), {audio:null, pending:true})
    // a new sentence is stored between the two reads of one answer
    const {getClip, getVoice, getSubs} = f.deps.store
    const fresh = new Blob(['new'])
    let stored = false
    const store = async () => {
      if (stored) return
      stored = true
      const key = `${A}/en~.en~chrome~chrome`, voice = await getVoice(key + '~piper'), subs = await getSubs(key)
      subs.cues[0][2] = voice.clips[0].text = 'ไทยใหม่'
      await f.deps.store.putClip(key + '~piper', 0, fresh, voice, {key, subs})
    }
    f.deps.store.getClip = async (...args) => { const blob = await getClip(...args); await store(); return blob }
    f.deps.store.getVoice = async (...args) => { const voice = await getVoice(...args); await store(); return voice }
    const answer = await f.send('audio', {row:0, text:'ไทย 0'})
    assert.notEqual(answer.audio, Buffer.from('new').toString('base64'))
  },

  async 'Thai captions keep their lines, and a redo with one voice keeps the clips of another'() {
    const thai = {...pairs.paid, lang:'th', track:'.th'}, other = {...thai, voice:'gemini-flash-orus'}
    const rows = Array.from({length:6}, (_, i) => [i * 3, i * 3 + 3, `พูดจบแล้ว. แล้วพูดต่อ ${i}`])
    const f = await fixture({key:() => true})
    await older(f, thai, rows)
    await f.send('create', other)
    await until(f.engine.idle)
    const before = await f.send('status', other)
    await f.send('create', {...thai, force:true})
    await until(f.engine.idle)
    assert.deepEqual([(await f.send('status', thai)).stage, (await f.send('status', other)).cues], ['ready', before.cues])
    const g = await fixture({key:() => true})
    await g.deps.store.putSource(A, 'th', '.th', rows)
    await g.send('create', thai)
    await until(g.engine.idle)
    const [{value:subs}] = (await g.deps.store.records(A)).subs
    assert.deepEqual([subs.rows, subs.lines, (await g.send('status', thai)).stage], [rows, 2, 'ready'])
  },

  async 'a finished paid dub: the real cost of the translation, and each sound as it was received'() {
    for (const real of [true, false]) {
      // A second of sound between two seconds of silence, which is cut off before it is stored but was paid for.
      const padded = geminiWav(3)
      new Uint8Array(padded).fill(0, 44, 44 + 48000).fill(0, 44 + 96000)
      const f = await fixture({key:() => true, speech:() => padded, ...(real ? {cost:ids => ids.length / 1000} : {})})
      await f.captions(95, {punctuated:true})
      await f.paid('create')
      await until(f.engine.idle)
      assert.equal((await f.paid('status')).stage, 'ready')
      const spent = await spentOf(f)
      assert.deepEqual(Object.keys(spent).sort(), [subsName, KORE])
      // windows of 40, 40 and 15 lines, a line every 3 s and 1 s long
      near(spent[subsName], real ? .095 : sum([118, 118, 43].map(s => f.deps.prices.translateUsd(TRANSLATOR, s))), String(real))
      near(spent[KORE], soundUsd(f, f.sent, 3))
      const [item] = (await f.send('library', {uiLang:'en'})).items
      assert.deepEqual([item.name, item.usd], [subsName, spent[subsName]])
      assert.deepEqual(item.parts, [{voice:'gemini-lite-kore', label:globalThis.REDUB_PAID.voices.find(v => v.id === 'gemini-lite-kore').label.en,
        usd:spent[KORE], bytes:(await f.deps.store.sizes(A))[KORE], covered:[[0, 283]], complete:true}])
      const [clip] = (await f.send('videos', {uiLang:'th'})).videos
      assert.deepEqual(clip.items[0].parts, [{...item.parts[0], label:globalThis.REDUB_PAID.voices.find(v => v.id === 'gemini-lite-kore').label.th}])
      assert.equal(clip.spent, undefined)
    }
  },

  async 'the cost follows the newest price that is known'() {
    let f
    f = await fixture({key:() => true, speech:async n => {
      if (n === 2) { f.list[LITE] = {prompt:1e-6, completion:2e-5}; f.advance(2 * HOUR); await f.deps.prices.load() }
      return geminiWav()
    }})
    await f.captions(4, {punctuated:true})
    const before = soundUsd(f, [{model:LITE, text:'ไทย 0'}])
    await f.paid('create', {mayFetchPrices:true})
    await until(f.engine.idle)
    const after = soundUsd(f, [{model:LITE, text:'ไทย 0'}])
    assert.ok(after > before)
    const spent = (await spentOf(f))[KORE]
    assert.ok([1, 2].some(n => Math.abs(spent - n * before - (4 - n) * after) < 1e-9), String(spent))
  },

  async 'a stop, a failure or an empty account keeps what came before'() {
    for (const ending of ['stop', 'credit', 'provider', 'unreadable', 'storage-full', 'refused']) {
      const f = await fixture({key:() => true, cost:() => .01, speech:n => {
        if (n < 3) return geminiWav(2)
        if (ending === 'stop') return new Promise(() => {})
        if (ending === 'unreadable') return new ArrayBuffer(8)
        if (ending === 'storage-full') f.deps.store.putClip = async () => { throw new DOMException('quota', 'QuotaExceededError') }
        if (ending === 'storage-full') return geminiWav(2)
        throw coded(ending)
      }})
      await f.captions(4, {punctuated:true})
      await f.paid('create')
      if (ending === 'stop') {
        await until(() => f.sent.length === 4)
        await f.paid('stop')
        near((await spentOf(f))[KORE], soundUsd(f, f.sent.slice(0, 3), 2), 'at the answer of the stop')
      }
      await until(f.engine.idle)
      if (!['stop', 'refused'].includes(ending)) {
        assert.equal((await f.paid('status')).failure.code, ending === 'unreadable' ? 'provider' : ending)
      }
      const spent = await spentOf(f), text = f.sent[3].text
      near(spent[subsName], .01, ending)
      const last = {unreadable:f.deps.prices.speechUsd(LITE, f.deps.prices.secondsOf(text.length), text.length),
        'storage-full':soundUsd(f, [f.sent[3]], 2)}[ending] ?? 0
      near(spent[KORE], soundUsd(f, f.sent.slice(0, 3), 2) + last, ending)
    }
  },

  async 'a translation that cannot be used, or comes in just before a stop, is counted'() {
    const f = await fixture({key:() => true, cost:() => .01, thai:() => 'English'})
    await f.captions(6)
    await f.paid('create', {mode:'sub'})
    await until(f.engine.idle)
    assert.equal((await f.paid('status', {mode:'sub'})).failure.code, 'provider')
    near((await spentOf(f))[subsName], .02)
    let stopping
    const g = await fixture({key:() => true, cost:() => { stopping = g.paid('stop'); return .03 }})
    await g.captions(6)
    await g.paid('create')
    await until(() => stopping)
    await stopping
    near((await spentOf(g))[subsName], .03, 'when the stop is answered')
  },

  async 'going on, trying again and doing again only add what they cost'() {
    let refuse = true, hold = true
    const f = await fixture({key:() => true, cost:ids => ids.length / 1000, speech:n => {
      if (n === 1 && refuse) throw coded('refused')
      if (n === 50 && hold) throw coded('credit')
      return geminiWav()
    }})
    await f.captions(60, {punctuated:true})
    let last = {[subsName]:0, [KORE]:0}, chats = 0, sent = 0
    const step = async extra => {
      await f.paid('create', extra)
      await until(f.engine.idle)
      const spent = await spentOf(f), sounds = f.sent.slice(sent).filter(({n}) => !(n === 1 && refuse) && !(n === 50 && hold))
      near(spent[subsName] - last[subsName], sum(f.chats.slice(chats).map(c => c.ids.length / 1000)))
      near(spent[KORE] - last[KORE], soundUsd(f, sounds))
      last = spent
      ;[chats, sent] = [f.chats.length, f.sent.length]
      return sounds.length
    }
    assert.ok(await step() > 40)
    hold = false
    assert.ok(await step() < 20)
    refuse = false
    assert.equal(await step({retrySkipped:true}), 1)
    assert.equal(await step({force:true}), 60)
    assert.equal(await step({force:true, range:{from:0, to:5}}), 40)
    assert.equal(await step(), 0)
  },

  async 'a redo that moves an older dub to new lines keeps what it and the other voices cost'() {
    const f = await fixture({key:() => true, cost:() => .01, speech:() => geminiWav(1.5)})
    await f.captions(2)   // the clip's record
    const other = {...pairs.paid, voice:'gemini-flash-kore'}
    await older(f, pairs.paid)
    await older(f, other)
    const {spent:gone, ...meta} = await f.deps.store.getMeta(A)
    await f.deps.store.putMeta(A, meta)
    const {subs:[{value:subs}], voices} = await f.deps.store.records(A)
    const estimate = (id, model) => sum(Object.values(voices.find(v => v.key.endsWith(id)).value.clips)
      .filter(c => !c.silent).map(c => f.deps.prices.speechUsd(model, (c.end - c.start) * c.speed, c.text.length)))
    const expected = {
      [subsName]:sum(subs.bounds.map(([a, b]) => f.deps.prices.translateUsd(TRANSLATOR,
        Math.max(...subs.rows.slice(a, b + 1).map(r => r[1])) - subs.rows[a][0]))),
      [KORE]:estimate('gemini-lite-kore', LITE), [FLASH_KORE]:estimate('gemini-flash-kore', FLASH),
    }
    const shown = async () => {
      const [item] = (await f.send('library')).items
      return {[item.name]:item.usd, ...Object.fromEntries(item.parts.map(p => [`${item.name}~${p.voice}`, p.usd]))}
    }
    const same = (actual, wanted) => {
      assert.deepEqual(Object.keys(actual).sort(), Object.keys(wanted).sort())
      for (const [name, usd] of Object.entries(wanted)) near(actual[name], usd, name)
    }
    same(await shown(), expected)
    assert.deepEqual(await spentOf(f), {}, 'looking writes nothing')
    ;[f.chats.length, f.sent.length] = [0, 0]
    await f.paid('create', {force:true})
    await until(f.engine.idle)
    const after = await f.deps.store.records(A)
    assert.equal(after.subs[0].value.lines, 2)
    assert.deepEqual(after.voices.find(v => v.key.endsWith('gemini-flash-kore')).value.clips, {}, 'the other voice was reset')
    same(await shown(), {[subsName]:expected[subsName] + .01 * f.chats.length,
      [KORE]:expected[KORE] + soundUsd(f, f.sent, 1.5), [FLASH_KORE]:expected[FLASH_KORE]})
    assert.deepEqual((await f.send('library')).items[0].parts.map(p => [p.voice, p.bytes > 0, p.complete]),
      [['gemini-flash-kore', false, false], ['gemini-lite-kore', true, true]])
  },

  async 'the estimate of an older clip is stored before the first paid request, and silent lines cost nothing'() {
    let seeded
    const f = await fixture({key:() => true, cost:() => .01, chat:async () => { seeded ??= await spentOf(f) },
      speech:n => geminiWav(1, n === 1 ? 0 : 8000)})
    await f.captions(3, {punctuated:true})
    await f.paid('create')
    await until(f.engine.idle)
    const {spent, ...meta} = await f.deps.store.getMeta(A)
    await f.deps.store.putMeta(A, meta)
    seeded = undefined
    await f.paid('create', {force:true})
    await until(f.engine.idle)
    near(seeded[subsName], f.deps.prices.translateUsd(TRANSLATOR, 7))
    const text = 'ไทย 0', clip = (await f.voice()).clips[0]
    near(seeded[KORE], 2 * f.deps.prices.speechUsd(LITE, (clip.end - clip.start) * clip.speed, text.length))
  },

  async 'the free pair costs nothing, and captions that arrive again keep what was spent'() {
    const f = await fixture({key:() => true, cost:() => .01})
    await f.captions(3)
    await f.send('create')
    await until(f.engine.idle)
    const [free] = (await f.send('library', {uiLang:'en'})).items
    assert.deepEqual([free.name, free.usd, free.parts.map(p => [p.voice, p.label, p.usd, p.complete])],
      ['en~.en~chrome~chrome', 0, [['piper', 'Local (Piper)', 0, true]]])
    assert.deepEqual(await spentOf(f), {})
    await f.paid('create')
    await until(f.engine.idle)
    const spent = await spentOf(f)
    assert.ok(spent[KORE] > 0)
    await f.send('captions', {replace:true, meta:{title:'Clip', channel:'New', spent:{}}, json:{events:[{tStartMs:0, segs:[{utf8:'x'}]}]}})
    const meta = await f.deps.store.getMeta(A)
    assert.deepEqual([meta.channel, meta.spent], ['New', spent])
  },

  async 'captions that arrive while an answer is counted lose nothing, whichever comes first'() {
    for (const early of [true, false]) {
      let arriving
      const f = await fixture({key:() => true, cost:() => {
        const arrive = () => { arriving = f.send('captions', {replace:true, meta:{channel:'New'}, json:{events:[{tStartMs:0, segs:[{utf8:'x'}]}]}}) }
        if (early) arrive()
        else queueMicrotask(arrive)
        return .01
      }})
      await f.captions(3)
      await f.paid('create', {mode:'sub'})
      await until(f.engine.idle)
      await arriving
      const meta = await f.deps.store.getMeta(A)
      assert.deepEqual([meta.channel, meta.spent], ['New', {[subsName]:.01}])
    }
  },

  async 'the sizes of a clip are read once until something is written or deleted for it'() {
    const f = await fixture({key:() => true})
    const {sizes} = f.deps.store, read = []
    f.deps.store.sizes = id => { read.push(id); return sizes(id) }
    for (const id of [A, B]) {
      await f.captions(3, {id})
      await f.send('create', {id})
      await until(f.engine.idle)
    }
    read.length = 0
    const bytes = async () => (await f.send('videos')).videos.map(v => [v.id, v.items.flatMap(i => i.parts).map(p => p.bytes)]).sort()
    const first = await bytes()
    assert.deepEqual(first, [[A, [3 * 44144]], [B, [3 * 44144]]])
    assert.deepEqual(await bytes(), first)
    await f.send('library')
    assert.deepEqual(read.splice(0).sort(), [A, B])
    await f.paid('create')
    await until(f.engine.idle)
    const parts = Object.fromEntries(await bytes())
    assert.deepEqual([parts[A].length, parts[B].length, read.splice(0)], [2, 1, [A]])
    await f.send('remove', {id:B})
    await f.captions(3, {id:B})
    await f.send('create', {id:B, mode:'sub'})
    await until(f.engine.idle)
    assert.deepEqual(Object.fromEntries(await bytes())[B], [])
  },

  async 'a list asked for without sizes reads none and is otherwise the same'() {
    const f = await fixture()
    await f.captions(3)
    await f.send('create')
    await until(f.engine.idle)
    const {sizes} = f.deps.store, read = []
    f.deps.store.sizes = id => { read.push(id); return sizes(id) }
    const bare = {videos:await f.send('videos', {sizes:false}), library:await f.send('library', {sizes:false})}
    assert.deepEqual(read, [])
    const unsized = items => items.map(i => ({...i, parts:i.parts.map(p => ({...p, bytes:null}))}))
    const {videos} = await f.send('videos'), library = await f.send('library')
    assert.equal(videos[0].items[0].parts[0].bytes, 3 * 44144)
    assert.deepEqual(bare.videos.videos, videos.map(v => ({...v, items:unsized(v.items)})))
    assert.deepEqual(bare.library, {...library, items:unsized(library.items)})
  },

  async 'a spending write that fails neither stops the job nor hides why it ended'() {
    const quota = async () => { throw new DOMException('quota', 'QuotaExceededError') }
    const log = console.error, logged = []
    console.error = (...line) => logged.push(line)
    try {
      for (const ending of [null, 'credit', 'storage-full']) {
        const f = await fixture({key:() => true, cost:() => .01, speech:n => {
          if (n === 2 && ending === 'credit') throw coded('credit')
          return geminiWav()
        }})
        await f.captions(3, {punctuated:true})
        f.deps.store.addSpent = f.deps.store.seedSpent = quota
        if (ending === 'storage-full') f.deps.store.putClip = quota
        await f.paid('create')
        await until(f.engine.idle)
        const status = await f.paid('status')
        assert.deepEqual([status.stage, status.failure?.code], ending ? ['error', ending] : ['ready', undefined])
        assert.ok(logged.splice(0).some(line => line[1] === 'spent'))
      }
    } finally { console.error = log }
  },

  async 'an estimate that could not be stored at first is stored with the next cost'() {
    const f = await fixture({key:() => true, cost:() => .01})
    await f.captions(3, {punctuated:true})
    await f.paid('create')
    await until(f.engine.idle)
    const {spent, ...meta} = await f.deps.store.getMeta(A)
    await f.deps.store.putMeta(A, meta)
    const [{usd}] = (await f.send('library')).items
    const {seedSpent} = f.deps.store
    f.deps.store.seedSpent = async () => { f.deps.store.seedSpent = seedSpent; throw new DOMException('quota', 'QuotaExceededError') }
    const log = console.error
    console.error = () => {}
    try {
      await f.paid('create', {force:true})
      await until(f.engine.idle)
    } finally { console.error = log }
    near((await spentOf(f))[subsName], usd + .01)
  },

  async 'a clip deleted while its answer is on the way keeps no spending'() {
    const held = gate()
    const f = await fixture({key:() => true, speech:() => held.promise})
    await f.captions(3, {punctuated:true})
    await f.paid('create')
    await until(() => f.sent.length)
    held.release(geminiWav())
    await f.send('remove')
    await f.captions(3)
    await until(f.engine.idle)
    assert.equal((await f.deps.store.getMeta(A)).spent, undefined)
  },

  async 'without a cost in the answers a window counts its estimate once, also when it is shortened'() {
    for (const costs of [[null, null], [null, .002], [.01, null], [.01, .002]]) {
      const answers = [...costs]
      const f = await fixture({key:() => true, cost:() => answers.shift(), chat:() => {}})
      const {chat} = f.deps.openrouter
      let shortened = 0
      f.deps.openrouter.chat = async request => {
        if (request.text.startsWith(globalThis.REDUB_PAID.shorten)) {
          shortened++
          request.onCost(answers.shift())
          return '{}'
        }
        await chat(request)
        return JSON.stringify({0:'ย'.repeat(300)})
      }
      await f.captions(1, {punctuated:true})
      await f.paid('create', {mode:'sub'})
      await until(f.engine.idle)
      assert.equal(shortened, 1)
      const estimate = f.deps.prices.translateUsd(TRANSLATOR, 1)
      near((await spentOf(f))[subsName], (costs[0] ?? estimate) + (costs[1] ?? 0), JSON.stringify(costs))
    }
  },

  async 'sizes that cannot be read leave the lists as they are'() {
    const f = await fixture({key:() => true, cost:() => .01})
    for (const id of [A, B]) {
      await f.captions(2, {id, punctuated:true})
      await f.paid('create', {id})
      await until(f.engine.idle)
    }
    const {sizes} = f.deps.store
    f.deps.store.sizes = async id => { if (id === A) throw new DOMException('private words', 'UnknownError'); return sizes(id) }
    await f.captions(2)   // forgets what was read before
    const log = console.error, logged = []
    console.error = (...line) => logged.push(line)
    try {
      const {videos} = await f.send('videos')
      const parts = Object.fromEntries(videos.map(v => [v.id, v.items[0].parts[0]]))
      assert.equal(parts[A].bytes, null)
      assert.ok(parts[B].bytes > 0 && parts[A].usd > 0)
      assert.equal((await f.send('library')).items[0].parts[0].bytes, null)
      assert.deepEqual(logged, [['UnknownError', 'sizes'], ['UnknownError', 'sizes']])
    } finally { console.error = log }
    f.deps.store.sizes = sizes
    assert.ok((await f.send('library')).items[0].parts[0].bytes > 0, 'read again')
  },

  async 'a paid voice without sound and without a record of its cost has no amount'() {
    const f = await fixture({key:() => true})
    await f.captions(3, {punctuated:true})
    await f.paid('create')
    await until(f.engine.idle)
    const empty = voice => ({format:2, voice, clips:{}, done:[], complete:false})
    await f.deps.store.putClip(`${subKey}~${paidSpec.voice}`, -1, null, empty(paidSpec.voice))
    await f.deps.store.putClip(`${subKey}~piper`, -1, null, empty('piper'))
    const amounts = async () => {
      const [clip] = (await f.send('videos')).videos
      return [Object.fromEntries(clip.items[0].parts.map(p => [p.voice, p.usd])), clip.usd, clip.items[0].usd]
    }
    const {spent, ...meta} = await f.deps.store.getMeta(A)
    near((await amounts())[0][paidSpec.voice], spent[KORE])
    for (const kept of [undefined, {[subsName]:.02, [KORE]:0}]) {
      await f.deps.store.putMeta(A, kept ? {...meta, spent:kept} : meta)
      const [parts, usd, subs] = await amounts()
      assert.deepEqual(parts, {[paidSpec.voice]:null, piper:0})
      assert.ok(subs > 0)
      near(usd, subs)
    }
  },

  async 'a clip says all that was spent on it: estimates, and what belongs to nothing stored'() {
    const f = await fixture({key:() => true, cost:() => .01})
    const totals = async () => [(await f.send('library')).usd, (await f.send('videos')).videos[0].usd]
    await f.captions(3, {punctuated:true})
    assert.deepEqual(await totals(), [0, 0])
    await f.paid('create')
    await until(f.engine.idle)
    const spent = await spentOf(f)
    for (const usd of await totals()) near(usd, spent[subsName] + spent[KORE])
    await f.deps.store.addSpent(A, 'en~.en~openrouter~never__stored', .5)
    await f.deps.store.addSpent(A, FLASH_KORE, .25)
    for (const usd of await totals()) near(usd, spent[subsName] + spent[KORE] + .75)
    const {spent:_, ...meta} = await f.deps.store.getMeta(A)
    await f.deps.store.putMeta(A, meta)
    const [item] = (await f.send('library')).items
    assert.ok(item.usd > 0 && item.parts[0].usd > 0)
    for (const usd of await totals()) near(usd, item.usd + item.parts[0].usd, 'estimates')
  },

  async 'one voice is deleted: the subtitles, the other voices and what they cost stay'() {
    const f = await fixture({key:() => true, cost:() => .01})
    await f.captions(4, {punctuated:true})
    await f.captions(4, {id:B})
    for (const voice of ['gemini-lite-kore', 'gemini-flash-kore']) {
      await f.paid('create', {voice})
      await until(f.engine.idle)
    }
    await f.send('create')
    await until(f.engine.idle)
    const {store} = f.deps
    const before = await store.records(A), sizes = await store.sizes(A)
    await f.send('library')
    assert.deepEqual(await f.send('remove-part', {name:subsName, voice:'gemini-lite-kore'}), {removed:true})
    const after = await store.records(A)
    assert.deepEqual(after.subs, before.subs)
    assert.deepEqual(after.voices, before.voices.filter(v => v.key !== `${A}/${KORE}`))
    const {[KORE]:_, ...left} = sizes, {[KORE]:usd, ...spent} = before.meta.spent
    assert.ok(usd > 0)
    assert.deepEqual([await store.sizes(A), after.meta], [left, {...before.meta, spent}])
    const items = (await f.send('library')).items
    assert.deepEqual(items.find(i => i.name === subsName).parts.map(p => [p.voice, p.bytes]), [['gemini-flash-kore', sizes[FLASH_KORE]]])
    assert.deepEqual([(await f.paid('status')).stage, (await f.paid('status')).cues], ['idle', []])
    assert.equal((await f.paid('audio', {row:0})).audio, null)
    assert.equal((await f.paid('status', {voice:'gemini-flash-kore'})).stage, 'ready')
    assert.ok((await f.paid('audio', {voice:'gemini-flash-kore', row:0})).audio)
    assert.equal((await f.send('status')).stage, 'ready')
    // made again: only the voice is paid for, and it counts from nothing
    const chats = f.chats.length
    await f.paid('create')
    await until(f.engine.idle)
    assert.equal(f.chats.length, chats)
    near((await spentOf(f))[KORE], usd)
  },

  async 'subtitles are deleted with their voices; the last ones leave a clip that works'() {
    const f = await fixture({key:() => true, cost:() => .01})
    await f.captions(4, {punctuated:true})
    await f.paid('create')
    await until(f.engine.idle)
    await f.send('create')
    await until(f.engine.idle)
    const {store} = f.deps, free = 'en~.en~chrome~chrome'
    assert.deepEqual(await f.send('remove-part', {name:subsName, voice:undefined}), {removed:true})
    const saved = await store.records(A)
    assert.deepEqual([saved.subs, saved.voices].map(list => list.map(({key}) => key)), [[`${A}/${free}`], [`${A}/${free}~piper`]])
    assert.deepEqual(Object.keys(await store.sizes(A)), [free + '~piper'])
    assert.ok(Object.keys(saved.meta.spent ?? {}).every(name => name.startsWith(free)))
    assert.equal((await f.send('status')).stage, 'ready')
    assert.deepEqual(await f.send('remove-part', {name:free, voice:undefined}), {removed:true})
    const library = await f.send('library')
    assert.deepEqual([library.title, library.items, library.jobs, library.usd], ['Clip', [], [], 0])
    assert.deepEqual((await f.send('videos')).videos.map(v => [v.id, v.items]), [[A, []]])
    assert.deepEqual([(await f.send('status')).stage, (await f.paid('status')).stage], ['idle', 'idle'])
    await f.send('create')
    await until(f.engine.idle)
    assert.equal((await f.send('status')).stage, 'ready')
    assert.deepEqual(await f.send('remove'), {removed:true})
    assert.deepEqual((await f.send('videos')).videos, [])
  },

  async 'an unknown or incomplete name deletes nothing and stops nothing'() {
    const held = gate()
    const f = await fixture({key:() => true, cost:() => .01, speech:n => n === 3 ? held.promise : geminiWav()})
    await f.captions(4, {punctuated:true})
    await f.paid('create')
    await until(() => f.sent.length === 4)
    await f.paid('stop')
    const {store} = f.deps
    const all = async () => [await store.records(A), await store.sizes(A)]
    const log = console.error
    console.error = () => {}
    try {
      const before = await all()
      for (const extra of [{}, {name:null}, {name:''}, {name:subsName + 'x'}, {name:subsName.slice(0, -1)}, {name:'en'}, {name:'en~.en~openrouter'},
        {name:KORE}, {name:subsName + '~'}, {name:'en~.en~openrouter', voice:'google__gemini-3.8-flash~gemini-lite-kore'},
        {name:subsName, voice:''}, {name:subsName, voice:null}, {name:subsName, voice:0}, {name:subsName, voice:'gemini-lite'},
        {name:subsName, voice:'gemini-flash-kore'}, {name:subsName, voice:'gemini-lite-kore/0'}, {name:subsName, voice:['gemini-lite-kore']},
        {id:B, name:subsName}, {id:'x', name:subsName}, {id:undefined, name:subsName}]) {
        assert.equal((await f.send('remove-part', {voice:undefined, ...extra})).failure?.code, 'local-error', JSON.stringify(extra))
      }
      assert.deepEqual(await all(), before)
    } finally { console.error = log }
  },

  async 'a part is busy while a job works on its subtitles or waits for them, and only then'() {
    const held = gate()
    const f = await fixture({key:() => true, speak:() => held.promise})
    await f.captions(4, {punctuated:true})
    for (const voice of ['gemini-lite-kore', 'gemini-flash-kore']) {
      await f.paid('create', {voice})
      await until(f.engine.idle)
    }
    await f.captions(2, {id:B})
    await f.send('create', {id:B})
    await until(() => f.ops.some(([op]) => op === 'speak'))
    await f.paid('create', {voice:'gemini-lite-kore', force:true})
    const before = await f.deps.store.records(A)
    const part = extra => f.send('remove-part', {name:subsName, voice:undefined, ...extra})
    for (const extra of [{}, {voice:'gemini-lite-kore'}, {voice:'gemini-flash-kore'}]) {
      assert.equal((await part(extra)).failure.code, 'clip-busy', 'queued')
    }
    assert.deepEqual(await f.deps.store.records(A), before)
    assert.equal((await f.paid('status')).stage, 'queued', 'the job goes on waiting')
    held.release(pcm())
    await until(f.engine.idle)

    const running = gate(), g = await fixture({key:() => true, speak:() => running.promise})
    await g.captions(4, {punctuated:true})
    await g.paid('create')
    await until(g.engine.idle)
    await g.send('create')
    await until(() => g.ops.some(([op]) => op === 'speak'))
    const free = {name:'en~.en~chrome~chrome'}
    assert.equal((await g.send('remove-part', {...free, voice:undefined})).failure.code, 'clip-busy', 'running')
    assert.deepEqual(await g.send('remove-part', {name:subsName, voice:undefined}), {removed:true}, 'other subtitles of the clip')
    running.release(pcm())
    await until(g.engine.idle)
    assert.equal((await g.send('status')).stage, 'ready', 'the job was left alone')
    assert.deepEqual((await g.deps.store.records(A)).subs.map(s => s.key), [`${A}/${free.name}`])
  },

  async 'the failed or finished state of a deleted part goes too, and no other'() {
    let failing = false
    const f = await fixture({key:() => true, speech:() => { if (failing) throw coded('credit'); return geminiWav() }})
    await f.captions(3, {punctuated:true})
    await f.paid('create')
    await until(f.engine.idle)
    failing = true
    for (const voice of ['gemini-flash-kore', 'gemini-lite-kore']) {
      await f.paid('create', {voice, force:true})
      await until(f.engine.idle)
    }
    await f.deps.store.putClip(`${A}/${FLASH_KORE}`, -1, null, {format:2, voice:'gemini-flash-kore', clips:{}, done:[], complete:false})
    assert.equal((await f.paid('status')).failure.code, 'credit')
    await f.send('remove-part', {name:subsName, voice:'gemini-lite-kore'})
    const status = await f.paid('status')
    assert.deepEqual([status.stage, status.failure], ['idle', undefined])
    assert.equal((await f.paid('status', {voice:'gemini-flash-kore'})).stage, 'error')
    await f.send('remove-part', {name:subsName, voice:undefined})
    assert.deepEqual((await f.send('library')).jobs, [])
  },

  async 'a press that is still checked does not start on a deleted part, and starts on another'() {
    for (const [gone, voice, starts] of [['gemini-lite-kore', 'gemini-lite-kore', false], ['gemini-lite-kore', 'gemini-flash-kore', true],
      [undefined, 'gemini-lite-kore', false]]) {
      let key = async () => true
      const f = await fixture({key:() => key()})
      await f.captions(3, {punctuated:true})
      await f.paid('create')
      await until(f.engine.idle)
      const held = gate(), sent = f.sent.length
      let asked = false
      key = () => { asked = true; return held.promise }
      const press = f.paid('create', {voice, force:true})
      await until(() => asked)
      assert.deepEqual(await f.send('remove-part', {name:subsName, voice:gone}), {removed:true})
      held.release(true)
      await press
      await until(f.engine.idle)
      assert.equal(f.sent.length > sent, starts, `${gone} ${voice}`)
    }
  },

  async 'the last sound of a stopped job does not bring a deleted part back'() {
    for (const [gone, late] of [['gemini-lite-kore', false], [undefined, false], ['gemini-lite-kore', true], [undefined, true]]) {
      const held = gate()
      const f = await fixture({key:() => true, cost:() => .01})
      const {speech} = f.deps.openrouter
      // the real client may be past its last look at the stop when the sound arrives
      f.deps.openrouter.speech = request => Number(request.text.split(' ').at(-1)) === 3 ? held.promise : speech(request)
      await f.captions(4, {punctuated:true})
      await f.paid('create')
      await until(() => f.deps.store.getVoice(`${A}/${KORE}`).then(v => Object.keys(v?.clips ?? {}).length === 3))
      const stop = f.paid('stop')
      if (late) held.release(geminiWav())   // its writes and the deletion race
      const removed = f.send('remove-part', {name:subsName, voice:gone})
      if (!late) await new Promise(resolve => setImmediate(resolve))
      held.release(geminiWav())
      assert.deepEqual(await removed, {removed:true})
      await stop
      await until(f.engine.idle)
      const saved = await f.deps.store.records(A)
      assert.deepEqual([saved.voices, await f.deps.store.sizes(A)], [[], {}])
      assert.equal(saved.subs.length, gone ? 1 : 0)
      assert.deepEqual(saved.meta.spent, gone ? {[subsName]:.01} : {})
      assert.deepEqual((await f.send('library')).jobs, [])
    }
  },

  async 'a job stopped while it still reads what an older clip cost writes nothing back for a deleted part'() {
    const f = await fixture({key:() => true})
    await f.captions(3, {punctuated:true})
    await f.paid('create')
    await until(f.engine.idle)
    const {spent, ...meta} = await f.deps.store.getMeta(A)
    await f.deps.store.putMeta(A, meta)
    const {records} = f.deps.store, held = gate()
    let reads = 0
    f.deps.store.records = async id => { const saved = await records(id); reads++; await held.promise; return saved }
    await f.paid('create', {force:true})
    await until(() => reads)
    await f.paid('stop')
    assert.deepEqual(await f.send('remove-part', {name:subsName, voice:'gemini-lite-kore'}), {removed:true})
    held.release()
    for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve))
    await until(f.engine.idle)
    assert.deepEqual(await spentOf(f), {})
  },

  async 'deleting one voice keeps the last answer of a stopped job for another, and a translation on its way'() {
    const held = gate()
    const f = await fixture({key:() => true, cost:() => .01})
    const {speech} = f.deps.openrouter
    let hold = false, waits = false
    f.deps.openrouter.speech = request => hold ? (waits = true, held.promise) : speech(request)
    await f.captions(1, {punctuated:true})
    await f.paid('create', {voice:'gemini-flash-kore'})
    await until(f.engine.idle)
    hold = true
    const {seedSpent} = f.deps.store
    // the estimates of an older clip that could not be stored yet must not bring the voice's back
    const {spent:_, ...meta} = await f.deps.store.getMeta(A)
    await f.deps.store.putMeta(A, meta)
    f.deps.store.seedSpent = async () => { throw new DOMException('quota', 'QuotaExceededError') }
    const log = console.error
    console.error = () => {}
    try {
      await f.paid('create')
      await until(() => waits)
      const stop = f.paid('stop')
      f.deps.store.seedSpent = seedSpent
      assert.deepEqual(await f.send('remove-part', {name:subsName, voice:'gemini-flash-kore'}), {removed:true})
      held.release(geminiWav())
      await stop
      await until(f.engine.idle)
    } finally { console.error = log }
    const saved = await f.deps.store.records(A)
    assert.deepEqual(saved.voices.map(v => v.key), [`${A}/${KORE}`])
    assert.deepEqual([Object.keys(saved.voices[0].value.clips), Object.keys(saved.meta.spent).sort()], [['0'], [subsName, KORE]])

    // the job made the deleted voice, but what comes in belongs to the subtitles
    const later = gate(), g = await fixture({key:() => true, cost:() => .01})
    const plain = g.deps.openrouter.chat
    let second = false
    g.deps.openrouter.chat = async request => {
      const n = JSON.parse(request.text.slice(globalThis.REDUB_PAID.prompt.length)).lines
      if (!('0' in n)) { second = true; await later.promise; request = {...request, signal:new AbortController().signal} }
      return plain(request)
    }
    await g.captions(60, {punctuated:true})
    await g.paid('create', {range:{from:0, to:10}})
    await until(g.engine.idle)
    await g.paid('create')
    await until(() => second)
    const stop = g.paid('stop')
    assert.deepEqual(await g.send('remove-part', {name:subsName, voice:'gemini-lite-kore'}), {removed:true})
    later.release()
    await stop
    await until(g.engine.idle)
    const left = await g.deps.store.records(A)
    assert.deepEqual([left.voices, left.meta.spent], [[], {[subsName]:.02}])
  },

  async 'a deletion that fails keeps the part, and the next one works'() {
    const f = await fixture({key:() => true, cost:() => .01})
    await f.captions(3, {punctuated:true})
    await f.paid('create')
    await until(f.engine.idle)
    const {removePart} = f.deps.store, before = await f.deps.store.records(A)
    f.deps.store.removePart = async () => { throw new DOMException('disk', 'UnknownError') }
    const log = console.error, logged = []
    console.error = (...line) => logged.push(line)
    try { assert.equal((await f.send('remove-part', {name:subsName, voice:undefined})).failure.code, 'local-error') } finally { console.error = log }
    assert.deepEqual(logged, [['UnknownError', 'remove-part']])
    assert.deepEqual(await f.deps.store.records(A), before)
    assert.equal((await f.paid('status')).stage, 'ready')
    f.deps.store.removePart = removePart
    // twice at once: the second finds it gone or going
    const answers = await Promise.all([1, 2].map(() => f.send('remove-part', {name:subsName, voice:undefined})))
    assert.deepEqual(answers, [{removed:true}, {removed:true}])
    assert.deepEqual((await f.deps.store.records(A)).subs, [])
  },

  async 'a deletion that fails loses nothing that a stopped job was still waiting for'() {
    for (const voice of ['gemini-lite-kore', undefined]) {
      const held = gate(), f = await fixture({key:() => true, cost:() => .01})
      const {speech} = f.deps.openrouter
      f.deps.openrouter.speech = request => Number(request.text.split(' ').at(-1)) === 3 ? held.promise : speech(request)
      await f.captions(4, {punctuated:true})
      await f.paid('create')
      const clips = async () => Object.keys((await f.deps.store.getVoice(`${A}/${KORE}`))?.clips ?? {}).length
      await until(async () => await clips() === 3)
      const stop = f.paid('stop')
      f.deps.store.removePart = async () => { throw new DOMException('disk', 'UnknownError') }
      const log = console.error
      console.error = () => {}
      try { assert.equal((await f.send('remove-part', {name:subsName, voice})).failure.code, 'local-error') } finally { console.error = log }
      held.release(geminiWav())
      await stop
      await until(f.engine.idle)
      assert.equal(await clips(), 4, 'the sentence that was paid for is stored')
    }
  },

  async 'subtitles name what was spent on voices that left no record'() {
    const f = await fixture({key:() => true, cost:() => .01})
    await f.captions(3, {punctuated:true})
    await f.paid('create')
    await until(f.engine.idle)
    assert.equal((await f.send('library')).items[0].lostUsd, 0)
    const meta = await f.deps.store.getMeta(A), extra = {[`${subsName}~gemini-flash-orus`]:.05, 'en~_~chrome~chrome~piper':.5}
    await f.deps.store.putMeta(A, {...meta, spent:{...meta.spent, ...extra}})
    near((await f.send('library')).items[0].lostUsd, .05)
    await f.send('remove-part', {name:subsName, voice:undefined})
    assert.deepEqual(await spentOf(f), {'en~_~chrome~chrome~piper':.5})
  },

  async 'the voices answer says when its oldest price was read'() {
    const f = await fixture({key:() => true})
    const ask = extra => f.send('voices', {...paidSpec, duration:900, mayFetchPrices:true, ...extra})
    assert.equal((await ask({mayFetchPrices:false})).pricedAt, null, 'built-in')
    const start = f.deps.now()
    assert.equal((await ask()).pricedAt, start)
    f.advance(HOUR / 2)
    assert.equal((await ask()).pricedAt, start, 'when it was read, not when it was asked')
    f.advance(HOUR)
    f.list[LITE] = {}   // no usable answer for this model any more
    const answer = await ask()
    assert.deepEqual([answer.pricedAt, answer.priceChecked], [start, false])
  },

  async 'local actions and failures'() {
    const f = await fixture({ready:false,download:async () => {}})
    assert.equal((await f.send('hello')).protocol, 2)
    assert.equal((await f.send('version')).engine, 'local')
    assert.deepEqual(await f.send('enqueue'), {stage:'unsupported'})
    assert.equal((await f.send('voices')).langReady, true)
    assert.equal((await f.send('create')).failure.code, 'voice-missing')
    assert.deepEqual(await f.send('prepare', {download:true}), {langReady:true,modelReady:false,pct:0})
    await until(f.engine.idle)
    assert.deepEqual(await f.send('storage'), {model:42,clips:0})
    assert.ok((await f.send('sample', {uiLang:'en'})).audio)
    assert.deepEqual(f.ops.at(-1), ['speak','สวัสดีครับ นี่คือเสียงพากย์ไทยในเครื่อง'])
    const sub = {mode:'sub'}
    await f.deps.store.putSource(A, spec.lang, spec.track, {})
    await f.send('create', sub)
    await until(f.engine.idle)
    assert.equal((await f.send('status', sub)).failure.code, 'no-captions')
    await f.captions(2, {replace:true})
    await f.send('create', sub)
    await until(f.engine.idle)
    assert.equal((await f.send('videos')).videos[0].title, 'Clip')
    assert.deepEqual(await f.send('remove'), {removed:true})
    assert.deepEqual((await f.send('videos')).videos, [])
    await f.send('delete-model')
    assert.equal((await f.send('storage')).model, 0)
  },
}

async function main() {
  process.exitCode = 1   // a test that waits forever ends the process without an error
  for (const [name, test] of Object.entries(tests)) {
    if (process.argv[2] && !name.includes(process.argv[2])) continue
    try { await test() } catch (error) { throw new Error(name, {cause:error}) }
  }
  process.exitCode = 0
  console.log('PASS local-engine')
}

main().catch(error => console.error(error))
