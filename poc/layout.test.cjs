// Panel layout and behaviour on the UI lab's fake service (Chromium + extension).
const assert = require('node:assert/strict')
const uilab = require('./uilab.cjs')
const voices = require('./voices.cjs')
const tests = []
const test = (name, fn, opts = {}) => tests.push({name, fn, ...opts})
const shadow = fn => `(() => { const r = document.querySelector('#redub-youtube').shadowRoot; return (${fn})(r) })()`

test('poll keeps the panel steady', async ({svc, lab}) => {
  svc.setScene(uilab.SCENES.running)
  const p = await lab.open({mode:'dub'})
  await p.locator('#redub-youtube progress').waitFor({state:'visible',timeout:10000})
  await p.evaluate(() => {
    const r = document.querySelector('#redub-youtube').shadowRoot
    window.__log = []
    new MutationObserver(() => window.__log.push({hidden:r.querySelector('progress').hidden,
      job:r.querySelector('.view').textContent})).observe(r,{subtree:true,childList:true,attributes:true,characterData:true})
  })
  await p.waitForTimeout(7000)
  const log = await p.evaluate(() => window.__log)
  assert(log.length > 0, 'the panel updated during the job')
  assert.equal(log.filter(e => e.hidden).length, 0, 'progress never hides between polls')
  assert.equal(log.filter(e => /กำลังตรวจคลิปนี้/.test(e.job)).length, 0, 'no "checking" flash between polls')
  await p.close()
})

test('a poll that finds the job done or the service gone shows that state', async ({svc, lab}) => {
  svc.setScene(uilab.SCENES.running)
  const p = await lab.open({mode:'dub'})
  await p.locator('#redub-youtube progress').waitFor({state:'visible',timeout:10000})
  svc.setScene(uilab.SCENES.ready)
  await p.locator('#redub-youtube .card[data-view=done]').waitFor({timeout:6000})
  assert(await p.locator('#redub-youtube progress').isHidden(), 'progress hides once the job is done')
  assert.equal(await p.locator('#redub-youtube #generate').isEnabled(), true)
  svc.setScene(uilab.SCENES.running)
  await p.locator('#redub-youtube #voice').evaluate(e => { e.value = 'edge-niwat'; e.dispatchEvent(new Event('change',{bubbles:true})) })
  await p.locator('#redub-youtube progress').waitFor({state:'visible',timeout:10000})
  svc.setScene(uilab.SCENES.offline)
  await p.locator('#redub-youtube #view-title').getByText('ต่อ Redub service ไม่ได้').waitFor({timeout:6000})
  assert(await p.locator('#redub-youtube progress').isHidden())
  await p.close()
})

// #generate and the title sit inside the card's visible box, with the card not scrolled.
const inView = p => p.evaluate(() => {
  const r = document.querySelector('#redub-youtube').shadowRoot
  const card = r.querySelector('.card'), box = card.getBoundingClientRect()
  const inside = e => { const b = e.getBoundingClientRect(); return b.height>0 && b.top>=box.top-1 && b.bottom<=box.bottom+1 }
  return {generate:inside(r.querySelector('#generate')), job:inside(r.querySelector('#view-title')), scrollTop:card.scrollTop}
})
test('generate visible without scrolling', async ({svc, lab}) => {
  const S = uilab.SCENES
  for (const [name, scene] of [['idle',S.idle],['running',null],['ready',S.ready],['readyFallback',S.readyFallback],['error',S.error],['offline',S.offline]]) {
    for (const mode of ['sub','dub']) {
      svc.setScene(scene || S.running)
      const p = await lab.open({mode})
      await uilab.settle(p)
      if (!scene) await p.waitForTimeout(2500)
      assert.deepEqual(await inView(p), {generate:true, job:true, scrollTop:0}, name+' '+mode)
      await p.close()
    }
  }
})

test('every button of the main screen is keyboard reachable', async ({svc, lab}) => {
  svc.setScene(uilab.SCENES.idle)
  const p = await lab.open({mode:'dub'})
  await uilab.settle(p)
  await p.locator('#redub-youtube #generate').focus()
  const reached = []
  for (let i = 0; i < 5; i++) {
    reached.push(await p.evaluate(() => { const a = document.querySelector('#redub-youtube').shadowRoot.activeElement; return a?.id || a?.dataset.action }))
    await p.keyboard.press(i<2 ? 'Tab' : 'Shift+Tab')
  }
  assert.deepEqual(reached, ['generate','subs','tune','subs','generate'])
  await p.close()
})

