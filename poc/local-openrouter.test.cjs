const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const {test} = require('node:test')

const source = fs.readFileSync('extension/local/openrouter.js', 'utf8')
const fakeKey = 'sk-or-' + 'test'.repeat(5)
const model = 'google/example'
const line = {model, text: 'ข้อความ', voice: 'example'}
const pending = () => new Promise(() => {})
const tick = () => new Promise(resolve => setImmediate(resolve))
const response = (status, body) => ({status, text: async () => body,
  json: async () => body, arrayBuffer: async () => body})
const coded = code => error => error.code === code && error.message === code && !error.cause

function setup(reply, extras = {}, getKey = () => fakeKey, pause = async () => {}) {
  const calls = [], waits = [], reports = []
  const sandbox = {AbortController, DOMException, setTimeout, clearTimeout,
    console: new Proxy({}, {get() { throw new Error('unexpected console access') }}), ...extras}
  vm.runInNewContext(source, sandbox)
  const client = sandbox.redubOpenRouter({
    fetch(url, options) {
      calls.push([url, options])
      assert.equal(new URL(url).origin, 'https://openrouter.ai')
      assert.equal(options.redirect, 'error')
      assert.equal(options.credentials, 'omit')
      assert.ok(options.headers.Authorization === 'Bearer ' + fakeKey)
      return reply(calls.length, options)
    }, getKey, sleep(ms, signal) { waits.push(ms); return pause(ms, signal) }, report: (...line) => reports.push(line),
  })
  return {client, calls, waits, reports}
}

test('Python-compatible payloads, results, and explicit limits key', async () => {
  const wav = new ArrayBuffer(42)
  const replies = [{choices: [{message: {content: 'ไทย'}}]}, wav, {data: {limit: null, limit_remaining: null}}]
  const {client, calls} = setup(n => response(200, replies[n - 1]), {}, () => calls.length < 2 ? fakeKey : null)
  assert.equal(await client.chat(line), 'ไทย')
  assert.equal(await client.speech(line), wav)
  assert.deepEqual({...await client.limits(fakeKey)}, {limit: null, remaining: null})
  assert.deepEqual(calls.map(([url, options]) => [new URL(url).pathname, options.method,
    options.body && JSON.parse(options.body)]), [
    ['/api/v1/chat/completions', 'POST', {model, temperature: 0.2, reasoning: {effort: 'low'},
      messages: [{role: 'user', content: [{type: 'text', text: line.text}]}]}],
    ['/api/v1/audio/speech', 'POST', {model, input: line.text, voice: line.voice, response_format: 'wav'}],
    ['/api/v1/key', 'GET', undefined],
  ])
})

test('chat tells the cost of every answer that arrived, once, and of no other', async () => {
  const text = {choices: [{message: {content: 'ไทย'}}]}
  for (const [reply, expected, code] of [
    [() => response(200, {...text, usage: {cost: .0123}}), [.0123]],
    [() => response(200, {...text, usage: {cost: 0}}), [0]],
    ...[undefined, null, {}, {cost: null}, {cost: '0.1'}, {cost: -1}, {cost: NaN}].map(usage =>
      [() => response(200, {...text, usage}), [null]]),
    [() => response(200, {usage: {cost: .02}}), [.02], 'provider'],
    [() => response(200, null), [null], 'provider'],
    [() => ({status: 200, async json() { throw new SyntaxError(fakeKey) }}), [null], 'provider'],
    [n => n === 1 ? response(503) : response(200, {...text, usage: {cost: .03}}), [.03]],
    [() => { throw new Error(fakeKey) }, [], 'provider'],
    [() => response(402, ''), [], 'credit'],
  ]) {
    const costs = [], answer = setup(reply).client.chat({...line, onCost: usd => costs.push(usd)})
    if (code) await assert.rejects(answer, coded(code))
    else assert.equal(await answer, 'ไทย')
    assert.deepEqual(costs, expected)
  }
  // the answer is all here when the stop comes: it was paid for
  const stop = new AbortController(), costs = []
  const {client} = setup(() => ({status: 200, async json() { queueMicrotask(() => stop.abort()); return {...text, usage: {cost: .04}} }}))
  await client.chat({...line, signal: stop.signal, onCost: usd => costs.push(usd)}).catch(() => {})
  assert.deepEqual(costs, [.04])
})

test('transient statuses and errors retry with fixed delays and sanitized errors', async () => {
  for (const status of [408, 429, 500, 599, 0]) {
    const {client, calls, waits} = setup(() => {
      if (!status) throw new Error(fakeKey)
      return response(status, fakeKey)
    })
    await assert.rejects(client.chat(line), coded('provider'))
    assert.equal(calls.length, 4)
    assert.deepEqual(waits, [1000, 2000, 4000])
  }
})

