// extension/i18n.js: both languages have the same keys, every key the code uses exists, no Thai
// outside the dictionary, params fill in, 'auto' follows Chrome's UI language.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ext = path.join(__dirname, 'extension')
const src = fs.readFileSync(path.join(ext, 'i18n.js'), 'utf8')
function load(uiLanguage) {
  const g = {chrome: {i18n: {getUILanguage: () => uiLanguage}}, navigator: {language: uiLanguage}}
  g.globalThis = g
  vm.runInNewContext(src, g)
  return g
}
const g = load('th-TH')
const {th, en} = g.REDUB_I18N
const keys = o => Object.keys(o).sort()
assert.deepEqual(keys(th), keys(en), 'same keys in th and en')
const holes = s => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort()
for (const k of keys(th)) assert.deepEqual(holes(th[k]), holes(en[k]), 'same {params} in ' + k)
for (const k of keys(en)) assert(!/[\u0E00-\u0E7F]/.test(en[k]), 'Thai in en.' + k)

// every key the code names exists
const walk = d => fs.readdirSync(d, {withFileTypes: true}).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])
const files = walk(ext).filter(f => /\.(js|html|css)$/.test(f))
const used = new Set()
for (const f of files.filter(f => !f.endsWith(path.sep + 'i18n.js'))) {
  const text = fs.readFileSync(f, 'utf8')
  for (const m of text.matchAll(/\b(?:redubT|T)\(\s*'([\w.-]+)'\s*[,)]/g)) used.add((f.endsWith('panel-view.js') ? 'pv.' : '')+m[1])   // T there adds the prefix
  for (const m of text.matchAll(/data-i18n(?:-[\w-]+)?="([\w.-]+)"/g)) used.add(m[1])
}
assert(used.size > 50, 'found the keys in use: ' + used.size)
for (const k of used) assert(k in th, 'missing key ' + k)

// no Thai outside the dictionary, the Thai store listing, the spelling the voice reads (never shown)
// and the voice names shared with the service
const allowed = f => f.endsWith(path.sep + 'i18n.js') || f.endsWith(path.join('local', 'reading.js')) || f.endsWith(path.join('local', 'paid-data.js')) || f.includes(path.sep + '_locales' + path.sep + 'th' + path.sep)
for (const f of files.filter(f => !allowed(f))) {
  const text = fs.readFileSync(f, 'utf8').replace(/\/\/ i18n-ignore-start[\s\S]*?\/\/ i18n-ignore-end/g, '')
  const lines = text.split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => /[\u0E00-\u0E7F]/.test(l.replace(/\/\/.*$/, '').replace(/\/\*.*?\*\//g, '')))
  assert.deepEqual(lines, [], 'Thai in ' + path.relative(__dirname, f))
}

// the texts that send a viewer to the player button say what is on it
for (const words of [th, en]) for (const k of ['welcome.dub', 'welcome.hint', 'popup.noClip']) assert(words[k].includes(words['btn.idle']), k)
for (const file of ['../README.md', '../docs/store/listing.md']) {
  assert(fs.readFileSync(path.join(__dirname, file), 'utf8').includes('**' + en['btn.idle'] + '**'), file)
}

// params and fallbacks
const T = g.redubT
g.REDUB_I18N.en['test.n'] = '{n} lines'; g.REDUB_I18N.th['test.n'] = '{n} บรรทัด'
g.redubSetLang('en')
assert.equal(T('test.n', {n: 3}), '3 lines')
assert.equal(T('no.such.key'), 'no.such.key')
g.redubSetLang('th')
assert.equal(T('test.n', {n: 3}), '3 บรรทัด')
assert.equal(g.redubLang(), 'th')

// coded failures from the service become words; an unknown code does not
{
  const say = g.redubFailureText
  assert(say({code: 'feature-missing', feature: 'nllb'}, 'en').includes('./redub add nllb'))
  const lines = say({code: 'feature-missing', feature: 'piper', lines: 3}, 'en')
  assert(lines.includes('3 lines') && lines.includes('./redub add piper'), lines)
  assert(say({code: 'feature-missing', feature: 'piper'}, 'en').startsWith(en['feature.piper'] + ' is not installed'))
  assert(say({code: 'feature-missing', feature: 'demucs'}).startsWith('ต้องลง '), 'no lang: the current one')
  for (const bad of [undefined, null, {}, {code: 'other'}, {code: 'feature-missing'}, {code: 'feature-missing', feature: 'nope'}])
    assert.equal(say(bad, 'en'), null, JSON.stringify(bad))
  const features = require('./features.json')
  for (const [id, f] of Object.entries(features)) assert.deepEqual({th: th['feature.' + id], en: en['feature.' + id]}, f.label, id)
}

// 'auto' and anything unknown follow Chrome's UI language
assert.equal(load('th-TH').redubSetLang('auto'), 'th')
assert.equal(load('th').redubLang(), 'th')
assert.equal(load('en-GB').redubSetLang('auto'), 'en')
assert.equal(load('en-GB').redubLang(), 'en')
assert.equal(load('en-GB').redubSetLang(undefined), 'en')
assert.equal(load('en-GB').redubSetLang('th'), 'th')
assert.equal(load('th-TH').redubSetLang('en'), 'en')

// injected twice into one page (the toolbar button again): the chosen language survives
const twice = load('en-GB'); twice.redubSetLang('th'); vm.runInNewContext(src, twice)
assert.equal(twice.redubLang(), 'th')
// every test copy of the extension starts in Thai (the test Chromium is English and 'auto' follows it)
for (const f of fs.readdirSync(__dirname).filter(f => /\.(test|e2e)\.cjs$|^uilab\.cjs$/.test(f))) {
  // Packaging fixtures preserve source bytes and browser launches go through uilab.
  if (f === 'package.test.cjs') continue
  const t = fs.readFileSync(path.join(__dirname, f), 'utf8')
  if (/cpSync\([^)]*'extension'/.test(t)) assert(/thaiUi\(|patchDefaults\(/.test(t), f + ' copies the extension without testlib.thaiUi')
}
console.log('PASS i18n (' + keys(th).length + ' keys, ' + used.size + ' used)')
