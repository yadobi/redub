// env.cjs: REDUB_* first, legacy SABAI_* only for runtime values, old sabai folders when the new ones are absent.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const env = require('./env.cjs')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'redub-env-'))
const mk = name => { const d = path.join(tmp, name); fs.mkdirSync(d, {recursive: true}); return d }
const tree = dir => {
  const out = []
  const walk = d => { for (const e of fs.readdirSync(d, {withFileTypes: true})) { const p = path.join(d, e.name); out.push(p); if (e.isDirectory()) walk(p) } }
  walk(dir); return out.sort()
}
const touch = (home, rel) => { fs.mkdirSync(path.dirname(path.join(home, rel)), {recursive: true}); fs.writeFileSync(path.join(home, rel), '') }

try {
  assert.equal(env.get('PORT', {SABAI_PORT: '1', REDUB_PORT: '2'}), '2')
  assert.equal(env.get('PORT', {SABAI_PORT: '1'}), '1')
  for (const n of ['HOSTS', 'DATA', 'LIBRARY', 'KEYS']) assert.equal(env.get(n, {['SABAI_' + n]: 'x'}), 'x', n)
  assert.equal(env.get('EDGE_FAIL', {SABAI_EDGE_FAIL: 'x'}), undefined)
  assert.equal(env.get('EDGE_FAIL', {REDUB_EDGE_FAIL: 'y'}), 'y')
  assert.equal(env.get('PORT', {REDUB_PORT: ''}), undefined, 'empty counts as unset')

  // empty home: new folders
  const h1 = mk('h1')
  assert.equal(env.dataDir({}, h1), path.join(h1, '.local/share/redub'))
  assert.equal(env.keysFile({}, h1), path.join(h1, '.config/redub/keys.env'))
  assert.equal(env.libraryDir({}, h1), path.join(h1, '.local/share/redub/library'))

  // only the old data folder
  const h2 = mk('h2'); fs.mkdirSync(path.join(h2, '.local/share/sabai'), {recursive: true})
  assert.equal(env.dataDir({}, h2), path.join(h2, '.local/share/sabai'))
  assert.equal(env.libraryDir({}, h2), path.join(h2, '.local/share/sabai/library'))

  // both: new wins
  const h3 = mk('h3'); fs.mkdirSync(path.join(h3, '.local/share/sabai'), {recursive: true}); fs.mkdirSync(path.join(h3, '.local/share/redub'), {recursive: true})
  assert.equal(env.dataDir({}, h3), path.join(h3, '.local/share/redub'))

  // keys decided apart from data
  const h4 = mk('h4'); touch(h4, '.config/sabai/keys.env'); fs.mkdirSync(path.join(h4, '.local/share/redub'), {recursive: true})
  assert.equal(env.keysFile({}, h4), path.join(h4, '.config/sabai/keys.env'))
  assert.equal(env.dataDir({}, h4), path.join(h4, '.local/share/redub'))
  touch(h4, '.config/redub/keys.env')
  assert.equal(env.keysFile({}, h4), path.join(h4, '.config/redub/keys.env'))

  // explicit env wins over everything
  assert.equal(env.dataDir({REDUB_DATA: '/d'}, h2), '/d')
  assert.equal(env.dataDir({SABAI_DATA: '/s'}, h3), '/s')
  assert.equal(env.libraryDir({REDUB_DATA: '/d'}, h2), '/d/library')
  assert.equal(env.libraryDir({SABAI_LIBRARY: '/l', REDUB_DATA: '/d'}, h2), '/l')
  assert.equal(env.keysFile({REDUB_KEYS: '/k'}, h4), '/k')

  // model cache: ~/.cache/redub, the old ~/.cache/sabai while only it exists
  assert.equal(env.cacheDir({}, h1), path.join(h1, '.cache/redub'))
  const h5 = mk('h5'); fs.mkdirSync(path.join(h5, '.cache/sabai'), {recursive: true})
  assert.equal(env.cacheDir({}, h5), path.join(h5, '.cache/sabai'))
  fs.mkdirSync(path.join(h5, '.cache/redub'), {recursive: true})
  assert.equal(env.cacheDir({}, h5), path.join(h5, '.cache/redub'))
  assert.equal(env.cacheDir({REDUB_CACHE: '/c'}, h5), '/c')

  // nothing created by any call
  const before = tree(tmp)
  for (const h of [h1, h2, h3, h4]) { env.dataDir({}, h); env.keysFile({}, h); env.libraryDir({}, h); env.cacheDir({}, h) }
  assert.deepEqual(tree(tmp), before)
  console.log('env.test: ok')
} finally { fs.rmSync(tmp, {recursive: true, force: true}) }