test('redo needs two clicks', async ({svc, lab}) => {
  svc.setScene(uilab.SCENES.ready)
  const p = await lab.open({mode:'dub'})
  await p.locator('#redub-youtube .card[data-view=done]').waitFor({timeout:10000})
  await p.locator('#redub-youtube #tune').click()
  const creates = () => svc.calls.filter(c => c.action==='create' && c.force).length
  const before = creates()
  await p.locator('#redub-youtube #redo').click()
  await p.locator('#redub-youtube').getByText('ยืนยันแปลใหม่ด้วย Gemini · สมดุล').waitFor({timeout:2000})
  await p.waitForTimeout(300)
  assert.equal(creates(), before, 'one click does not re-translate')
  await p.locator('#redub-youtube #redo').click()
  for (let i = 0; i < 20 && creates()===before; i++) await p.waitForTimeout(100)
  assert.equal(creates(), before+1, 'the second click re-translates')
  await p.close()
})

test('error shows the service detail', async ({svc, lab}) => {
  svc.setScene(uilab.SCENES.error)
  const p = await lab.open({mode:'dub'})
  await p.locator('#redub-youtube').getByText('ดูรายละเอียด').click({timeout:10000})
  await p.locator('#redub-youtube').getByText('TranslateError: quota exceeded for gemini-4-neon-medium').waitFor({timeout:10000})
  await p.close()
})

test('a stand-in voice says why: bad key is not "credit"', async ({svc, lab}) => {
  for (const [reason, text] of [['key','กุญแจ OpenRouter ใช้ไม่ได้'],['credit','เครดิต OpenRouter หมด']]) {
    const scene = uilab.SCENES.readyFallback
    const p = await openDub(svc, lab, {...scene, status:{...scene.status, altReason:reason}})
    await p.locator('#fbtext', {hasText:text}).waitFor({timeout:10000})
    await p.close()
  }
}, {sizes:[[854,480]]})

const P = p => p.locator('#redub-youtube')
const menuTitle = p => p.evaluate(() => document.querySelector('#redub-youtube').shadowRoot.querySelector('.card').classList.contains('in-menu')
  ? document.querySelector('#redub-youtube').shadowRoot.querySelector('.menu .title').textContent : '')
const tune = p => P(p).locator('#tune').click()
const openVoices = async p => { await tune(p); await P(p).locator('.menu .row[data-menu=voice]').click() }
async function openDub(svc, lab, scene = uilab.SCENES.idle) {
  svc.setScene(scene)
  const p = await lab.open({mode:'dub'})
  await uilab.settle(p)
  return p
}

test('pick voice through the menu', async ({svc, lab}) => {
  const p = await openDub(svc, lab)
  await tune(p)
  assert.equal(await menuTitle(p), 'ปรับแต่ง')
  await P(p).locator('.menu .row[data-menu=voice]').click()
  assert.equal(await menuTitle(p), 'เสียงพากย์')
  await P(p).locator('.menu .opt', {hasText:'Gemini Flash-Lite • Kore'}).click()
  assert.equal(await P(p).locator('#voice').inputValue(), 'gemini-lite-kore')
  assert.equal(await menuTitle(p), 'เสียงพากย์', 'the volume stays at hand after picking')
  for (let i = 0; i < 20; i++) {
    const s = (await lab.worker.evaluate(() => chrome.storage.local.get('settings'))).settings
    if (s.voice==='gemini-lite-kore') break
    await p.waitForTimeout(100)
  }
  assert.equal((await lab.worker.evaluate(() => chrome.storage.local.get('settings'))).settings.voice, 'gemini-lite-kore')
  await p.close()
})

