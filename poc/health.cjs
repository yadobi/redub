// Tool readiness for the service's `health` action. Never rejects, never runs a model.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {readKeys} = require('./voices.cjs')
const paths = require('./env.cjs')
const features = require('./features.cjs')
const {msg, langOf} = require('./messages.cjs')
const {spawn} = require('node:child_process')

const has = file => { try { return fs.statSync(file).isFile() } catch { return false } }

// Look the program up in env.PATH ourselves (no shell, no `which`).
function find(name, env) {
  if (name.includes('/')) return has(name) ? name : null
  for (const dir of String(env.PATH || '').split(':')) {
    if (!dir) continue
    const file = path.join(dir, name)
    try { fs.accessSync(file, fs.constants.X_OK); if (fs.statSync(file).isFile()) return file } catch {}
  }
  return null
}

// Own timer + process-group kill: a grandchild holding stdout cannot stretch the wait.
function run(file, args, env, timeout) {
  return new Promise(resolve => {
    let child, done = false, out = ''
    const finish = result => { if (done) return; done = true; clearTimeout(timer); resolve(result) }
    const timer = setTimeout(() => {
      try { process.kill(-child.pid, 'SIGKILL') } catch {}
      finish({timedOut: true})
    }, timeout)
    try { child = spawn(file, args, {detached: true, stdio: ['ignore','pipe','ignore'], env}) }
    catch (error) { return finish({error}) }
    child.stdout.on('data', chunk => { if (out.length < 4096) out += chunk })
    child.on('error', error => finish({error}))
    child.on('close', code => finish({code, out}))
  })
}

async function check({env = process.env, home = os.homedir(), timeout = 20000, uiLang} = {}) {
  const sec = Math.round(timeout / 1000)
  const t = (key, params) => msg(uiLang, key, params)
  const item = (id, label, neededFor, state, detail, hint = '') => ({id, label, state, detail, hint, neededFor})
  const keysFile = paths.keysFile(env, home)

  // a program that must answer a version command
  const probe = async (id, label, neededFor, name, args, hint, firstLine = true) => {
    const file = find(name, env)
    if (!file) return item(id, label, neededFor, 'missing', t('health.missing', {name}), hint)
    const r = await run(file, args, env, timeout)
    if (r.timedOut) return item(id, label, neededFor, 'warn', t('health.slow', {sec}), hint)
    if (r.error || r.code !== 0) return item(id, label, neededFor, 'warn', t('health.failed'), hint)
    return item(id, label, neededFor, 'ok', firstLine ? r.out.split('\n')[0].trim() : t('health.ready'))
  }
  // login state cannot be read without calling the model, so only presence is reported
  const llm = (id, label, neededFor, name, hint) => {
    if (!find(name, env)) return item(id, label, neededFor, 'missing', t('health.missing', {name}), hint)
    return item(id, label, neededFor, 'unknown', t('health.noLogin'), hint)
  }
  // optional features: label, purpose and files all come from features.json
  const feature = id => {
    const f = features.get(id), label = f.label[langOf(uiLang)], need = f.for[langOf(uiLang)]
    const files = features.filesOf(id, env, home)
    if (features.ready(id, env, home)) return item(id, label, need, 'ok', path.dirname(files[0]))
    const miss = files.filter(file => !(has(file) && fs.statSync(file).size > 0)).map(file => path.basename(file))
    return item(id, label, need, 'missing', t('health.missing', {name: miss.join(', ')}), t('health.addHint', {id}))
  }

  const chrome = env.CHROME
  const tasks = [
    () => item('node', 'Node.js', t('health.all'), 'ok', process.version),
    () => probe('uv', 'uv', t('health.python'), 'uv', ['--version'], t('health.uvHint')),
    () => probe('ytdlp', 'yt-dlp', t('health.ytdlpFor'), 'uvx', ['yt-dlp', '--version'], t('health.ytdlpHint')),
    () => probe('ffmpeg', 'ffmpeg', t('health.ffmpegFor'), 'ffmpeg', ['-version'], t(process.platform === 'darwin' ? 'health.ffmpegHintMac' : 'health.ffmpegHint')),
    () => chrome && has(chrome)
      ? item('chromium', 'Chromium', t('health.chromiumFor'), 'ok', chrome)
      : item('chromium', 'Chromium', t('health.chromiumFor'), 'missing',
          chrome ? t('health.noFile', {file: chrome}) : t('health.noChrome'), t('health.chromeHint')),
    () => llm('agy', 'agy (Gemini)', t('health.agyFor'), env.REDUB_AGY || 'agy', t('health.agyHint')),
    () => llm('claude', 'Claude CLI', t('health.claudeFor'), 'claude', t('health.claudeHint')),
    () => feature('nllb'),
    () => feature('piper'),
    () => feature('demucs'),
    () => {
      // presence only: a real call would cost money, and the value never leaves this machine
      const keys = readKeys(keysFile)
      const label = t('health.openrouterLabel'), need = t('health.openrouterFor')
      return keys.OPENROUTER_API_KEY
        ? item('openrouter', label, need, 'ok', t('health.hasKey'))
        : item('openrouter', label, need, 'missing', t('health.missing', {name: 'OPENROUTER_API_KEY'}),
            t('health.keyHint', {file: keysFile}))
    },
    // the folders in use: shows when an install still reads the old sabai ones
    () => item('paths', t('health.pathsLabel'), t('health.pathsFor'), 'ok',
      t('health.paths', {data: paths.dataDir(env, home), library: paths.libraryDir(env, home), keys: keysFile})),
  ]
  const ids = ['node','uv','ytdlp','ffmpeg','chromium','agy','claude','nllb','piper','demucs','openrouter','paths']
  const items = await Promise.all(tasks.map(async (task, i) => {
    try { return await task() }
    catch { return item(ids[i], ids[i], '', 'unknown', t('health.checkFailed'), t('health.checkAgain')) }
  }))
  return {items}
}

module.exports = {check}
