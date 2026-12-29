// Progressive dubbing panel tests: play while dubbing, buffer/wait, original instead,
// user pause respected, stop, seek outside range, stopping message.
const assert = require('node:assert/strict')
const uilab = require('./uilab.cjs')

const PORT = 18423

const P = p => p.locator('#redub-youtube')
const tests = []
const test = (name, fn) => tests.push({name, fn})

test('plays before ready', async ({svc, lab}) => {
  // First audio request for row 0 returns pending:true; must retry on next poll without failing.
  const scene = uilab.progressive({from:0, to:2460, step:10, initial:0, pendingOnce:[0]})
  svc.setScene(scene)
  svc.calls.length = 0
  const p = await lab.open({mode:'dub'})
  await uilab.settle(p)
  await P(p).locator('#generate').click()
  await P(p).locator('.card[data-view=playing]').waitFor({timeout:10000})
  await p.waitForFunction(() => {
    const v = document.querySelector('video')
    return v && !v.paused && v.currentTime > 0.3
  }, null, {timeout:10000})
  // Wait for next poll so pending row 0 is retried and succeeds
  await p.waitForTimeout(2500)
  assert.equal(await p.evaluate(() => document.querySelector('#redub-youtube').shadowRoot.querySelector('.card').classList.contains('playing')), true, 'still playing after pending retry')
  const audioCalls = svc.calls.filter(c => c.action === 'audio')
  assert(audioCalls.length >= 2, 'retried pending audio: ' + JSON.stringify(audioCalls))
  assert(audioCalls.every(c => typeof c.row === 'number'), 'audio requests carry row: ' + JSON.stringify(audioCalls))
  await p.close()
})

test('waits and resumes', async ({svc, lab}) => {
  const scene = uilab.progressive({from:0, to:2460, step:10, initial:0})
  scene.setFrozen(true)
  scene.setEnd(10)
  svc.setScene(scene)
  const p = await lab.open({mode:'dub'})
  await uilab.settle(p)
  await P(p).locator('#generate').click()
  await P(p).locator('.card[data-view=playing]').waitFor({timeout:10000})
  await p.waitForFunction(() => !document.querySelector('video').paused, null, {timeout:8000})
  // Seek near the end of covered [0, 10] and let playback cross into uncovered > 10 s
  await p.evaluate(() => { document.querySelector('video').currentTime = 9.5 })
  await p.waitForFunction(() => {
    const v = document.querySelector('video')
    const w = document.querySelector('#redub-wait')
    return v.paused && v.currentTime >= 9.9 && w && !w.hidden
  }, null, {timeout:10000})
  const waitText = await p.evaluate(() => document.querySelector('#redub-wait').shadowRoot.textContent)
  assert.match(waitText, /กำลังพากย์ต่อ… รอสักครู่/)
  await P(p).getByText('และจะเล่นต่อเอง').first().waitFor({timeout:5000})
  // Allow covered to grow by 10 s on next poll (to 20 s, >= 3 s ahead of ~10 s)
  scene.setFrozen(false)
  await p.waitForFunction(() => {
    const v = document.querySelector('video')
    const w = document.querySelector('#redub-wait')
    return !v.paused && (!w || w.hidden)
  }, null, {timeout:10000})
  await p.close()
})

test('original instead', async ({svc, lab}) => {
  const scene = uilab.progressive({from:0, to:2460, step:10, initial:0})
  scene.setFrozen(true)
  scene.setEnd(10)
  svc.setScene(scene)
  const p = await lab.open({mode:'dub'})
  await uilab.settle(p)
  await P(p).locator('#generate').click()
  await P(p).locator('.card[data-view=playing]').waitFor({timeout:10000})
  await p.waitForFunction(() => !document.querySelector('video').paused, null, {timeout:8000})
  await p.evaluate(() => { document.querySelector('video').currentTime = 9.6 })
  await p.waitForFunction(() => {
    const w = document.querySelector('#redub-wait')
    return document.querySelector('video').paused && w && !w.hidden
  }, null, {timeout:10000})
  await P(p).locator('#generate', {hasText:'ดูต่อด้วยเสียงเดิม'}).click()
  await p.waitForFunction(() => {
    const v = document.querySelector('video')
    const w = document.querySelector('#redub-wait')
    return !v.paused && (!w || w.hidden) && v.currentTime > 10.6
  }, null, {timeout:10000})
  // Still not paused while uncovered
  await p.waitForTimeout(800)
  assert.equal(await p.evaluate(() => document.querySelector('video').paused), false, 'keeps playing without waiting again')
  await p.close()
})

test('user pause respected', async ({svc, lab}) => {
  const scene = uilab.progressive({from:0, to:2460, step:10, initial:0})
  scene.setFrozen(true)
  scene.setEnd(10)
  svc.setScene(scene)
  const p = await lab.open({mode:'dub'})
  await uilab.settle(p)
  await P(p).locator('#generate').click()
  await P(p).locator('.card[data-view=playing]').waitFor({timeout:10000})
  await p.waitForFunction(() => !document.querySelector('video').paused, null, {timeout:8000})
  await p.evaluate(() => { document.querySelector('video').currentTime = 9.6 })
  await p.waitForFunction(() => {
    const w = document.querySelector('#redub-wait')
    return document.querySelector('video').paused && w && !w.hidden
  }, null, {timeout:10000})
  // User explicitly pauses during the wait
  await p.evaluate(() => {
    const v = document.querySelector('video')
    v.dispatchEvent(new Event('pause'))
  })
  // Now covered grows well ahead (>= 3 s)
  scene.setFrozen(false)
  await p.waitForTimeout(3000)
  assert.equal(await p.evaluate(() => document.querySelector('video').paused), true, 'user pause must not be overridden')
  await p.close()
})

test('stop', async ({svc, lab}) => {
  const scene = uilab.progressive({from:0, to:2460, step:10, initial:0})
  svc.setScene(scene)
  svc.calls.length = 0
  const p = await lab.open({mode:'dub'})
  await uilab.settle(p)
  await P(p).locator('#generate').click()
  await P(p).locator('.card[data-view=playing]').waitFor({timeout:10000})
  await P(p).locator('[data-action=stop]').click()
  for (let i = 0; i < 30 && !svc.calls.some(c => c.action === 'stop'); i++) await p.waitForTimeout(100)
  assert(svc.calls.some(c => c.action === 'stop'), 'fake service received stop')
  await P(p).locator('#generate').waitFor({state:'visible', timeout:5000})
  assert.equal(await P(p).locator('#generate').isEnabled(), true, 'generate enabled immediately after stop')
  assert.equal(await P(p).locator('#tune').isEnabled(), true, 'settings enabled after stop')
  await p.close()
})

