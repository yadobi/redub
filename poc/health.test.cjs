const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const {check} = require('./health.cjs')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'redub-health-'))
const mk = name => { const d = path.join(tmp, name); fs.mkdirSync(d, {recursive: true}); return d }
const stub = (dir, name, body) => { const f = path.join(dir, name); fs.writeFileSync(f, '#!/bin/bash\n' + body + '\n'); fs.chmodSync(f, 0o755) }
const IDS = ['node','uv','ytdlp','ffmpeg','chromium','agy','claude','nllb','piper','demucs','openrouter','paths']
const by = r => Object.fromEntries(r.items.map(i => [i.id, i]))
;(async () => {
  try {
    // nothing installed
    let r = await check({env: {PATH: ''}, home: mk('home1')})
    assert.deepEqual(r.items.map(i => i.id), IDS)
    const m = by(r)
    for (const id of ['uv','ytdlp','ffmpeg','agy','claude','nllb','piper','demucs']) assert.equal(m[id].state, 'missing', id)
    assert.equal(m.node.state, 'ok')
    for (const id of ['nllb','piper','demucs']) assert.equal(m[id].hint, 'รันในโฟลเดอร์ Redub: ./redub add ' + id)
    assert.equal(m.nllb.label, 'NLLB (แปล local)')
    assert.equal(m.ffmpeg.hint, process.platform === 'darwin' ? 'ติดตั้ง: brew install ffmpeg' : 'ติดตั้ง: sudo apt install ffmpeg')
    for (const i of r.items) {
      assert(i.label && i.neededFor, i.id)
      if (i.state !== 'ok') assert(i.hint && i.hint.trim(), 'hint ' + i.id)
    }

    // stubs: ffmpeg runs, agy is only found (never executed)
    const bin = mk('bin'), marker = path.join(tmp, 'agy-ran')
    stub(bin, 'ffmpeg', 'echo ffmpeg version 7')
    stub(bin, 'agy', 'touch ' + marker)
    stub(bin, 'claude', 'touch ' + marker)
    const m2 = by(await check({env: {PATH: bin}, home: mk('home2')}))
    assert.equal(m2.ffmpeg.state, 'ok'); assert.match(m2.ffmpeg.detail, /ffmpeg version 7/)
    assert.equal(m2.agy.state, 'unknown'); assert.equal(m2.agy.detail, 'พบโปรแกรม ยังเช็กการล็อกอินไม่ได้')
    assert.equal(m2.claude.state, 'unknown')
    assert(!fs.existsSync(marker), 'agy/claude must not be run')
    assert.equal(by(await check({env: {PATH: bin, REDUB_AGY: 'nope'}, home: mk('home2b')})).agy.state, 'missing')

    // slow uv: bash child holds stdout via sleep; must time out and kill the group
    const slow = mk('slow'), pidFile = path.join(tmp, 'sleep.pid')
    stub(slow, 'uv', `sleep 5 &\necho $! > ${pidFile}\nwait`)
    const t0 = Date.now()
    const m3 = by(await check({env: {PATH: slow + ':/usr/bin:/bin'}, home: mk('home3'), timeout: 500}))
    assert(Date.now() - t0 < 3000, 'took ' + (Date.now() - t0))
    assert.equal(m3.uv.state, 'warn')
    assert.match(m3.uv.detail, /ตอบช้าเกิน/)
    await new Promise(r => setTimeout(r, 200))
    const pid = Number(fs.readFileSync(pidFile, 'utf8'))
    let alive = true; try { process.kill(pid, 0) } catch { alive = false }
    assert(!alive, 'sleep ' + pid + ' still alive')

    // models present
    const home4 = mk('home4')
    for (const [dir, names] of [['.cache/redub/nllb', ['config.json','shared_vocabulary.txt','sentencepiece.bpe.model','model.bin']],
      ['.cache/redub', ['th_TH-tsync2-medium.onnx','th_TH-tsync2-medium.onnx.json']]]) {
      fs.mkdirSync(path.join(home4, dir), {recursive: true})
      for (const n of names) fs.writeFileSync(path.join(home4, dir, n), 'x')
    }
    const m4 = by(await check({env: {PATH: ''}, home: home4}))
    assert.equal(m4.nllb.state, 'ok'); assert.equal(m4.piper.state, 'ok')
    assert.equal(m4.demucs.state, 'missing'); assert(m4.demucs.hint.includes('./redub add demucs'))
    const ckpt = path.join(home4, '.cache/redub/torch/hub/checkpoints')
    fs.mkdirSync(ckpt, {recursive: true}); fs.writeFileSync(path.join(ckpt, '955717e8-abc.th'), 'x')
    const m4b = by(await check({env: {PATH: ''}, home: home4}))
    assert.equal(m4b.demucs.state, 'ok'); assert.equal(m4b.demucs.detail, ckpt)
    // OpenRouter: only whether the keys file has the key; nothing runs and no value is shown
    assert.equal(m.openrouter.state, 'missing')
    assert.equal(m.openrouter.label, 'OpenRouter (แปล + เสียงพากย์ Gemini)')
    assert.equal(m.openrouter.hint, 'ใส่ OPENROUTER_API_KEY=… ใน ' + path.join(tmp, 'home1/.config/redub/keys.env') + ' บนเครื่อง service')
    const keys = path.join(tmp, 'keys.env')
    fs.writeFileSync(keys, 'OPENROUTER_API_KEY=sk-or-v1-hidden\n')
    const k = by(await check({env: {PATH: '', REDUB_KEYS: keys}, home: mk('home5')}))
    assert.deepEqual([k.openrouter.state, k.openrouter.detail, k.openrouter.neededFor], ['ok', 'มี key', 'ผู้แปล OpenRouter, เสียงพากย์ Gemini'])
    assert(!JSON.stringify(k).includes('hidden'), 'no key value in health')
    // the default keys file is under the given home, never the real one
    const home6 = mk('home6'); fs.mkdirSync(path.join(home6, '.config/sabai'), {recursive: true})
    fs.writeFileSync(path.join(home6, '.config/sabai/keys.env'), 'OPENROUTER_API_KEY=x\n')
    const m6 = by(await check({env: {PATH: ''}, home: home6}))
    assert.equal(m6.openrouter.state, 'ok')
    // the folders in use, so a fallback to the old sabai ones is visible
    assert.equal(m6.paths.state, 'ok')
    for (const p of [path.join(home6, '.config/sabai/keys.env'), path.join(home6, '.local/share/redub'), path.join(home6, '.local/share/redub/library')])
      assert(m6.paths.detail.includes(p), m6.paths.detail)
    // English: no Thai anywhere, the real keys path in the hint
    const en = await check({env: {PATH: ''}, home: mk('home7'), uiLang: 'en'})
    assert(!/[\u0E00-\u0E7F]/.test(JSON.stringify(en)), JSON.stringify(en))
    assert.equal(by(en).openrouter.hint, 'Add OPENROUTER_API_KEY=… to ' + path.join(tmp, 'home7/.config/redub/keys.env') + ' on the service machine')
    assert.equal(by(en).piper.hint, 'In the Redub folder, run: ./redub add piper')
    assert.equal(by(en).piper.label, 'Piper (backup voice)')
    assert.deepEqual(en.items.map(i => i.id), r.items.map(i => i.id), 'same rows in both languages')
    console.log('PASS health')
  } catch (e) { console.error(e); process.exitCode = 1 }
  fs.rmSync(tmp, {recursive: true, force: true})
})()
