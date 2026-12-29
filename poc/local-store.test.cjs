const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')

const core = require('./extension/local/core.js')
const storePath = path.join(__dirname, 'extension', 'local', 'store.js')

async function runSuite(store, coreApi, opts = {}) {
  const {isIdb = false} = opts

  // Absent records resolve to null / empty
  assert.equal(await store.getMeta('missing'), null)
  assert.equal(await store.getSource('missing', 'ja', ''), null)
  assert.equal(await store.getSubs('missing/ja~_~chrome~_'), null)
  assert.equal(await store.getVoice('missing/ja~_~chrome~_~piper'), null)
  assert.equal(await store.getClip('missing/ja~_~chrome~_~piper', 0), null)
  assert.deepEqual(await store.records('missing'), {meta: null, subs: [], voices: []})
  assert.deepEqual(await store.videos(), [])
  assert.equal(await store.usage(), 0)

  // Round trip of every record type
  const meta1 = {title: 'First Video', channel: 'Chan A', duration: 120, at: 1000}
  await store.putMeta('vid1', meta1)
  meta1.title = 'MUTATED_AFTER_PUT'
  const gotMeta1 = await store.getMeta('vid1')
  assert.deepEqual(gotMeta1, {title: 'First Video', channel: 'Chan A', duration: 120, at: 1000})
  gotMeta1.title = 'MUTATED_AFTER_GET'
  assert.equal((await store.getMeta('vid1')).title, 'First Video')

  // Sources: empty track maps to '_', distinct from non-empty track
  const srcEmpty = {events: [{tStartMs: 0, dDurationMs: 2000, segs: [{utf8: 'hello'}]}]}
  const srcTrack = {events: [{tStartMs: 0, dDurationMs: 2000, segs: [{utf8: 'world'}]}]}
  await store.putSource('vid1', 'ja', '', srcEmpty)
  srcEmpty.events.push({tStartMs: 5000})
  await store.putSource('vid1', 'ja', 'a.ja', srcTrack)
  assert.equal((await store.getSource('vid1', 'ja', '')).events.length, 1)
  assert.equal((await store.getSource('vid1', 'ja', '_')).events[0].segs[0].utf8, 'hello')
  assert.equal((await store.getSource('vid1', 'ja', 'a.ja')).events[0].segs[0].utf8, 'world')

  // Subs
  const subsKey = 'vid1/ja~_~chrome~_'
  const subs1 = {
    format: 2,
    created: '2026-12-28T05:00:00Z',
    provider: 'chrome',
    model: '_',
    rows: [[0, 2, 'hello'], [2, 4, 'world']],
    cues: [[0, 2, 'สวัสดี', 0], [2, 4, 'โลก', 1]],
    bounds: [[0, 1]],
    windows: [0],
    complete: true,
  }
  await store.putSubs(subsKey, subs1)
  subs1.cues.push([4, 6, 'extra', 2])
  const gotSubs1 = await store.getSubs(subsKey)
  assert.equal(gotSubs1.cues.length, 2)
  gotSubs1.cues[0][2] = 'MUTATED'
  assert.equal((await store.getSubs(subsKey)).cues[0][2], 'สวัสดี')

  // Clips + voice in one transaction
  const voiceKey = subsKey + '~piper'
  const voiceV1 = {
    format: 2,
    voice: 'piper',
    clips: {
      '0': {start: 0, end: 1.8, text: 'สวัสดี', rows: [0, 0], via: 'main', speed: 1},
    },
    done: [],
    complete: false,
  }
  const bytes0 = new Uint8Array([1, 2, 3, 4, 5])
  await store.putClip(voiceKey, 0, new Blob([bytes0], {type: 'audio/wav'}), voiceV1)
  voiceV1.complete = true
  const gotVoice1 = await store.getVoice(voiceKey)
  assert.equal(gotVoice1.complete, false)
  const gotClip0 = await store.getClip(voiceKey, 0)
  assert.ok(gotClip0 instanceof Blob)
  assert.equal(gotClip0.size, 5)
  assert.equal(gotClip0.type, 'audio/wav')
  assert.deepEqual(Array.from(new Uint8Array(await gotClip0.arrayBuffer())), [1, 2, 3, 4, 5])
  assert.equal(await store.usage(), 5)

  // Put clip 1 and complete voice
  const voiceV2 = {
    format: 2,
    voice: 'piper',
    clips: {
      '0': {start: 0, end: 1.8, text: 'สวัสดี', rows: [0, 0], via: 'main', speed: 1},
      '1': {start: 2, end: 3.8, text: 'โลก', rows: [1, 1], via: 'main', speed: 1},
    },
    done: [0],
    complete: true,
  }
  const bytes1 = new Uint8Array([10, 20, 30, 40, 50, 60, 70])
  await store.putClip(voiceKey, 1, new Blob([bytes1], {type: 'audio/wav'}), voiceV2)
  assert.equal(await store.usage(), 12)

  // Overwriting clip 0 updates usage accurately
  const bytes0b = new Uint8Array([9, 8, 7])
  await store.putClip(voiceKey, 0, new Blob([bytes0b], {type: 'audio/wav'}), voiceV2)
  assert.equal(await store.usage(), 10)

  // putClip failure (non-cloneable voice) leaves neither clip nor voice changed
  let cloneErr = null
  try {
    await store.putClip(voiceKey, 0, new Blob([new Uint8Array([99, 98, 97, 96])]), {
      ...voiceV2,
      bad: () => {},
    })
  } catch (e) {
    cloneErr = e
  }
  assert.ok(cloneErr, 'putClip with non-cloneable voice must reject')
  assert.equal(cloneErr.name, 'DataCloneError')
  assert.deepEqual(
    Array.from(new Uint8Array(await (await store.getClip(voiceKey, 0)).arrayBuffer())),
    [9, 8, 7],
    'clip must be unchanged after failed putClip'
  )
  assert.equal((await store.getVoice(voiceKey)).bad, undefined)
  assert.equal(await store.usage(), 10)

  // Changed captions: new subtitles and the emptied voice are one write, or none
  const emptied = {format: 2, voice: 'piper', clips: {}, done: [], complete: false}
  let resetErr = null
  try {
    await store.putSubs(subsKey, {...subs1, created: 'half'}, {key: voiceKey, voice: {...emptied, bad: () => {}}})
  } catch (e) {
    resetErr = e
  }
  assert.ok(resetErr, 'putSubs with a non-cloneable voice must reject')
  assert.equal((await store.getSubs(subsKey)).created, '2026-12-28T05:00:00Z', 'subs unchanged when the voice reset fails')
  assert.equal((await store.getVoice(voiceKey)).complete, true, 'voice unchanged when its reset fails')
  const otherSubs = 'reset/ja~_~chrome~_'
  await store.putClip(otherSubs + '~piper', 0, new Blob([new Uint8Array([1])]), voiceV2)
  await store.putSubs(otherSubs, gotSubs1, {key: otherSubs + '~piper', voice: emptied})
  assert.equal((await store.getSubs(otherSubs)).cues.length, 2)
  assert.deepEqual((await store.getVoice(otherSubs + '~piper')).clips, {})
  await store.putClip(otherSubs + '~x', 0, new Blob([new Uint8Array([1])]), voiceV2)
  await store.putSubs(otherSubs, gotSubs1, ['piper', 'x'].map(v => ({key: otherSubs + '~' + v, voice: {...emptied, voice: v}})))
  for (const v of ['piper', 'x']) assert.equal(await store.getClip(otherSubs + '~' + v, 0), null, 'the sound of a voice goes with its record')
  for (const v of ['piper', 'x']) assert.deepEqual(await store.getVoice(otherSubs + '~' + v), {...emptied, voice: v}, 'every voice in the list')
  // a clip that comes with new subtitles: all of it is one write, or none
  const before = await store.getSubs(otherSubs)
  const replaced = {key: otherSubs, subs: {...gotSubs1, created: 'new'}, reset: [{key: otherSubs + '~x', voice: emptied}]}
  const spoken = {...voiceV2, voice: 'piper'}
  for (const [v, row] of [['x', 0], ['piper', 5], ['xy', 0]]) await store.putClip(otherSubs + '~' + v, row, new Blob(['old']), voiceV2)
  replaced.reset.push({key: otherSubs + '~piper', voice: emptied})
  let replaceErr = null
  try {
    await store.putClip(otherSubs + '~piper', 1, new Blob(['a']), {...spoken, bad: () => {}}, replaced)
  } catch (e) {
    replaceErr = e
  }
  assert.ok(replaceErr, 'putClip with new subtitles and a non-cloneable voice must reject')
  assert.deepEqual(await store.getSubs(otherSubs), before)
  assert.ok(await store.getClip(otherSubs + '~x', 0), 'a write that fails deletes nothing')
  assert.deepEqual(await store.getVoice(otherSubs + '~x'), voiceV2)
  await store.putClip(otherSubs + '~piper', 1, new Blob(['a']), spoken, replaced)
  assert.equal((await store.getSubs(otherSubs)).created, 'new')
  assert.deepEqual(await store.getVoice(otherSubs + '~x'), emptied)
  assert.deepEqual(await store.getVoice(otherSubs + '~piper'), spoken)
  const kept = [['x', 0], ['piper', 5], ['piper', 1], ['xy', 0]].map(([v, row]) => store.getClip(otherSubs + '~' + v, row))
  assert.deepEqual((await Promise.all(kept)).map(Boolean), [false, false, true, true], 'the new clip and other voices stay')
  await store.removeVideo('reset')

  // What was spent is kept with the clip, for each set of subtitles and each voice
  const [subsName, voiceName] = [subsKey, voiceKey].map(key => key.slice('vid1/'.length))
  await store.addSpent('gone', subsName, 1)
  await store.seedSpent('gone', {[subsName]: 1})
  assert.equal(await store.getMeta('gone'), null, 'nothing comes back for a clip that is gone')
  const plain = await store.getMeta('vid1')
  await store.addSpent('vid1', voiceName, .25)
  await store.seedSpent('vid1', {[subsName]: .5, [voiceName]: 9})
  await store.seedSpent('vid1', {[subsName]: 9})
  await Promise.all([store.addSpent('vid1', voiceName, .5), store.addSpent('vid1', voiceName, 1)])
  assert.deepEqual(await store.getMeta('vid1'), {...plain, spent: {[voiceName]: 1.75, [subsName]: .5}})
  await store.putMeta('vid1', plain)
  // seeded at nothing is seeded
  await store.seedSpent('vid1', {[subsName]: 0})
  await store.seedSpent('vid1', {[subsName]: 9})
  assert.equal((await store.getMeta('vid1')).spent[subsName], 0)
  await store.putMeta('vid1', plain)

  // The bytes of each voice of one clip
  assert.deepEqual(await store.sizes('missing'), {})
  for (const [key, row, blob] of [['spare/a~kore', -1, null], ['spare/a~kore', 0, new Blob(['four'])], ['spare/a~kore', 10, new Blob(['six666'])],
    ['spare/a~kore2', 0, new Blob(['1'])], ['spare0/a~kore', 0, new Blob(['other'])]]) await store.putClip(key, row, blob, voiceV2)
  assert.deepEqual(await store.sizes('spare'), {'a~kore': 10, 'a~kore2': 1})
  assert.deepEqual(await store.sizes('vid1'), {[voiceName]: 10})
  await store.removeVideo('spare')
  await store.removeVideo('spare0')
  assert.deepEqual(await store.sizes('spare'), {})

  // One voice, or one set of subtitles with its voices. Names that start alike stay apart.
  const partSubs = ['en~.en~openrouter~g__m-3.8', 'en~.en~openrouter~g__m-3.8-lite', 'en~.en~openrouter~g__m-3.80',
    'en~.en~openrouter~g__m-3.8_x', 'en~.en~openrouter~g__m-3.8.1', 'en~.en~openrouter~g__m-3', 'en~.en-US~openrouter~g__m-3.8']
  const partVoices = ['gemini-lite-kore', 'gemini-lite-kore2', 'gemini-lite-kore-2', 'gemini-lite-kore_2', 'gemini-lite-kore.2', 'gemini-lite']
  const partIds = ['part', 'part0', 'part-1']
  const partNames = partSubs.flatMap(name => [name, ...partVoices.map(voice => `${name}~${voice}`)])
  for (const id of partIds) {
    await store.putMeta(id, {title: id, at: 1, spent: Object.fromEntries(partNames.map(name => [name, .5]))})
    await store.putSource(id, 'en', '.en', {id})
    for (const name of partSubs) {
      await store.putSubs(`${id}/${name}`, subs1)
      for (const voice of partVoices) for (const row of [-1, 0, 10]) {
        await store.putClip(`${id}/${name}~${voice}`, row, row < 0 ? null : new Blob(['four']), {...voiceV2, voice})
      }
    }
  }
  // the names of everything that is stored of a clip
  const partsOf = async id => {
    const {meta, subs, voices} = await store.records(id)
    const names = list => list.map(({key}) => key.slice(id.length + 1)).sort()
    const clips = await store.sizes(id)
    return {subs: names(subs), voices: names(voices), clips: Object.keys(clips).sort(), bytes: Object.values(clips),
      spent: Object.keys(meta.spent).sort(), title: meta.title, source: (await store.getSource(id, 'en', '.en')).id}
  }
  const partsLeft = (id, gone) => {
    const names = partNames.filter(name => !gone(name)).sort()
    const voices = names.filter(name => name.split('~').length === 5)
    return {subs: names.filter(name => name.split('~').length === 4), voices, clips: voices, bytes: voices.map(() => 8),
      spent: names, title: id, source: id}
  }
  if (isIdb) {
    // whatever fails, nothing is deleted
    for (const [method, name] of [['delete', 'clips'], ['delete', 'voices'], ['put', 'videos']]) {
      const original = IDBObjectStore.prototype[method]
      IDBObjectStore.prototype[method] = function (...args) {
        if (this.name !== name) return original.apply(this, args)
        if (method === 'delete') throw new DOMException('disk', 'UnknownError')
        this.transaction.abort()   // by now the rest is deleted
        return {}
      }
      const failed = []
      try {
        for (const args of [[partSubs[0], partVoices[0]], [partSubs[0]]]) {
          await store.removePart('part', ...args).catch(error => failed.push(error))
        }
      } finally { IDBObjectStore.prototype[method] = original }
      assert.equal(failed.length, 2, `${method} ${name}`)
      assert.deepEqual(await partsOf('part'), partsLeft('part', () => false), `${method} ${name} deletes nothing`)
    }
  }
  const goneVoice = `${partSubs[0]}~${partVoices[0]}`
  await store.removePart('part', partSubs[0], partVoices[0])
  assert.deepEqual(await partsOf('part'), partsLeft('part', name => name === goneVoice), 'one voice')
  await store.removePart('part', partSubs[0])
  assert.deepEqual(await partsOf('part'), partsLeft('part', name => name === partSubs[0] || name.startsWith(partSubs[0] + '~')), 'one set')
  await store.removePart('part', 'not there')
  await store.removePart('part', partSubs[1], 'not there')
  for (const name of partSubs) await store.removePart('part', name)
  assert.deepEqual(await partsOf('part'), partsLeft('part', () => true), 'the clip itself stays')
  await store.removePart('gone', partSubs[0])
  assert.equal(await store.getMeta('gone'), null)
  for (const id of ['part0', 'part-1']) assert.deepEqual(await partsOf(id), partsLeft(id, () => false), 'other clips')
  // a clip from before spending was kept
  await store.putMeta('part', {title: 'old'})
  await store.putSubs('part/' + partSubs[0], subs1)
  await store.removePart('part', partSubs[0])
  assert.deepEqual(await store.records('part'), {meta: {title: 'old'}, subs: [], voices: []})
  for (const id of partIds) await store.removeVideo(id)

  // records(id) feeds redubCore.listItems directly
  const rec = await store.records('vid1')
  assert.equal(rec.meta.title, 'First Video')
  assert.equal(rec.subs.length, 1)
  assert.equal(rec.subs[0].key, subsKey)
  assert.equal(rec.voices.length, 1)
  assert.equal(rec.voices[0].key, voiceKey)
  const items = coreApi.listItems(rec)
  assert.equal(items.length, 1)
  assert.deepEqual(items[0], {
    lang: 'ja',
    track: '',
    provider: 'chrome',
    model: '_',
    created: '2026-12-28T05:00:00Z',
    lines: 2,
    voices: ['piper'],
    staleVoices: [],
    partialVoices: [],
    rangeVoices: [],
  })

  // videos() sorted newest first by meta.at; missing counts as 0; equal at follows key order
  await store.putMeta('vid-no-at', {title: 'No At'})
  await store.putMeta('vid-newest', {title: 'Newest', at: 5000})
  await store.putMeta('vid-mid', {title: 'Mid', at: 2500})
  await store.putMeta('eq-z', {title: 'Equal Z', at: 3000})
  await store.putMeta('eq-a', {title: 'Equal A', at: 3000})
  const vids = await store.videos()
  assert.deepEqual(
    vids.map(v => v.id),
    ['vid-newest', 'eq-a', 'eq-z', 'vid-mid', 'vid1', 'vid-no-at']
  )
  assert.equal(vids[0].title, 'Newest')
  vids[0].title = 'MUTATED_LIST'
  assert.equal((await store.getMeta('vid-newest')).title, 'Newest')

  // records(id) returns subs and voices in key order even when written in reverse key order
  await store.putSubs('ord/zh~_~chrome~_', {format: 2, created: '2026-12-28T01:00:00Z', rows: [], cues: [], bounds: [], windows: [], complete: true})
  await store.putSubs('ord/en~_~chrome~_', {format: 2, created: '2026-12-28T02:00:00Z', rows: [], cues: [], bounds: [], windows: [], complete: true})
  await store.putClip('ord/zh~_~chrome~_~piper', 0, new Blob([new Uint8Array([1])]), {format: 2, voice: 'piper', clips: {}, done: [], complete: true})
  await store.putClip('ord/en~_~chrome~_~piper', 0, new Blob([new Uint8Array([2])]), {format: 2, voice: 'piper', clips: {}, done: [], complete: true})
  const ordRec = await store.records('ord')
  assert.deepEqual(ordRec.subs.map(r => r.key), ['ord/en~_~chrome~_', 'ord/zh~_~chrome~_'])
  assert.deepEqual(ordRec.voices.map(r => r.key), ['ord/en~_~chrome~_~piper', 'ord/zh~_~chrome~_~piper'])
  await store.removeVideo('ord')

  // removeVideo(id) must not touch prefix-sharing or hyphen/underscore ids
  const trickyIds = ['abc', 'abc-1', 'abc_2', 'abc0', 'ab', 'a-b_c', 'a-b_c-x']
  for (const tid of trickyIds) {
    const sk = `${tid}/en~a.en~chrome~_`
    const vk = `${sk}~piper`
    await store.putMeta(tid, {title: tid, at: 100})
    await store.putSource(tid, 'en', 'a.en', {id: tid})
    await store.putSubs(sk, {format: 2, created: '2026-12-28T00:00:00Z', rows: [], cues: [], bounds: [], windows: [], complete: true})
    await store.putClip(vk, 0, new Blob([new Uint8Array([1, 2, 3, 4])]), {format: 2, voice: 'piper', clips: {}, done: [], complete: true})
  }
  const usageBeforeRemove = await store.usage()
  assert.equal(usageBeforeRemove, 10 + trickyIds.length * 4)

  await store.removeVideo('abc')
  await store.removeVideo('a-b_c')

  for (const gone of ['abc', 'a-b_c']) {
    const sk = `${gone}/en~a.en~chrome~_`
    const vk = `${sk}~piper`
    assert.equal(await store.getMeta(gone), null, `meta for ${gone} should be deleted`)
    assert.equal(await store.getSource(gone, 'en', 'a.en'), null, `source for ${gone} should be deleted`)
    assert.equal(await store.getSubs(sk), null, `subs for ${gone} should be deleted`)
    assert.equal(await store.getVoice(vk), null, `voice for ${gone} should be deleted`)
    assert.equal(await store.getClip(vk, 0), null, `clip for ${gone} should be deleted`)
    assert.deepEqual(await store.records(gone), {meta: null, subs: [], voices: []})
  }

  for (const kept of ['abc-1', 'abc_2', 'abc0', 'ab', 'a-b_c-x']) {
    const sk = `${kept}/en~a.en~chrome~_`
    const vk = `${sk}~piper`
    assert.equal((await store.getMeta(kept)).title, kept, `meta for ${kept} must remain`)
    assert.equal((await store.getSource(kept, 'en', 'a.en')).id, kept, `source for ${kept} must remain`)
    assert.ok(await store.getSubs(sk), `subs for ${kept} must remain`)
    assert.ok(await store.getVoice(vk), `voice for ${kept} must remain`)
    assert.equal((await store.getClip(vk, 0)).size, 4, `clip for ${kept} must remain`)
  }
  assert.equal(await store.usage(), 10 + 5 * 4)

  // IDB-specific transaction failure tests
  if (isIdb) {
    // 1. Aborted transaction after clips.put leaves neither clip nor voice changed
    const origPut = IDBObjectStore.prototype.put
    let abortErr = null
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'voices') {
        this.transaction.abort()
        return
      }
      return origPut.apply(this, args)
    }
    try {
      await store.putClip(voiceKey, 0, new Blob([new Uint8Array([42, 42, 42, 42, 42, 42])]), {
        ...voiceV2,
        marker: 'aborted',
      })
    } catch (e) {
      abortErr = e
    } finally {
      IDBObjectStore.prototype.put = origPut
    }
    assert.ok(abortErr, 'aborted putClip must reject')
    assert.deepEqual(
      Array.from(new Uint8Array(await (await store.getClip(voiceKey, 0)).arrayBuffer())),
      [9, 8, 7],
      'clip must roll back on aborted transaction'
    )
    assert.equal((await store.getVoice(voiceKey)).marker, undefined, 'voice must roll back on aborted transaction')

    // 2. QuotaExceededError is propagated with original error.name
    let quotaErr = null
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'voices') {
        throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
      }
      return origPut.apply(this, args)
    }
    try {
      await store.putClip(voiceKey, 2, new Blob([new Uint8Array([77, 78])]), {
        ...voiceV2,
        marker: 'quota',
      })
    } catch (e) {
      quotaErr = e
    } finally {
      IDBObjectStore.prototype.put = origPut
    }
    assert.ok(quotaErr, 'QuotaExceededError putClip must reject')
    assert.equal(quotaErr.name, 'QuotaExceededError')
    assert.equal(await store.getClip(voiceKey, 2), null, 'clip 2 must not be committed on QuotaExceededError')
    assert.equal((await store.getVoice(voiceKey)).marker, undefined, 'voice must not be committed on QuotaExceededError')

    // A full disk while the voice is emptied keeps the old subtitles as well
    let resetQuota = null
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'voices') throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
      return origPut.apply(this, args)
    }
    try {
      await store.putSubs(subsKey, {...subs1, created: 'quota'}, {key: voiceKey, voice: emptied})
    } catch (e) {
      resetQuota = e
    } finally {
      IDBObjectStore.prototype.put = origPut
    }
    assert.equal(resetQuota && resetQuota.name, 'QuotaExceededError')
    assert.equal((await store.getSubs(subsKey)).created, '2026-12-28T05:00:00Z', 'subs roll back on QuotaExceededError')
    assert.equal((await store.getVoice(voiceKey)).complete, true, 'voice stays on QuotaExceededError')

    // 3. Pending request AbortError must not mask tx.error QuotaExceededError on abort
    let maskedQuotaErr = null
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'voices') {
        const tx = this.transaction
        Object.defineProperty(tx, 'error', {
          get: () => new DOMException('The quota has been exceeded.', 'QuotaExceededError'),
          configurable: true,
        })
        tx.abort()
        return
      }
      return origPut.apply(this, args)
    }
    try {
      await store.putClip(voiceKey, 3, new Blob([new Uint8Array([55, 56])]), {
        ...voiceV2,
        marker: 'masked-quota',
      })
    } catch (e) {
      maskedQuotaErr = e
    } finally {
      IDBObjectStore.prototype.put = origPut
    }
    assert.ok(maskedQuotaErr, 'aborted-for-quota putClip must reject')
    assert.equal(maskedQuotaErr.name, 'QuotaExceededError', 'tx.error QuotaExceededError must win over pending request AbortError')
    assert.equal(await store.getClip(voiceKey, 3), null, 'clip 3 must not be committed')
    assert.equal((await store.getVoice(voiceKey)).marker, undefined, 'voice must not be committed')
  }
}

