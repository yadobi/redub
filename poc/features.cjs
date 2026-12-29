// The one list of optional features (features.json) and whether their files are there. Never creates anything.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const paths = require('./env.cjs')
const FEATURES = require('./features.json')

const get = id => Object.hasOwn(FEATURES, id) ? {id, ...FEATURES[id]} : undefined
const list = () => Object.keys(FEATURES).map(get)
const size = file => { try { const s = fs.statSync(file); return s.isFile() ? s.size : 0 } catch { return 0 } }

// `*` is allowed in the file name only; a pattern with no match stays as it is.
function expand(file) {
  const name = path.basename(file), dir = path.dirname(file)
  if (!name.includes('*')) return [file]
  const re = RegExp('^' + name.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$')
  let found = []
  try { found = fs.readdirSync(dir).filter(n => re.test(n)).sort() } catch {}
  return found.length ? found.map(n => path.join(dir, n)) : [file]
}

function filesOf(id, env = process.env, home = os.homedir()) {
  const cache = paths.cacheDir(env, home)
  return get(id).files.flatMap(f => expand(path.join(cache, f)))
}
const ready = (id, env, home) => filesOf(id, env, home).every(f => size(f) > 0)
const sizeOf = (id, env, home) => filesOf(id, env, home).reduce((sum, f) => sum + size(f), 0)

module.exports = {list, get, filesOf, ready, sizeOf}