test('a paid voice offers the direction choice and the job carries it', async ({svc, lab}) => {
  const p = await openDub(svc, lab)
  await tune(p)
  assert.equal(await P(p).locator('.menu .row', {hasText:'การกำกับเสียง'}).count(), 0, 'Edge has no direction')
  await P(p).locator('.menu .row[data-menu=voice]').click()
  await P(p).locator('.menu .opt', {hasText:'Gemini Flash-Lite • Kore'}).click()
  await p.keyboard.press('Escape')
  const row = P(p).locator('.menu .row', {hasText:'การกำกับเสียง'})
  assert.match(await row.innerText(), /พากย์ดี/, 'listening is the default')
  await row.click()
  assert.equal(await menuTitle(p), 'การกำกับเสียง')
  await P(p).locator('.menu', {hasText:'ใช้เวลาเพิ่มราว 15%'}).waitFor({timeout:5000})
  await P(p).locator('.menu .opt', {hasText:'เร็ว'}).click()
  assert.equal(await P(p).locator('#direct').inputValue(), 'fast')
  assert.match(await P(p).locator('.menu .row', {hasText:'การกำกับเสียง'}).innerText(), /เร็ว/)
  for (let i = 0; i < 20; i++) {
    if ((await lab.worker.evaluate(() => chrome.storage.local.get('settings'))).settings?.direct==='fast') break
    await p.waitForTimeout(100)
  }
  assert.equal((await lab.worker.evaluate(() => chrome.storage.local.get('settings'))).settings.direct, 'fast')
  await p.keyboard.press('Escape')
  svc.calls.length = 0
  await P(p).locator('#generate').click()
  for (let i = 0; i < 30 && !svc.calls.some(c => c.action==='create'); i++) await p.waitForTimeout(100)
  const create = svc.calls.find(c => c.action==='create')
  assert.equal(create?.direct, 'fast', JSON.stringify(create))
  assert.equal(create.voice, 'gemini-lite-kore')
  await p.close()
}, {sizes:[[854,480]]})

test('a dub that could not hear the original says so', async ({svc, lab}) => {
  const scene = uilab.SCENES.ready
  const p = await openDub(svc, lab, {...scene, status:{...scene.status, direction:{mode:'fast', fellBack:'download'}}})
  await P(p).locator('#fbtext', {hasText:'ฟังเสียงต้นฉบับไม่ได้ ใช้แบบเร็วแทน'}).waitFor({timeout:10000})
  await p.close()
}, {sizes:[[854,480]]})

test('one voice clip for a whole sentence still changes the subtitle line by line', async ({svc, lab}) => {
  const scene = uilab.SCENES.ready
  const subs = [[0,1.5,'มันตลกดีนะ'],[1.5,8,'ในชีวิตเรา']]
  const p = await openDub(svc, lab, {...scene, status:{...scene.status, cues:[[0,8,'มันตลกดีนะ ในชีวิตเรา']], subs}})
  await P(p).locator('#generate',{hasText:'เล่นเสียงไทย'}).waitFor({timeout:10000})
  await P(p).locator('#generate').click()
  const line = () => p.evaluate(() => document.querySelector('#redub-subs')?.shadowRoot.querySelector('p')?.textContent || '')
  await p.waitForFunction(() => document.querySelector('video').currentTime > .3, null, {timeout:10000})
  await p.waitForFunction(() => (document.querySelector('#redub-subs')?.shadowRoot.querySelector('p')?.textContent || '') !== '', null, {timeout:5000})
  assert.equal(await line(), 'มันตลกดีนะ')
  await p.waitForFunction(() => document.querySelector('video').currentTime > 1.8, null, {timeout:10000})
  await p.waitForTimeout(150)
  assert.equal(await line(), 'ในชีวิตเรา')
  const asked = svc.calls.filter(m => m.action === 'audio').map(m => m.index)
  assert(asked.length && asked.every(i => i === 0), 'the one clip plays across both lines: '+asked)
  await p.close()
}, {sizes:[[854,480]]})

test('OpenRouter translates with no model menu and the job carries the options-page model', async ({svc, lab}) => {
  svc.setScene(uilab.SCENES.idle)
  const p = await lab.open({mode:'sub', provider:'openrouter', orModel:'acme/fancy-model:free'})
  await uilab.settle(p)
  assert(await P(p).locator('#model').isHidden(), 'no Gemini model menu for OpenRouter')
  await tune(p)
  assert.equal(await P(p).locator('.menu [data-menu=translate] .v').innerText(), 'OpenRouter · fancy-model:free')
  await P(p).locator('.menu [data-menu=translate]').click()
  assert.match(await P(p).locator('.menu-body').innerText(), /ส่งข้อความให้ OpenRouter แปล/)
  await p.keyboard.press('Escape')
  await p.keyboard.press('Escape')
  svc.calls.length = 0
  await P(p).locator('[data-action=subs]').click()
  for (let i = 0; i < 30 && !svc.calls.some(c => c.action==='create'); i++) await p.waitForTimeout(100)
  const create = svc.calls.find(c => c.action==='create')
  assert.equal(create?.provider, 'openrouter', JSON.stringify(create))
  assert.equal(create.orModel, 'acme/fancy-model:free')
  assert(!('model' in create), 'the service resolves the model')
  await p.close()
}, {sizes:[[854,480]]})

