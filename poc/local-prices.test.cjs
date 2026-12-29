const {test} = require('node:test')
const assert = require('node:assert/strict')
require('./extension/local/prices.js')
require('./extension/local/paid-data.js')

const {redubPrices} = globalThis
const HOUR = 3600000
const TRANSLATE = 'google/gemini-3.8-flash'
const LITE = 'google/gemini-3.8-flash-lite-tts'
const FLASH = 'google/gemini-3.8-flash-tts'
const url = model => `https://openrouter.ai/api/v1/models/${model}/endpoints`

const endpoint = (prompt, completion, tag = 'google-vertex') => ({tag, pricing:{prompt, completion}})
const body = (...endpoints) => ({status:200, json:async () => ({data:{endpoints}})})
const good = () => body(endpoint('0.000001', '0.00001'))
function storage(initial) {
  const map = new Map(initial === undefined ? [] : [['redub-prices', initial]])
  return {map, getItem:key => map.get(key) ?? null, setItem:(key, value) => { map.set(key, String(value)) }}
}
function fixture(options = {}) {
  const f = {calls:[], time:1e12, answer:good, store:options.storage ?? storage()}
  f.make = () => redubPrices({
    fetch:async (address, init) => { f.calls.push([address, init]); return f.answer(address, init) },
    storage:f.store, now:() => f.time, clipChars:11250, limit:20,
  })
  f.prices = f.make()
  return f
}
// 900 s of speech from the completion price alone, and 15 minutes of translation
const speech = (prices, model = LITE) => prices.speechUsd(model, 900, 0)
const near = (actual, expected, within = 1e-12) =>
  assert.ok(Math.abs(actual - expected) <= within, `${actual} is not ${expected}`)

test('built-in prices', () => {
  assert.deepEqual(redubPrices.base, {
    [TRANSLATE]:{prompt:7.5e-7, completion:3.75e-6},
    [LITE]:{prompt:5e-7, completion:6e-6},
    [FLASH]:{prompt:5e-7, completion:9e-6},
  })
})

test('every model that is used has a built-in price', () => {
  const {voices, defaultModel} = globalThis.REDUB_PAID
  for (const model of [defaultModel, ...voices.map(v => v.model)]) assert.ok(redubPrices.base[model], model)
})

test('the estimates from the built-in prices', () => {
  const {prices} = fixture()
  assert.equal(prices.secondsOf(11250), 900)
  near(prices.speechUsd(LITE, 900, 11250), 0.137, 0.005)
  near(prices.speechUsd(FLASH, 900, 11250), 0.205, 0.005)
  near(prices.speechUsd(LITE, 900, 11250), 900 * 25 * 6e-6 + 11250 * 15000 / 35000 * 5e-7)
  near(prices.translateUsd(TRANSLATE, 900), 0.046, 0.0005)
  near(prices.translateUsd(TRANSLATE, 450), prices.translateUsd(TRANSLATE, 900) / 2)
  for (const model of [TRANSLATE, LITE, FLASH]) assert.equal(prices.checked(model), false)
})

test('the requests carry nothing of the user', async () => {
  const f = fixture()
  await f.prices.load()
  assert.deepEqual(f.calls.map(c => c[0]).sort(), [TRANSLATE, LITE, FLASH].map(url).sort())
  for (const [, {signal, ...init}] of f.calls) {
    assert.ok(signal)
    assert.deepEqual(init, {credentials:'omit', redirect:'error'})
  }
})

test('the highest price counts, without flex and priority', async () => {
  const f = fixture()
  f.answer = () => body(endpoint('0.000002', '0.00001'), endpoint('0.000001', '0.00003'),
    endpoint('0.009', '0.009', 'google-vertex/priority'), endpoint('0.008', '0.008', 'google-ai-studio/flex'))
  await f.prices.load()
  near(f.prices.speechUsd(LITE, 900, 35000), 900 * 25 * 0.00003 + 15000 * 0.000002)
  near(f.prices.translateUsd(TRANSLATE, 900), 12000 * 0.000002 + 9900 * 0.00003)
  for (const model of [TRANSLATE, LITE, FLASH]) assert.equal(f.prices.checked(model), true)
})

const bad = {
  'no prompt':() => body(endpoint(undefined, '0.00001')),
  'no completion':() => body(endpoint('0.000001', undefined)),
  'no pricing':() => body({tag:'x'}),
  'zero':() => body(endpoint('0', '0.00001')),
  'negative':() => body(endpoint('0.000001', '-1')),
  'not a number':() => body(endpoint('0.000001', 'free')),
  'not finite':() => body(endpoint('0.000001', 'Infinity')),
  'a boolean':() => body(endpoint(true, '0.00001')),
  'one bad endpoint':() => body(endpoint('0.000001', '0.00001'), endpoint('0', '0')),
  'only flex':() => body(endpoint('0.000001', '0.00001', 'x/flex')),
  'no endpoints':() => body(),
  'endpoints not a list':() => ({status:200, json:async () => ({data:{endpoints:{}}})}),
  'null answer':() => ({status:200, json:async () => null}),
  'null endpoint':() => body(null),
  'HTTP 500':() => ({status:500, json:good().json}),
  'invalid JSON':() => ({status:200, json:async () => JSON.parse('{')}),
  'network':() => { throw new TypeError('offline') },
  'no answer':() => new Promise(() => {}),
  'no body':() => ({status:200, json:() => new Promise(() => {})}),
}

