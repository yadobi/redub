const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const {launch,start} = require('./uilab.cjs')
const {chromium} = require('playwright-core')
const {routeOpenedClips,fakePrices,countPrices} = require('./testlib.cjs')

const saved = 'savedaaaaaa', subs = 'subsaaaaaaa', partial = 'partaaaaaaa', fresh = 'newaaaaaaaa', closingId = 'closeaaaaaa'
const clips = [
  {id:saved,title:'<b>Saved clip</b>',items:[{voices:['piper']}]},
  {id:subs,title:'Subtitles only',items:[{}]},
  {id:partial,title:'Partly dubbed',items:[{rangeVoices:[{voice:'piper',covered:[[0,92]]}]}]},
  {id:fresh,title:'Unstarted clip',items:[]},
  {id:closingId,title:'A video to delete on close',items:[]},
]
const thumb = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="#28485b"/><circle cx="245" cy="49" r="20" fill="#79e8cb"/><path d="M0 180V148l90-83 72 66 38-33 120 82" fill="#527c88"/></svg>'

async function eventually(check,message,timeout=5000) {
  const deadline = Date.now()+timeout
  do {
    if (await check()) return
    await new Promise(resolve => setTimeout(resolve,100))
  } while (Date.now()<deadline)
  assert.fail(message)
}

// The OpenRouter key on the settings page. OpenRouter and Chrome's permission prompt are faked in the
// page; a request that got past the fake is aborted and counted.
async function keySettings(ctx,worker,open,shot) {
  const key = 'sk-or-' + 'test'.repeat(5)
  let leaked = 0
  await ctx.route('https://openrouter.ai/**',route => { leaked++; return route.abort() })
  await worker.evaluate(() => { pageFixture.gemini = true; pageFixture.keyed = false })
  const page = await open('options.html')
  const logs = []
  page.on('console',message => logs.push(message.text()))
  page.on('pageerror',error => logs.push(String(error)))
  await page.addInitScript(() => {
    const real = window.fetch.bind(window)
    window.seen = {events:[],requests:[],messages:[]}
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    AbortSignal.timeout = ms => {
      seen.events.push('timeout:'+ms)
      return timeout(sessionStorage.fast ? 200 : ms)
    }
    window.fetch = async (url,init) => {
      if (!String(url).startsWith('https://openrouter.ai/')) return real(url,init)
      seen.events.push('fetch')
      seen.requests.push({url:String(url),auth:init.headers.Authorization,redirect:init.redirect,credentials:init.credentials})
      const answer = sessionStorage.router || 'limited'
      if (answer==='hang') return new Promise((resolve,reject) => init.signal.addEventListener('abort',() => {
        seen.events.push('aborted')
        reject(new DOMException('Aborted','AbortError'))
      }))
      if (answer==='offline') throw new TypeError('Failed to fetch')
      if (answer==='401') return new Response('{}',{status:401})
      return Response.json({data:answer==='unlimited' ? {limit:null,limit_remaining:null} : {limit:5,limit_remaining:3.5}})
    }
    chrome.permissions.request = async spec => {
      // window.event is set only while the submit handler has not yet awaited anything
      seen.events.push('request:'+spec.origins+':'+(['submit','click'].includes(window.event?.type)))
      if (sessionStorage.permission==='hold') await new Promise(resolve => { window.releasePermission = resolve })
      if (sessionStorage.permission==='no') return false
      sessionStorage.permission = 'yes'
      return true
    }
    chrome.permissions.contains = async () => sessionStorage.permission==='yes'
    const send = chrome.runtime.sendMessage.bind(chrome.runtime)
    chrome.runtime.sendMessage = (message,...rest) => {
      seen.messages.push(JSON.stringify(message))
      return send(message,...rest)
    }
  })
  await page.reload()
  const section = page.locator('[data-setting=better-voices]')
  const field = section.getByLabel('OpenRouter key')
  const save = section.getByRole('button',{name:'บันทึก'})
  const note = section.locator('#better-note')
  const connected = section.getByText('เชื่อมแล้ว',{exact:true})
  const broken = section.getByText('มี key แล้ว แต่ใช้ไม่ได้',{exact:true})
  const allow = section.getByRole('button',{name:'อนุญาต',exact:true})
  const removeButton = section.getByRole('button',{name:'ลบ key'})
  const events = () => page.evaluate(() => seen.events.filter(e => !e.startsWith('timeout')))
  const stored = () => page.evaluate(() => redubKey.get())
  const set = values => page.evaluate(values => Object.assign(sessionStorage,values),values)
  const changes = () => page.evaluate(() => seen.messages.filter(m => m.includes('key-changed')))

  assert.equal(await section.locator('h2').textContent(),'เสียงคุณภาพดี')
  assert.equal(await section.getByRole('link').getAttribute('href'),'https://openrouter.ai/settings/keys')
  assert.match(await section.innerText(),/\$5/)
  assert.match(await section.innerText(),/ไม่เข้ารหัส/)
  assert.match(await section.innerText(),/ฟรี/)
  assert.equal(await field.getAttribute('type'),'password')
  assert.equal(await field.getAttribute('autocomplete'),'off')
  assert.equal(await connected.count(),0)
  const voice = page.locator('[data-setting=voice]').getByLabel('เสียงพากย์',{exact:true})
  assert.equal(await voice.inputValue(),'','automatic by default')
  const automatic = voice.locator('option[value=""]')
  assert.equal(await automatic.textContent(),'อัตโนมัติ (เสียงพื้นฐาน ฟรี)')
  assert.doesNotMatch(await page.locator('[data-setting=voice] > div').first().innerText(),/ฟรี/,'the heading does not call every voice free')
  assert(await voice.locator('option[value=gemini-kore]').isDisabled(),'no key yet')

  await field.fill('not a key'); await save.click()
  await note.getByText(/ต้องขึ้นต้นด้วย sk-or-/).waitFor()
  assert.deepEqual(await page.evaluate(() => seen.events),[],'a bad format asks for nothing')

  await set({permission:'no'})
  await field.fill(key); await save.click()
  await note.getByText(/ไม่ได้อนุญาต/).waitFor()
  assert.deepEqual(await events(),['request:https://openrouter.ai/*:true'])
  assert.equal(await stored(),null)

  await set({permission:'',router:'401'}); await save.click()
  await note.getByText(/ไม่รับ key นี้/).waitFor()
  assert.equal(await stored(),null)
  await set({router:'offline'}); await save.click()
  await note.getByText('ตรวจ key กับ OpenRouter ไม่สำเร็จ ยังไม่ได้บันทึก ลองใหม่อีกครั้ง').waitFor({timeout:15000})
  assert.equal(await stored(),null)
  // no answer at all: the check gives up by itself
  await set({router:'hang',fast:'1'})
  await page.evaluate(() => { seen.events.length = 0 })
  await save.click()
  await note.getByText(/ตรวจ key กับ OpenRouter ไม่สำเร็จ/).waitFor({timeout:5000})
  assert.deepEqual((await page.evaluate(() => seen.events)).filter(e => e!=='fetch'),
    ['request:https://openrouter.ai/*:true','timeout:20000','aborted'])
  await page.evaluate(() => sessionStorage.removeItem('fast'))
  assert.deepEqual(await changes(),[])

  await set({router:'limited'})
  await worker.evaluate(() => { pageFixture.keyed = true })
  await page.evaluate(() => { seen.events.length = 0 })
  await field.fill('  '+key+' '); await save.click()
  await connected.waitFor()
  await section.getByText('วงเงินเหลือ $3.50 จาก $5.00').waitFor()
  assert.deepEqual(await events(),['request:https://openrouter.ai/*:true','fetch'])
  assert.deepEqual(await page.evaluate(() => seen.requests.at(-1)),
    {url:'https://openrouter.ai/api/v1/key',auth:'Bearer '+key,redirect:'error',credentials:'omit'})
  assert.equal(await stored(),key)
  assert.equal(await field.inputValue(),'')
  await eventually(async () => (await changes()).length===1,'key-changed after saving')
  await eventually(async () => !await voice.locator('option[value=gemini-kore]').isDisabled(),'Gemini voices open up')
  assert.equal(await automatic.textContent(),'อัตโนมัติ (มี key ใช้เสียงคุณภาพดี เสียเงิน)')
  // pressed twice while the first press is still going, and removal during it: one save, nothing removed
  await set({permission:'hold'})
  await page.evaluate(() => { seen.events.length = 0 })
  await field.fill(key)
  await page.evaluate(() => {
    const button = document.querySelector('#better-save')
    button.click()
    button.click()
  })
  assert(await save.isDisabled(),'save is off at once')
  assert(await removeButton.isDisabled(),'remove is off at once')
  await page.evaluate(() => document.querySelector('#better-remove').onclick())
  assert.equal(await stored(),key)
  await page.evaluate(() => releasePermission())
  await note.getByText('บันทึกแล้ว').waitFor()
  await eventually(() => save.isEnabled(),'save is on again')
  assert.deepEqual(await events(),['request:https://openrouter.ai/*:true','fetch'])
  await set({permission:'yes'})
  await voice.selectOption('gemini-kore')
  const settings = () => worker.evaluate(async () => (await chrome.storage.local.get('settings')).settings)
  await eventually(async () => (await settings())?.localVoice==='gemini-kore','localVoice saved')
  assert(!['gemini-kore',''].includes((await settings()).voice),'settings.voice is the service one')
  await shot(page,'settings-key-th')

  // opened again: connected at once, and a limit that cannot be read does not hide it
  await set({router:'unlimited'}); await page.reload()
  await connected.waitFor()
  await section.getByText(/ไม่ได้ตั้งวงเงิน/).waitFor()
  assert.equal(await voice.inputValue(),'gemini-kore')
  await set({router:'offline'}); await page.reload()
  await connected.waitFor({timeout:3000})
  await section.getByText(/ยังดูวงเงินคงเหลือไม่ได้/).waitFor({timeout:15000})
  assert(await connected.isVisible())
  assert(await allow.isHidden())
  await set({router:'401'}); await page.reload()
  await broken.waitFor()
  await section.getByText(/OpenRouter ไม่รับ key ที่บันทึกไว้/).waitFor()
  assert.equal(await connected.count(),0)
  await set({permission:'',router:'limited'}); await page.reload()
  await broken.waitFor()
  await section.getByText(/ยังไม่อนุญาต/).waitFor()
  assert.equal(await connected.count(),0)
  assert.deepEqual(await page.evaluate(() => seen.requests),[],'no permission: nothing is asked')
  await set({permission:'no'}); await allow.click()
  await note.getByText(/ยังไม่ได้อนุญาต/).waitFor()
  assert(await broken.isVisible())
  await set({permission:''})
  await page.evaluate(() => { seen.events.length = 0 })
  await allow.click()
  await connected.waitFor()
  await section.getByText('วงเงินเหลือ $3.50 จาก $5.00').waitFor()
  assert.deepEqual(await events(),['request:https://openrouter.ai/*:true','fetch'],'asked inside the click')
  assert(await allow.isHidden())
  // removing stops a limit check that is still running
  await set({router:'hang'}); await page.reload()
  await eventually(async () => (await page.evaluate(() => seen.requests.length))===1,'a check is running')
  await worker.evaluate(() => { pageFixture.keyed = false })
  await removeButton.click()
  await eventually(async () => (await events()).includes('aborted'),'the check is stopped')
  await eventually(async () => await stored()===null,'removed')
  await page.evaluate(key => redubKey.set(key),key)
  await worker.evaluate(() => { pageFixture.keyed = true })
  await set({router:'limited'}); await page.reload()
  await connected.waitFor()

  // nowhere but the key store
  const everywhere = await page.evaluate(async () => document.documentElement.outerHTML+JSON.stringify([
    await chrome.storage.local.get(),await chrome.storage.session.get(),await chrome.storage.sync.get(),
    {...localStorage},{...sessionStorage},seen.messages]))
  assert(!everywhere.includes(key))
  assert(!logs.join('\n').includes(key))
  assert(!(await worker.evaluate(() => JSON.stringify(pageFixture.calls))).includes(key))

  await worker.evaluate(() => { pageFixture.keyed = false })
  await section.getByRole('button',{name:'ลบ key'}).click()
  await note.getByText(/ยังใช้ได้ที่ OpenRouter/).waitFor()
  assert.equal(await stored(),null)
  assert.equal(await connected.count(),0)
  assert(await section.getByRole('button',{name:'ลบ key'}).isHidden())
  await eventually(async () => (await changes()).length===1,'key-changed after removing')
  await eventually(() => voice.locator('option[value=gemini-kore]').isDisabled(),'Gemini voices lock again')
  assert.equal(leaked,0,'no request reached OpenRouter')
  assert.deepEqual(await worker.evaluate(() => priceCalls),[],'the settings page needs no prices')
  await worker.evaluate(() => { pageFixture.gemini = false })
  await page.close()
}