test('OpenRouter without a key says where the key goes and cannot start', async ({svc, lab}) => {
  const why = 'ใส่ OPENROUTER_API_KEY ใน ~/.config/sabai/keys.env'
  svc.setScene({...uilab.SCENES.idle, voices:{chars:0, voices:voices.list({},0), translators:{openrouter:{ready:false, why}}}})
  const p = await lab.open({mode:'sub', provider:'openrouter'})
  await uilab.settle(p)
  await P(p).locator('.card[data-view=key]').waitFor({timeout:10000})
  await P(p).getByText('ดูรายละเอียด').click()
  await P(p).locator('#detail', {hasText:why}).waitFor({timeout:10000})
  assert(await P(p).getByRole('button', {name:'ตั้งค่า', exact:true}).isVisible(), 'the settings page is one press away')
  assert.equal(await P(p).locator('#generate').getAttribute('data-action'), 'local', 'no job without the key; this device can do it')
  await p.close()
}, {sizes:[[854,480]]})

test('a dub whose model cannot listen says so', async ({svc, lab}) => {
  const scene = uilab.SCENES.ready
  const p = await openDub(svc, lab, {...scene, status:{...scene.status, direction:{mode:'fast', fellBack:'model'}}})
  await P(p).locator('#fbtext', {hasText:'รุ่นนี้ฟังเสียงไม่ได้ ใช้แบบเร็วแทน'}).waitFor({timeout:10000})
  await p.close()
}, {sizes:[[854,480]]})

test('escape goes back one level', async ({svc, lab}) => {
  const p = await openDub(svc, lab)
  await openVoices(p)
  await p.keyboard.press('Escape')
  assert.equal(await menuTitle(p), 'ปรับแต่ง')
  await p.keyboard.press('Escape')
  assert.equal(await menuTitle(p), '')
  assert(await P(p).locator('#generate').isVisible())
  await p.keyboard.press('Escape')
  assert(await P(p).isHidden(), 'escape on the main page hides the panel')
  await p.close()
})

test('disabled voice cannot be picked', async ({svc, lab}) => {
  const list = require('./voices.cjs').list({}, 35000)
  const p = await openDub(svc, lab, {...uilab.SCENES.idle, voices:{chars:35000, voices:list}})
  // the page asks for prices when it opens, and the answer draws its rows again
  const asked = () => svc.calls.filter(call => call.action==='voices').length
  const before = asked()
  await tune(p)
  await P(p).evaluate(host => {
    const body = host.shadowRoot.querySelector('.menu-body')
    window.drawn = 0
    new MutationObserver(() => { drawn++ }).observe(body, {childList:true})
  })
  await P(p).locator('.menu .row[data-menu=voice]').click()
  await p.waitForFunction(() => drawn>=2)
  assert.equal(asked(), before+1)
  const kore = P(p).locator('.menu .opt', {hasText:'Gemini Flash-Lite • Kore'})
  assert.equal(await kore.getAttribute('aria-disabled'), 'true')
  assert.match(await kore.getAttribute('title'), /OPENROUTER_API_KEY/)
  await kore.click({force:true})
  assert.equal(await P(p).locator('#voice').inputValue(), 'edge-premwadee')
  await p.close()
})

test('a press held while the menu is drawn again still counts', async ({svc, lab}) => {
  const p = await openDub(svc, lab, uilab.SCENES.idle)
  await openVoices(p)
  await p.waitForTimeout(600)   // the prices asked for by this page draw it once more
  const row = P(p).locator('.menu .opt').filter({hasText:'นิวัฒน์'})
  const box = await row.boundingBox()
  await p.mouse.move(box.x+box.width/2, box.y+box.height/2)
  await p.mouse.down()
  // another language draws every row again
  await lab.worker.evaluate(async () => {
    const {settings} = await chrome.storage.local.get('settings')
    await chrome.storage.local.set({settings:{...settings, uiLang:'en'}})
  })
  await P(p).locator('#tune').filter({hasText:/[A-Za-z]/}).waitFor({state:'attached',timeout:4000})
  await p.waitForTimeout(500)
  await p.mouse.up()
  for (let i = 0; i < 20 && await P(p).locator('#voice').inputValue()!=='edge-niwat'; i++) await p.waitForTimeout(100)
  assert.equal(await P(p).locator('#voice').inputValue(), 'edge-niwat')
  assert.doesNotMatch(await menuTitle(p), /[ก-๙]/, 'drawn in the new language after the press')
  await p.close()
})

