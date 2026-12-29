// features.json / features.cjs: the one list of optional features and whether their files are there.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const {list, get, filesOf, ready, sizeOf} = require('./features.cjs')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'redub-features-'))
const env = {REDUB_CACHE: tmp}
const put = (rel, body = 'x') => { const f = path.join(tmp, rel); fs.mkdirSync(path.dirname(f), {recursive: true}); fs.writeFileSync(f, body) }
try {
  assert.deepEqual(list().map(f => f.id), ['piper','nllb','demucs','whisper'])
  for (const f of list()) {
    for (const k of ['label','for']) assert(f[k].th && f[k].en, f.id + ' ' + k)
    if (f.base) assert.equal(new Set(f.files.map(n => path.basename(n))).size, f.files.length, 'basenames ' + f.id)
  }
  assert.equal(get('piper').mb, 61)
  assert.equal(get('nope'), undefined)

  const [onnx, json] = ['th_TH-tsync2-medium.onnx','th_TH-tsync2-medium.onnx.json']
  assert.deepEqual(filesOf('piper', env), [path.join(tmp, onnx), path.join(tmp, json)])
  assert.equal(ready('piper', env), false, 'empty')
  put(onnx + '.part'); put(json)
  assert.equal(ready('piper', env), false, 'only .part')
  put(onnx, '')
  assert.equal(ready('piper', env), false, 'size 0')
  put(onnx, 'abc')
  assert.equal(ready('piper', env), true)
  assert.equal(sizeOf('piper', env), 4)

  const pattern = path.join(tmp, 'torch/hub/checkpoints/955717e8-*.th')
  assert.deepEqual(filesOf('demucs', env), [pattern], 'nothing found: the pattern itself')
  assert.equal(ready('demucs', env), false)
  assert.equal(sizeOf('demucs', env), 0)
  put('torch/hub/checkpoints/955717e8-abcdef.th.part')
  assert.equal(ready('demucs', env), false)
  put('torch/hub/checkpoints/955717e8-abcdef.th')
  assert.equal(ready('demucs', env), true)
  assert.deepEqual(filesOf('demucs', env), [path.join(tmp, 'torch/hub/checkpoints/955717e8-abcdef.th')])
  console.log('PASS features')
} finally { fs.rmSync(tmp, {recursive: true, force: true}) }