test('seek outside range', async ({svc, lab}) => {
  const scene = uilab.progressive({from:600, to:1200, range:{from:600, to:1200}, step:10, initial:0})
  scene.setFrozen(true)
  scene.setEnd(610)
  svc.setScene(scene)
  const p = await lab.open({mode:'dub'})
  await uilab.settle(p)
  await P(p).locator('#generate').click()
  await P(p).locator('.card[data-view=playing]').waitFor({timeout:10000})
  await p.waitForFunction(() => !document.querySelector('video').paused, null, {timeout:8000})
  // Seek to 60 s, outside running range 600–1200: must not pause
  await p.evaluate(() => { document.querySelector('video').currentTime = 60 })
  await p.waitForFunction(() => {
    const v = document.querySelector('video')
    return !v.seeking && v.currentTime >= 60.5
  }, null, {timeout:8000})
  const st = await p.evaluate(() => ({
    paused: document.querySelector('video').paused,
    waitHidden: !document.querySelector('#redub-wait') || document.querySelector('#redub-wait').hidden,
  }))
  assert.equal(st.paused, false, 'seeking outside range does not pause')
  assert.equal(st.waitHidden, true, 'wait overlay stays hidden outside range')
  await p.close()
})

test('stopping message', async ({svc, lab}) => {
  const scene = uilab.progressive({from:0, to:2460, step:10, initial:10})
  scene.setStage('stopping')
  svc.setScene(scene)
  const p = await lab.open({mode:'dub'})
  await uilab.settle(p)
  await P(p).getByText('กำลังหยุด', {exact:false}).first().waitFor({timeout:10000})
  await p.close()
})

test('user play during wait clears wait and dubs covered lines', async ({svc, lab}) => {
  const covered = [[0, 10], [15, 25]]
  const cues = [
    [0, 5, 'บรรทัดหนึ่ง', 0],
    [5, 10, 'บรรทัดสอง', 1],
    [15, 20, 'ช่วงถัดไป', 3],
    [20, 25, 'บรรทัดห้า', 4],
  ]
  let stage = 'idle'
  const build = () => stage === 'idle'
    ? {stage:'idle', covered:[], cues:[], subs:[], range:null, doing:null, complete:false, pct:0}
    : {stage:'voice', pct:20, range:null, doing:{from:10, to:15}, covered, cues, subs:cues, complete:false, seconds:4}
  svc.setScene({
    status: build,
    create: () => { stage = 'voice'; return build() },
    items: [],
  })
  svc.calls.length = 0
  const p = await lab.open({mode:'dub'})
  await uilab.settle(p)
  await P(p).locator('#generate').click()
  await P(p).locator('.card[data-view=playing]').waitFor({timeout:10000})
  await p.waitForFunction(() => !document.querySelector('video').paused, null, {timeout:8000})
  // Enter wait in the gap [10, 15)
  await p.evaluate(() => { document.querySelector('video').currentTime = 9.6 })
  await p.waitForFunction(() => {
    const w = document.querySelector('#redub-wait')
    return document.querySelector('video').paused && w && !w.hidden
  }, null, {timeout:10000})
  // User presses play during the wait: overlay clears, video plays through this gap
  await p.evaluate(() => document.querySelector('video').play())
  await p.waitForFunction(() => {
    const v = document.querySelector('video')
    const w = document.querySelector('#redub-wait')
    return !v.paused && (!w || w.hidden) && v.currentTime > 10.4
  }, null, {timeout:8000})
  // Reach covered span [15, 25]: covered line plays dub audio and shows subtitle
  await p.evaluate(() => { document.querySelector('video').currentTime = 15.2 })
  await p.waitForFunction(() =>
    (document.querySelector('#redub-subs')?.shadowRoot?.querySelector('p')?.textContent || '') === 'ช่วงถัดไป',
    null, {timeout:8000})
  assert(svc.calls.some(c => c.action === 'audio' && c.row === 3), 'covered line after gap plays dub audio')
  // Later gap (>= 25 s) waits again
  await p.evaluate(() => { document.querySelector('video').currentTime = 24.6 })
  await p.waitForFunction(() => {
    const v = document.querySelector('video')
    const w = document.querySelector('#redub-wait')
    return v.paused && v.currentTime >= 24.9 && w && !w.hidden
  }, null, {timeout:10000})
  await p.close()
})

test('reopen while running can play partial dub', async ({svc, lab}) => {
  const scene = uilab.progressive({from:0, to:2460, step:10, initial:20})
  scene.setStage('voice')
  scene.setFrozen(true)
  svc.setScene(scene)
  svc.calls.length = 0
  const p = await lab.open({mode:'dub'})
  const play = P(p).locator('#secondary [data-action=play]', {hasText:'เล่นเสียงไทย'})
  await play.waitFor({timeout:10000})
  assert.equal(await play.isEnabled(), true, 'play is enabled for running job with cues')
  assert.equal(await P(p).locator('#generate').innerText(), 'หยุดพากย์', 'stop button still shown')
  await play.click()
  await P(p).locator('.card[data-view=playing]').waitFor({timeout:10000})
  await p.waitForFunction(() => {
    const v = document.querySelector('video')
    return v && !v.paused && v.currentTime > 0.3
  }, null, {timeout:10000})
  assert(svc.calls.some(c => c.action === 'audio' && typeof c.row === 'number'), 'dub audio requested')
  assert.equal(await P(p).locator('#secondary [data-action=stop]').isVisible(), true, 'stop button visible while playing')
  await p.close()
})

const openPicker = async p => {
  await P(p).locator('#tune').click()
  await P(p).locator('#pick-range').click()
  await P(p).locator('#range-picker').waitFor({state:'visible', timeout:5000})
}