test('long value truncates', async ({svc, lab}) => {
  const list = require('./voices.cjs').list({}, 35000).map(v => v.id==='edge-premwadee' ? {...v, label:'Edge • '+'เปรมวดีชื่อยาวมาก'.repeat(6)+' (หญิง)'} : v)
  const p = await openDub(svc, lab, {...uilab.SCENES.idle, voices:{chars:35000, voices:list}})
  await tune(p)
  const r = await p.evaluate(() => {
    const root = document.querySelector('#redub-youtube').shadowRoot
    const row = root.querySelector('.menu .row[data-menu=voice]'), card = root.querySelector('.card').getBoundingClientRect()
    const chev = row.querySelector('.chev').getBoundingClientRect()
    return {h:row.getBoundingClientRect().height, inside:chev.right <= card.right, long:row.querySelector('.v').textContent.length}
  })
  assert(r.long > 40, 'the long name is on the row')
  assert.equal(r.h, 40)
  assert(r.inside, 'the arrow stays inside the panel')
  await p.close()
})

test('settings are locked while a job runs', async ({svc, lab}) => {
  svc.setScene(uilab.SCENES.idle)
  const p = await openDub(svc, lab)
  svc.setScene(uilab.SCENES.running)
  await openVoices(p)
  // the job turns up while a page that would change it is open
  await P(p).locator('#voice').evaluate(e => { e.value = 'edge-niwat'; e.dispatchEvent(new Event('change',{bubbles:true})) })
  await P(p).locator('progress').waitFor({state:'visible',timeout:10000})
  assert.equal(await menuTitle(p), '', 'the page closes')
  assert(await P(p).locator('#tune').isHidden())
  await p.close()
})

test('a playing job keeps only the settings that do not change it', async ({svc, lab}) => {
  const scene = uilab.SCENES.ready
  const p = await openDub(svc, lab, {...scene, status:{...scene.status, stage:'voice', pct:50, covered:[[0,8]], complete:false}})
  await P(p).locator('[data-action=play]').click()
  await P(p).locator('.card[data-view=playing]').waitFor({timeout:5000})
  await tune(p)
  assert.deepEqual(await P(p).locator('.menu .row').evaluateAll(rows => rows.map(r => r.dataset.menu)), ['subs','original'])
  await p.close()
})

test('subtitle menu keeps both choices', async ({svc, lab}) => {
  const p = await openDub(svc, lab)
  await tune(p)
  await P(p).locator('.menu [data-menu=subs]').click()
  await P(p).locator('.menu .opt', {hasText:'ใหญ่'}).click()
  await P(p).locator('.menu .opt', {hasText:'ด้านบน'}).click()
  assert.equal(await P(p).locator('#subsize').inputValue(), '1.3')
  assert.equal(await P(p).locator('#subpos').inputValue(), 'top')
  await p.keyboard.press('Escape')
  assert.equal(await P(p).locator('.menu [data-menu=subs] .v').innerText(), 'ใหญ่ · ด้านบน')
  await p.close()
})

test('a double click on background separation asks once', async ({svc, lab}) => {
  const p = await openDub(svc, lab)
  await tune(p)
  svc.calls.length = 0
  await P(p).locator('#separate').dblclick()
  await p.waitForTimeout(300)
  assert.equal(svc.calls.filter(c => c.action==='separate').length, 1)
  assert.equal(await menuTitle(p), 'ปรับแต่ง', 'and nothing else on the page is pressed')
  await p.close()
})

