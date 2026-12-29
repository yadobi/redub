const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')

const fixture = require('./fixtures/local-core.json')
const lib = require('./library.cjs')

const corePath = path.join(__dirname, 'extension', 'local', 'core.js')
const globalsBefore = new Set(Object.getOwnPropertyNames(globalThis))
const core = require(corePath)
const globalsAfter = new Set(Object.getOwnPropertyNames(globalThis))
const leakedInNode = [...globalsAfter].filter(k => !globalsBefore.has(k))
assert.deepEqual(leakedInNode, [], 'core.js must not leak globals when required in Node')

// Classic browser script loading: sets globalThis.redubCore and leaks no other global names.
{
  const sandbox = {}
  sandbox.globalThis = sandbox
  vm.runInNewContext(fs.readFileSync(corePath, 'utf8'), sandbox, {filename: 'core.js'})
  const added = Object.keys(sandbox).filter(k => k !== 'globalThis')
  assert.deepEqual(added, ['redubCore'], 'classic script must only set globalThis.redubCore')
  const expectedApi = [
    'readSource', 'split', 'overlapping', 'relines', 'windowCues', 'sentenceGroups', 'spanCue', 'slots',
    'validClips', 'covered', 'ready', 'listItems',
  ]
  for (const fn of expectedApi) {
    assert.equal(typeof sandbox.redubCore[fn], 'function', `missing browser export: ${fn}`)
    assert.equal(typeof core[fn], 'function', `missing Node export: ${fn}`)
  }
}

// --- Fixture parity with real Python functions ----------------------------------------------
for (const c of fixture.readSource) {
  assert.deepEqual(core.readSource(c.input), c.expected, `readSource: ${c.name}`)
}
for (const c of fixture.split) {
  assert.deepEqual(core.split(c.rows, c.size, c.least), c.expected, `split: ${c.name}`)
}
for (const c of fixture.overlapping) {
  assert.deepEqual(core.overlapping(c.bounds, c.rows, c.from, c.to), c.expected, `overlapping: ${c.name}`)
}
for (const c of fixture.windowCues) {
  assert.deepEqual(core.windowCues(c.rows, c.first, c.translated), c.expected, `windowCues: ${c.name}`)
}
for (const c of fixture.slots) {
  assert.deepEqual(core.slots(c.cues, c.nextStart), c.expected, `slots: ${c.name}`)
}