test('terminal HTTP failures, including limits, never retry', async () => {
  for (const [method, status, body, code] of [
    ['chat', 400, 'unknown model', 'model-missing'], ['chat', 400, 'bad input', 'provider'],
    ['speech', 400, 'bad input', 'refused'], ['speech', 400, model, 'model-missing'],
    ['speech', 404, '', 'model-missing'],
    // a key's own limit is 403 too; only a flagged text is about one line, an unknown 403 stops the job
    ['speech', 403, 'Key limit exceeded (total limit)', 'credit'], ['chat', 403, 'This key has reached its LIMIT', 'credit'],
    ['chat', 403, 'limit exceeded', 'credit'], ['speech', 403, '', 'provider'], ['speech', 403, 'Input was flagged', 'refused'],
    ['chat', 403, 'Input was flagged', 'provider'], ['speech', 403, 'the text is over the limit', 'provider'], ['speech', 403, 'Input requires moderation', 'refused'],
    ['limits', 403, '', 'provider'],
    ['speech', 422, '', 'provider'], ['chat', 401, '', 'key-bad'],
    ['speech', 402, '', 'credit'], ['limits', 401, '', 'key-bad'], ['limits', 402, '', 'credit'],
  ]) {
    const {client, calls, waits} = setup(() => response(status, body + ' ' + fakeKey))
    await assert.rejects(client[method](method === 'limits' ? fakeKey : line), coded(code))
    assert.equal(calls.length, 1)
    assert.deepEqual(waits, [])
  }
})

test('missing key and key removal before a retry send no further request', async () => {
  let key = null
  const {client, calls} = setup(() => response(503), {}, () => key, () => { key = null })
  await assert.rejects(client.speech(line), coded('key-removed'))
  assert.equal(calls.length, 0)
  key = fakeKey
  await assert.rejects(client.speech(line), coded('key-removed'))
  assert.equal(calls.length, 1)
})

test('a failure reports the path and the status, never a text', async () => {
  const cases = [
    ['speech', () => response(403, 'Key limit exceeded ' + fakeKey), ['speech', 403]],
    ['speech', () => response(400, line.text), ['speech', 400]],
    ['chat', () => response(401, fakeKey), ['chat', 401]],
    ['chat', () => response(503, fakeKey), ['chat', 503]],
    ['speech', () => { throw new Error(fakeKey) }, ['speech', 'network']],
    ['chat', () => response(200, {}), ['chat', 'reply']],
    ['chat', () => ({status: 200, async json() { throw new SyntaxError(fakeKey) }}), ['chat', 'reply']],
  ]
  for (const [method, reply, expected] of cases) {
    const {client, reports} = setup(reply)
    await assert.rejects(client[method](line))
    assert.deepEqual(reports, [expected])
  }
  const good = setup(() => response(200, new ArrayBuffer(1)))
  await good.client.speech(line)
  assert.deepEqual(good.reports, [])
  const stop = new AbortController(), stopped = setup(pending)
  const speech = assert.rejects(stopped.client.speech({...line, signal: stop.signal}))
  await tick()
  stop.abort()
  await speech
  assert.deepEqual(stopped.reports, [], 'a stop is not a failure')
})

test('busy budget has eight waits and then fails', async () => {
  const {client, calls, waits} = setup(() => response(402, 'in_flight_budget_exhausted'))
  await assert.rejects(client.speech(line), coded('provider'))
  assert.equal(calls.length, 9)
  assert.deepEqual(waits, [2000, 4000, 8000, ...Array(5).fill(15000)])
})

test('speech queues at two, drops to one on busy, and aborts queued work', async () => {
  const releases = []
  const {client, calls} = setup(() => new Promise(resolve => releases.push(resolve)), {}, undefined, pending)
  const stop = new AbortController(), queued = new AbortController()
  const first = client.speech({...line, signal: stop.signal})
  await tick()
  const second = client.speech(line)
  const third = client.speech({...line, signal: queued.signal})
  const fourth = client.speech(line)
  await tick()
  assert.equal(calls.length, 2)
  releases[0](response(402, 'in_flight_budget_exhausted'))
  await tick()
  assert.equal(calls.length, 2)
  queued.abort(new Error(fakeKey))
  stop.abort(new Error(fakeKey))
  for (const promise of [first, third]) {
    await assert.rejects(promise, {name: 'AbortError', message: 'Aborted'})
  }
  releases[1](response(200, new ArrayBuffer(1)))
  await second
  await tick()
  assert.equal(calls.length, 3)
  releases[2](response(200, new ArrayBuffer(1)))
  await fourth
})

test('timeouts include body reads and abort each request before retry', async () => {
  for (const [method, timeout, body] of [['speech', 60000, 'arrayBuffer'], ['chat', 300000, 'json'],
    ['speech', 60000, 'text']]) {
    const timers = new Map()
    const {client, calls, waits} = setup(() => ({status: body === 'text' ? 400 : 200, [body]: pending}), {
      setTimeout(fn, ms) { assert.equal(ms, timeout); timers.set(fn, fn); return fn },
      clearTimeout(fn) { timers.delete(fn) },
    })
    const result = assert.rejects(client[method](line), coded('provider'))
    for (let i = 0; i < 4; i++) {
      await tick()
      assert.equal(timers.size, 1)
      const [fire] = timers.keys()
      fire()
      assert.equal(calls[i][1].signal.aborted, true)
    }
    await result
    assert.deepEqual(waits, [1000, 2000, 4000])
    assert.equal(timers.size, 0)
  }
})