async function runNodeTests() {
  // Module loading: no leaked globals in Node
  const globalsBefore = new Set(Object.getOwnPropertyNames(globalThis))
  const redubStore = require(storePath)
  const globalsAfter = new Set(Object.getOwnPropertyNames(globalThis))
  const leakedInNode = [...globalsAfter].filter(k => !globalsBefore.has(k))
  assert.deepEqual(leakedInNode, [], 'store.js must not leak globals when required in Node')
  assert.equal(typeof redubStore.open, 'function')
  assert.equal(typeof redubStore.memory, 'function')

  // open() rejects cleanly in Node where indexedDB is unavailable
  await assert.rejects(() => redubStore.open('redub-node-test'), /IndexedDB/i)

  // Classic browser script loading: sets only globalThis.redubStore
  {
    const sandbox = {Blob, Uint8Array, Promise, Error, DOMException, structuredClone}
    sandbox.globalThis = sandbox
    vm.runInNewContext(fs.readFileSync(storePath, 'utf8'), sandbox, {filename: 'store.js'})
    const added = Object.keys(sandbox).filter(
      k => !['globalThis', 'Blob', 'Uint8Array', 'Promise', 'Error', 'DOMException', 'structuredClone'].includes(k)
    )
    assert.deepEqual(added, ['redubStore'], 'classic script must only set globalThis.redubStore')
    assert.equal(typeof sandbox.redubStore.open, 'function')
    assert.equal(typeof sandbox.redubStore.memory, 'function')
  }

  // Full suite on memory()
  const mem = await redubStore.memory()
  await runSuite(mem, core, {isIdb: false})
  mem.close()
}