// --- Parity with library.cjs on format 2 data written to a temp dir -------------------------
function writeVoiceForLib(dir, voice) {
  fs.mkdirSync(dir, {recursive: true})
  const clips = {}
  for (const [row, clip] of Object.entries(voice.clips || {})) {
    clips[row] = {...clip, textHash: lib.textHash(clip.text)}
    fs.writeFileSync(path.join(dir, `r${row}.mp3`), 'audio')
  }
  const copy = {...voice, clips}
  lib.writeJsonAtomic(path.join(dir, 'voice.json'), copy)
  return copy
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'redub-local-core-'))
try {
  const rows = [
    [0, 2, 'hello'],
    [2, 4, 'world'],
    [4, 6, '[music]'],
    [10, 12, 'part two'],
    [12, 14, 'end'],
  ]
  const subsPartial = {
    format: 2,
    created: '2026-12-28T01:00:00Z',
    provider: 'chrome',
    model: '_',
    rows,
    cues: [
      [0, 2, 'สวัสดี', 0],
      [2, 4, 'โลก', 1],
      [10, 12, 'ตอนสอง', 3],
      [12, 14, 'จบ', 4],
    ],
    bounds: [[0, 2], [3, 4]],
    windows: [0],
    complete: false,
  }

  // Sub mode covered & ready
  assert.deepEqual(core.covered(subsPartial, null), lib.covered(subsPartial, null, null))
  assert.deepEqual(core.covered(subsPartial, null), [[0, 10]])
  assert.equal(core.ready(subsPartial, null, [0]), true)
  assert.equal(core.ready(subsPartial, null, [1]), false)
  assert.equal(core.ready(subsPartial, null), false)

  // Dub mode: clip 0 matches, clip 1 has stale text (does not match current subs)
  const voiceStale = {
    format: 2,
    voice: 'piper',
    clips: {
      '0': {start: 0, end: 1.8, text: 'สวัสดี', rows: [0, 0], via: 'main', speed: 1.25},
      '1': {start: 2, end: 3.9, text: 'ข้อความเก่า', rows: [1, 1], via: 'main', speed: 1},
    },
    done: [0],
    complete: false,
  }
  const dirStale = path.join(tmp, 'v-stale')
  const libVoiceStale = writeVoiceForLib(dirStale, voiceStale)

  assert.deepEqual(core.covered(subsPartial, voiceStale), lib.covered(subsPartial, libVoiceStale, dirStale))
  assert.deepEqual(core.covered(subsPartial, voiceStale), [[0, 2], [4, 10]])

  const pickShared = cs => cs.map(({row, start, end, text}) => ({row, start, end, text}))
  assert.deepEqual(pickShared(core.validClips(subsPartial, voiceStale)), pickShared(lib.validClips(subsPartial, libVoiceStale, dirStale)))
  assert.deepEqual(core.validClips(subsPartial, voiceStale), [
    {row: 0, start: 0, end: 1.8, text: 'สวัสดี', speed: 1.25},
  ])
  assert.equal(core.ready(subsPartial, voiceStale, [0]), lib.voice2Ready(subsPartial, libVoiceStale, dirStale, [0]))
  assert.equal(core.ready(subsPartial, voiceStale, [0]), false)

  // Fix clip 1 text -> window 0 is now fully covered and ready
  const voiceWin0 = {
    ...voiceStale,
    clips: {
      ...voiceStale.clips,
      '1': {start: 2, end: 3.9, text: 'โลก', rows: [1, 1], via: 'main', speed: 1},
    },
  }
  const dirWin0 = path.join(tmp, 'v-win0')
  const libVoiceWin0 = writeVoiceForLib(dirWin0, voiceWin0)

  assert.deepEqual(core.covered(subsPartial, voiceWin0), lib.covered(subsPartial, libVoiceWin0, dirWin0))
  assert.deepEqual(core.covered(subsPartial, voiceWin0), [[0, 10]])
  assert.deepEqual(pickShared(core.validClips(subsPartial, voiceWin0)), pickShared(lib.validClips(subsPartial, libVoiceWin0, dirWin0)))
  assert.equal(core.ready(subsPartial, voiceWin0, [0]), lib.voice2Ready(subsPartial, libVoiceWin0, dirWin0, [0]))
  assert.equal(core.ready(subsPartial, voiceWin0, [0]), true)
  assert.equal(core.ready(subsPartial, voiceWin0), lib.voice2Ready(subsPartial, libVoiceWin0, dirWin0))
  assert.equal(core.ready(subsPartial, voiceWin0), false)

  // Changed subtitle text invalidates its clip
  const subsEdited = {
    ...subsPartial,
    cues: subsPartial.cues.map(c => c[3] === 0 ? [c[0], c[1], 'สวัสดีครับ', c[3]] : c),
  }
  assert.deepEqual(core.validClips(subsEdited, voiceWin0).map(c => c.row), [1])
  assert.deepEqual(core.covered(subsEdited, voiceWin0), [[2, 10]])
  assert.equal(core.ready(subsEdited, voiceWin0, [0]), false)

  // Silent clip: counts as covered and ready, but is NOT in validClips
  const subsComplete = {...subsPartial, windows: [0, 3], complete: true}
  const voiceWithSilent = {
    format: 2,
    voice: 'piper',
    clips: {
      '0': {start: 0, end: 1.8, text: 'สวัสดี', rows: [0, 0], via: 'main', speed: 1},
      '1': {start: 2, end: 4, text: 'โลก', rows: [1, 1], via: 'main', speed: 1, silent: true},
      '3': {start: 10, end: 11.5, text: 'ตอนสอง', rows: [3, 3], via: 'main', speed: 1.4},
      '4': {start: 12, end: 13.5, text: 'จบ', rows: [4, 4], via: 'main', speed: 1},
    },
    done: [0, 3],
    complete: true,
  }
  assert.deepEqual(core.validClips(subsComplete, voiceWithSilent).map(c => c.row), [0, 3, 4])
  assert.deepEqual(core.covered(subsComplete, voiceWithSilent), [[0, 14]])
  assert.equal(core.ready(subsComplete, voiceWithSilent), true)
  // Changing text of the silent line invalidates it too
  const subsSilentEdited = {
    ...subsComplete,
    cues: subsComplete.cues.map(c => c[3] === 1 ? [c[0], c[1], 'โลกใหม่', c[3]] : c),
  }
  assert.deepEqual(core.covered(subsSilentEdited, voiceWithSilent), [[0, 2], [4, 14]])
  assert.equal(core.ready(subsSilentEdited, voiceWithSilent), false)

  // listItems: complete, partial, stale, sorting by created desc, track decoding
  const subsOlder = {
    ...subsPartial,
    created: '2026-12-27T00:00:00Z',
    windows: [0],
    complete: false,
  }
  const subsNewer = {
    ...subsComplete,
    created: '2026-12-28T05:00:00Z',
  }
  const items = core.listItems({
    subs: [
      {key: 'vid1/en~a.en~chrome~_', value: subsOlder},
      {key: 'vid1/ja~_~chrome~_', value: subsNewer},
    ],
    voices: [
      {key: 'vid1/en~a.en~chrome~_~piper', value: voiceWin0},
      {key: 'vid1/ja~_~chrome~_~piper', value: voiceWithSilent},
    ],
  })
  assert.equal(items.length, 2)
  assert.deepEqual(items[0], {
    lang: 'ja',
    track: '',
    provider: 'chrome',
    model: '_',
    created: '2026-12-28T05:00:00Z',
    lines: 4,
    voices: ['piper'],
    staleVoices: [],
    partialVoices: [],
    rangeVoices: [],
  })
  assert.deepEqual(items[1], {
    lang: 'en',
    track: 'a.en',
    provider: 'chrome',
    model: '_',
    created: '2026-12-27T00:00:00Z',
    lines: 4,
    voices: [],
    staleVoices: [],
    partialVoices: [],
    rangeVoices: [{voice: 'piper', covered: [[0, 10]]}],
  })
  // Multi-row clip parity with library.cjs
  const voiceMulti = {
    format: 2,
    voice: 'piper',
    clips: {
      '0': {start: 0, end: 3.9, text: 'สวัสดี โลก', rows: [0, 1], via: 'main', speed: 1.1},
    },
    done: [0],
    complete: false,
  }
  const dirMulti = path.join(tmp, 'v-multi')
  const libVoiceMulti = writeVoiceForLib(dirMulti, voiceMulti)
  assert.deepEqual(core.covered(subsPartial, voiceMulti), lib.covered(subsPartial, libVoiceMulti, dirMulti))
  assert.deepEqual(pickShared(core.validClips(subsPartial, voiceMulti)), pickShared(lib.validClips(subsPartial, libVoiceMulti, dirMulti)))
  assert.equal(core.ready(subsPartial, voiceMulti, [0]), lib.voice2Ready(subsPartial, libVoiceMulti, dirMulti, [0]))

  // Stale complete voice in listItems: changed subtitle text moves it out of voices into rangeVoices
  const itemsStale = core.listItems({
    subs: {'vid1/ja~_~chrome~_': subsSilentEdited},
    voices: {'vid1/ja~_~chrome~_~piper': voiceWithSilent},
  })
  assert.deepEqual(itemsStale[0].voices, [])
  assert.deepEqual(itemsStale[0].partialVoices, [])
  assert.deepEqual(itemsStale[0].rangeVoices, [{voice: 'piper', covered: [[0, 2], [4, 14]]}])

  // listItems partialVoices (complete voice with any via:'piper' clip) and staleVoices (format != 2)
  const voiceWithPiper = {
    ...voiceWithSilent,
    clips: {
      ...voiceWithSilent.clips,
      '0': {...voiceWithSilent.clips['0'], via: 'piper'},
    },
  }
  const itemsPartialAndStale = core.listItems({
    subs: {
      'vid1/ja~_~chrome~_': subsComplete,
      'vid1/en~_~chrome~_': {...subsComplete, format: 1},
    },
    voices: {
      'vid1/ja~_~chrome~_~piper': voiceWithPiper,
      'vid1/ja~_~chrome~_~oldvoice': {format: 1, complete: true, clips: {}},
      'vid1/en~_~chrome~_~piper': voiceWithSilent,
    },
  })
  const jaItem = itemsPartialAndStale.find(i => i.lang === 'ja')
  assert.deepEqual(jaItem.voices, ['piper'])
  assert.deepEqual(jaItem.partialVoices, ['piper'])
  assert.deepEqual(jaItem.staleVoices, ['oldvoice'])
  assert.deepEqual(jaItem.rangeVoices, [])
  const enItem = itemsPartialAndStale.find(i => i.lang === 'en')
  assert.deepEqual(enItem.voices, [])
  assert.deepEqual(enItem.partialVoices, [])
  assert.deepEqual(enItem.staleVoices, ['piper'])
  assert.deepEqual(enItem.rangeVoices, [])
} finally {
  fs.rmSync(tmp, {recursive: true, force: true})
}