test('long clip picker defaults', async ({svc, lab}) => {
  svc.setScene(uilab.SCENES.idle)
  const p = await lab.open({mode:'dub'}, {time:720})
  await uilab.settle(p)
  assert.equal(await P(p).locator('#range-picker').isVisible(), false, 'the times stay under "ปรับแต่ง"')
  await openPicker(p)
  assert.equal(await P(p).locator('#range-from').inputValue(), '12:00')
  assert.equal(await P(p).locator('#range-to').inputValue(), '21:00')
  assert.match(await P(p).locator('#range-picker').innerText(), /ช่วง/)
  assert.match(await P(p).locator('#range-hint').innerText(), /9 นาที/)
  assert.equal(await P(p).locator('#generate').innerText(), 'พากย์ไทย')
  assert.equal(await P(p).locator('#generate').isEnabled(), true)
  // End <= start disables the button
  await P(p).locator('#range-to').fill('12:00')
  assert.equal(await P(p).locator('#generate').isEnabled(), false, 'end == start disables the button')
  await P(p).locator('#range-to').fill('11:00')
  assert.equal(await P(p).locator('#generate').isEnabled(), false, 'end < start disables the button')
  // Outside the clip (> 2460 s = 41:00) disables it too
  await P(p).locator('#range-to').fill('50:00')
  assert.equal(await P(p).locator('#generate').isEnabled(), false, 'end > duration disables the button')
  // Valid again enables it
  await P(p).locator('#range-to').fill('21:00')
  assert.equal(await P(p).locator('#generate').isEnabled(), true)
  await p.close()
})

test('from here or the whole clip', async ({svc, lab}) => {
  svc.setScene(uilab.SCENES.idle)
  const creates = () => svc.calls.filter(c => c.action === 'create')
  for (const [button, range] of [['#range-here', {from:720, to:1260}], ['#range-whole', undefined]]) {
    svc.calls.length = 0
    const p = await lab.open({mode:'dub'}, {time:720})
    await uilab.settle(p)
    assert.equal(await P(p).locator('#range-here').getAttribute('aria-pressed'), 'true', 'from here is the default')
    assert.match(await P(p).locator('#range-here').innerText(), /9 นาที/)
    assert.match(await P(p).locator('#range-whole').innerText(), /41:00/)
    await P(p).locator(button).click()
    assert.equal(await P(p).locator(button).getAttribute('aria-pressed'), 'true')
    await P(p).locator('#generate').click()
    for (let i = 0; i < 30 && !creates().length; i++) await p.waitForTimeout(100)
    assert.deepEqual(creates()[0]?.range, range, button + ' asks for ' + JSON.stringify(creates()[0]))
    await p.close()
  }
})

test('short clip: no range buttons, own range under tune', async ({svc}) => {
  svc.setScene(uilab.SCENES.idle)
  const shortLab = await uilab.launch({port:PORT, size:[854,480]})
  try {
    const p = await shortLab.open({mode:'dub'})
    await uilab.settle(p)
    assert.equal(await P(p).locator('.seg').isVisible(), false, 'no range choice on short clip')
    assert.equal(await P(p).locator('#generate').innerText(), 'พากย์ไทย')
    await P(p).locator('#tune').click()
    await P(p).locator('#pick-range').click()
    assert.equal(await P(p).locator('#range-from').inputValue(), '0:00')
    await P(p).locator('#range-to').fill('0:04')
    svc.calls.length = 0
    await P(p).locator('#generate').click()
    for (let i = 0; i < 30 && !svc.calls.some(c => c.action === 'create'); i++) await p.waitForTimeout(100)
    assert.deepEqual(svc.calls.find(c => c.action === 'create')?.range, {from:0, to:4})
    await p.close()
  } finally { await shortLab.close() }
})

test('dub this part sends range {720,1260}', async ({svc, lab}) => {
  const scene = uilab.progressive({from:720, to:1260, range:{from:720, to:1260}, step:10, initial:10})
  svc.setScene(scene)
  svc.calls.length = 0
  const p = await lab.open({mode:'dub'}, {time:720})
  await uilab.settle(p)
  await openPicker(p)
  await P(p).locator('#generate').click()
  for (let i = 0; i < 30 && !svc.calls.some(c => c.action === 'create'); i++) await p.waitForTimeout(100)
  const create = svc.calls.find(c => c.action === 'create')
  assert.deepEqual(create?.range, {from:720, to:1260}, 'create carries picked range: ' + JSON.stringify(create))
  await p.close()
})

test('estimate uses range', async ({svc, lab}) => {
  svc.setScene(uilab.SCENES.idle)
  svc.calls.length = 0
  const p = await lab.open({mode:'dub', voice:'gemini-lite-kore'}, {time:720})
  await uilab.settle(p)
  await openPicker(p)
  for (let i = 0; i < 30 && !svc.calls.some(c => c.action === 'voices' && c.from === 720 && c.to === 1260); i++) await p.waitForTimeout(100)
  assert(svc.calls.some(c => c.action === 'voices' && c.from === 720 && c.to === 1260),
    'voices called with picked range: ' + JSON.stringify(svc.calls.filter(c => c.action === 'voices')))
  const est = await P(p).locator('#view-detail').innerText()
  assert.match(est, /≈ \$\d+\.\d{2}/, 'the paid voice shows its estimate: ' + est)
  // Changing range updates voices call with new bounds
  svc.calls.length = 0
  await P(p).locator('#range-to').fill('15:00')
  await P(p).locator('#range-to').dispatchEvent('change')
  for (let i = 0; i < 30 && !svc.calls.some(c => c.action === 'voices' && c.from === 720 && c.to === 900); i++) await p.waitForTimeout(100)
  assert(svc.calls.some(c => c.action === 'voices' && c.from === 720 && c.to === 900),
    'voices updated for new range: ' + JSON.stringify(svc.calls.filter(c => c.action === 'voices')))
  await p.close()
})