// What each clip cost and stores, and deleting parts of it. The engine is a stand-in with the answers of the
// real one; the worker's messages, undo and queue check are real.
async function managePage() {
  const KORE = 'gemini-lite-kore', CHARON = 'gemini-lite-charon', MB = 1e6
  const names = {[KORE]:{th:'Gemini Flash-Lite • Kore (หญิง)',en:'Gemini Flash-Lite • Kore (female)'},
    [CHARON]:{th:'Gemini Flash-Lite • Charon (ชาย)',en:'Gemini Flash-Lite • Charon (male)'},piper:{th:'ในเครื่อง (Piper)',en:'Local (Piper)'}}
  const part = (voice,usd,bytes,covered) => ({voice,label:names[voice],usd,bytes,complete:!covered,covered:covered || [[0,900]]})
  const set = (provider,usd,parts,{lang='ja',track='a.ja',lostUsd=0} = {}) => {
    const model = provider==='chrome' ? 'chrome' : 'google/gemini-3.8-flash'
    return {name:[lang,track,provider,model.replace('/','__')].join('~'),lang,track,provider,model,usd,lostUsd,parts,
      voices:parts.filter(p => p.complete).map(p => p.voice),partialVoices:[],
      rangeVoices:parts.filter(p => !p.complete && p.covered.length).map(({voice,covered}) => ({voice,covered}))}
  }
  const clip = (id,title,items,lost=0) => ({id,title,duration:900,items,lost})
  const long = 'เดินเล่นริมแม่น้ำสายยาวในเมืองเก่าตอนเช้าตรู่ กับร้านกาแฟเล็ก ๆ ที่คนท้องถิ่นชอบแวะ และ-ชื่อที่ยาวมากโดยไม่มีช่องว่างเลย-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  const many = 'manyaaaaaaa', free = 'freeaaaaaaa', tracks = 'tracksaaaaa', emptied = 'emptyaaaaaa', failed = 'failaaaaaaa', none = 'noneaaaaaaa', unread = 'unreadaaaaa', thai = 'thaiaaaaaaa', mixed = 'mixedaaaaaa'
  const clips = [
    clip(many,long,[set('openrouter',.03,[part(KORE,.08,41*MB),part(CHARON,.03,14*MB,[[0,300]])]),set('chrome',0,[part('piper',0,38*MB)])]),
    clip(free,'Free clip',[set('chrome',0,[part('piper',0,38*MB)])]),
    clip(tracks,'Two languages',[set('openrouter',.004,[]),set('openrouter',.02,[],{lang:'en',track:'.en'}),set('openrouter',.02,[],{lang:'en',track:'.en-GB'})]),
    clip(emptied,'Emptied voice',[set('openrouter',.03,[part(KORE,.05,0,[[0,30]])])],.004),
    clip(failed,'Failed clip',[],.02),
    clip(none,'Nothing yet',[]),
    clip(unread,'Sizes unread',[set('openrouter',.03,[part(KORE,.08,null)])]),
    clip(thai,'Thai clip',[set('chrome',0,[part('piper',0,38*MB)],{lang:'th',track:'a.th'})],.02),
    clip(mixed,'Lost voice',[set('openrouter',.03,[],{lostUsd:.05}),set('chrome',0,[])]),
  ]
  const unknown = 'unknownaaaa'   // two sets with a voice that a redo emptied, from before spending was kept
  clips.push(clip(unknown,'Unknown cost',[set('openrouter',.03,[part(CHARON,.03,14*MB),part(KORE,null,0,[])]),set('chrome',0,[],{lang:'en',track:'.en'})]))
  clips.push(clip('nocostaaaaa','Thai, emptied',[set('openrouter',0,[part(KORE,null,0,[])],{lang:'th',track:'.th'})]))
  const lab = await launch({local:true,port:18458,size:[1280,720],patchExtension:routeOpenedClips})
  try {
    const {ctx,worker} = lab
    await ctx.route('https://i.ytimg.com/**',route => route.fulfill({contentType:'image/svg+xml',body:thumb}))
    await worker.evaluate(async clips => {
      globalThis.fake = {clips,jobs:[],calls:[]}
      const spent = ({items,lost}) => items.reduce((sum,i) => sum+i.usd+i.parts.reduce((s,p) => s+p.usd,i.lostUsd),lost)
      globalThis.redubLocal = async message => {
        fake.calls.push(message)
        const {action,id,name,voice,uiLang} = message, clip = fake.clips.find(c => c.id===id)
        if (action==='videos') return {videos:fake.clips.map(({lost,...c}) => ({...c,usd:spent({...c,lost}),
          items:c.items.map(i => ({...i,parts:i.parts.map(p => ({...p,label:p.label[uiLang] || 'no language: '+p.voice}))}))}))}
        if (action==='queue') return {jobs:fake.jobs}
        if (action==='remove') { fake.clips = fake.clips.filter(c => c.id!==id); return {removed:true} }
        if (action==='remove-part') {
          if (fake.holdRemove) await new Promise(resolve => { fake.release = resolve })
          clip.items = voice ? clip.items.map(i => i.name!==name ? i : {...i,parts:i.parts.filter(p => p.voice!==voice)}) : clip.items.filter(i => i.name!==name)
          return {removed:true}
        }
        return {}
      }
      await chrome.storage.local.set({noService:true,settings:{uiLang:'th'}})
    },clips)
    const url = worker.url().replace(/worker\.js$/,'library.html')
    const page = await ctx.newPage(), errors = []
    page.on('pageerror',error => errors.push(String(error)))
    await page.emulateMedia({colorScheme:'light',reducedMotion:'reduce'})
    await page.goto(url)
    const card = id => page.locator('.card[data-id="'+id+'"]')
    const dialog = page.locator('dialog#manage')
    const row = text => dialog.locator('.row').filter({has:page.locator('.name',{hasText:text})})
    const line = async text => (await row(text).locator('.line').textContent())
    const lines = () => dialog.locator('.row').evaluateAll(rows => rows.map(r => [r.querySelector('.name').textContent,r.querySelector('.line').textContent]))
    const asked = () => dialog.locator('.question').evaluateAll(all => all.map(q => q.textContent).filter(Boolean))
    const focus = () => page.evaluate(() => document.activeElement.getAttribute('aria-label') || document.activeElement.id)
    const open = async id => { await card(id).locator('.clip-manage').click(); await dialog.waitFor() }
    const set3 = 'ซับ Gemini 3.8 Flash', kore = 'เสียง '+names[KORE].th, charon = 'เสียง '+names[CHARON].th
    await card(many).waitFor()

    // the cards
    const spent = async id => card(id).locator('.spent').textContent()
    assert.equal(await spent(many),'ใช้เงินไป ≈ $0.14 · 93 MB')
    assert.equal(await spent(free),'ฟรี · 38 MB')
    assert.equal(await spent(tracks),'ใช้เงินไป ≈ $0.04 · ไม่ถึง 1 MB')
    assert.equal(await spent(emptied),'ใช้เงินไป ≈ $0.08 · ไม่ถึง 1 MB')
    assert.equal(await spent(failed),'ใช้เงินไป ≈ $0.02 · ไม่ถึง 1 MB')
    assert.equal(await spent(none),'ไม่ถึง 1 MB','nothing was made: no price')
    // an emptied voice has no part to play or to go on with
    assert.equal(await card(emptied).locator('.clip-status').textContent(),'มีแค่ซับ')
    assert.equal(await card(emptied).locator('.partial').count(),0)
    assert.equal(await card(many).locator('.partial').count(),1)
    assert.equal(await spent(unread),'ใช้เงินไป ≈ $0.11','no size when it cannot be read')
    await page.getByRole('button',{name:'จัดการ '+long,exact:true}).waitFor()
    assert.doesNotMatch(await page.locator('#videos').innerText(),/gemini-lite|Piper|no language/)

    // the dialog
    await open(many)
    assert(await dialog.evaluate(d => d.matches(':modal')))
    assert.equal(await focus(),'manage-close','it does not open on a delete button')
    assert.deepEqual(await lines(),[[set3,'ค่าแปล ≈ $0.03'],[kore+' ทั้งคลิป','≈ $0.08 · 41 MB'],[charon+' 0:00–5:00','≈ $0.03 · 14 MB'],
      ['ซับ Chrome','ค่าแปล ฟรี'],['เสียงพื้นฐาน ทั้งคลิป','ฟรี · 38 MB'],['รวมคลิปนี้','≈ $0.14 · 93 MB']])
    assert.equal(await dialog.locator('.set').count(),2)
    // the question, by mouse: a double click only asks, a press elsewhere takes it back
    await row(kore).getByRole('button').dblclick()
    assert.deepEqual(await asked(),['ได้พื้นที่คืน 41 MB · งานนี้ใช้เงินไป ≈ $0.08 ทำใหม่ต้องจ่ายอีก · ซับยังอยู่'])
    assert.equal(await row(kore).getByRole('button').textContent(),'ยืนยันลบ')
    assert.equal(await page.locator('#manage-said').textContent(),(await asked())[0],'it is read out')
    assert.equal(await row(kore).getByRole('button').getAttribute('aria-describedby'),await row(kore).locator('.question').getAttribute('id'))
    await page.locator('#manage-title').click()
    assert.deepEqual(await asked(),[])
    await row(kore).getByRole('button').click()
    await page.waitForTimeout(600)
    await row(set3).getByRole('button').click()
    assert.deepEqual(await asked(),['ได้พื้นที่คืน 55 MB · งานนี้ใช้เงินไป ≈ $0.14 ทำใหม่ต้องจ่ายอีก · เสียงในชุดนี้หายด้วย 2 เสียง'],'one question at a time')
    await page.waitForTimeout(600)
    await row('เสียงพื้นฐาน').getByRole('button').click()
    assert.deepEqual(await asked(),['ได้พื้นที่คืน 38 MB · งานนี้ไม่เสียเงิน ทำใหม่ได้ฟรี · ซับยังอยู่'])
    // the page's own look, and one with other numbers, keep the dialog, the question and the focus
    const looks = async () => {
      const queued = () => worker.evaluate(() => fake.calls.filter(call => call.action==='queue').length)
      const from = await queued()
      await eventually(async () => await queued()>=from+2,'two looks',9000)
    }
    await looks()
    await worker.evaluate(() => { fake.clips[0].items[0].usd = .04; fake.jobs = [{id:'workaaaaaaa',key:'w',title:'Job',stage:'voice',pct:1}] })
    await row('รวมคลิปนี้').getByText('≈ $0.15').waitFor({timeout:8000})
    assert.equal((await asked()).length,1)
    assert.equal(await focus(),'ยืนยันลบ เสียงพื้นฐาน')
    await worker.evaluate(() => { fake.clips[0].items[0].usd = .03; fake.jobs = [] })
    await row('รวมคลิปนี้').getByText('≈ $0.14').waitFor({timeout:8000})
    await page.keyboard.press('Escape')
    assert.deepEqual(await asked(),[])
    assert(await dialog.isVisible(),'the first Esc only takes the question back')
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})
    await eventually(async () => await focus()==='จัดการ '+long,'back on the button that opened it')

    // busy: the clip is named and nothing changes
    await page.keyboard.press('Enter')
    await dialog.waitFor()
    const parts = () => worker.evaluate(id => fake.clips.find(c => c.id===id)?.items.map(i => i.parts.map(p => p.voice)),many)
    const before = await parts()
    await worker.evaluate(([id,key]) => { fake.jobs = [{id,key:id+':'+key+'~x',stage:'queued'}] },[many,clips[0].items[0].name])
    for (const text of [kore,'รวมคลิปนี้']) {
      await row(text).getByRole('button').click()
      await page.waitForTimeout(600)
      await row(text).getByRole('button').click()
      await page.locator('#manage-problem',{hasText:/เดินเล่นริมแม่น้ำ.*หยุดงานก่อน/}).waitFor()
      assert.deepEqual(await asked(),[])
      await page.waitForTimeout(600)
    }
    assert.deepEqual(await parts(),before)
    await worker.evaluate(() => { fake.jobs = [] })

    // by keyboard, from the first button to the last: the focus goes on to the next delete button
    await page.locator('#manage-close').focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    assert.equal(await focus(),'ลบ '+kore)
    for (let i = 0; i < 4; i++) { await page.keyboard.down('Enter'); await page.waitForTimeout(40) }
    await page.keyboard.up('Enter')
    assert.equal((await asked()).length,1,'a held key is one press')
    await worker.evaluate(() => { fake.holdRemove = true })
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    assert.equal(await focus(),'กำลังลบ '+kore)
    await eventually(() => worker.evaluate(() => Boolean(fake.release)),'the deletion is on its way')
    await worker.evaluate(() => { fake.holdRemove = false; fake.release() })
    await row(kore).waitFor({state:'detached'})
    await eventually(async () => await focus()==='ลบ '+charon,'the next delete button has the focus')
    assert.equal(await page.locator('#manage-said').textContent(),'ลบแล้ว: '+kore)
    assert.equal(await line('รวมคลิปนี้'),'≈ $0.06 · 52 MB')
    assert.equal(await spent(many),'ใช้เงินไป ≈ $0.06 · 52 MB','the card follows')
    assert.deepEqual(await worker.evaluate(() => fake.calls.filter(c => c.action==='remove-part').map(c => [c.id,c.voice])),[[many,KORE]])
    await page.keyboard.press('Shift+Tab')
    assert.equal(await focus(),'ลบทั้งชุด '+set3)
    await page.keyboard.press('Enter')
    assert.match((await asked())[0],/หายด้วย 1 เสียง$/)
    await page.keyboard.press('Enter')
    await row(set3).waitFor({state:'detached'})
    await eventually(async () => await focus()==='ลบทั้งชุด ซับ Chrome','then the next set')
    // the last set goes with the clip, and can be undone
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await dialog.waitFor({state:'hidden'})
    await eventually(async () => await focus()==='undo-'+many,'the undo button has the focus')
    assert.equal(await page.locator('.undo-row[data-id="'+many+'"] span').textContent(),'ลบ “'+long+'” แล้ว · ฟรี · 38 MB')
    assert.equal(await worker.evaluate(() => fake.calls.filter(c => c.action==='remove-part').length),2)
    await page.keyboard.press('Enter')
    await card(many).waitFor()

    // what making it again costs follows from what goes, not from money spent on work that failed
    const whole = 'คลิปนี้จะออกจากคลังทั้งคลิป เลิกทำได้'
    const says = async text => {
      await row(text).getByRole('button').click()
      const [said] = await asked()
      await page.waitForTimeout(600)
      return said
    }
    await open(thai)
    assert.deepEqual((await lines())[0],['ซับไทยของคลิป','ฟรี'])
    assert.equal(await says('ซับไทยของคลิป'),'ได้พื้นที่คืน 38 MB · งานนี้ใช้เงินไป ≈ $0.02 แต่ทำใหม่ได้ฟรี · เสียงในชุดนี้หายด้วย 1 เสียง · '+whole)
    assert.equal(await says('รวมคลิปนี้'),'ได้พื้นที่คืน 38 MB · งานนี้ใช้เงินไป ≈ $0.02 แต่ทำใหม่ได้ฟรี · '+whole)
    await page.locator('#manage-close').click()
    await open(mixed)
    assert.equal(await says(set3),'ได้พื้นที่คืน ไม่ถึง 1 MB · งานนี้ใช้เงินไป ≈ $0.08 ทำใหม่ต้องจ่ายอีก','with the voice that left no record')
    assert.equal(await says('รวมคลิปนี้'),'ได้พื้นที่คืน ไม่ถึง 1 MB · งานนี้ใช้เงินไป ≈ $0.08 ทำใหม่ต้องจ่ายอีก · '+whole)
    await page.locator('#manage-close').click()
    await open(failed)
    assert.equal(await says('รวมคลิปนี้'),'ได้พื้นที่คืน ไม่ถึง 1 MB · ใช้เงินไป ≈ $0.02 · '+whole)
    await page.locator('#manage-close').click()

    // names, numbers under a cent, sizes that cannot be read, work that left nothing
    await open(tracks)
    assert.deepEqual((await lines()).slice(0,3),[[set3+' · ญี่ปุ่น (อัตโนมัติ)','ค่าแปล < $0.01 · ไม่ถึง 1 MB'],
      [set3+' · อังกฤษ · en','ค่าแปล ≈ $0.02 · ไม่ถึง 1 MB'],[set3+' · อังกฤษ · en-GB','ค่าแปล ≈ $0.02 · ไม่ถึง 1 MB']])
    await page.locator('#manage-close').click()
    await open(emptied)
    assert.deepEqual(await lines(),[[set3,'ค่าแปล ≈ $0.03'],[kore+' ต้องพากย์ใหม่','≈ $0.05 · ไม่ถึง 1 MB'],
      ['งานที่ไม่สำเร็จและไม่มีอะไรเก็บไว้','< $0.01'],['รวมคลิปนี้','≈ $0.08 · ไม่ถึง 1 MB']])
    assert.equal(await dialog.locator('.lost button').count(),0)
    await row(kore).getByRole('button').click()
    await page.waitForTimeout(600)
    await row(kore).getByRole('button').click()
    await row(kore).waitFor({state:'detached'})
    await page.locator('#manage-close').click()
    assert.equal(await spent('nocostaaaaa'),'ไม่ถึง 1 MB','not called free')
    await open(unknown)
    const [first,,emptyVoice] = await lines()
    assert.match(first[1],/^ค่าแปล ≈ \$0\.03$/)
    assert.deepEqual(emptyVoice,[kore+' ต้องพากย์ใหม่','ไม่ถึง 1 MB'])
    await dialog.locator('.row.voice').nth(1).getByRole('button').click()
    assert.equal((await asked())[0],'ได้พื้นที่คืน ไม่ถึง 1 MB · ทำใหม่ต้องจ่าย · ซับยังอยู่')
    await page.waitForTimeout(600)
    await dialog.locator('.row').first().getByRole('button').click()
    assert.match((await asked())[0],/≈ \$0\.06/,'what is known still counts')
    await page.keyboard.press('Escape')
    await page.locator('#manage-close').click()
    await open(unread)
    assert.deepEqual((await lines()).slice(1),[[kore+' ทั้งคลิป','≈ $0.08'],['รวมคลิปนี้','≈ $0.11']])
    await row(kore).getByRole('button').click()
    assert.equal((await asked())[0],'งานนี้ใช้เงินไป ≈ $0.08 ทำใหม่ต้องจ่ายอีก · ซับยังอยู่')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})
    for (const id of [failed,none]) {
      await open(id)
      await row('รวมคลิปนี้').getByRole('button').click()
      await page.waitForTimeout(600)
      await row('รวมคลิปนี้').getByRole('button').click()
      await dialog.waitFor({state:'hidden'})
      await page.locator('#undo-'+id).click()
      await card(id).waitFor()
    }

    // the answer of a deletion is lost: gone is gone, and what is still there is a failure
    const partCalls = () => worker.evaluate(() => fake.calls.filter(c => c.action==='remove-part').length)
    const confirm = async text => {
      await row(text).getByRole('button').click()
      await page.waitForTimeout(600)
      await row(text).getByRole('button').click()
    }
    await worker.evaluate(clips => {
      fake.clips = clips
      globalThis.answering = redubLocal
      globalThis.redubLocal = async message => {
        if (message.action!=='remove-part') return answering(message)
        if (!fake.refuse) await answering(message)
        return {stage:'error',failure:{code:'local-error'}}
      }
    },clips)
    await page.reload()
    await open(many)
    await confirm(kore)
    await row(kore).waitFor({state:'detached'})
    await eventually(async () => await page.locator('#manage-said').textContent()==='ลบแล้ว: '+kore,'said to be deleted')
    assert.equal(await page.locator('#manage-problem').textContent(),'')
    assert.equal(await focus(),'ลบ '+charon)
    await worker.evaluate(() => { fake.refuse = true })
    await page.waitForTimeout(600)
    await confirm(charon)
    await page.locator('#manage-problem',{hasText:/ลบ “เดินเล่น.*ไม่ได้/}).waitFor()
    assert.equal(await row(charon).count(),1)
    await worker.evaluate(() => { globalThis.redubLocal = answering })
    // another tab deletes the other set while the question is open: this one is the last, and can be undone
    const asks = await partCalls()
    await page.waitForTimeout(600)
    await row(set3).getByRole('button').click()
    await worker.evaluate(id => { const c = fake.clips.find(c => c.id===id); c.items = c.items.slice(0,1) },many)
    await page.waitForTimeout(600)
    await row(set3).getByRole('button').click()
    const changed = page.locator('#manage-problem',{hasText:'คลิปนี้เพิ่งเปลี่ยน'})
    await changed.waitFor()
    assert.match((await asked())[0],/เลิกทำได้$/,'asked again: now it is the last set')
    assert.equal(await row(set3).getByRole('button').textContent(),'ยืนยันลบ')
    assert.equal(await page.locator('#undo-'+many).count(),0)
    await page.waitForTimeout(600)
    await row(set3).getByRole('button').click()
    await page.locator('#undo-'+many).waitFor()
    assert.equal(await partCalls(),asks,'the clip goes as a whole')
    await page.locator('#undo-'+many).click()
    await card(many).waitFor()
    // and a set that came meanwhile stays
    await open(free)
    await row('ซับ Chrome').getByRole('button').click()
    await worker.evaluate(([id,item]) => { fake.clips.find(c => c.id===id).items.push(item) },[free,clips[0].items[0]])
    await page.waitForTimeout(600)
    await row('ซับ Chrome').getByRole('button').click()
    await changed.waitFor()
    assert.doesNotMatch((await asked())[0],/เลิกทำได้/)
    await page.waitForTimeout(600)
    await row('ซับ Chrome').getByRole('button').click()
    await row('ซับ Chrome').waitFor({state:'detached'})
    assert.equal(await row(set3).count(),1)
    assert.equal(await partCalls(),asks+1)
    await page.locator('#manage-close').click()
    // whatever the question said and is no longer true asks again: a new voice, a voice that grew, the total
    const calls = () => worker.evaluate(() => fake.calls.filter(c => ['remove','remove-part'].includes(c.action)).length)
    // also when the page's own look had already drawn the new question before the second press
    for (const redrawn of [false,true]) for (const [text,change] of [
      [set3,(items,extra) => { items[0].parts.push(extra) }],
      [charon,items => { Object.assign(items[0].parts[1],{bytes:20e6,covered:[[0,420]]}) }],
      ['รวมคลิปนี้',(items,extra) => { items[1].parts.push(extra) }],
    ]) {
      await worker.evaluate(clips => { fake.clips = clips },clips)
      await page.reload()
      await open(many)
      const said = await says(text), from = await calls()
      const items = structuredClone(clips[0].items)
      change(items,{...part(KORE,.07,9*MB),voice:'gemini-flash-orus'})
      await worker.evaluate(([id,items]) => { fake.clips.find(c => c.id===id).items = items },[many,items])
      if (redrawn) await eventually(async () => {
        await page.evaluate(() => dispatchEvent(new Event('focus')))   // the page looks again
        const [now] = await asked()
        return now && now!==said
      },'the question is drawn again',9000)
      await row(text).getByRole('button').click()
      await changed.waitFor()
      assert.equal(await calls(),from,'nothing is deleted')
      if (redrawn && text===set3) {
        await page.waitForTimeout(600)
        await row(text).getByRole('button').click()
        await eventually(async () => await calls()===from+1,'the new question is confirmed')
        await row(text).waitFor({state:'detached'})
        await page.keyboard.press('Escape')
        continue
      }
      assert.notEqual((await asked())[0],said)
      assert.equal(await page.locator('#manage-said').textContent(),(await asked())[0])
      await page.keyboard.press('Escape')
      assert.equal(await page.locator('#manage-problem').textContent(),'')
      await page.keyboard.press('Escape')
    }
    await worker.evaluate(clips => { fake.clips = clips },clips)
    await page.reload()

    // the panel sends the viewer here, also when the page is open; the address stays
    const send = id => page.evaluate(id => chrome.runtime.sendMessage({service:'redub',action:'open-library',id}),id)
    await send(free)
    await dialog.waitFor()
    assert.equal(await page.locator('#manage-title').textContent(),'Free clip')
    await send(tracks)
    await page.locator('#manage-title',{hasText:'Two languages'}).waitFor()
    assert.equal(page.url(),url)
    assert.deepEqual(await worker.evaluate(() => chrome.storage.session.get('manageClip')),{})
    await page.goto('about:blank')
    const next = ctx.waitForEvent('page')
    await worker.evaluate(id => { redubOpenLibrary(id) },free)
    const fresh = await next
    await fresh.locator('dialog#manage[open]').waitFor()
    assert.equal(fresh.url(),url)
    await fresh.close()
    await page.goto(url)
    await card(many).waitFor()
    assert(await dialog.isHidden(),'a later visit opens nothing')

    // both languages, both widths, both themes
    await worker.evaluate(clips => { fake.clips = clips },clips)
    for (const uiLang of ['th','en']) {
      await worker.evaluate(uiLang => chrome.storage.local.set({settings:{uiLang}}),uiLang)
      for (const colorScheme of ['light','dark']) for (const width of [390,1280]) {
        await page.emulateMedia({colorScheme,reducedMotion:'reduce'})
        await page.setViewportSize({width,height:844})
        await page.goto(url)
        await card(many).waitFor()
        const fits = async what => {
          assert.deepEqual(await page.evaluate(() => [document.documentElement,...document.querySelectorAll('dialog[open],dialog[open] .row,.card-foot')]
            .filter(e => e.scrollWidth>e.clientWidth+1).map(e => e.className || e.tagName)),[],[what,uiLang,width].join(' '))
          if (process.env.REDUB_MANAGE_SHOTS) await page.screenshot({path:path.join(process.env.REDUB_MANAGE_SHOTS,['manage',what,uiLang,colorScheme,width].join('-')+'.png')})
        }
        await fits('cards')
        await open(many)
        if (uiLang==='en') assert.doesNotMatch(await dialog.locator('#manage-rows').innerText(),/[\u0e00-\u0e7f]/)
        assert.doesNotMatch(await dialog.innerText(),/gemini-lite|Piper/)
        await dialog.locator('.row').first().getByRole('button').click()
        await fits('set')
        await page.waitForTimeout(600)
        await dialog.locator('.row.voice').first().getByRole('button').click()
        await fits('voice')
        await page.keyboard.press('Escape')
        await page.keyboard.press('Escape')
        await open(emptied)
        await fits('emptied')
        await page.locator('#manage-close').click()
        await open(thai)
        await dialog.locator('.row').first().getByRole('button').click()
        if (uiLang==='en') assert.doesNotMatch(await dialog.locator('#manage-rows').innerText(),/\bclip/i,'it says video')
        await fits('last')
        await page.waitForTimeout(600)
        await dialog.locator('.foot').getByRole('button').click()
        await fits('all')
      }
    }
    assert.deepEqual(errors,[])
    console.log('PASS what a clip cost and stores: cards, dialog, question, deleting a voice, a set and the clip, undo, busy, and coming from the panel')
  } finally { await lab.close() }
}