// --- A four-hour clip: every cue is read a fixed number of times, however long the clip ---------
{
  const long = n => {
    let reads = 0
    const rows = Array.from({length: n}, (_, i) => [i * 2.5, i * 2.5 + 2.4, 'line ' + i])
    const cues = rows.map(([a, b], i) => new Proxy([a, b, 'บรรทัด ' + i, i], {get(cue, key) { reads++; return cue[key] }}))
    const bounds = core.split(rows)
    const windows = bounds.map(b => b[0])
    const clips = Object.fromEntries(rows.map(([a, b], i) =>
      [i, {start: a, end: b, text: 'บรรทัด ' + i, rows: [i, i], via: 'piper', speed: 1}]))
    const subs = {format: 2, created: '', rows, cues, bounds, windows, complete: true}
    const voice = {format: 2, voice: 'piper', clips, done: windows, complete: true}
    assert.equal(core.ready(subs, voice), true)
    assert.equal(core.covered(subs, voice).length, 1)
    assert.equal(core.validClips(subs, voice).length, n)
    return reads / n
  }
  const hour = long(1440), four = long(5760)
  assert(four < hour * 1.5, `reads per cue grow with the clip: ${hour} for one hour, ${four} for four`)
}

for (const {name, cues, rows, expected} of fixture.sentenceGroups) {
  assert.deepEqual(core.sentenceGroups(cues, rows), expected, name)
}
for (const {name, rows, expected} of fixture.relines) {
  const before = JSON.stringify(rows)
  assert.deepEqual(core.relines(rows), expected, `relines: ${name}`)
  assert.equal(JSON.stringify(rows), before, 'the captions are left as they were')
}
for (const {name, cues, rows, expected} of fixture.sentenceGroups2) {
  assert.deepEqual(core.sentenceGroups(cues, rows, core.LINES), expected, `groups of new lines: ${name}`)
}