test('strip widths match covered within 1 px', async ({svc, lab}) => {
  const cues = [[0, 5, 'บรรทัดหนึ่ง', 0], [1200, 1205, 'บรรทัดกลาง', 240]]
  const statusByVoice = {
    'edge-premwadee': {stage:'ready', pct:100, range:null, doing:{from:600, to:660}, covered:[[0, 600], [1200, 1800]], cues, subs:cues, complete:false, created:'2026-12-20T09:00:00.000Z', provider:'gemini', model:'gemini-4-neon-medium'},
    'edge-niwat': {stage:'idle', pct:0, range:null, doing:null, covered:[[300, 600]], cues:[], subs:[], complete:false},
  }
  svc.setScene({
    status: m => statusByVoice[m.voice] || statusByVoice['edge-premwadee'],
    items: [],
  })
  const p = await lab.open({mode:'dub', voice:'edge-premwadee'})
  await uilab.settle(p)
  await p.waitForFunction(() => {
    const s = document.querySelector('#redub-strip')
    return s && !s.hidden && s.shadowRoot.querySelectorAll('.cov').length === 2
  }, null, {timeout:8000})
  const meas = await p.evaluate(() => {
    const bar = document.querySelector('.ytp-progress-bar').getBoundingClientRect()
    const dur = document.querySelector('video').duration
    const covs = [...document.querySelector('#redub-strip').shadowRoot.querySelectorAll('.cov')].map(e => {
      const r = e.getBoundingClientRect()
      return {left: r.left - bar.left, width: r.width}
    })
    return {barW: bar.width, dur, covs}
  })
  const expW1 = meas.barW * (600 / meas.dur)
  const expL2 = meas.barW * (1200 / meas.dur)
  const expW2 = meas.barW * (600 / meas.dur)
  assert(Math.abs(meas.covs[0].width - expW1) <= 1, `span 1 width ${meas.covs[0].width} vs ${expW1}`)
  assert(Math.abs(meas.covs[1].left - expL2) <= 1, `span 2 left ${meas.covs[1].left} vs ${expL2}`)
  assert(Math.abs(meas.covs[1].width - expW2) <= 1, `span 2 width ${meas.covs[1].width} vs ${expW2}`)
  // Hidden with ytp-autohide
  await p.evaluate(() => document.querySelector('#movie_player').classList.add('ytp-autohide'))
  await p.waitForFunction(() => document.querySelector('#redub-strip').hidden === true, null, {timeout:3000})
  await p.evaluate(() => document.querySelector('#movie_player').classList.remove('ytp-autohide'))
  await p.waitForFunction(() => document.querySelector('#redub-strip').hidden === false, null, {timeout:3000})
  // Choosing another voice redraws strip from that slot's status
  await P(p).locator('#tune').click()
  await P(p).locator('.menu .row[data-menu=voice]').click()
  await P(p).locator('.menu .opt', {hasText:'นิวัฒน์'}).click()
  await p.waitForFunction(() => document.querySelector('#redub-strip')?.shadowRoot?.querySelectorAll('.cov').length === 1, null, {timeout:8000})
  const cov2 = await p.evaluate(() => {
    const bar = document.querySelector('.ytp-progress-bar').getBoundingClientRect()
    const dur = document.querySelector('video').duration
    const r = document.querySelector('#redub-strip').shadowRoot.querySelector('.cov').getBoundingClientRect()
    return {left: r.left - bar.left, width: r.width, expLeft: bar.width * (300 / dur), expWidth: bar.width * (300 / dur)}
  })
  assert(Math.abs(cov2.left - cov2.expLeft) <= 1, `niwat left ${cov2.left} vs ${cov2.expLeft}`)
  assert(Math.abs(cov2.width - cov2.expWidth) <= 1, `niwat width ${cov2.width} vs ${cov2.expWidth}`)
  await p.close()
})

test('drag handle updates input', async ({svc, lab}) => {
  svc.setScene(uilab.SCENES.idle)
  const p = await lab.open({mode:'dub'}, {time:720})
  await uilab.settle(p)
  await openPicker(p)
  const box = await p.evaluate(() => {
    const s = document.querySelector('#redub-strip').shadowRoot
    const h = s.querySelector('.handle.end').getBoundingClientRect()
    const t = s.querySelector('.track').getBoundingClientRect()
    return {hx: h.left + h.width / 2, hy: h.top + h.height / 2, tx: t.left, tw: t.width}
  })
  // Drag end handle to 75% of the clip (~1845 s = 30:45)
  const targetX = box.tx + box.tw * 0.75
  await p.mouse.move(box.hx, box.hy)
  await p.mouse.down()
  await p.mouse.move(targetX, box.hy, {steps:5})
  await p.mouse.up()
  const val = await P(p).locator('#range-to').inputValue()
  const [mm, ss] = val.split(':').map(Number)
  const sec = mm * 60 + ss
  assert(Math.abs(sec - 1845) <= 10, `expected ~1845s (30:45), got ${val} (${sec}s)`)
  await p.close()
})

test('dub from here', async ({svc, lab}) => {
  const cues = [[0, 5, 'บรรทัดหนึ่ง', 0]]
  svc.setScene({
    status: {stage:'ready', pct:100, range:null, doing:null, covered:[[0, 600]], cues, subs:cues, complete:false, created:'2026-12-20T09:00:00.000Z', provider:'gemini', model:'gemini-4-neon-medium'},
    items: [],
  })
  const p = await lab.open({mode:'dub'}, {time:900})
  await uilab.settle(p)
  assert.equal(await P(p).locator('#range-picker').isVisible(), false, 'picker starts closed on ready partial dub')
  await P(p).locator('.card[data-view=partial]').waitFor({timeout:5000})
  await openPicker(p)
  assert.equal(await P(p).locator('#range-from').inputValue(), '15:00')
  assert.equal(await P(p).locator('#range-to').inputValue(), '24:00')
  assert.equal(await P(p).locator('#generate').innerText(), 'พากย์ไทย')
  await p.close()
})

test('library partial parts', async ({svc, lab}) => {
  svc.setScene({
    videos: [{
      id: uilab.VIDEO,
      title: 'Long clip partial',
      channel: 'Test Channel',
      duration: 2460,
      items: [{
        lang: 'ja', track: 'a.ja', provider: 'gemini', model: 'gemini-4-neon-medium',
        voices: [], partialVoices: [],
        rangeVoices: [{voice:'edge-premwadee', covered:[[720, 1260]]}],
      }],
    }],
  })
  svc.calls.length = 0
  const extId = new URL(lab.worker.url()).host
  const p = await lab.ctx.newPage()
  await p.goto('chrome-extension://' + extId + '/library.html')
  await p.locator('.card', {hasText:'Long clip partial'}).waitFor({timeout:8000})
  await p.locator('.card', {hasText:'พากย์บางช่วง: 12:00–21:00'}).waitFor({timeout:5000})
  await p.locator('.card .continue-btn').click()
  for (let i = 0; i < 30 && !svc.calls.some(c => c.action === 'enqueue'); i++) await p.waitForTimeout(100)
  const enq = svc.calls.find(c => c.action === 'enqueue')
  assert.equal(enq?.id, uilab.VIDEO)
  assert.equal(enq?.mode, 'dub')
  assert.equal(enq?.voice, 'edge-premwadee')
  assert.equal(enq?.range, undefined, 'continue enqueues whole clip (no range)')
  await p.close()
})