test('controls while playing', async ({svc, lab}) => {
  const p = await openDub(svc, lab, uilab.SCENES.ready)
  await P(p).locator('#generate',{hasText:'เล่นเสียงไทย'}).waitFor({timeout:10000})
  await P(p).locator('#generate').click()
  const volume = P(p).locator('#dub-volume')
  await volume.waitFor({state:'visible',timeout:5000})
  assert(await P(p).locator('#generate',{hasText:'ปิดเสียงพากย์'}).isVisible())
  assert(await P(p).locator('#close').isVisible(), 'hide stays reachable')
  const drag = (input, value) => input.evaluate((e, value) => { e.value = value; e.dispatchEvent(new Event('input',{bubbles:true})) }, value)
  await drag(volume, '150')
  assert.equal(await p.evaluate(() => document.querySelector('#redub-youtube').dataset.dubGain), '1.5')
  assert.equal(await P(p).locator('#play-controls .v').first().innerText(), '150%')
  // the level of the original under the Thai voice
  await p.evaluate(() => { document.querySelector('video').volume = 1 })
  await drag(P(p).locator('#original-volume'), '40')
  await p.waitForFunction(() => Math.abs(document.querySelector('video').volume-.4)<.02, null, {timeout:5000})
  // Thai subtitles off and on, the voice goes on
  const line = () => p.evaluate(() => document.querySelector('#redub-subs').shadowRoot.querySelector('p').textContent)
  await p.waitForFunction(() => document.querySelector('#redub-subs').shadowRoot.querySelector('p').textContent, null, {timeout:5000})
  await P(p).locator('#dub-subs').click()
  await p.waitForTimeout(200)
  assert.equal(await line(), '')
  assert.equal(await P(p).locator('#dub-subs').getAttribute('aria-checked'), 'false')
  await P(p).locator('#dub-subs').click()
  // muting the original takes its level to zero
  await tune(p)
  await P(p).locator('.menu [data-menu=original]').click()
  await P(p).locator('.menu .opt',{hasText:'ปิด'}).click()
  assert.equal(await P(p).locator('#original').inputValue(), 'mute')
  await p.keyboard.press('Escape')
  assert(await volume.isVisible(), 'back on the controls after picking')
  assert.equal(await P(p).locator('#original-volume').inputValue(), '0')
  await P(p).locator('#generate').click()
  await P(p).locator('.card[data-view=done]').waitFor()
  assert(await volume.isHidden())
  const {settings} = await lab.worker.evaluate(() => chrome.storage.local.get('settings'))
  assert.deepEqual([settings.dubVolume,settings.originalVolume,settings.dubSubs,settings.original], [150,40,true,'mute'], 'all of it is remembered')
  await p.close()
})

test('labels are plain Thai', async ({svc, lab}) => {
  const p = await openDub(svc, lab, uilab.SCENES.ready)
  await P(p).locator('.card[data-view=done]').waitFor({timeout:10000})
  let seen = await P(p).locator('.main').innerText()
  await tune(p)
  assert.equal(await P(p).locator('[data-menu=translate] .v').innerText(), 'Gemini · สมดุล')
  assert.equal(await P(p).locator('[data-menu=track] .v').innerText(), 'ญี่ปุ่น · อัตโนมัติ')
  seen += await P(p).locator('.menu-body').innerText()
  assert.doesNotMatch(seen, /carbon|neon|Antigravity/)
  await p.close()
})

const focusIn = p => p.evaluate(() => !!document.querySelector('#redub-youtube').shadowRoot.activeElement)
test('final: keyboard pick in a menu that stays open keeps focus', async ({svc, lab}) => {
  const p = await openDub(svc, lab)
  await tune(p)
  await P(p).locator('.menu [data-menu=subs]').focus()
  await p.keyboard.press('Enter')
  await P(p).locator('.menu .opt',{hasText:'ใหญ่'}).focus()
  await p.keyboard.press('Enter')
  assert.equal(await P(p).locator('#subsize').inputValue(), '1.3')
  assert(await focusIn(p), 'focus stays inside the panel')
  await p.keyboard.press('Escape')
  assert.equal(await menuTitle(p), 'ปรับแต่ง', 'the next Escape still goes back')
  await p.close()
})

test('final: background separation is reachable by Tab', async ({svc, lab}) => {
  const p = await openDub(svc, lab)
  await tune(p)
  let hit = false
  for (let i = 0; i < 10 && !hit; i++) {
    await p.keyboard.press('Tab')
    hit = await p.evaluate(() => document.querySelector('#redub-youtube').shadowRoot.activeElement?.id==='separate')
  }
  assert(hit, '#separate takes focus')
  await p.close()
})