test('user abort interrupts fetch and transient backoff without another request', async () => {
  for (const reply of [pending, () => response(503)]) {
    const controller = new AbortController()
    const {client, calls} = setup(reply, {}, undefined, pending)
    const promise = assert.rejects(client.chat({...line, signal: controller.signal}), {name: 'AbortError', message: 'Aborted'})
    await tick()
    controller.abort(new Error(fakeKey))
    await promise
    assert.equal(calls.length, 1)
  }
})

test('speech refusal may mention model without naming a missing model', async () => {
  for (const [body, code] of [
    ['Model tried to generate text, but it should only be used for TTS.', 'refused'],
    ['not a valid model', 'model-missing'],
    ['model not found', 'model-missing'],
  ]) {
    const {client} = setup(() => response(400, body))
    await assert.rejects(client.speech(line), coded(code))
  }
})

test('a released slot wakes a signaled caller at every microtask offset', async () => {
  for (let offset = -40; offset < 40; offset++) {
    const releases = []
    const {client, calls} = setup(() => new Promise(resolve => releases.push(resolve)))
    const controller = new AbortController()
    const first = client.speech(line)
    const second = client.speech(line)
    await tick()
    let release = Promise.resolve()
    for (let i = 0; i < offset; i++) release = release.then(() => {})
    release.then(() => releases[0](response(200, new ArrayBuffer(1))))
    for (let i = offset; i < 0; i++) await Promise.resolve()
    const third = client.speech({...line, signal: controller.signal})
    const settled = Promise.allSettled([first, second, third])
    await tick()
    const count = calls.length
    controller.abort()
    for (const done of releases.slice(1)) done(response(200, new ArrayBuffer(1)))
    await settled
    assert.equal(count, 3, 'release offset ' + offset)
  }
})

test('a complete paid response survives a late abort', async () => {
  const controller = new AbortController()
  const wav = new ArrayBuffer(1)
  const {client, calls} = setup(() => ({status: 200, arrayBuffer() {
    queueMicrotask(() => queueMicrotask(() => controller.abort()))
    return Promise.resolve(wav)
  }}))
  assert.equal(await client.speech({...line, signal: controller.signal}), wav)
  await assert.rejects(client.speech({...line, signal: controller.signal}), {name: 'AbortError'})
  assert.equal(calls.length, 1)
})

test('chat budget backoff leaves speech concurrency at two', async () => {
  const releases = []
  const {client, calls} = setup((n, options) => {
    if (JSON.parse(options.body).messages) {
      return n === 1 ? response(402, 'in_flight_budget_exhausted') :
        response(200, {choices: [{message: {content: 'ไทย'}}]})
    }
    return new Promise(resolve => releases.push(resolve))
  })
  await client.chat(line)
  const first = client.speech(line), second = client.speech(line)
  await tick()
  const count = calls.length
  for (const done of releases) done(response(200, new ArrayBuffer(1)))
  await tick()
  for (const done of releases) done(response(200, new ArrayBuffer(1)))
  await Promise.all([first, second])
  assert.equal(count, 4)
})

test('complete unusable JSON fails immediately without retrying', async () => {
  for (const method of ['chat', 'limits']) {
    for (const reply of [() => response(200, {}), () => ({status: 200, async json() {
      throw new SyntaxError(fakeKey)
    }})]) {
      const {client, calls, waits} = setup(reply)
      await assert.rejects(client[method](method === 'chat' ? line : fakeKey), coded('provider'))
      assert.equal(calls.length, 1)
      assert.deepEqual(waits, [])
    }
  }
})

test('default pause completes on a short timer and abort clears it', async () => {
  for (const cancel of [false, true]) {
    const sandbox = {AbortController, DOMException, clearTimeout}
    const controller = new AbortController()
    let backoffs = 0, requests = 0
    sandbox.setTimeout = (fn, ms) => {
      if (ms !== 1000) return setTimeout(fn, ms)
      backoffs++
      if (cancel) queueMicrotask(() => controller.abort())
      return setTimeout(fn, cancel ? 1000 : 1)
    }
    vm.runInNewContext(source, sandbox)
    const client = sandbox.redubOpenRouter({getKey: () => fakeKey, fetch: () => ++requests === 1 ?
      response(503) : response(200, new ArrayBuffer(1))})
    const result = client.speech({...line, signal: controller.signal})
    if (cancel) await assert.rejects(result, {name: 'AbortError'})
    else assert.equal((await result).byteLength, 1)
    assert.equal(backoffs, 1)
    assert.equal(requests, cancel ? 1 : 2)
  }
})

test('a limits check can be stopped by the caller', async () => {
  const controller = new AbortController()
  const {client, calls} = setup(pending)
  const checked = client.limits(fakeKey, {signal: controller.signal})
  await tick()
  controller.abort()
  await assert.rejects(checked, {name: 'AbortError'})
  assert.equal(calls.length, 1)
  assert.equal(calls[0][1].signal.aborted, true, 'the request itself is cancelled')
})