test('sub mode shows subtitles while running', async ({svc, lab}) => {
  const scene = uilab.progressive({from:0, to:2460, step:10, initial:0})
  scene.setFrozen(true)
  scene.setEnd(10)
  const origCreate = scene.create
  scene.create = () => { scene.setStage('translate'); return scene.status() }
  svc.setScene(scene)
  const p = await lab.open({mode:'sub'})
  await uilab.settle(p)
  await P(p).locator('[data-action=subs]').click()
  // Subtitles start showing automatically once first cue in range exists, while still running
  await p.waitForFunction(() =>
    (document.querySelector('#redub-subs')?.shadowRoot?.querySelector('p')?.textContent || '') === 'บรรทัดที่ 1',
    null, {timeout:10000})
  assert.equal(await P(p).locator('#generate').innerText(), 'ยกเลิก', 'job still running while showing subtitles')
  assert.equal(await P(p).locator('[data-action=subs]', {hasText:'ซ่อนซับไทย'}).isEnabled(), true, 'toggle button enabled while running')
  // Seeking past covered [0,10] in sub mode must NOT pause or show wait overlay
  await p.evaluate(() => { document.querySelector('video').currentTime = 12 })
  await p.waitForTimeout(400)
  const st = await p.evaluate(() => ({
    paused: document.querySelector('video').paused,
    waitHidden: !document.querySelector('#redub-wait') || document.querySelector('#redub-wait').hidden,
    sub: document.querySelector('#redub-subs')?.shadowRoot?.querySelector('p')?.textContent || '',
  }))
  assert.equal(st.paused, false, 'sub mode never pauses to wait')
  assert.equal(st.waitHidden, true, 'sub mode never shows wait overlay')
  assert.equal(st.sub, '', 'uncovered line shows no subtitle')
  // Next window arrives while still running -> subtitle appears for line at 12 s
  scene.setEnd(20)
  await p.evaluate(() => { document.querySelector('video').currentTime = 11 })
  await p.waitForFunction(() =>
    (document.querySelector('#redub-subs')?.shadowRoot?.querySelector('p')?.textContent || '') === 'บรรทัดที่ 3',
    null, {timeout:10000})
  await p.close()

  // Reopen while sub job is already running with cues -> button enabled, clicking shows subtitles
  scene.libraryJobs = [{lang:'ja',track:'a.ja',provider:'gemini',model:'gemini-4-neon-medium',mode:'sub',stage:'translate'}]
  const p2 = await lab.open({mode:'sub'})
  await P(p2).locator('[data-action=subs]', {hasText:'ดูแค่ซับไทย'}).waitFor({timeout:10000})
  assert.equal(await P(p2).locator('[data-action=subs]').isEnabled(), true, 'show-subs enabled on reopen while running')
  await P(p2).locator('[data-action=subs]').click()
  await p2.waitForFunction(() =>
    (document.querySelector('#redub-subs')?.shadowRoot?.querySelector('p')?.textContent || '') === 'บรรทัดที่ 1',
    null, {timeout:10000})
  await p2.close()
  void origCreate
})

test('failed job with partial cues can play and retry', async ({svc, lab}) => {
  const cues = [[0, 5, 'บรรทัดหนึ่ง', 0], [5, 10, 'บรรทัดสอง', 1]]
  svc.setScene({
    status: {stage:'error', failedAt:'voice', detail:'boom', pct:20, range:null, doing:null, covered:[[0, 10]], cues, subs:cues, complete:false},
    items: [],
  })
  svc.calls.length = 0
  const p = await lab.open({mode:'dub'})
  await uilab.settle(p)
  await P(p).locator('[data-action=play]', {hasText:'เล่นเสียงไทย'}).waitFor({timeout:5000})
  assert.equal(await P(p).locator('[data-action=play]').isEnabled(), true, 'play button enabled on error with partial cues')
  await P(p).locator('#generate[data-action=retry]', {hasText:'ลองอีกครั้ง'}).waitFor({state:'visible', timeout:5000})
  // Click Play -> plays dub audio for the finished part
  await P(p).locator('[data-action=play]').click()
  await P(p).locator('[data-action=mute]').waitFor({state:'visible', timeout:8000})
  await p.waitForFunction(() => {
    const v = document.querySelector('video')
    return v && !v.paused && v.currentTime > 0.3
  }, null, {timeout:8000})
  assert(svc.calls.some(c => c.action === 'audio' && c.row === 0), 'partial dub audio requested after failure')
  // Stop playback and click Retry -> sends create
  await P(p).locator('[data-action=mute]').click()
  await P(p).locator('[data-action=retry]').click()
  for (let i = 0; i < 30 && !svc.calls.some(c => c.action === 'create'); i++) await p.waitForTimeout(100)
  assert(svc.calls.some(c => c.action === 'create'), 'retry sends create')
  await p.close()
})

test('unsupported source language never asks the service', async ({svc, lab}) => {
  svc.setScene(uilab.SCENES.idle || {})
  const before = svc.calls.length
  const p = await lab.open({mode:'sub'}, {tracks:[{languageCode:'ar',vssId:'a.ar',name:'Arabic (auto-generated)'}]})
  const label = () => p.evaluate(() => document.querySelector('#redub-youtube')?.shadowRoot?.querySelector('#view-title')?.textContent || '')
  for (let i = 0; i < 50 && !(await label()).match(/can.t be dubbed|ยังพากย์จากภาษานี้ไม่ได้/); i++) await p.waitForTimeout(100)
  assert.match(await label(), /can.t be dubbed|ยังพากย์จากภาษานี้ไม่ได้/, 'panel says the language is not supported, got: '+await label())
  // another look at the clip used to send a status with lang ar: the service refused it and the panel showed "Connect again"
  await require('./testlib.cjs').choose(P(p), '#voice', 'edge-niwat')
  await p.waitForTimeout(600)
  const asked = svc.calls.slice(before).filter(c => c.lang === 'ar')
  assert.equal(asked.length, 0, 'no request with an unsupported lang: '+JSON.stringify(asked.map(c=>c.action)))
  assert.match(await label(), /can.t be dubbed|ยังพากย์จากภาษานี้ไม่ได้/, 'still says so afterwards')
  await p.close()
})

