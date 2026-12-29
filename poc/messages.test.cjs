// messages.cjs: every key in both languages, every msg(...,'key') in the service code exists, placeholders match.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {MESSAGES, msg, pickLang} = require('./messages.cjs')

const th = Object.keys(MESSAGES.th).sort(), en = Object.keys(MESSAGES.en).sort()
assert.deepEqual(th, en)
const holes = s => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort()
for (const k of th) assert.deepEqual(holes(MESSAGES.th[k]), holes(MESSAGES.en[k]), k)
for (const k of en) assert(!/[\u0E00-\u0E7F]/.test(MESSAGES.en[k]), 'Thai in en.' + k)

const cli = fs.readdirSync(path.join(__dirname, 'cli')).filter(f => f.endsWith('.cjs')).map(f => 'cli/' + f)
for (const f of ['service.cjs', 'health.cjs', 'voices.cjs', 'cli.cjs', ...cli]) {
  const src = fs.readFileSync(path.join(__dirname, f), 'utf8')
  for (const m of src.matchAll(/\b(?:msg\([^,()]*,|t\()\s*'([\w.-]+)'/g)) assert(MESSAGES.th[m[1]], f + ': no key ' + m[1])
  assert(!/[\u0E00-\u0E7F]/.test(src.replace(/\/\/.*$/gm, '')), 'Thai left in ' + f)
}

// built from decide()'s reason, so the scan above cannot see them
for (const why of ['legacy', 'system', 'no-file', 'other-checkout', 'many', 'unknown-listener']) assert(MESSAGES.th['cli.why.' + why], why)

assert.equal(msg('en', 'voice.noKey', {key: 'K'}), 'K is not set on the service machine')
assert.equal(msg(undefined, 'voice.noKey', {key: 'K'}), 'ยังไม่มี K บนเครื่อง service')
assert.equal(msg('xx', 'voice.noKey', {key: 'K'}), msg('th', 'voice.noKey', {key: 'K'}), 'unknown = Thai')
assert.equal(pickLang('th-TH,th;q=0.9'), 'th')
assert.equal(pickLang('en-US,en;q=0.9,th;q=0.8'), 'en')
assert.equal(pickLang(''), 'th', 'no header: Thai, like a request without uiLang')
assert.equal(pickLang(undefined), 'th')
assert.equal(pickLang('fr-FR'), 'en')
console.log('PASS messages')
