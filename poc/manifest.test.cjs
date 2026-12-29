// The extension source is publishable: no owner host anywhere, names from _locales, key kept for the service origin.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const ext = path.join(__dirname, 'extension')
const TEXT = /\.(js|json|html|css|txt|md|vtt|svg)$/i
const walk = d => fs.readdirSync(d, {withFileTypes: true}).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])
for (const f of walk(ext).filter(f => TEXT.test(f)))
  assert(!/host\.example\.net/i.test(fs.readFileSync(f, 'utf8')), 'owner host in ' + path.relative(__dirname, f))

const manifest = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'))
assert(typeof manifest.key === 'string' && manifest.key.length > 100, 'key kept (service.cjs derives the allowed origin from it)')
assert.equal(manifest.default_locale, 'en')
assert.deepEqual(manifest.host_permissions, ['http://127.0.0.1/*', 'https://www.youtube.com/*'])
assert.equal(manifest.minimum_chrome_version, '138')
// no activeTab: every page Redub works in is on www.youtube.com, which has host permission
assert.deepEqual(manifest.permissions,['contextMenus','scripting','storage','offscreen','unlimitedStorage'])
assert.equal(manifest.content_security_policy.extension_pages, "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'")
for (const size of [16, 32, 48, 128]) {
  const icon = fs.readFileSync(path.join(ext, manifest.icons[size]))
  assert.deepEqual([icon.toString('latin1', 1, 4), icon.readUInt32BE(16), icon.readUInt32BE(20)], ['PNG', size, size])
}
assert.deepEqual(manifest.action.default_icon, {16: manifest.icons[16], 32: manifest.icons[32]})
assert.equal(manifest.version, '0.21.1')
assert.equal(manifest.version, require('./package.json').version)

const locale = l => JSON.parse(fs.readFileSync(path.join(ext, '_locales', l, 'messages.json'), 'utf8'))
const en = locale('en'), th = locale('th')
assert.deepEqual(Object.keys(en).sort(), Object.keys(th).sort())
const used = [...JSON.stringify(manifest).matchAll(/__MSG_(\w+)__/g)].map(m => m[1])
assert.deepEqual([...new Set(used)].sort(), ['actionTitle', 'appDesc', 'appName', 'cmdToggle'])
for (const k of used) { assert(en[k]?.message, 'en ' + k); assert(th[k]?.message, 'th ' + k) }
assert.equal(en.actionTitle.message, 'Redub menu')
assert.equal(th.actionTitle.message, 'เมนู Redub')
assert.equal(en.appName.message, 'Redub')
assert.equal(en.appDesc.message, 'AI subtitles & dubbing for YouTube')
assert.equal(th.appDesc.message, 'ซับและเสียงพากย์ไทยด้วย AI สำหรับ YouTube')
assert(!/youtube/i.test(en.appName.message + th.appName.message), 'no YouTube in the name (trademark)')
assert(Object.values(en).every(v => !/[\u0E00-\u0E7F]/.test(v.message)), 'en has no Thai')
console.log('PASS manifest')

// A new extension may meet a 0.17 service (it requires X-Sabai): until every service is 0.18+,
// redubCall sends both headers. A 0.18 service accepts either.
;(async () => {
  const vm = require('node:vm')
  let sent
  const g = {fetch: async (u, o) => { sent = o.headers; return {status: 200, ok: true, json: async () => ({protocol: 1})} },
    AbortController, setTimeout, clearTimeout, chrome: {storage: {local: {get: async () => ({})}}}}
  g.globalThis = g
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'extension', 'defaults.js'), 'utf8'), g)
  await g.redubCall({action: 'hello'}, {url: 'http://127.0.0.1:1'})
  assert.equal(sent['X-Redub'], '1')
  assert.equal(sent['X-Sabai'], '1', 'a 0.17 service still answers a 0.18 extension')
  console.log('PASS redubCall headers')
})().catch(e => { console.error(e); process.exit(1) })