test('YouTube showing an unsupported track opens on a supported one', async ({svc, lab}) => {
  svc.setScene(uilab.SCENES.idle)
  const before = svc.calls.length
  // like m4YgWQ1pZg4: YouTube shows Arabic captions, the clip also has English
  const p = await lab.open({mode:'dub'}, {tracks:[
    {languageCode:'ar',vssId:'a.ar',name:'Arabic (auto-generated)'},
    {languageCode:'en',vssId:'a.en',name:'English (auto-generated)'}], active:'a.ar'})
  await uilab.settle(p)
  const asked = svc.calls.slice(before).filter(c => c.action === 'status')
  assert(asked.length > 0 && asked.every(c => c.lang === 'en'), 'status asked for en only: '+JSON.stringify(asked.map(c=>c.lang)))
  assert.equal(await P(p).locator('#generate').isEnabled(), true, 'main button usable without touching YouTube captions')
  const label = await p.evaluate(() => document.querySelector('#redub-youtube').shadowRoot.querySelector('#view-title').textContent)
  assert.doesNotMatch(label, /can.t be dubbed|ยังพากย์จากภาษานี้ไม่ได้/)
  await p.close()
})

test('YouTube showing a supported track keeps it', async ({svc, lab}) => {
  svc.setScene(uilab.SCENES.idle)
  const before = svc.calls.length
  const p = await lab.open({mode:'sub'}, {tracks:[
    {languageCode:'en',vssId:'a.en',name:'English (auto-generated)'},
    {languageCode:'ja',vssId:'a.ja',name:'Japanese (auto-generated)'}], active:'a.ja'})
  await uilab.settle(p)
  const asked = svc.calls.slice(before).filter(c => c.action === 'status')
  assert(asked.length > 0 && asked.every(c => c.lang === 'ja'), 'status asked for ja: '+JSON.stringify(asked.map(c=>c.lang)))
  await p.close()
})

// Sentences that are too long for their time. speeds is what the engine on this device adds to its status.
const slowScene = (cues, speeds, more = {}) => {
  const list = cues.map(([a, b], i) => [a, b, 'ประโยคที่ ' + (i + 1), i])
  return {
    status: {stage:'ready', pct:100, range:null, doing:null, covered:[[0, 2460]], cues:list, subs:list, complete:true, provider:'chrome', created:'2026-12-28T09:00:00.000Z', ...(speeds ? {speeds} : {})},
    audio: m => ({audio:LINE, speed:speeds?.[m.row] ?? 1}),
    items: [], ...more,
  }
}
const LINE = require('node:fs').readFileSync(__dirname + '/fixtures/line.mp3').toString('base64')
const rate = p => p.evaluate(() => document.querySelector('video').playbackRate)
const setRate = (p, value) => p.evaluate(value => { document.querySelector('video').playbackRate = value }, value)
const near = (actual, expected, why) => assert(Math.abs(actual - expected) <= .01, `${why}: ${actual}, expected ${expected}`)
const rateIs = (p, value) => p.waitForFunction(value => Math.abs(document.querySelector('video').playbackRate - value) <= .01, value, {timeout:6000})
  .catch(async () => { throw Error(`rate is ${await rate(p)}, expected ${value}`) })
const past = (p, time) => p.waitForFunction(time => document.querySelector('video').currentTime > time, time, {timeout:12000})
const audioState = lab => lab.worker.evaluate(async () => {
  const [tab] = await chrome.tabs.query({active:true, url:'https://www.youtube.com/watch?*'})
  const [{result}] = await chrome.scripting.executeScript({target:{tabId:tab.id}, func:() => ({rate:observedAudio.playbackRate, paused:observedAudio.paused, time:observedAudio.currentTime})})
  return result
})
// Every frame's time and speed, in window.frames.
const record = p => p.evaluate(() => {
  const v = document.querySelector('video')
  window.frames = []
  const frame = () => { frames.push([v.currentTime, v.playbackRate]); requestAnimationFrame(frame) }
  frame()
})
async function playSlow(svc, lab, scene, user = 1, open = {}) {
  svc.setScene(scene)
  const p = await lab.open({mode:'dub'}, open)
  await uilab.settle(p)
  await setRate(p, user)
  await P(p).locator('#generate').click()
  await P(p).locator('.card[data-view=playing]').waitFor({timeout:10000})
  return p
}

test('slow: a long sentence slows the video, the gap after it does not', async ({svc, lab}) => {
  const p = await playSlow(svc, lab, slowScene([[0, 2], [2.8, 6]], {0:1.5, 1:1}))
  await rateIs(p, .833)
  let sound
  for (let i = 0; i < 20 && (!sound || sound.paused); i++) sound = await audioState(lab)
  assert.equal(sound.paused, false)
  near(sound.rate, 1.25, 'audio')
  await record(p)
  await past(p, 3.2)
  const frames = await p.evaluate(() => window.frames)
  const during = frames.filter(([t]) => t > .1 && t < 1.95), gap = frames.filter(([t]) => t > 2.1 && t < 2.75)
  assert(during.length && gap.length)
  for (const [t, r] of during) near(r, .833, 'at ' + t)
  for (const [t, r] of gap) assert.equal(r, 1, 'at ' + t)
  assert.equal(await rate(p), 1)
  await p.close()
})

test('slow: limits and the user speed', async ({svc, lab}) => {
  for (const [ratio, user, expected] of [[3, 1, .7], [1.2, 1, 1], [1.5, 1.5, 1.25]]) {
    const p = await playSlow(svc, lab, slowScene([[0, 20]], {0:ratio}), user)
    await past(p, .5)
    near(await rate(p), expected, `ratio ${ratio}, user ${user}`)
    await p.close()
  }
})

test('slow: no return to full speed between two long sentences', async ({svc, lab}) => {
  const scene = slowScene([[0, 1.5], [1.56, 5]], {0:1.5, 1:1.5})
  const p = await playSlow(svc, lab, {...scene, audio: m => m.row === 1 ? {audio:null, pending:true} : scene.audio(m)})
  await rateIs(p, .833)
  await record(p)
  await past(p, 2.5)
  const frames = await p.evaluate(() => window.frames)
  assert(frames.some(([t]) => t > 1.56))
  for (const [t, r] of frames) near(r, .833, 'at ' + t)
  await p.close()
})