;(async () => {
  await managePage()
  if (process.argv[2]==='manage') return
  let extensionCopy, realCtx
  const lab = await launch({local:true,port:18459,size:[854,480],patchExtension:dir => {
    extensionCopy = dir
    routeOpenedClips(dir)
    fakePrices(dir)
  }})
  let service
  try {
    const {ctx, worker} = lab
    await countPrices(worker)
    await ctx.route('https://i.ytimg.com/**', route => route.fulfill({contentType:'image/svg+xml',body:thumb}))
    await ctx.route('https://www.youtube.com/**',route => route.fulfill({contentType:'text/html',
      body:'<div id="movie_player" style="position:relative;width:800px;height:450px"><video></video></div>'}))
    const base = worker.url().replace(/\/worker\.js$/, '')
    await worker.evaluate(clips => {
      globalThis.pageFixture = {clips,model:0,calls:[],audio:'original audio',progress:0}
      globalThis.redubLocal = async message => {
        const f = pageFixture
        f.calls.push(message)
        switch (message.action) {
          case 'voices': return {voices:[{id:'piper',label:'Thai voice',free:true,ready:Boolean(f.model),downloadable:true},
            ...(f.gemini ? [{id:'gemini-kore',provider:'openrouter',label:'Kore',free:false,ready:f.keyed,usd:null}] : [])],langReady:true}
          case 'status': return {stage:'idle'}
          case 'videos':
            f.reads = (f.reads || 0)+1
            if (f.reading) await new Promise(resolve => { f.releaseRead = resolve })
            return f.readFailed ? {stage:'error',failure:{code:'local-error'}} : {videos:f.clips}
          case 'queue': return f.queueFailed ? {kind:'offline'} : {jobs:f.jobs || []}
          case 'library': return {items:f.clips.find(clip => clip.id===message.id)?.items || [],jobs:[]}
          case 'storage': return {model:f.model,clips:1234000,...(f.noVoice ? {runtimeMissing:true} : {})}
          case 'remove':
            f.clips = f.clips.filter(clip => clip.id!==message.id)
            if (message.id==='savedaaaaaa') f.audio = null
            return {removed:true}
          case 'cancel-sample-download':
            f.progress = 0
            return {cancelled:true}
          case 'prepare':
            if (f.failing) return {failure:{code:'voice-download'},modelReady:false}
            if (f.interrupted && !message.download) return {modelReady:false,pct:0,downloading:false}
            if (message.download) {
              f.progress = 20
              return {modelReady:false,pct:f.progress,downloading:true}
            }
            if (f.progress && !f.hold) f.model = 63221984
            return {modelReady:Boolean(f.model),pct:f.model ? 100 : f.progress,downloading:!f.model && Boolean(f.progress)}
          case 'sample': return {audio:f.wav,mime:'audio/wav'}
          case 'delete-model':
            if (f.busy) return {failure:{code:'voice-busy'}}
            if (f.offline) return {kind:'offline'}
            f.model = f.progress = 0
            return {removed:true}
          default: return {}
        }
      }
      return chrome.storage.local.set({noService:true})
    },clips)
    const wave = Buffer.alloc(44+24000)
    wave.write('RIFF'); wave.writeUInt32LE(wave.length-8,4); wave.write('WAVEfmt ',8)
    wave.writeUInt32LE(16,16); wave.writeUInt16LE(1,20); wave.writeUInt16LE(1,22)
    wave.writeUInt32LE(24000,24); wave.writeUInt32LE(48000,28)
    wave.writeUInt16LE(2,32); wave.writeUInt16LE(16,34)
    wave.write('data',36); wave.writeUInt32LE(24000,40)
    await worker.evaluate(wav => { pageFixture.wav = wav },wave.toString('base64'))
    const open = async file => {
      const page = await ctx.newPage()
      await page.emulateMedia({colorScheme:'light',reducedMotion:'reduce'})
      await page.goto(base+'/'+file)
      return page
    }
    let screenshots = Promise.resolve()
    const shot = async (page,name,capture=true) => {
      for (const [width,height] of [[854,480],[1280,720]]) {
        await page.setViewportSize({width,height})
        assert(await page.evaluate(() => document.documentElement.scrollWidth<=innerWidth), name+' fits '+width)
      }
      if (capture && process.env.REDUB_PAGE_SHOTS) {
        const dir = path.join(__dirname,'shots')
        fs.mkdirSync(dir,{recursive:true})
        screenshots = screenshots.then(async () => {
          await page.bringToFront()
          await page.evaluate(() => scrollTo(0,0))
          await page.screenshot({path:path.join(dir,'task4-'+name+'.png'),fullPage:true,animations:'disabled'})
        })
        await screenshots
      }
    }
    const openedClip = async run => {
      const next = ctx.waitForEvent('page')
      await run()
      const page = await next
      await page.waitForURL('https://www.youtube.com/watch?*')
      await page.locator('#redub-youtube').waitFor({state:'attached',timeout:12000})
      assert(await page.locator('video').evaluate(video => video.paused))
      return page
    }
    async function visibleNotice(page,text) {
      const alert = page.locator('#deleted [role=status]').filter({hasText:text})
      await alert.waitFor({timeout:3000})
      const box = await alert.boundingBox()
      const {width,height} = page.viewportSize()
      assert(box.x>=0 && box.y>=0 && box.x+box.width<=width && box.y+box.height<=height)
    }
    const [library, options] = await Promise.all([
      (async () => {
        const page = await open('library.html')
        const card = id => page.locator('.card[data-id="'+id+'"]')
        for (const label of ['พร้อมเล่น','มีแค่ซับ','พากย์ถึง 1:32','ยังไม่ได้เริ่ม'])
          await page.getByText(label,{exact:true}).first().waitFor({timeout:5000})
        assert.deepEqual(await page.locator('main section').evaluateAll(rows => rows.map(row => row.id)), ['work','clips','link-entry'])
        assert.equal(await page.locator('.card b').count(),0)
        assert.equal(await page.locator('.source-badge:visible').count(),0)
        await worker.evaluate(() => {
          pageFixture.clips[0].title = 'เดินเล่นริมแม่น้ำ'
          pageFixture.jobs = [{id:'workaaaaaaa',title:'หัดทำข้าวผัด',stage:'voice',pct:39}]
        })
        await page.reload()
        await page.getByText('หัดทำข้าวผัด').waitFor()
        await shot(page,'library-th')
        await worker.evaluate(() => { pageFixture.jobs = [] })
        const clipPage = await openedClip(() => card(saved).locator('.card-open').click())
        assert.match(clipPage.url(),new RegExp(saved+'$'))
        await page.setViewportSize({width:854,height:480})
        // an open clip can be deleted, with the same time to undo; its panel stays until then
        await card(saved).locator('.clip-delete').click()
        await card(saved).waitFor({state:'hidden'})
        await page.getByRole('button',{name:'เลิกทำ'}).click()
        await card(saved).waitFor()
        assert.equal(await clipPage.locator('#redub-youtube').count(),1)
        await worker.evaluate(() => { pageFixture.jobs = [{id:'savedaaaaaa',stage:'queued'}] })
        await card(saved).locator('.clip-delete').click()
        await visibleNotice(page,/เดินเล่นริมแม่น้ำ.*รอคิว หยุดงานก่อน/)
        await clipPage.close()
        await worker.evaluate(() => { pageFixture.jobs = []; pageFixture.queueFailed = true })
        await card(saved).locator('.clip-delete').click()
        await visibleNotice(page,/เดินเล่นริมแม่น้ำ.*เปิดระบบพากย์ในเครื่องไม่ได้/)
        await worker.evaluate(() => { pageFixture.queueFailed = false })
        const reopening = await open('library.html')
        await reopening.locator('.card[data-id="'+fresh+'"] .clip-delete').click()
        await reopening.locator('#undo-'+fresh).waitFor()
        // a job that started during the time to undo keeps the clip and its panel
        const watching = await openedClip(() => worker.evaluate(id => { openVideo(id,'local') },fresh))
        await worker.evaluate(id => { pageFixture.jobs = [{id,stage:'voice'}] },fresh)
        await reopening.locator('#undo-'+fresh).waitFor({state:'hidden',timeout:11000})
        await visibleNotice(reopening,/Unstarted clip.*หยุดงานก่อน/)
        await reopening.locator('.card[data-id="'+fresh+'"]').waitFor()
        assert.equal(await watching.locator('#redub-youtube').count(),1)
        await worker.evaluate(() => { pageFixture.jobs = [] })
        await watching.close()
        await reopening.locator('.card[data-id="'+fresh+'"] .clip-delete').click()
        await reopening.locator('#undo-'+fresh).waitFor()
        await worker.evaluate(async id => {
          clearTimeout(deleteTimers.get(id))
          const {libraryDeletes} = await chrome.storage.local.get('libraryDeletes')
          libraryDeletes[id].deadline = Date.now()-1
          await chrome.storage.local.set({libraryDeletes})
        },fresh)
        await reopening.locator('#undo-'+fresh).click()
        await visibleNotice(reopening,/หมดเวลา.*Unstarted clip/)
        await reopening.close()
        await card(saved).locator('.clip-delete').click()
        await card(saved).waitFor({state:'hidden'})
        await page.getByRole('button',{name:'เลิกทำ'}).click()
        await card(saved).waitFor()
        assert.equal(await worker.evaluate(() => pageFixture.audio),'original audio')
        const closing = await open('library.html')
        await closing.locator('.card[data-id="'+closingId+'"] .clip-delete').click()
        await closing.getByRole('button',{name:'เลิกทำ'}).waitFor()
        await closing.close()
        await card(closingId).waitFor({state:'hidden'})
        await card(subs).locator('.clip-delete').click()
        await card(partial).locator('.clip-delete').click()
        await page.locator('#undo-'+subs).waitFor()
        await page.locator('#undo-'+partial).waitFor()
        await page.locator('#undo-'+subs).waitFor({state:'hidden',timeout:11000})
        await page.locator('#undo-'+partial).waitFor({state:'hidden',timeout:11000})
        assert.deepEqual(await worker.evaluate(() => pageFixture.clips.map(clip => clip.id)),[saved])
        await page.locator('#links').fill('https://youtu.be/'+saved)
        const fromLink = await openedClip(() => page.locator('#add').click())
        await fromLink.close()
        const fromMenu = await openedClip(() => worker.evaluate(id => redubEnqueueLink('https://youtu.be/'+id),saved))
        await fromMenu.close()
        return page
      })(),
      (async () => {
        const page = await open('options.html')
        const sample = page.locator('#voice-sample')
        await page.getByRole('button',{name:'โหลดเสียงไทย 60 MB'}).waitFor({timeout:5000})
        assert.deepEqual(await page.locator('main > [data-setting]').evaluateAll(rows => rows.map(row => row.dataset.setting)),
          ['voice','better-voices','subtitles','language','storage','advanced','about'])
        assert.equal(await page.locator('#advanced').getAttribute('open'),null)
        await page.getByText('คลิปที่พากย์ไว้ 1.2 MB').waitFor()
        await page.locator('#subsize').selectOption('1.3')
        await eventually(() => worker.evaluate(async () => (await chrome.storage.local.get('settings')).settings?.subsize==='1.3'),'subtitle size saved')
        await page.locator('#about summary').click()
        await page.getByRole('link',{name:'GPL-3.0-or-later'}).waitFor()
        assert.equal(await page.getByRole('link',{name:'ซอร์สโค้ดบน GitHub'}).getAttribute('href'),'https://github.com/yadobi/redub')
        assert.match(await page.locator('#about').innerText(),/TSync2.*NECTEC.*CC BY-NC-SA 3.0/s)
        assert((await page.locator('#about-version').innerText()).includes(require('./package.json').version))
        await shot(page,'settings-local-th')
        // a copy without the Thai voice part: said in plain words, and no download that cannot help
        await worker.evaluate(() => { pageFixture.noVoice = true })
        await page.reload()
        const missing = page.locator('#no-voice')
        await missing.getByText('Redub ชุดนี้ไม่มีส่วนเสียงไทย').waitFor()
        await missing.getByText(/ติดตั้ง Redub จากหน้าดาวน์โหลด/).waitFor()
        assert.equal(await sample.isVisible(),false)
        assert.equal(await missing.getByText(/npm run runtime/).isVisible(),false,'the command is a detail')
        await missing.locator('summary').click()
        assert.equal(await missing.getByText(/npm run runtime/).isVisible(),true)
        await shot(page,'settings-no-voice-th')
        await worker.evaluate(() => { pageFixture.noVoice = false })
        await page.reload()
        await page.getByRole('button',{name:'โหลดเสียงไทย 60 MB'}).waitFor({timeout:5000})
        assert.equal(await missing.isVisible(),false)
        await sample.click()
        await page.locator('#voice-progress[value="20"]').waitFor()
        await page.getByText('กำลังเล่นตัวอย่างเสียง',{exact:true}).waitFor()
        await page.getByRole('button',{name:'ฟังตัวอย่าง'}).waitFor()
        await worker.evaluate(() => { pageFixture.busy = true })
        await page.locator('#delete-model').click()
        await page.locator('#storage-note').getByText(/ลบเสียงไทยไม่ได้/).waitFor()
        await worker.evaluate(() => { pageFixture.busy = false; pageFixture.offline = true })
        await page.locator('#delete-model').click()
        await page.locator('#storage-note').getByText(/ใช้ Redub ในเครื่องไม่ได้/).waitFor()
        await worker.evaluate(() => { pageFixture.offline = false })
        await page.locator('#delete-model').click()
        await page.getByRole('button',{name:'โหลดเสียงไทย 60 MB'}).waitFor()
        assert.equal(await worker.evaluate(() => pageFixture.model),0)
        await worker.evaluate(() => { pageFixture.hold = true })
        await sample.click()
        await page.locator('#voice-progress[value="20"]').waitFor()
        await page.locator('#cancel-sample').press('Enter')
        await page.locator('#sample-note').getByText('หยุดฟังตัวอย่างแล้ว').waitFor()
        await worker.evaluate(() => { pageFixture.interrupted = true })
        await sample.click()
        await page.locator('#sample-note').getByText(/การโหลดเสียงหยุดลง/).waitFor({timeout:3000})
        await worker.evaluate(() => { pageFixture.failing = true })
        await sample.click()
        await page.locator('#sample-note').getByText(/โหลดหรือเล่นตัวอย่างเสียงไม่สำเร็จ/).waitFor()
        await keySettings(ctx,worker,open,shot)
        return page
      })(),
      (async () => {
        const welcome = ctx.pages().find(p => p.url().endsWith('/welcome.html')) ||
          await ctx.waitForEvent('page',{predicate:p => p.url().endsWith('/welcome.html'),timeout:5000})
        await welcome.getByRole('heading',{name:'ดู YouTube เป็นเสียงไทยได้แล้ว'}).waitFor()
        assert.equal(await welcome.getByRole('link',{name:'ลองกับคลิปตัวอย่าง'}).getAttribute('href'),
          'https://www.youtube.com/watch?v=36U6Q3cP_lU')
        assert.equal(ctx.pages().filter(p => p.url().endsWith('/welcome.html')).length,1)
        assert(ctx.pages().filter(p => p.url().endsWith('/options.html')).length <= 1)
        await welcome.emulateMedia({colorScheme:'light',reducedMotion:'reduce'})
        await shot(welcome,'welcome-th')
        await welcome.close()
        await worker.evaluate(() => installed({reason:'update',previousVersion:'0.20.0'}))
        assert(!ctx.pages().some(p => p.url().endsWith('/welcome.html')))
      })(),
    ])

    // The clips are read again only when they can have changed.
    const reads = () => worker.evaluate(() => pageFixture.reads)
    const queued = () => worker.evaluate(() => pageFixture.calls.filter(call => call.action==='queue').length)
    const looks = async n => { const from = await queued(); await eventually(async () => await queued()>=from+n,'the queue is looked at',n*3500+2000) }
    await library.bringToFront()
    await library.reload()
    await library.locator('.card').first().waitFor()
    await looks(1)
    const quiet = await reads()
    await looks(2)
    assert.equal(await reads(),quiet,'nothing changed: no clip list')
    await worker.evaluate(() => { pageFixture.jobs = [{id:'workaaaaaaa',title:'Job',stage:'voice',pct:39}] })
    await looks(2)
    const running = await reads()
    assert(running>quiet,'a running job adds clips')
    await worker.evaluate(() => { pageFixture.jobs = []; pageFixture.clips.push({id:'finishedaaa',title:'Finished clip',items:[{voices:['piper']}]}) })
    await library.locator('.card[data-id="finishedaaa"]').waitFor({timeout:8000})
    await looks(1)
    const ended = await reads()
    await looks(1)
    assert.equal(await reads(),ended,'and after it ended the page is quiet again')
    await library.evaluate(() => window.dispatchEvent(new Event('focus')))
    await eventually(async () => await reads()===ended+1,'back in front: read again')
    // a computer that needs longer than two seconds for hundreds of clips shows no error
    await worker.evaluate(() => { pageFixture.reading = true })
    await library.evaluate(() => { dispatchEvent(new Event('focus')) })
    await library.waitForTimeout(1200)
    await library.evaluate(() => { dispatchEvent(new Event('focus')) })
    await library.waitForTimeout(4000)
    assert(await library.locator('#clips-error').isHidden())
    assert(await library.locator('.card[data-id="finishedaaa"]').isVisible())
    // and one that never answers keeps the clips on screen
    await library.waitForTimeout(12500)
    assert(await library.locator('#clips-error').isHidden(),'a slow read is not a broken store')
    assert(await library.locator('.card[data-id="finishedaaa"]').isVisible())
    await worker.evaluate(() => {
      pageFixture.reading = false
      pageFixture.releaseRead?.()
      pageFixture.clips = pageFixture.clips.filter(clip => clip.id!=='finishedaaa')
    })
    await library.locator('.card[data-id="finishedaaa"]').waitFor({state:'detached',timeout:20000})

    const nextDub = await lab.open({mode:'dub'},{id:'voiceaaaaaa',tracks:[{languageCode:'th',vssId:'a.th'}]})
    await nextDub.locator('#redub-youtube .card[data-view=idle] #generate:enabled').click()
    await nextDub.locator('#redub-youtube .card[data-view=first]').getByText(/60 MB/).waitFor()
    await nextDub.close()
    const welcomeAgain = await open('welcome.html')
    const sampleTab = await openedClip(() => welcomeAgain.locator('#sample-clip').click())
    assert.match(sampleTab.url(),/36U6Q3cP_lU$/)
    await sampleTab.close()
    await welcomeAgain.close()

    service = await start({port:18459})
    service.setScene({videos:[{id:'serviceaaaa',title:'Service clip',items:[{provider:'openrouter'}]}]})
    await worker.evaluate(async () => {
      await chrome.storage.local.remove('noService')
      await chrome.storage.local.set({serviceKnown:true})
    })
    await worker.evaluate(async () => {
      const {settings} = await chrome.storage.local.get('settings')
      await chrome.storage.local.set({settings:{...settings,voice:'edge-niwat'}})
    })
    await options.reload()
    await options.locator('#key-state').getByText(/OpenRouter/).waitFor({timeout:8000})
    assert.notEqual(await options.locator('#advanced').getAttribute('open'),null)
    assert.equal(await options.locator('#service-voice').inputValue(),'edge-niwat')
    assert.equal(await options.locator('#local-voice option[value=piper]').textContent(),'เสียงพื้นฐานในเครื่อง ฟรี')
    assert(await options.locator('#or-save').evaluate(b => b.getBoundingClientRect().left===document.querySelector('#or-model').getBoundingClientRect().left))
    await shot(options,'settings-service-th')
    await library.reload()
    await library.locator('.card[data-id="serviceaaaa"]').waitFor()
    assert.equal(await library.locator('.card[data-id="serviceaaaa"] .clip-delete').count(),0)
    await library.getByText('ในเครื่อง',{exact:true}).waitFor()
    await library.locator('#links').fill('https://youtu.be/'+subs+'\nhttps://youtu.be/'+partial)
    await library.getByRole('button',{name:'เพิ่มเข้าคิว'}).click()
    await library.locator('#note').getByText(/2/).waitFor()
    await worker.evaluate(id => redubEnqueueLink('https://youtu.be/'+id),fresh)
    assert.deepEqual(service.calls.filter(call => call.action==='enqueue').map(call => call.id),[subs,partial,fresh])

    await options.locator('#forget').click()
    assert(!await worker.evaluate(async () => (await chrome.storage.local.get('noService')).noService))
    await options.locator('#forget-yes').click()
    await options.locator('#result').getByText(/เลิก|ลืม/).waitFor()
    assert.equal(await options.locator('#current').textContent(),'ไม่ได้ใช้ service ตอนนี้ Redub ทำงานใน Chrome นี้')
    assert.equal(await options.locator('input[name=where]:checked').count(),0)
    assert.equal(await worker.evaluate(async () => (await chrome.storage.local.get('noService')).noService),true)
    await worker.evaluate(() => { pageFixture.clips[0].title = 'A walk by the river' })
    await options.locator('#uiLang').selectOption('en')
    await library.getByText('Ready to play',{exact:true}).waitFor()
    await library.reload()
    await library.getByText('Ready to play',{exact:true}).waitFor()
    await shot(library,'library-en')
    await shot(options,'settings-en',false)
    const welcomeEnglish = await open('welcome.html')
    await welcomeEnglish.getByRole('heading',{name:'Watch YouTube with Thai audio'}).waitFor()
    await shot(welcomeEnglish,'welcome-en',false)
    await welcomeEnglish.close()
    await worker.evaluate(async () => {
      pageFixture.clips = []
      pageFixture.reading = pageFixture.readFailed = true
      const {settings} = await chrome.storage.local.get('settings')
      await chrome.storage.local.set({settings:{...settings,uiLang:'th'}})
    })
    await library.reload()
    assert(await library.locator('#videos-empty').isHidden(),'no empty state before the first response')
    await worker.evaluate(() => { pageFixture.reading = false; pageFixture.releaseRead?.() })
    const retry = library.locator('#retry-local')
    await retry.waitFor({timeout:4000})
    await library.getByText('อ่านคลิปในเครื่องไม่ได้',{exact:true}).waitFor()
    assert(await library.locator('#videos-empty').isHidden(),'no empty state after local reads fail')
    await worker.evaluate(() => { pageFixture.readFailed = false })
    await retry.click()
    await library.getByRole('heading',{name:'ยังไม่มีคลิปที่พากย์ไว้'}).waitFor()
    await shot(library,'library-empty-th')
    // Use a persistent browser profile so stopping Chrome actually restarts the worker.
    await ctx.close()
    service.close()
    service = null
    const profile = path.resolve(extensionCopy,'../restart-profile')
    const boot = async () => {
      realCtx = await chromium.launchPersistentContext(profile,{headless:true,executablePath:process.env.CHROME,
        args:['--disable-extensions-except='+extensionCopy,'--load-extension='+extensionCopy, require('./testlib.cjs').OFFLINE]})
      await realCtx.route('https://i.ytimg.com/**',route => route.fulfill({contentType:'image/svg+xml',body:thumb}))
      const page = await realCtx.newPage()
      await page.goto(base+'/library.html')
      const running = realCtx.serviceWorkers()[0] || await realCtx.waitForEvent('serviceworker',{timeout:6000})
      return {running,page}
    }
    const {running:firstWorker,page:firstPage} = await boot()
    await firstWorker.evaluate(() => chrome.storage.local.set({noService:true}))
    let realPage = firstPage
    const real = 'realaaaaaaa'
    const ask = (page,action,extra) => page.evaluate(({action,extra,id}) => redubAsk({
      action,id,source:'local',lang:'th',track:'a.th',mode:'dub',provider:'chrome',voice:'piper',...extra,
    }),{action,extra,id:real})
    const started = await ask(realPage,'captions',{meta:{title:'Real store clip'},json:{events:[
      {tStartMs:0,dDurationMs:1500,segs:[{utf8:'สวัสดีครับ'}]},
    ]}})
    assert(started.stored)
    await ask(realPage,'create')
    await eventually(async () => (await ask(realPage,'status')).stage==='ready','real dub completed')
    const before = await ask(realPage,'audio',{row:0})
    assert(before.audio && before.mime==='audio/wav')
    await realPage.reload()
    const realCard = realPage.locator('.card[data-id="'+real+'"]')
    await realCard.locator('.clip-delete').click()
    await realCard.waitFor({state:'hidden'})
    await realPage.locator('#undo-'+real).click()
    await realCard.waitFor()
    const restored = await ask(realPage,'audio',{row:0})
    assert(restored.mime===before.mime && restored.audio===before.audio,'Undo preserves every byte of the WAV')

    // Persist a request that an earlier worker accepted but had no chance to finish.
    await firstWorker.evaluate(id => chrome.storage.local.set({
      libraryDeletes:{[id]:{tabId:2147483647,deadline:Date.now()+60000}},
    }),real)
    await realCtx.close()
    realPage = (await boot()).page
    await eventually(() => realPage.evaluate(async id => {
      const {libraryDeletes} = await chrome.storage.local.get('libraryDeletes')
      const {videos} = await redubAsk({action:'videos',source:'local'})
      return !libraryDeletes?.[id] && Array.isArray(videos) && !videos.some(video => video.id===id)
    },real),'worker startup commits an orphaned deletion before its deadline')
    assert((await ask(realPage,'audio',{row:0})).audio===null,'committed deletion removes the WAV')
    console.log('PASS real library storage: undo preserves WAV audio and a restarted worker commits a saved deletion')
    console.log('PASS pages: library states, links and context menu, delete, undo, expiry and page close; settings order, sample, storage, service and forget; install/update and welcome')
  } finally {
    service?.close()
    await realCtx?.close()
    await lab.close()
  }
})().catch(error => { console.error(error); process.exitCode = 1 })