test('a bad answer keeps the built-in price, or the last good one', async () => {
  for (const [label, answer] of Object.entries(bad)) {
    const f = fixture()
    f.answer = answer
    await f.prices.load()
    assert.equal(f.prices.checked(LITE), false, label)
    near(speech(f.prices), 900 * 25 * 6e-6)
    assert.equal(f.store.map.size, 0, label)

    f.answer = good
    f.time += 60000
    await f.prices.load()
    assert.equal(f.prices.checked(LITE), true, label)
    f.answer = answer
    f.time += HOUR + 1
    await f.prices.load()
    assert.equal(f.prices.checked(LITE), false, label)
    near(speech(f.prices), 900 * 25 * 0.00001)
  }
})

test('the limit ends a request that is still open, after 5 s by default', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const signals = []
  const prices = redubPrices({fetch:(address, {signal}) => { signals.push(signal); return new Promise(() => {}) },
    storage:storage(), clipChars:11250})
  let done = false
  const loading = prices.load().then(() => { done = true })
  t.mock.timers.tick(4999)
  await new Promise(setImmediate)
  assert.equal(done, false)
  t.mock.timers.tick(1)
  await loading
  assert.deepEqual(signals.map(s => s.aborted), [true, true, true])
})

test('one model can fail alone', async () => {
  const f = fixture()
  f.answer = address => address === url(FLASH) ? {status:500} : good()
  await f.prices.load()
  assert.deepEqual([TRANSLATE, LITE, FLASH].map(f.prices.checked), [true, true, false])
  near(speech(f.prices), 900 * 25 * 0.00001)
  near(speech(f.prices, FLASH), 900 * 25 * 9e-6)
  f.time += 60000
  await f.prices.load()
  assert.deepEqual(f.calls.slice(3).map(c => c[0]), [url(FLASH)])
})

test('asked again only after an hour', async () => {
  const f = fixture()
  await f.prices.load()
  f.time += HOUR - 1
  await f.prices.load()
  assert.equal(f.calls.length, 3)
  assert.equal(f.prices.checked(LITE), true)
  f.time += 2
  assert.equal(f.prices.checked(LITE), false)
  await f.prices.load()
  assert.equal(f.calls.length, 6)
})

test('two loads together send one set', async () => {
  const f = fixture()
  await Promise.all([f.prices.load(), f.prices.load()])
  assert.equal(f.calls.length, 3)
})

test('after a failure, asked again no sooner than a minute later', async () => {
  const f = fixture()
  f.answer = () => ({status:500})
  await f.prices.load()
  f.time += 59999
  await f.prices.load()
  assert.equal(f.calls.length, 3)
  f.time += 1
  await f.prices.load()
  assert.equal(f.calls.length, 6)
})

test('a clock that goes back does not hold back a new request', async () => {
  const f = fixture()
  f.answer = () => ({status:500})
  await f.prices.load()
  f.time -= HOUR
  await f.prices.load()
  assert.equal(f.calls.length, 6)
})

test('good prices are stored and used by a new instance', async () => {
  const f = fixture()
  await f.prices.load()
  assert.ok(f.store.map.has('redub-prices'))
  const next = f.make()
  assert.equal(next.checked(LITE), true)
  near(speech(next), 900 * 25 * 0.00001)
  await next.load()
  assert.equal(f.calls.length, 3)
  f.time += HOUR + 1
  const later = f.make()
  assert.equal(later.checked(LITE), false)
  near(speech(later), 900 * 25 * 0.00001)
})

test('damaged stored text is ignored', async () => {
  const entry = value => JSON.stringify({[LITE]:value})
  for (const text of ['{', 'null', '7', '"x"', '[]', entry(null), entry({prompt:0, completion:1, at:1e12}),
    entry({prompt:1, completion:'1', at:1e12}), entry({prompt:1, completion:1})]) {
    const f = fixture({storage:storage(text)})
    assert.equal(f.prices.checked(LITE), false, text)
    near(speech(f.prices), 900 * 25 * 6e-6)
    await f.prices.load()
    assert.equal(f.prices.checked(LITE), true, text)
  }
})

test('storage that throws does not break load', async () => {
  const fail = () => { throw new Error('blocked') }
  const f = fixture({storage:{getItem:fail, setItem:fail}})
  await f.prices.load()
  assert.equal(f.prices.checked(LITE), true)
  near(speech(f.prices), 900 * 25 * 0.00001)
})

test('a model without a price of its own takes that of the translation model, unchecked', async () => {
  const f = fixture()
  for (const loaded of [false, true]) {
    if (loaded) await f.prices.load()
    near(f.prices.translateUsd('other/model', 900), f.prices.translateUsd(TRANSLATE, 900))
    near(speech(f.prices, 'other/model'), speech(f.prices, TRANSLATE))
    near(speech(f.prices, 'constructor'), speech(f.prices, TRANSLATE))
    assert.equal(f.prices.checked('other/model'), false)
    assert.equal(f.prices.checked('constructor'), false)
  }
})