test('slow: waiting, then the original sound', async ({svc, lab}) => {
  const scene = uilab.progressive({from:0, to:2460, step:10, initial:0})
  scene.setFrozen(true)
  scene.setEnd(10)
  const speeds = {0:1.5, 1:1.5}
  const {status, create} = scene
  Object.assign(scene, {status:() => ({...status(), speeds}), create:() => ({...create(), speeds})})
  const p = await playSlow(svc, lab, scene, 1.5)
  await rateIs(p, 1.25)
  await p.evaluate(() => { document.querySelector('video').currentTime = 9.4 })
  await p.waitForFunction(() => document.querySelector('video').paused && document.querySelector('#redub-wait')?.hidden === false, null, {timeout:10000})
  await rateIs(p, 1.5)
  await P(p).locator('#generate', {hasText:'ดูต่อด้วยเสียงเดิม'}).click()
  await past(p, 10.6)
  assert.equal(await rate(p), 1.5)
  await p.close()
})

test('slow: the user changes the speed during the sentence', async ({svc, lab}) => {
  const p = await playSlow(svc, lab, slowScene([[0, 4]], {0:1.5}))
  await rateIs(p, .833)
  await setRate(p, 1.5)
  await rateIs(p, 1.25)
  await past(p, 4.1)
  await rateIs(p, 1.5)
  await setRate(p, 2)
  await p.waitForTimeout(200)
  assert.equal(await rate(p), 2, 'a change in a gap stays too')
  await p.close()
})

test('slow: a speed held for a moment gives back the slow one', async ({svc, lab}) => {
  const p = await playSlow(svc, lab, slowScene([[0, 4], [5, 7]], {0:1.5, 1:1.5}))
  await rateIs(p, .833)
  const slowed = await rate(p)
  await setRate(p, 2)
  await rateIs(p, 1.667)
  await setRate(p, 2)   // the page may insist while the key is down
  await p.waitForTimeout(100)
  await setRate(p, slowed)
  await p.waitForTimeout(200)
  near(await rate(p), .833, 'after release')
  await past(p, 4.1)
  await rateIs(p, 1)
  await past(p, 5.2)
  near(await rate(p), .833, 'the next long sentence')
  // held over the end of a sentence
  await setRate(p, 2)
  await past(p, 7.1)
  await rateIs(p, 2)
  await setRate(p, slowed)
  await rateIs(p, 1)
  await P(p).locator('[data-action=mute]').click()
  await p.waitForTimeout(100)
  assert.equal(await rate(p), 1, 'after mute')
  await p.close()
})

test('slow: every way out gives the user speed back', async ({svc, lab}) => {
  const long = slowScene([[0, 60]], {0:1.5})
  const outs = {
    mute: p => P(p).locator('[data-action=mute]').click(),
    'speed change and mute at once': p => p.evaluate(() => {
      document.querySelector('video').playbackRate = 1.75
      document.querySelector('#redub-youtube').dispatchEvent(new Event('redub-listen'))
    }),
    close: p => p.evaluate(() => { document.querySelector('#redub-youtube').dispatchEvent(new Event('close')) }),
    'clip change': p => p.evaluate(() => history.pushState({}, '', '/watch?v=otherclip00')),
    ended: p => p.evaluate(() => { document.querySelector('video').dispatchEvent(new Event('ended')) }),
    pagehide: p => p.evaluate(() => { window.dispatchEvent(new Event('pagehide')) }),
    'seeking to a gap': async p => {
      await p.evaluate(() => { document.querySelector('video').currentTime = 70 })
      await past(p, 70.1)
    },
  }
  for (const [name, leave] of Object.entries(outs)) {
    const p = await playSlow(svc, lab, long, 1.5)
    await rateIs(p, 1.25)
    await leave(p)
    await p.waitForTimeout(200)
    assert.equal(await rate(p), name.startsWith('speed') ? 1.75 : 1.5, name)
    await p.close()
  }
  const two = slowScene([[0, 2], [2.06, 60]], {0:1.5, 1:1.5})
  const p = await playSlow(svc, lab, {...two, audio: m => m.row ? {} : two.audio(m)}, 1.5)
  await rateIs(p, 1.25)
  await P(p).locator('.card.playing').waitFor({state:'detached', timeout:10000})
  assert.equal(await rate(p), 1.5, 'error')
  await p.close()
})

// The ad is another file in the same video element, as on YouTube, and the page sets its speed late.
const loadAd = p => p.evaluate(() => new Promise(resolve => {
  const v = document.querySelector('video')
  document.querySelector('#movie_player').classList.add('ad-showing')
  v.addEventListener('loadedmetadata', () => setTimeout(() => { v.playbackRate = 1; setTimeout(resolve, 200) }, 200), {once:true})
  v.src = '/ad.webm'
  v.play().catch(() => {})
}))
const backToClip = p => p.evaluate(() => new Promise(resolve => {
  const v = document.querySelector('video')
  v.addEventListener('loadedmetadata', () => { v.play(); resolve() }, {once:true})
  v.src = '/clip.webm'
  document.querySelector('#movie_player').classList.remove('ad-showing')
}))

test('slow: advertisements', async ({svc, lab}) => {
  for (const open of [{length:0}, {length:2460}]) {
    const p = await playSlow(svc, lab, slowScene([[0, 60]], {0:1.5}), 1.5, open)
    await rateIs(p, 1.25)
    await p.evaluate(() => document.querySelector('#movie_player').classList.add('ad-showing'))
    await rateIs(p, 1.5)
    await p.evaluate(() => document.querySelector('#movie_player').classList.remove('ad-showing'))
    await rateIs(p, 1.25)
    for (let i = 0; i < 3; i++) {
      await loadAd(p)
      assert.equal(await rate(p), 1, 'the ad keeps the speed the page gave it')
      await backToClip(p)
      await past(p, .3)
      near(await rate(p), 1.25, 'after ad ' + (i + 1))
    }
    await P(p).locator('[data-action=mute]').click()
    assert.equal(await rate(p), 1.5, 'the user speed after three ads')
    // the dub is turned off during the ad
    await P(p).locator('#generate').click()
    await rateIs(p, 1.25)
    await loadAd(p)
    await p.evaluate(() => document.querySelector('#redub-youtube').dispatchEvent(new Event('redub-listen')))
    await p.waitForTimeout(100)
    assert.equal(await rate(p), 1, 'turning the dub off leaves the ad alone')
    await backToClip(p)
    await rateIs(p, 1.5)
    await setRate(p, 1)
    await p.waitForTimeout(200)
    assert.equal(await rate(p), 1, 'nothing is written once the dub is off')
    await p.close()
  }
})

