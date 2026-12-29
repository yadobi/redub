const {test} = require('node:test')
const assert = require('node:assert/strict')
const {rows, cases, speeds} = require('./fixtures/local-paid.json')
require('./extension/local/paid-data.js')
require('./extension/local/paid.js')

const {translateWindow, readWav, polish, fitSpeed} = globalThis.redubPaid

function wav({channels = 1, bits = 16, format = 1, streamed = false} = {}) {
  const buffer = new ArrayBuffer(60)
  const view = new DataView(buffer)
  const tag = (at, value) => [...value].forEach((ch, i) => view.setUint8(at + i, ch.charCodeAt(0)))
  tag(0, 'RIFF')
  view.setUint32(4, streamed ? 0xffffffff : 52, true)
  tag(8, 'WAVE')
  tag(12, 'JUNK')
  view.setUint32(16, 1, true)
  tag(22, 'fmt ')
  view.setUint32(26, 16, true)
  view.setUint16(30, format, true)
  view.setUint16(32, channels, true)
  view.setUint32(34, 24000, true)
  view.setUint32(38, 48000, true)
  view.setUint16(42, 2, true)
  view.setUint16(44, bits, true)
  tag(46, 'data')
  view.setUint32(50, streamed ? 0xffffffff : 6, true)
  view.setInt16(54, -32768, true)
  view.setInt16(58, 16384, true)
  return buffer
}

;(async () => {
  for (const fixture of cases) {
    const {name, first, last, video, messages, replies, expected} = fixture
    const model = 'fake-model'
    const signal = new AbortController().signal
    const calls = []
    const onCost = () => {}   // for every request, shortening included
    const input = {rows, first, last, video, model, signal, onCost, async chat(request) {
      calls.push(request)
      return replies[calls.length - 1] ?? replies[0]
    }}
    const request = text => ({model, text, signal, onCost})
    if (expected === null) {
      await assert.rejects(translateWindow(input), {code: 'provider'}, name)
      assert.deepEqual(calls, [request(messages[0]), request(messages[0])], name)
    } else {
      assert.deepEqual(await translateWindow(input), expected, name)
      assert.deepEqual(calls, messages.map(request), name)
    }
  }
  const {first, last, video, replies} = cases[0]
  let abortCalls = 0
  const abort = new DOMException('Aborted', 'AbortError')
  await assert.rejects(translateWindow({rows, first, last, video, async chat() {
    if (++abortCalls === 1) return replies[0]
    throw abort
  }}), err => err === abort)
  assert.equal(abortCalls, 2)
  let calls = 0
  const retained = await translateWindow({rows, first, last, video, async chat() {
    if (++calls === 1) return replies[0]
    throw new Error('fake provider detail')
  }})
  assert.equal(retained[0][2], JSON.parse(replies[0])[first].trim())
  assert.equal(calls, 2)
  await assert.rejects(translateWindow({rows, first, last, video, async chat() {
    throw new Error('fake provider detail')
  }}), error => error.code === 'provider' && error.message === 'provider' && !error.unusable)
  await assert.rejects(translateWindow({rows, first, last, video, chat: async () => 'no JSON'}), {code: 'provider', unusable: 'reply'})
  for (const [duration, slot, speed] of speeds) assert.equal(fitSpeed(duration, slot), speed, `${duration} in ${slot}`)
  for (const streamed of [false, true]) {
    assert.deepEqual(readWav(wav({streamed})), {pcm: Float32Array.of(-1, 0, .5), rate: 24000})
  }
  for (const buffer of [wav({channels: 2}), wav({bits: 8}), wav({format: 3}), wav().slice(0, 40)]) {
    assert.throws(() => readWav(buffer), {code: 'provider', unusable: 'wav'})
  }
  const rate = 1000
  const pcm = new Float32Array(500).fill(.001)
  pcm.fill(.02, 100, 300)
  const clean = polish({pcm, rate})
  assert.equal(clean.length, 310)
  assert.ok(clean[29] < .01 && clean[30] > .1 && clean[229] > .1 && clean[230] < .01)
  const db = 20 * Math.log10(Math.sqrt(clean.slice(30, 230).reduce((sum, x) => sum + x * x, 0) / 200))
  assert.ok(Math.abs(db + 19.5) <= .5)
  pcm[150] = 1
  assert.ok(Math.max(...polish({pcm, rate}).map(Math.abs)) <= 10 ** (-1.5 / 20))
  const silent = new Float32Array(200).fill(.001)
  assert.equal(polish({pcm: silent, rate}), silent)
  assert.deepEqual([fitSpeed(3, 2), fitSpeed(1, 4), fitSpeed(1.9, 2)], [1.5, .85, 1])
  console.log('PASS local paid')
})().catch(error => { console.error(error); process.exitCode = 1 })