async function runBrowserTests() {
  const {chromium} = require('playwright-core')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'redub-local-store-'))
  const dir = path.join(tmp, 'extension')
  const port = 18440
  fs.cpSync(path.join(__dirname, 'extension'), dir, {recursive: true})
  require('./testlib.cjs').patchDefaults(dir, port)
  fs.writeFileSync(
    path.join(dir, 'local-store-suite.js'),
    `const assert = {
  ok(v, msg) { if (!v) throw new Error(msg || 'assert.ok failed') },
  equal(a, b, msg) { if (a !== b) throw new Error((msg || 'assert.equal') + ': ' + JSON.stringify(a) + ' !== ' + JSON.stringify(b)) },
  deepEqual(a, b, msg) {
    const sa = JSON.stringify(a), sb = JSON.stringify(b)
    if (sa !== sb) throw new Error((msg || 'assert.deepEqual') + ': ' + sa + ' !== ' + sb)
  },
}
globalThis.__runLocalStoreSuite = ${runSuite.toString()}
`
  )
  fs.writeFileSync(
    path.join(dir, 'local-store-test.html'),
    '<!doctype html><meta charset="utf-8"><script src="local/core.js"></script><script src="local/store.js"></script><script src="local-store-suite.js"></script>\n'
  )

  const ctx = await chromium.launchPersistentContext(path.join(tmp, 'profile'), {
    headless: true,
    executablePath: process.env.CHROME,
    args: ['--disable-extensions-except=' + dir, '--load-extension=' + dir, require('./testlib.cjs').OFFLINE],
  })
  try {
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker')
    const url = new URL('local-store-test.html', worker.url()).href
    const page = await ctx.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(String(e)))
    await page.goto(url)

    // Run the full suite against IndexedDB
    const dbName = 'redub-test-' + Date.now()
    await page.evaluate(async dbName => {
      const store = await globalThis.redubStore.open(dbName)
      await globalThis.__runLocalStoreSuite(store, globalThis.redubCore, {isIdb: true})
      store.close()
    }, dbName)

    // Data survives close, page reload, and reopen
    await page.reload()
    const persisted = await page.evaluate(async dbName => {
      const store = await globalThis.redubStore.open(dbName)
      const meta = await store.getMeta('vid1')
      const src = await store.getSource('vid1', 'ja', '')
      const subs = await store.getSubs('vid1/ja~_~chrome~_')
      const voice = await store.getVoice('vid1/ja~_~chrome~_~piper')
      const clip0 = await store.getClip('vid1/ja~_~chrome~_~piper', 0)
      const clip0Bytes = clip0 ? Array.from(new Uint8Array(await clip0.arrayBuffer())) : null
      const videos = await store.videos()
      const usage = await store.usage()
      store.close()
      return {meta, src, subs, voice, clip0Bytes, videoIds: videos.map(v => v.id), usage}
    }, dbName)

    assert.equal(persisted.meta.title, 'First Video')
    assert.equal(persisted.src.events[0].segs[0].utf8, 'hello')
    assert.equal(persisted.subs.cues[0][2], 'สวัสดี')
    assert.equal(persisted.voice.complete, true)
    assert.deepEqual(persisted.clip0Bytes, [9, 8, 7])
    assert.equal(persisted.videoIds[0], 'vid-newest')
    assert.equal(persisted.usage, 10 + 5 * 4)

    // Real quota abort: IndexedDB aborts the transaction asynchronously with QuotaExceededError (not a synchronous throw).
    // Extension origins have unlimitedStorage, so exercise store.js on an https origin under Storage.overrideQuotaForOrigin.
    const quotaPage = await ctx.newPage()
    const quotaOrigin = 'https://redub-quota.test'
    const storeSrc = fs.readFileSync(storePath, 'utf8')
    await quotaPage.route(quotaOrigin + '/**', route => {
      if (route.request().url().endsWith('/store.js')) {
        return route.fulfill({contentType: 'application/javascript', body: storeSrc})
      }
      return route.fulfill({contentType: 'text/html', body: '<!doctype html><script src="/store.js"></script>'})
    })
    await quotaPage.goto(quotaOrigin + '/')
    const cdp = await ctx.newCDPSession(quotaPage)
    await cdp.send('Storage.overrideQuotaForOrigin', {origin: quotaOrigin, quotaSize: 64 * 1024})
    try {
      const realQuota = await quotaPage.evaluate(async () => {
        const store = await globalThis.redubStore.open('redub-real-quota')
        const voiceKey = 'vid1/ja~_~chrome~_~piper'
        const voiceBefore = {
          format: 2, voice: 'piper',
          clips: {'0': {start: 0, end: 1, text: 'สวัสดี', rows: [0, 0], via: 'piper', speed: 1}},
          done: [0], complete: true,
        }
        await store.putClip(voiceKey, 0, new Blob([new Uint8Array([1, 2, 3])], {type: 'audio/wav'}), voiceBefore)
        const usageBefore = await store.usage()
        const big = new Uint8Array(512 * 1024)
        for (let off = 0; off < big.length; off += 65536) crypto.getRandomValues(big.subarray(off, off + 65536))
        let errName = null
        try {
          await store.putClip(voiceKey, 1, new Blob([big], {type: 'audio/wav'}), {...voiceBefore, marker: 'real-quota'})
        } catch (e) {
          errName = e && e.name
        }
        const clip1 = await store.getClip(voiceKey, 1)
        const voiceAfter = await store.getVoice(voiceKey)
        const usageAfter = await store.usage()
        store.close()
        return {errName, clip1, marker: voiceAfter?.marker ?? null, usageBefore, usageAfter}
      })
      assert.equal(realQuota.errName, 'QuotaExceededError', 'real IDB quota abort must reject with QuotaExceededError')
      assert.equal(realQuota.clip1, null, 'clip must roll back on real quota abort')
      assert.equal(realQuota.marker, null, 'voice must roll back on real quota abort')
      assert.equal(realQuota.usageAfter, realQuota.usageBefore, 'usage unchanged on real quota abort')
    } finally {
      await cdp.send('Storage.overrideQuotaForOrigin', {origin: quotaOrigin})
      await cdp.detach()
      await quotaPage.close()
    }

    // versionchange: deleteDatabase while store is open closes cleanly without hanging
    const vcResult = await page.evaluate(async dbName => {
      const store = await globalThis.redubStore.open(dbName)
      await new Promise((resolve, reject) => {
        const req = indexedDB.deleteDatabase(dbName)
        req.onsuccess = () => resolve()
        req.onerror = () => reject(req.error)
        req.onblocked = () => reject(new Error('deleteDatabase was blocked — versionchange did not close db'))
      })
      return 'deleted'
    }, dbName)
    assert.equal(vcResult, 'deleted')

    // A database that closed by itself is opened again by the next call; a closed store stays closed
    const reopened = await page.evaluate(async () => {
      const open = IDBFactory.prototype.open
      let opens = 0, last
      IDBFactory.prototype.open = function (...args) {
        opens++
        const request = open.apply(this, args)
        request.addEventListener('success', () => { last = request.result })
        return request
      }
      try {
        const store = await globalThis.redubStore.open('redub-reopen')
        await store.putMeta('one', {title: 'kept'})
        last.close()
        last.onclose(new Event('close'))
        const after = await Promise.all([store.getMeta('one'), store.getMeta('one')])
        const afterClose = opens
        // closed without an event: the transaction itself is what fails
        last.close()
        const silent = await store.getMeta('one')
        const afterSilent = opens
        // versionchange: another page deletes the database
        await new Promise((resolve, reject) => {
          const request = indexedDB.deleteDatabase('redub-reopen')
          request.onsuccess = resolve
          request.onerror = request.onblocked = reject
        })
        const gone = await store.getMeta('one')
        await store.putMeta('two', {title: 'works again'})
        const two = await store.getMeta('two')
        // a failed reopen is tried again by the call after it, once for each call
        last.close()
        last.onclose(new Event('close'))
        const before = opens
        globalThis.IDBFactory.prototype.open = function () { opens++; throw new Error('disk trouble') }
        const failed = await store.getMeta('two').then(() => 'resolved', e => e.message)
        const tries = opens - before
        IDBFactory.prototype.open = open
        const recovered = await store.getMeta('two')
        store.close()
        const closed = await store.getMeta('two').then(() => 'resolved', () => 'rejected')
        return {after, afterClose, silent, afterSilent, gone, two, failed, tries, recovered, closed}
      } finally { IDBFactory.prototype.open = open }
    })
    assert.deepEqual(reopened, {after: [{title: 'kept'}, {title: 'kept'}], afterClose: 2, silent: {title: 'kept'}, afterSilent: 3,
      gone: null, two: {title: 'works again'}, failed: 'disk trouble', tries: 1, recovered: {title: 'works again'}, closed: 'rejected'})

    // Default database name ('redub') opens and round-trips cleanly
    const defaultDbOk = await page.evaluate(async () => {
      const store = await globalThis.redubStore.open()
      await store.putMeta('def1', {title: 'Default DB', at: 1})
      const m = await store.getMeta('def1')
      store.close()
      return m && m.title === 'Default DB'
    })
    assert.equal(defaultDbOk, true)

    // Keep a second v1 connection open long enough to trigger blocked, then let v2 finish.
    const migration = await page.evaluate(async () => {
      const name = 'redub-v1'
      const names = ['videos', 'sources', 'subs', 'voices', 'clips']
      const openV1 = () => new Promise((resolve, reject) => {
        const req = indexedDB.open(name, 1)
        req.onupgradeneeded = () => {
          for (const store of names) req.result.createObjectStore(store).put(store, 'sample')
        }
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
      const seed = await openV1()
      const blocker = await openV1()
      seed.close()
      let versionChange
      blocker.onversionchange = event => {
        versionChange = event.newVersion
        setTimeout(() => blocker.close(), 100)
      }
      const store = await globalThis.redubStore.open(name)
      store.close()
      return new Promise((resolve, reject) => {
        const req = indexedDB.open(name)
        req.onerror = () => reject(req.error)
        req.onsuccess = () => {
          const db = req.result
          const tx = db.transaction(names)
          const reads = names.map(store => tx.objectStore(store).get('sample'))
          tx.onabort = () => reject(tx.error)
          tx.oncomplete = () => {
            db.close()
            resolve({version: db.version, versionChange, values: reads.map(read => read.result ?? null)})
          }
        }
      })
    })
    assert.deepEqual(migration, {version: 2, versionChange: 2, values: ['videos', 'sources', null, null, null]})
    assert.deepEqual(errors, [], 'no uncaught page errors')
  } finally {
    await ctx.close()
    fs.rmSync(tmp, {recursive: true, force: true})
  }
}

;(async () => {
  await runNodeTests()
  if (process.env.CHROME) {
    await runBrowserTests()
    console.log('PASS local-store')
  } else {
    console.log('PASS local-store (memory only; browser tests skipped, CHROME not set)')
  }
})().catch(e => {
  console.error(e)
  process.exit(1)
})