test('slow: the page sets the slow speed again a little after a reload', async ({svc, lab}) => {
  const p = await playSlow(svc, lab, slowScene([[6, 9]], {0:1.5}), 1.5, {time:6.2})
  await rateIs(p, 1.25)
  await past(p, 9.1)
  await rateIs(p, 1.5)
  const reload = value => p.evaluate(value => new Promise(resolve => {
    const v = document.querySelector('video')
    v.addEventListener('loadedmetadata', () => {
      v.play()
      setTimeout(() => { v.playbackRate = value; setTimeout(() => resolve(v.playbackRate), 200) }, 200)
    }, {once:true})
    v.load()
  }), value)
  assert.equal(await reload(1.25), 1.5, 'the slow speed is not a choice')
  assert.equal(await reload(1.75), 1.75, 'another speed is')
  await p.close()
})

test('slow: the media is loaded again', async ({svc, lab}) => {
  for (const again of [null, 1.25]) {
    const p = await playSlow(svc, lab, slowScene([[0, 60]], {0:1.5}), 1.5)
    await rateIs(p, 1.25)
    for (let i = 0; i < 3; i++) {
      await p.evaluate(again => new Promise(resolve => {
        const v = document.querySelector('video')
        v.addEventListener('loadedmetadata', () => { if (again) v.playbackRate = again; v.play(); resolve() }, {once:true})
        v.load()
      }), again)
      await past(p, .3)
      near(await rate(p), 1.25, `reload ${i + 1}, set to ${again}`)
    }
    await P(p).locator('[data-action=mute]').click()
    assert.equal(await rate(p), 1.5, `after reloads, set to ${again}`)
    await p.close()
  }
})

test('slow: a dub of the service never changes the speed', async ({svc, lab}) => {
  const p = await playSlow(svc, lab, slowScene([[0, 1], [1.06, 3]], null), 1.5)
  await p.evaluate(() => { window.changes = 0; document.querySelector('video').addEventListener('ratechange', () => changes++) })
  await past(p, 3.3)
  await P(p).locator('[data-action=mute]').click()
  await p.waitForTimeout(100)
  assert.equal(await p.evaluate(() => changes), 0)
  assert.equal(await rate(p), 1.5)
  await p.close()
})

test('tail: local and service audio finish past the cue', async ({svc, lab}) => {
  for (const speeds of [{0:1.5}, null]) {
    const end = speeds ? 1.4 : 1.8
    const p = await playSlow(svc, lab, slowScene([[0,end],[5,8]], speeds))
    try {
      await past(p, end + .08)
      assert.equal((await audioState(lab)).paused, false, 'the last words still play')
      near(await rate(p), speeds ? .833 : 1, 'video speed during the tail')
      assert(await p.evaluate(() => document.querySelector('video').volume < .9), 'original stays ducked')
      await past(p, 3)
      assert.equal((await audioState(lab)).paused, true, 'the clip has ended')
      near(await rate(p), 1, 'video speed after the tail')
    } finally { await p.close() }
  }
})

test('tail: a clip with a second or more left is cut at the end of its cue', async ({svc, lab}) => {
  const p = await playSlow(svc, lab, slowScene([[0, .9], [5, 8]], null))
  try {
    await past(p, .5)
    assert.equal((await audioState(lab)).paused, false, 'playing in the cue')
    await past(p, 1)
    assert.equal((await audioState(lab)).paused, true, 'cut after the cue')
  } finally { await p.close() }
})

test('tail: the next sentence takes over at once', async ({svc, lab}) => {
  const p = await playSlow(svc, lab, slowScene([[0, 1.8], [2, 6]], null))
  try {
    await past(p, 2.4)
    const at = await p.evaluate(() => document.querySelector('video').currentTime)
    const sound = await audioState(lab)
    assert.equal(sound.paused, false)
    assert(Math.abs(sound.time - (at - 2)) < .4, `next clip at ${sound.time}, video at ${at}`)
  } finally { await p.close() }
})

test('tail: an unfinished part still holds the video at its edge', async ({svc, lab}) => {
  const all = slowScene([[0, 1.7], [1.8, 6]], null)
  let stage = 'idle', count = 1
  const status = () => stage === 'idle'
    ? {stage, covered:[], cues:[], subs:[], range:null, doing:null, complete:false, pct:0}
    : {stage, pct:20, range:null, doing:{from:count === 1 ? 1.8 : 10, to:20}, covered:[[0, count === 1 ? 1.8 : 10]],
      cues:all.status.cues.slice(0, count), subs:all.status.subs.slice(0, count), complete:false, seconds:4}
  svc.setScene({...all, status, create: () => { stage = 'voice'; return status() }})
  const p = await lab.open({mode:'dub'})
  try {
    await uilab.settle(p)
    await P(p).locator('#generate').click()
    await p.waitForFunction(() => {
      const w = document.querySelector('#redub-wait')
      return document.querySelector('video').paused && w && !w.hidden
    }, null, {timeout:12000})
    const held = await p.evaluate(() => document.querySelector('video').currentTime)
    assert(held > 1.7 && held < 2.05, `video held at ${held}, the part ends at 1.8`)
    count = 2
    await past(p, held + .4)
    const at = await p.evaluate(() => document.querySelector('video').currentTime)
    const sound = await audioState(lab)
    assert.equal(sound.paused, false, 'the next sentence plays')
    assert(Math.abs(sound.time - (at - 1.8)) < .4, `next clip at ${sound.time}, video at ${at}`)
  } finally { await p.close() }
})

;(async () => {
  const clip = uilab.ensureClip()
  const only = process.argv[2]
  const svc = await uilab.start({port:PORT, delay:100})
  let failed = 0
  try {
    const lab = await uilab.launch({port:PORT, size:[854,480], clip, patchExtension:dir => require('./testlib.cjs')
      .replaceOnce(dir + '/youtube.js', 'const audio = new Audio()', 'const audio = globalThis.observedAudio = new Audio()')})
    try {
      for (const t of tests) {
        if (only && !t.name.includes(only)) continue
        try { await t.fn({svc, lab}); console.log('PASS', t.name) }
        catch (e) { failed++; console.log('FAIL', t.name, '\n ', e.message) }
      }
    } finally { await lab.close() }
  } finally { svc.close() }
  if (failed) { console.log(failed + ' failed'); process.exit(1) }
})()
