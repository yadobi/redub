const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const {spawnSync} = require('node:child_process')
const {pathToFileURL} = require('node:url')

const runtime = path.join(__dirname, 'extension', 'runtime')

async function main() {
  if (!fs.existsSync(runtime)) {
    console.log('SKIP runtime (npm run runtime)')
    return
  }

  const files = [
    'pyodide/pyodide.mjs', 'pyodide/pyodide.asm.mjs', 'pyodide/pyodide.asm.wasm',
    'pyodide/python_stdlib.zip', 'pyodide/pyodide-lock.json',
    'ort/ort.wasm.min.mjs', 'ort/ort-wasm-simd-threaded.mjs', 'ort/ort-wasm-simd-threaded.wasm',
    'cmudict.txt', 'g2p.tgz', 'stubs.py', 'LICENSES.txt',
  ]
  for (const file of files) {
    const stat = fs.statSync(path.join(runtime, file), {throwIfNoEntry: false})
    assert(stat?.isFile() && stat.size > 0, 'missing or empty runtime file: ' + file)
  }
  const size = dir => fs.readdirSync(dir, {withFileTypes: true}).reduce((total, entry) => {
    const file = path.join(dir, entry.name)
    return total + (entry.isDirectory() ? size(file) : fs.statSync(file).size)
  }, 0)
  assert(size(runtime) < 40_000_000, 'runtime must be under 40 MB')

  const notices = fs.readFileSync(path.join(runtime, 'LICENSES.txt'), 'utf8')
  for (const part of ['CPython 3.14.2', 'HACL*', 'Expat 2.7.3', 'zlib 1.3.1', 'bzip2 1.0.6', 'XZ Utils 5.2.2', 'Zstandard 1.5.7',
    'divsufsort', 'SQLite 3.39.0', 'libffi', 'hiwire', 'libmpdec', 'mimalloc', 'stackframe', 'LLVM', 'CMU Pronouncing Dictionary', 'What is not certain:'])
    assert(notices.includes(part), 'LICENSES.txt names ' + part)
  assert.doesNotMatch(fs.readFileSync(path.join(runtime, 'pyodide', 'pyodide.mjs'), 'utf8'), /jsdelivr|https?:/, 'no address outside the package')
  stopsWithoutNotices()

  const {loadPyodide} = await import(pathToFileURL(path.join(runtime, 'pyodide', 'pyodide.mjs')).href)
  const py = await loadPyodide()
  const archive = new Uint8Array(fs.readFileSync(path.join(runtime, 'g2p.tgz')))
  py.unpackArchive(archive, 'gztar', {extractDir: '/lib/redub'})
  py.runPython(fs.readFileSync(path.join(runtime, 'stubs.py'), 'utf8'))
  py.runPython(`
import json
from piper_tts.phonemize_thai import ThaiPhonemizer
phonemizer = ThaiPhonemizer()
`)
  const samples = require('./fixtures/g2p.json')
  assert.equal(samples.length, 6)
  for (const {text, phonemes} of samples) {
    py.globals.set('sample', text)
    const actual = JSON.parse(py.runPython('json.dumps(phonemizer.phonemize(sample))'))
    assert.deepEqual(actual, phonemes, text)
  }
  // English words spelled in Thai: the voice knows every one of them
  const dictionary = fs.readFileSync(path.join(runtime, 'cmudict.txt'), 'utf8')
  const reading = require('./extension/local/reading.js')(dictionary)
  const english = dictionary.trim().split('\n').map(line => line.split(' ')[0])
  assert(english.length > 100_000)
  py.globals.set('sample', JSON.stringify(english.filter((_, i) => i % 390 === 0).map(reading.word)))
  assert.deepEqual(JSON.parse(py.runPython(`
import logging
dropped = []
class Dropped(logging.Handler):
    def emit(self, record): dropped.append(record.getMessage())
logging.getLogger('piper_tts.phonemize_thai').addHandler(Dropped())
logging.getLogger('piper_tts.phonemize_thai').propagate = False
silent = [word for word in json.loads(sample) if not phonemizer.phonemize(word)]
json.dumps(silent + dropped)
`)), [])
  // and says the common ones right: a spelling that looks right can be read as another word
  const said = {trump:'ta2ram1', product:'proː1dak2', project:'proː1ceːk2', problem:'proː1bleːm1', provide:'proː1waj1', process:'proː1seːt3',
    country:'kʰan1triː1', industry:'ʔin1dat2triː1', trust:'ta2rat2', control:'kʰɔːn1troːn1', making:'meː1kiŋ1', meeting:'miː1tiŋ1',
    sharing:'cʰeː1riŋ1', gaming:'keːm1miŋ1', play:'pʰleː1', display:'di2sa2pʰleː3', ratings:'reː1tiŋ1', agent:'ʔeː1ceːn1', docker:'dɔk2kɤː1', service:'sɤː1wit4', model:'moː1deːn1',
    google:'kuː1kɤːn1', iphone:'ʔaj1foːn1', computer:'kʰɔːm1pʰiw1tɤː3'}
  py.globals.set('sample', JSON.stringify(Object.keys(said).map(reading.word)))
  const heard = JSON.parse(py.runPython("json.dumps([''.join(sum(phonemizer.phonemize(word), [])).replace(';', '') for word in json.loads(sample)])"))
  assert.deepEqual(Object.fromEntries(Object.keys(said).map((word, i) => [word, heard[i]])), said)
  console.log('PASS runtime')
}

