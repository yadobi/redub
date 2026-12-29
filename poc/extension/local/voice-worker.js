import '../defaults.js'
import './model.js'
import './reading.js'

const model = redubVoiceModel()
const coded = code => Object.assign(new Error(), {code})
const PAUSE = 0.22   // seconds
const runtime = new URL('../runtime/', import.meta.url)

async function asset(name) {
  const response = await fetch(new URL(name, runtime))
  if (!response.ok) throw Error()
  return response
}

async function loadRuntime() {
  try {
    const [pyodide, ort, archive, stubs, words] = await Promise.all([
      import('../runtime/pyodide/pyodide.mjs'),
      import('../runtime/ort/ort.wasm.min.mjs'),
      asset('g2p.tgz').then(response => response.arrayBuffer()),
      asset('stubs.py').then(response => response.text()),
      asset('cmudict.txt').then(response => response.text()),
    ])
    // Python diagnostics can include the input phonemes. Only report sanitized failure codes.
    const py = await pyodide.loadPyodide({
      indexURL:new URL('pyodide/', runtime).href, stdout:() => {}, stderr:() => {},
    })
    py.unpackArchive(new Uint8Array(archive), 'gztar', {extractDir:'/lib/redub'})
    py.runPython(stubs)
    py.runPython(`
import json
from piper_tts.phonemize_thai import ThaiPhonemizer
from piper_tts.phoneme_ids import phonemes_to_ids
PH = ThaiPhonemizer()
`)
    ort.env.wasm.wasmPaths = new URL('ort/', runtime).href
    ort.env.wasm.numThreads = 1
    return {py, ort, reading:redubReading(words)}
  } catch {
    throw coded('runtime-missing')
  }
}

let runtimeReady, voiceReady
// plain: the text exactly as Piper reads it, without the English words and pauses of reading.js.
async function handle({action, text, noise, plain}) {
  runtimeReady ??= loadRuntime()
  const {py, ort, reading} = await runtimeReady
  voiceReady ??= model.load().then(async ({weights, config}) => {
    const session = await ort.InferenceSession.create(weights, {executionProviders:['wasm']})
    py.globals.set('PH_MAP_JSON', JSON.stringify(config.phoneme_id_map))
    py.runPython('PH_MAP = json.loads(PH_MAP_JSON)\ndel PH_MAP_JSON')
    return {session, rate:config.audio.sample_rate}
  })
  const {session, rate} = await voiceReady
  const idsOf = (text, marks = '') => {
    py.globals.set('TXT', text)
    py.globals.set('MARKS', marks)
    try {
      return JSON.parse(py.runPython('json.dumps([phonemes_to_ids(ph, PH_MAP) for ph in ([p for p in ph if p not in MARKS] for ph in PH.phonemize(TXT)) if ph])'))
    } finally { py.globals.delete('TXT') }
  }
  if (action === 'ids') return {ids:idsOf(text)}

  const say = async ids => {
    const result = await session.run({
      input:new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
      input_lengths:new ort.Tensor('int64', BigInt64Array.of(BigInt(ids.length)), [1]),
      scales:new ort.Tensor('float32', Float32Array.of(noise === 0 ? 0 : 0.5, 1, noise === 0 ? 0 : 0.333), [3]),
    })
    const output = Object.values(result)[0]
    const data = Float32Array.from(output.data)
    output.dispose()
    return data
  }
  const louder = (data, peak) => peak < 1e-8 ? new Float32Array(data.length) : data.map(sample => sample / peak)
  const peakOf = data => data.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0)
  const chunks = []
  if (plain) {
    for (const ids of idsOf(text)) {
      const data = await say(ids)
      chunks.push(louder(data, peakOf(data)))
    }
  } else {
    const parts = []
    for (const part of reading.parts(text)) for (const ids of idsOf(part, reading.MARK)) parts.push(await say(ids))
    // One loudness for the whole sentence. The voice leaves a silence of its own at both ends of a part.
    const peak = Math.max(0, ...parts.map(peakOf)), quiet = peak * 0.02
    for (const data of parts) {
      const first = data.findIndex(sample => Math.abs(sample) > quiet), last = data.findLastIndex(sample => Math.abs(sample) > quiet)
      if (first < 0) continue
      if (chunks.length) chunks.push(new Float32Array(Math.round(rate * PAUSE)))
      chunks.push(louder(data.subarray(Math.max(0, first - Math.round(rate * 0.03)), last + Math.round(rate * 0.06)), peak))
    }
  }
  const pcm = new Float32Array(chunks.reduce((length, chunk) => length + chunk.length, 0))
  let offset = 0
  for (const chunk of chunks) {
    pcm.set(chunk, offset)
    offset += chunk.length
  }
  return {pcm, rate}
}

let queue = Promise.resolve()
self.onmessage = ({data}) => {
  queue = queue.then(async () => {
    try {
      const result = await handle(data)
      self.postMessage(result, result.pcm ? [result.pcm.buffer] : [])
    } catch (error) {
      const code = ['runtime-missing', 'voice-missing'].includes(error?.code) ? error.code : 'local-error'
      self.postMessage({failure:{code}})
    }
  })
}
