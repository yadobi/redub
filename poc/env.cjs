// One place for env and default paths. REDUB_* first; the old SABAI_* names only for values a running install uses.
// Default folders fall back to the old sabai ones when the new ones do not exist yet. Never creates anything.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const LEGACY = ['PORT', 'HOSTS', 'DATA', 'LIBRARY', 'KEYS']
const set = v => v !== undefined && v !== ''

function get(name, env = process.env) {
  if (set(env['REDUB_' + name])) return env['REDUB_' + name]
  if (LEGACY.includes(name) && set(env['SABAI_' + name])) return env['SABAI_' + name]
  return undefined
}

const fallback = (fresh, old) => !fs.existsSync(fresh) && fs.existsSync(old) ? old : fresh

const dataDir = (env = process.env, home = os.homedir()) =>
  get('DATA', env) || fallback(path.join(home, '.local/share/redub'), path.join(home, '.local/share/sabai'))
const keysFile = (env = process.env, home = os.homedir()) =>
  get('KEYS', env) || fallback(path.join(home, '.config/redub/keys.env'), path.join(home, '.config/sabai/keys.env'))
const libraryDir = (env = process.env, home = os.homedir()) =>
  get('LIBRARY', env) || path.join(dataDir(env, home), 'library')

// models (Piper, Whisper, NLLB) and the service log
const cacheDir = (env = process.env, home = os.homedir()) =>
  get('CACHE', env) || fallback(path.join(home, '.cache/redub'), path.join(home, '.cache/sabai'))

module.exports = {LEGACY, get, dataDir, keysFile, libraryDir, cacheDir}