// The build refuses to go on without the text of every notice, or when the CDN address is not where it was.
function stopsWithoutNotices() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redub-runtime-'))
  try {
    fs.copyFileSync(path.join(__dirname, 'runtime.cjs'), path.join(dir, 'runtime.cjs'))
    fs.cpSync(path.join(__dirname, 'runtime-src'), path.join(dir, 'runtime-src'), {recursive: true})
    fs.mkdirSync(path.join(dir, 'extension'))
    fs.mkdirSync(path.join(dir, 'node_modules'))
    for (const name of ['pyodide', 'onnxruntime-web'])
      fs.symlinkSync(path.join(__dirname, 'node_modules', name), path.join(dir, 'node_modules', name))
    const build = () => spawnSync(process.execPath, ['runtime.cjs'], {cwd: dir, encoding: 'utf8'})
    const stopped = (result, why, message) => {
      assert.notEqual(result.status, 0, message)
      assert.match(result.stderr, why, message)
      assert.deepEqual(fs.readdirSync(path.join(dir, 'extension')), [], message + ': nothing is left behind')
    }
    for (const file of fs.readdirSync(path.join(dir, 'runtime-src')).filter(file => file !== 'stubs.py')) {
      const source = path.join(dir, 'runtime-src', file), text = fs.readFileSync(source)
      fs.writeFileSync(source, ' \n')
      stopped(build(), new RegExp('Empty license notice: ' + file.replaceAll('.', '\\.')), 'empty ' + file)
      fs.rmSync(source)
      stopped(build(), new RegExp('No such file.*' + file.replaceAll('.', '\\.')), 'missing ' + file)
      fs.writeFileSync(source, text)
    }
    fs.rmSync(path.join(dir, 'node_modules', 'pyodide'))
    fs.cpSync(path.join(__dirname, 'node_modules', 'pyodide'), path.join(dir, 'node_modules', 'pyodide'), {recursive: true})
    const loader = path.join(dir, 'node_modules', 'pyodide', 'pyodide.mjs')
    fs.writeFileSync(loader, fs.readFileSync(loader, 'utf8').replace('cdn.jsdelivr.net/pyodide', 'cdn.jsdelivr.net/other'))
    stopped(build(), /Expected one CDN address in pyodide\.mjs, found 0/, 'changed CDN address')
  } finally {
    fs.rmSync(dir, {recursive: true, force: true})
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