test('coded shortening failures keep paid translations', async () => {
  const {first, last, video, replies} = cases[0]
  for (const code of ['provider', 'credit', 'key-bad', 'model-missing']) {
    const error = Object.assign(new Error(code), {code})
    const fail = async () => { throw error }
    const input = {rows, first, last, video}
    await assert.rejects(translateWindow({...input, chat: fail}), err => err === error)
    let calls = 0
    const retained = await translateWindow({...input, async chat() {
      if (++calls === 1) return replies[0]
      throw error
    }})
    assert.deepEqual(retained.map(row => row[2]), Object.values(JSON.parse(replies[0])).map(s => s.trim()))
    assert.equal(calls, 2)
  }
})

test('WAV rejects empty data and short headers', () => {
  assert.throws(() => readWav(new ArrayBuffer(11)), {code: 'provider'})
  const empty = wav().slice(0, 54)
  const view = new DataView(empty)
  view.setUint32(4, 46, true)
  view.setUint32(50, 0, true)
  assert.throws(() => readWav(empty), {code: 'provider'})
})

test('WAV sizes that are zero or too large mean the end of the buffer', () => {
  const whole = Float32Array.of(-1, 0, .5)
  for (const [riff, data] of [[0, 0], [52, 0], [46, 0], [53, 6], [52, 7], [1000, 1000], [0xffffffff, 6]]) {
    const buffer = wav(), view = new DataView(buffer)
    view.setUint32(4, riff, true)
    view.setUint32(50, data, true)
    assert.deepEqual(readWav(buffer), {pcm: whole, rate: 24000}, riff + ' ' + data)
  }
  assert.deepEqual(readWav(wav().slice(0, 59)).pcm, whole.slice(0, 2), 'a partial last sample is dropped')
})

test('WAV in the extensible format is read when it is 16-bit mono PCM', () => {
  const plain = new Uint8Array(wav({format: 0xfffe}))
  assert.equal(readWav(plain.buffer).pcm.length, 3)
  assert.throws(() => readWav(wav({format: 0xfffe, channels: 2})), {code: 'provider'})
  assert.throws(() => readWav(wav({format: 0xfffe, bits: 24})), {code: 'provider'})
  // the full 40-byte header names what is inside: 1 is PCM
  for (const inside of [1, 3]) {
    const long = new Uint8Array(84), view = new DataView(long.buffer)
    long.set(plain.slice(0, 46))
    long.set(plain.slice(46), 70)
    view.setUint32(26, 40, true)
    view.setUint16(54, inside, true)
    if (inside === 1) assert.equal(readWav(long.buffer).pcm.length, 3)
    else assert.throws(() => readWav(long.buffer), {code: 'provider'})
  }
})

test('WAV treats large sizes as streamed and discards a partial final sample', () => {
  const buffer = new ArrayBuffer(61)
  new Uint8Array(buffer).set(new Uint8Array(wav()))
  const view = new DataView(buffer)
  view.setUint32(4, 0x7fffff00, true)
  view.setUint32(50, 0x7fffffff, true)
  assert.deepEqual(readWav(buffer), {pcm: Float32Array.of(-1, 0, .5), rate: 24000})
})

test('video omits undefined properties and formats only seconds as Python floats', async () => {
  const fixture = cases[0]
  const video = {...fixture.video, description: undefined, episode: 1}
  let calls = 0
  await translateWindow({rows, first: fixture.first, last: fixture.last, video, async chat({text}) {
    if (calls === 0) {
      assert.equal(text, fixture.messages[0].replace('"channel": "Example"', '"channel": "Example", "episode": 1'))
    }
    return fixture.replies[calls++]
  }})
  assert.equal(calls, 2)
})