test('final: the main button stays in view beside a long error and an update note', async ({svc, lab, size}) => {
  const scene = {...uilab.SCENES.error, extension:'9.9.9', status:{...uilab.SCENES.error.status, detail:'TranslateError: '+'quota exceeded for this model, try again later. '.repeat(10)}}
  const p = await openDub(svc, lab, scene)
  await P(p).locator('#update').waitFor({state:'visible',timeout:8000})
  await P(p).getByText('ดูรายละเอียด').click()
  const seen = await inView(p)
  assert.equal(seen.generate, true)
  assert.equal(seen.scrollTop, 0)
  await p.close()
})

test('final: redo disarms when the settings change', async ({svc, lab}) => {
  svc.setScene(uilab.SCENES.ready)
  const p = await lab.open({mode:'dub'})
  await P(p).locator('.card[data-view=done]').waitFor({timeout:10000})
  await tune(p)
  await P(p).locator('#redo').click()
  await P(p).getByText('ยืนยันแปลใหม่').waitFor({timeout:2000})
  await P(p).locator('#provider').evaluate(e => { e.value = 'local'; e.dispatchEvent(new Event('change',{bubbles:true})) })
  await P(p).locator('#redo').waitFor()
  await p.waitForTimeout(300)
  assert.equal(await P(p).locator('#redo').innerText(), 'แปลใหม่')
  await p.close()
})

test('final: rows follow values set by the panel itself', async ({svc, lab}) => {
  svc.setScene({...uilab.SCENES.ready, background:'running'})
  const p = await lab.open({mode:'dub', original:'music'})
  await P(p).locator('.card[data-view=done]').waitFor({timeout:10000})
  await tune(p)
  assert.equal(await P(p).locator('[data-menu=original] .v').textContent(), 'เบาลง', 'music waits for the background')
  svc.setScene({...uilab.SCENES.ready, background:'ready'})   // separation finishes while the panel is open
  for (let i = 0; i < 60 && await P(p).locator('#original').inputValue()!=='music'; i++) await p.waitForTimeout(100)
  assert.equal(await P(p).locator('#original').inputValue(), 'music')
  assert.equal(await P(p).locator('[data-menu=original] .v').textContent(), 'เฉพาะดนตรี')
  await p.close()
})

test('final: a disabled voice shows its reason', async ({svc, lab}) => {
  const list = require('./voices.cjs').list({}, 35000)
  const p = await openDub(svc, lab, {...uilab.SCENES.idle, voices:{chars:35000, voices:list}})
  await openVoices(p)
  assert.match(await P(p).locator('.menu .opt', {hasText:'Gemini Flash-Lite • Kore'}).innerText(), /OPENROUTER_API_KEY/)
  await p.close()
})

test('main button in view with the picker open', async ({svc, size, port}) => {
  const longLab = await uilab.launch({port, size, clip:uilab.ensureClip()})
  try {
    for (const mode of ['sub', 'dub']) {
      svc.setScene(uilab.SCENES.idle)
      const p = await longLab.open({mode}, {time:720})
      await uilab.settle(p)
      await tune(p)
      await P(p).locator('#pick-range').click()
      await P(p).locator('#range-picker').waitFor({state:'visible', timeout:5000})
      assert.deepEqual(await inView(p), {generate:true, job:true, scrollTop:0}, 'picker open ' + mode)
      await p.close()
    }
  } finally { await longLab.close() }
})

// Both sizes, two browsers each: every one has its own service, port and share of the tests.
;(async () => {
  const only = process.argv[2]
  let failed = 0
  await Promise.all([[[854,480],0,18421],[[854,480],1,18443],[[1280,720],0,18441],[[1280,720],1,18442]].map(async ([size,share,port]) => {
    const name = size.join('x')
    const mine = tests.filter((t,i) => i%2===share && (!only || t.name.includes(only)) && (!t.sizes || t.sizes.some(s => s.join('x')===name)))
    const svc = await uilab.start({port, delay:300})
    try {
      const lab = await uilab.launch({port, size})
      try {
        for (const t of mine) {
          try { await t.fn({svc, lab, size, port}); console.log('PASS', name, t.name) }
          catch (e) { failed++; console.log('FAIL', name, t.name, '\n ', e.message) }
        }
      } finally { await lab.close() }
    } finally { svc.close() }
  }))
  if (failed) { console.log(failed+' failed'); process.exit(1) }
})()
