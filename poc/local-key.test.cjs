const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const {execFileSync} = require('node:child_process')
const {chromium} = require('playwright-core')

async function browserSuite() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'redub-key-'))
  let context
  try {
    const extension = path.join(temp, 'extension')
    fs.mkdirSync(extension)
    fs.copyFileSync('extension/local/key.js', path.join(extension, 'key.js'))
    fs.writeFileSync(path.join(extension, 'manifest.json'), JSON.stringify({
      manifest_version: 3, name: 'Redub key test', version: '1',
      background: {service_worker: 'worker.js'},
      content_scripts: [{matches: ['https://video.test/*'], js: ['probe.js']}],
    }))
    fs.writeFileSync(path.join(extension, 'worker.js'), '')
    fs.writeFileSync(path.join(extension, 'page.html'), '<script src="key.js"></script>')
    fs.writeFileSync(path.join(extension, 'probe.js'), `
      indexedDB.databases().then(dbs => {
        document.documentElement.dataset.hasSecrets = String(dbs.some(db => db.name === 'redub-secrets'))
      })
    `)
    context = await chromium.launchPersistentContext(path.join(temp, 'profile'), {
      executablePath: process.env.CHROME,
      channel: 'chromium',
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, require('./testlib.cjs').OFFLINE],
    })
    await context.route('https://video.test/watch', route =>
      route.fulfill({contentType: 'text/html', body: '<title>Video fixture</title>'}))
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker')
    const url = new URL('page.html', worker.url()).href
    const first = await context.newPage()
    await first.goto(url)
    assert.equal(await first.evaluate(async () => (await redubKey.get()) === null && !(await redubKey.ready())), true)
    assert.equal(await first.evaluate(async () => {
      try { await redubKey.set('invalid') } catch (e) { return e.code === 'invalid-key' }
      return false
    }), true)
    await first.evaluate(() => redubKey.set('sk-or-' + 'test'.repeat(5)))
    const second = await context.newPage()
    await second.goto(url)
    assert.equal(await second.evaluate(async () =>
      await redubKey.ready() && (await redubKey.get()) === 'sk-or-' + 'test'.repeat(5)), true)
    const video = await context.newPage()
    await video.goto('https://video.test/watch')
    await video.waitForSelector('html[data-has-secrets="false"]', {state: 'attached'})
    await second.evaluate(() => redubKey.remove())
    assert.equal(await first.evaluate(async () => (await redubKey.get()) === null && !(await redubKey.ready())), true)
  } finally {
    try { await context?.close() } finally { fs.rmSync(temp, {recursive: true, force: true}) }
  }
}

async function main() {
  if (process.env.CHROME) await browserSuite()
  else console.log('local-key browser checks skipped (CHROME not set)')

  for (const [event, code] of [['onblocked', 'key-store-blocked'], ['onerror', 'key-store-unavailable']]) {
    const request = {}
    const sandbox = {indexedDB: {open: () => request}}
    vm.runInNewContext(fs.readFileSync('extension/local/key.js', 'utf8'), sandbox)
    const pending = sandbox.redubKey.set('sk-or-' + 'test'.repeat(5))
    request[event]()
    await assert.rejects(pending, {code, message: code})
  }

  const source = fs.readFileSync('extension/local/paid-data.js', 'utf8')
  assert.equal(source, execFileSync(process.execPath, ['paid-data.cjs'], {encoding: 'utf8'}))
  assert.match(source, /หญิง/)
  assert.doesNotMatch(source, /\\u0e/i)
  const sandbox = {}
  vm.runInNewContext(source, sandbox)
  const {voices, clipChars} = require('./voices.json')
  const expected = voices.filter(v => v.provider === 'openrouter')
    .map(({id, model, voice, label, gender}) => ({id, model, voice, label, gender}))
  assert.deepEqual(JSON.parse(JSON.stringify(sandbox.REDUB_PAID.voices)), expected)
  assert.match(expected[0].id, /^gemini-lite-/)
  assert.equal(sandbox.REDUB_PAID.clipChars, clipChars)
  const references = fs.readdirSync('extension', {recursive: true})
    .filter(file => !file.startsWith('runtime/') && /\.(html|js|json)$/.test(file))
    .filter(file => /local\/key\.js|redubKey\b/.test(fs.readFileSync(path.join('extension', file), 'utf8')))
    .sort()
  // the two pages that load it, and the scripts of those pages; never the worker or a content script
  assert.deepEqual(references, ['local/key.js', 'local/offscreen.js', 'local/openrouter.js', 'offscreen.html', 'options.html', 'options.js'])
  assert.match(fs.readFileSync('extension/offscreen.html', 'utf8'), /src="local\/paid-data\.js"/)
  console.log('local-key ok')
}

main().catch(error => { console.error(error); process.exitCode = 1 })