{
  const rows = [[0, 1, 'first'], [2, 3, 'done。'], [4, 6.5, 'next'], [6, 7, 'last'], [8, 9, 'end']]
  assert.deepEqual(core.sentenceGroups([[0, 4, 'ไทย', 0, 1], [4, 6, 'ต่อ', 2]], rows), [[0, 0], [1, 1]])
  assert.deepEqual(core.sentenceGroups([[0, 1, 'ไทย', 0], [1.6, 3, 'ต่อ', 1]], rows), [[0, 0], [1, 1]]) // 1.6 - 1 is over .6, as in Python
  assert.deepEqual(core.spanCue(rows, 0, 2, ' ไทย '), [0, 6, 'ไทย', 0, 2])
  assert.deepEqual(core.spanCue([[0.0625, 0.1, 'first']], 0, 0, 'ไทย'), [0.062, 1.363, 'ไทย', 0, 0])
  assert.equal(core.spanCue(rows, 0, 2, 'English'), null)
  assert.equal(core.spanCue([[0, 0.1, 'a'], [0.2, 1, 'b']], 0, 0, 'ไทย'), null)

  const cues = [[0, 6, 'ไทย', 0, 2], [6, 9, 'ต่อ', 3, 4]]
  const subs = {format: 2, rows, bounds: [[0, 4]], windows: [0], cues, complete: true}
  const voice = {format: 2, done: [0], complete: true, clips: {}}
  assert.deepEqual(core.covered(subs, voice), [])
  assert.equal(core.ready(subs, voice), false)
  assert.deepEqual(core.listItems({
    subs: {'ja~_~chrome~_': subs},
    voices: {'ja~_~chrome~_~piper': voice},
  })[0].rangeVoices, [])
  voice.clips[0] = {rows: [0, 0], start: 0, end: 6, text: 'ไทย'}
  assert.deepEqual(core.validClips(subs, voice), [])
  voice.clips[0].rows = [0, 2]
  assert.deepEqual(core.covered(subs, voice), [[0, 6]])
  assert.equal(core.ready(subs, voice), false)
  voice.clips[3] = {rows: [3, 4], start: 6, end: 9, text: 'ต่อ'}
  assert.equal(core.ready(subs, voice), true)
  assert.deepEqual(core.validClips(subs, voice).map(c => c.row), [0, 3])
}

console.log('PASS local-core')
