// Player button in YouTube's control bar: placement, states, compact mode, SPA navigation,
// live/missing bar, orphaned reload notice, library lookup, and worker message gate.
const assert = require('node:assert/strict')
const uilab = require('./uilab.cjs')

const PORT = 18461
const VIDEO = uilab.VIDEO
const CHROME_ERRORS = page => {
  const errors = []
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
  page.on('pageerror', err => errors.push(err.message))
  return errors
}

const watchHtml = ({width = 854, height = 480, hasBar = true, live = false, nested = true, hasCc = true} = {}) => `<body style="margin:0;background:#0f0f0f">
  <div id="movie_player" class="${live ? 'ytp-live' : ''}" style="position:relative;width:${width}px;height:${height}px;overflow:hidden">
    <video src="/clip.webm" style="width:100%;height:100%;opacity:0"></video>
    ${hasBar ? `<div class="ytp-chrome-controls" style="position:absolute;left:12px;right:12px;bottom:0;height:36px;display:flex;align-items:center;justify-content:flex-end">
      ${live ? '<div class="ytp-time-display ytp-live"><button class="ytp-live-badge ytp-button">LIVE</button></div>' : ''}
      <div class="ytp-right-controls" style="display:flex;align-items:center;height:100%">
        ${nested && hasCc ? '<div class="ytp-right-controls-left" style="display:flex;align-items:center;height:100%"><button class="ytp-subtitles-button ytp-button" aria-pressed="false">CC</button></div>'
          : hasCc ? '<button class="ytp-subtitles-button ytp-button" aria-pressed="false">CC</button>'
          : '<button class="ytp-settings-button ytp-button">Settings</button>'}
      </div>
    </div>` : ''}
  </div>
  <script>
    const player = document.querySelector('#movie_player')
    player.getPlayerResponse = () => ({captions:{playerCaptionsTracklistRenderer:{
      captionTracks:[{languageCode:'ja',vssId:'a.ja',kind:'asr',name:{simpleText:'Japanese'}}]
    }}})
    player.getOption = () => ({})
  </script>
</body>`

async function openRaw(lab, url, html) {
  await lab.worker.evaluate(async () => {
    const {settings} = await chrome.storage.local.get('settings')
    if (!settings?.uiLang) await chrome.storage.local.set({settings: {...settings, uiLang: 'th'}})
  })
  const page = await lab.ctx.newPage()
  const errors = CHROME_ERRORS(page)
  const media = uilab.mediaRoute(require('node:path').join(__dirname, 'clip.webm'))
  await page.route('https://www.youtube.com/**', route => route.request().url().endsWith('.webm')
    ? media(route)
    : route.fulfill({contentType: 'text/html', body: html}))
  await page.goto(url, {waitUntil: 'domcontentloaded'})
  return {page, errors}
}

async function waitForButton(page) {
  const btn = page.locator('#redub-player-button')
  await btn.waitFor({state: 'visible', timeout: 8000})
  return btn
}

async function placementToggleStatesCompactNav() {
  const lab = await uilab.launch({port: PORT, local: true})
  try {
    // 1. Non-watch pages: no button
    for (const path of ['/', '/results?search_query=ramen', '/shorts/' + VIDEO]) {
      const {page, errors} = await openRaw(lab, 'https://www.youtube.com' + path, watchHtml())
      await page.waitForTimeout(300)
      assert.equal(await page.locator('#redub-player-button').count(), 0, 'absent on ' + path)
      assert.deepEqual(errors, [], 'no console errors on ' + path)
      await page.close()
    }

    // 2. Watch page: nested bar, flat bar, and bar without CC button
    for (const [label, opts, expectCc] of [
      ['nested bar', {nested: true, hasCc: true}, true],
      ['flat bar', {nested: false, hasCc: true}, true],
      ['bar without CC', {nested: false, hasCc: false}, false],
    ]) {
      const check = await openRaw(lab, 'https://www.youtube.com/watch?v=' + VIDEO, watchHtml(opts))
      await waitForButton(check.page)
      const placed = await check.page.evaluate(expectCc => {
        const b = document.querySelector('#redub-player-button')
        const controls = document.querySelector('.ytp-right-controls')
        if (!expectCc) return b?.parentElement === controls && controls?.firstElementChild === b
        const cc = controls?.querySelector('.ytp-subtitles-button')
        return b?.parentElement === cc?.parentElement && b?.nextElementSibling === cc
      }, expectCc)
      assert.equal(placed, true, 'correct placement in ' + label)
      assert.deepEqual(check.errors, [], 'no console errors in ' + label)
      await check.page.close()
    }

    const {page, errors} = await openRaw(lab, 'https://www.youtube.com/watch?v=' + VIDEO, watchHtml({nested: true}))
    const btn = await waitForButton(page)
    assert.equal((await btn.innerText()).trim(), 'พากย์ไทย')

    // 3. Click opens then hides the panel
    await btn.click()
    await page.locator('#redub-youtube').waitFor({state: 'visible', timeout: 8000})
    await btn.click()
    await page.locator('#redub-youtube').waitFor({state: 'hidden', timeout: 8000})
    await page.mouse.move(0, 0)

    // 4. Labels and styles for each state per spec table + untrusted event filtering
    const dispatch = detail => page.evaluate(d => {
      document.dispatchEvent(new CustomEvent('redub-state', {detail: d}))
    }, detail)

    const cases = [
      [{id: VIDEO, state: 'idle', pct: 0}, 'พากย์ไทย', false],
      [{id: VIDEO, state: 'busy', pct: 42}, '42%', false],
      [{id: VIDEO, state: 'playing', pct: 0}, 'เสียงไทย', true],
      [{id: VIDEO, state: 'ready', pct: 0}, 'พร้อมเล่น', true],
      [{id: VIDEO, state: 'attention', pct: 0}, 'ต้องดูแล', false],
    ]
    for (const [detail, expectedText, mint] of cases) {
      await dispatch(detail)
      assert.equal((await btn.innerText()).trim(), expectedText, 'label for ' + detail.state)
      await page.waitForFunction(expectMint => {
        const bg = getComputedStyle(document.querySelector('#redub-player-button')).backgroundColor
        return expectMint ? bg === 'rgb(121, 232, 203)' : bg !== 'rgb(121, 232, 203)'
      }, mint, {timeout: 2000})
    }

    // Do not announce percent changes (no aria-live or role=status on the button or its label)
    const liveAttrs = await btn.evaluate(el => ({
      role: el.getAttribute('role'),
      live: el.getAttribute('aria-live'),
      childLive: !!el.querySelector('[aria-live],[role="status"]'),
    }))
    assert.deepEqual(liveAttrs, {role: null, live: null, childLive: false})

    // Untrusted events are ignored
    await dispatch({id: VIDEO, state: 'ready', pct: 0})
    for (const bad of [
      {id: 'othervideo1', state: 'playing', pct: 0},
      {id: VIDEO, state: 'unknown', pct: 0},
      {id: VIDEO, state: 'busy', pct: Number.NaN},
      {id: VIDEO, state: 'busy', pct: 150},
      {id: VIDEO, state: 'busy', pct: -5},
      {id: VIDEO, state: 'busy', pct: '42'},
      {id: VIDEO, state: '<b>xss</b>', pct: 0},
    ]) {
      await dispatch(bad)
      assert.equal((await btn.innerText()).trim(), 'พร้อมเล่น', 'ignored untrusted ' + JSON.stringify(bad))
    }

    // 5. Under 600px wide: only the icon, with aria-label and title
    await page.evaluate(() => { document.querySelector('#movie_player').style.width = '500px' })
    await page.waitForFunction(() => {
      const label = document.querySelector('#redub-player-button .redub-btn-label')
      return label && getComputedStyle(label).display === 'none'
    }, null, {timeout: 5000})
    const compactInfo = await btn.evaluate(el => ({
      svgVisible: el.querySelector('svg')?.getBoundingClientRect().width > 0,
      ariaLabel: el.getAttribute('aria-label'),
      title: el.getAttribute('title'),
    }))
    assert.equal(compactInfo.svgVisible, true, 'icon stays visible under 600px')
    assert(compactInfo.ariaLabel && compactInfo.ariaLabel.length > 0, 'aria-label present under 600px')
    assert(compactInfo.title && compactInfo.title.length > 0, 'title present under 600px')
    await page.evaluate(() => { document.querySelector('#movie_player').style.width = '854px' })
    await page.waitForFunction(() => {
      const label = document.querySelector('#redub-player-button .redub-btn-label')
      return label && getComputedStyle(label).display !== 'none'
    }, null, {timeout: 5000})

    // 6. Ten navigations leave one button for the current clip
    let lastId = VIDEO
    for (let i = 1; i <= 10; i++) {
      lastId = 'clipvideo' + String(i).padStart(2, '0')
      await page.evaluate(id => {
        history.pushState({}, '', '/watch?v=' + id)
        document.dispatchEvent(new Event('yt-navigate-finish'))
      }, lastId)
      await page.waitForTimeout(40)
    }
    assert.equal(await page.locator('#redub-player-button').count(), 1, 'exactly one button after 10 navigations')
    await dispatch({id: VIDEO, state: 'playing', pct: 0})
    assert.equal((await btn.innerText()).trim(), 'พากย์ไทย', 'old clip id ignored after navigation')
    await dispatch({id: lastId, state: 'playing', pct: 0})
    assert.equal((await btn.innerText()).trim(), 'เสียงไทย', 'current clip id accepted after navigation')

    // Message gate: mismatched id and iframe are rejected
    await page.evaluate(() => new Promise(resolve => {
      const frame = document.createElement('iframe')
      frame.src = 'https://www.youtube.com/embed/' + 'abcdefghijk'
      frame.onload = resolve
      document.body.append(frame)
    }))
    const gate = await lab.worker.evaluate(async id => {
      const [tab] = await chrome.tabs.query({active: true, url: 'https://www.youtube.com/watch?*'})
      return chrome.scripting.executeScript({
        target: {tabId: tab.id, allFrames: true},
        args: [id],
        func: async id => {
          const badState = await chrome.runtime.sendMessage({service: 'redub', action: 'button-state', id: 'wrongvideo1'})
          const okState = await chrome.runtime.sendMessage({service: 'redub', action: 'button-state', id})
          const badOpen = await chrome.runtime.sendMessage({service: 'redub', action: 'open-panel', id: 'wrongvideo1'})
          const missingIdOpen = await chrome.runtime.sendMessage({service: 'redub', action: 'open-panel'})
          return {badState, okState, badOpen, missingIdOpen}
        },
      })
    }, lastId)
    assert.equal(gate.length, 2)
    for (const {frameId, result} of gate) {
      assert.equal(result.badState.stage, 'rejected', 'wrong id rejected for button-state')
      assert.equal(result.badOpen.ok, false, 'wrong id rejected for open-panel')
      assert.equal(result.missingIdOpen.ok, false, 'missing id rejected for open-panel')
      if (frameId !== 0) assert.equal(result.okState.stage, 'rejected', 'iframe rejected for button-state')
    }

    assert.deepEqual(errors, [], 'no console errors during main flow')
    await page.close()
    console.log('PASS placement, toggle, states, compact mode, 10 navigations, and message gate')
  } finally {
    await lab.close()
  }
}

async function missingBarAndLive() {
  const lab = await uilab.launch({port: PORT, local: true})
  try {
    // No control bar -> no button, no console error
    const noBar = await openRaw(lab, 'https://www.youtube.com/watch?v=' + VIDEO, watchHtml({hasBar: false}))
    await noBar.page.waitForTimeout(400)
    assert.equal(await noBar.page.locator('#redub-player-button').count(), 0, 'no button without control bar')
    assert.deepEqual(noBar.errors, [], 'no console error without control bar')
    await noBar.page.close()

    // Live stream -> absent, no console error; transitions in both directions
    const live = await openRaw(lab, 'https://www.youtube.com/watch?v=' + VIDEO, watchHtml({live: true}))
    await live.page.waitForTimeout(400)
    assert.equal(await live.page.locator('#redub-player-button').count(), 0, 'absent on live stream')
    // Live -> normal clip where ytp-live clears after yt-navigate-finish
    await live.page.evaluate(() => {
      history.pushState({}, '', '/watch?v=normalclip1')
      document.dispatchEvent(new Event('yt-navigate-finish'))
    })
    await live.page.waitForTimeout(150)
    assert.equal(await live.page.locator('#redub-player-button').count(), 0, 'still absent while ytp-live remains')
    await live.page.evaluate(() => {
      document.querySelector('#movie_player').classList.remove('ytp-live')
      document.querySelector('.ytp-time-display')?.remove()
    })
    await waitForButton(live.page)
    // Normal -> live where ytp-live is added after mounting
    await live.page.evaluate(() => {
      document.querySelector('#movie_player').classList.add('ytp-live')
    })
    await live.page.waitForFunction(() => !document.querySelector('#redub-player-button'), null, {timeout: 5000})
    // a stream without YouTube's live marks: only its endless length says so
    await live.page.evaluate(() => { document.querySelector('#movie_player').classList.remove('ytp-live') })
    await waitForButton(live.page)
    const duration = value => lab.worker.evaluate(async value => {
      const [tab] = await chrome.tabs.query({url: 'https://www.youtube.com/watch?*'})
      await chrome.scripting.executeScript({target: {tabId: tab.id}, args: [value], func: value => {
        const video = document.querySelector('video')
        Object.defineProperty(video, 'duration', {configurable: true, get: () => value ?? Infinity})
        video.dispatchEvent(new Event('durationchange'))
      }})
    }, value)
    await duration(null)
    await live.page.waitForFunction(() => !document.querySelector('#redub-player-button'), null, {timeout: 5000})
    await duration(60)
    await waitForButton(live.page)
    assert.deepEqual(live.errors, [], 'no console error on live transitions')
    await live.page.close()
    console.log('PASS missing control bar and live stream transitions')
  } finally {
    await lab.close()
  }
}

async function savedLibraryLookup() {
  const lab = await uilab.launch({port: PORT, local: true})
  let service
  try {
    // 1. Service never known: local saved clip -> "พร้อมเล่น", 1 local library call, 0 service calls
    await lab.worker.evaluate(async () => {
      await chrome.storage.local.remove(['serviceKnown', 'connection', 'noService'])
      await chrome.storage.local.set({localData: true})   // something was dubbed here before
      const dispatch = redubLocal
      globalThis.localLibCalls = []
      globalThis.redubLocal = message => {
        if (message.action === 'library') {
          localLibCalls.push(message.id)
          return {items: [{lang: 'ja', track: 'a.ja', provider: 'chrome', voices: ['piper']}], jobs: []}
        }
        return dispatch(message)
      }
    })
    service = await uilab.start({port: PORT})
    const first = await openRaw(lab, 'https://www.youtube.com/watch?v=' + VIDEO, watchHtml())
    await waitForButton(first.page)
    await first.page.waitForFunction(() => document.querySelector('#redub-player-button')?.textContent?.includes('พร้อมเล่น'), null, {timeout: 5000})
    // Repeated navigation & page-data events for the same clip do not trigger extra library requests
    await first.page.evaluate(() => {
      document.dispatchEvent(new Event('yt-page-data-updated'))
      document.dispatchEvent(new Event('yt-navigate-finish'))
      document.dispatchEvent(new Event('yt-page-data-updated'))
    })
    await first.page.waitForTimeout(200)
    assert.equal(service.calls.length, 0, 'no request to a service that was never known')
    assert.deepEqual(await lab.worker.evaluate(() => globalThis.localLibCalls), [VIDEO], 'exactly one local library request per clip')

    // yt-page-data-updated arriving BEFORE yt-navigate-finish for a new saved clip still shows "พร้อมเล่น" with 1 request
    const nextClip = 'savedclip02'
    await first.page.evaluate(id => {
      history.pushState({}, '', '/watch?v=' + id)
      document.dispatchEvent(new Event('yt-page-data-updated'))
    }, nextClip)
    await first.page.waitForFunction(() => document.querySelector('#redub-player-button')?.textContent?.includes('พร้อมเล่น'), null, {timeout: 5000})
    await first.page.evaluate(() => { document.dispatchEvent(new Event('yt-navigate-finish')) })
    await first.page.waitForTimeout(200)
    assert.deepEqual(await lab.worker.evaluate(() => globalThis.localLibCalls), [VIDEO, nextClip], 'one request for nextClip even when page-data precedes navigate-finish')
    assert.deepEqual(first.errors, [])
    await first.page.close()

    // 2. Service known: saved clip on service -> "พร้อมเล่น", 1 service library call
    await lab.worker.evaluate(async () => {
      await chrome.storage.local.set({serviceKnown: true})
      globalThis.localLibCalls = []
      const dispatch = redubLocal
      globalThis.redubLocal = message => {
        if (message.action === 'library') {
          localLibCalls.push(message.id)
          return {items: [], jobs: []}
        }
        return dispatch(message)
      }
    })
    service.calls.length = 0
    service.setScene(uilab.SCENES.ready)
    const second = await openRaw(lab, 'https://www.youtube.com/watch?v=' + VIDEO, watchHtml())
    await waitForButton(second.page)
    await second.page.waitForFunction(() => document.querySelector('#redub-player-button')?.textContent?.includes('พร้อมเล่น'), null, {timeout: 5000})
    assert.equal(service.calls.filter(c => c.action === 'library' && c.id === VIDEO).length, 1, 'one service library call for known service')
    assert.deepEqual(second.errors, [])
    await second.page.close()

    // 3. Failed library request -> plain idle button, no error; failed open-panel -> brief attention state
    await lab.worker.evaluate(() => {
      globalThis.redubRoute = () => Promise.reject(Error('boom'))
    })
    const third = await openRaw(lab, 'https://www.youtube.com/watch?v=' + VIDEO, watchHtml())
    const btn3 = await waitForButton(third.page)
    await third.page.waitForTimeout(300)
    assert.equal((await btn3.innerText()).trim(), 'พากย์ไทย')
    // Simulate open-panel returning {ok:false} from worker
    await lab.worker.evaluate(() => {
      globalThis.__origExec = chrome.scripting.executeScript
      chrome.scripting.executeScript = () => Promise.reject(Error('inject failed'))
    })
    await btn3.click()
    await third.page.waitForFunction(() => document.querySelector('#redub-player-button')?.textContent?.includes('ต้องดูแล'), null, {timeout: 5000})
    assert.match(await btn3.getAttribute('title'), /ต้องดูแล/)
    await third.page.waitForFunction(() => document.querySelector('#redub-player-button')?.textContent?.includes('พากย์ไทย'), null, {timeout: 5000})
    // a button that leaves the bar during that flash comes back as it was before it
    await btn3.click()
    await third.page.waitForFunction(() => document.querySelector('#redub-player-button')?.textContent?.includes('ต้องดูแล'), null, {timeout: 5000})
    await third.page.evaluate(() => document.querySelector('#movie_player').classList.add('ytp-live'))
    await btn3.waitFor({state: 'detached', timeout: 2000})
    await third.page.evaluate(() => document.querySelector('#movie_player').classList.remove('ytp-live'))
    await btn3.waitFor({timeout: 2000})
    assert.equal((await btn3.innerText()).trim(), 'พากย์ไทย', 'the flash does not stick')
    await lab.worker.evaluate(() => { chrome.scripting.executeScript = globalThis.__origExec })
    assert.deepEqual(third.errors, [])
    await third.page.close()

    console.log('PASS saved clip shows พร้อมเล่น with one library request per clip and none to unknown service')
  } finally {
    service?.close()
    await lab.close()
  }
}

// The page was loaded again while its clip is dubbed: no panel reports, so the button asks.
async function busyAfterReload() {
  const lab = await uilab.launch({port: PORT, local: true})
  try {
    await lab.worker.evaluate(async () => {
      await chrome.storage.local.set({noService: true, localData: true})
      globalThis.asked = []
      globalThis.answer = {items: [], jobs: [{stage: 'voice', pct: 12}]}
      const dispatch = redubLocal
      globalThis.redubLocal = message => {
        if (message.action !== 'library') return dispatch(message)
        asked.push(message.id)
        return answer
      }
    })
    const set = answer => lab.worker.evaluate(answer => { globalThis.answer = answer }, answer)
    const asked = id => lab.worker.evaluate(id => globalThis.asked.filter(one => one === id).length, id)
    const shows = (page, text) => page.waitForFunction(text => document.querySelector('#redub-player-button')?.textContent === text, text, {timeout: 9000})
    const {page, errors} = await openRaw(lab, 'https://www.youtube.com/watch?v=' + VIDEO, watchHtml())
    await shows(page, '12%')
    await set({items: [], jobs: [{stage: 'voice', pct: 58}]})
    await shows(page, '58%')
    // an engine that is away for one question does not end the job on screen
    await set({kind: 'offline'})
    await page.waitForTimeout(5500)
    assert.equal(await page.locator('#redub-player-button').innerText(), '58%')
    // nothing is asked while the tab is hidden
    // (headless tabs are always visible; the button's own world is told otherwise)
    const hide = hidden => lab.worker.evaluate(async hidden => {
      const [tab] = await chrome.tabs.query({url: 'https://www.youtube.com/watch?*'})
      await chrome.scripting.executeScript({target: {tabId: tab.id}, args: [hidden], func: hidden => {
        if (hidden) Object.defineProperty(document, 'hidden', {configurable: true, get: () => true})
        else { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')) }
      }})
    }, hidden)
    await hide(true)
    await page.waitForTimeout(500)
    const hiddenAt = await asked(VIDEO)
    await page.waitForTimeout(6000)
    assert.equal(await asked(VIDEO), hiddenAt, 'a hidden tab does not ask')
    await set({items: [{voices: ['piper']}], jobs: []})
    await hide(false)
    await shows(page, 'พร้อมเล่น')
    const settled = await asked(VIDEO)

    // another clip: the questions about the old one stop; a word from the panel stops them too
    await set({items: [], jobs: [{stage: 'voice', pct: 30}]})
    const go = id => page.evaluate(id => {
      history.pushState({}, '', '/watch?v=' + id)
      document.dispatchEvent(new Event('yt-navigate-finish'))
    }, id)
    await go('busyclip001')
    await shows(page, '30%')
    await go('busyclip002')
    await shows(page, '30%')
    await page.evaluate(() => document.dispatchEvent(new CustomEvent('redub-state', {detail: {id: 'busyclip002', state: 'busy', pct: 31}})))
    await page.waitForTimeout(6000)
    assert.equal(await page.locator('#redub-player-button').innerText(), '31%')
    assert.deepEqual([await asked(VIDEO), await asked('busyclip001'), await asked('busyclip002')], [settled, 1, 1])
    assert.deepEqual(errors, [])
    await page.close()
    console.log('PASS a reloaded page follows its running job until it ends, only while visible, and stops for another clip or a panel event')
  } finally {
    await lab.close()
  }
}

// Someone who never dubbed anything: a watch page must not start the local engine's document.
async function neverUsed() {
  const lab = await uilab.launch({port: PORT, local: true})
  const documents = () => lab.worker.evaluate(async () =>
    (await chrome.runtime.getContexts({contextTypes: ['OFFSCREEN_DOCUMENT']})).length)
  const flag = () => lab.worker.evaluate(async () => (await chrome.storage.local.get('localData')).localData)
  const state = id => lab.worker.evaluate(id => buttonState(id), id)
  try {
    await lab.worker.evaluate(() => chrome.storage.local.set({noService: true}))
    const {page, errors} = await openRaw(lab, 'https://www.youtube.com/watch?v=' + VIDEO, watchHtml())
    await waitForButton(page)
    await page.waitForTimeout(800)
    assert.equal(await documents(), 0, 'no offscreen document on a watch page')
    assert.equal(await flag(), false)
    assert.deepEqual(errors, [])

    // a known service is still asked, alone
    const service = await uilab.start({port: PORT})
    try {
      service.setScene(uilab.SCENES.ready)
      await lab.worker.evaluate(async () => {
        await chrome.storage.local.remove('noService')
        await chrome.storage.local.set({serviceKnown: true})
      })
      assert.equal((await state(VIDEO)).state, 'ready')
      assert.equal(await documents(), 0)
    } finally { service.close() }
    await lab.worker.evaluate(() => chrome.storage.local.set({noService: true}))

    // the first stored clip sets the flag
    await lab.worker.evaluate(id => redubLocal({action: 'captions', id, lang: 'th', track: 'a.th', meta: {title: 'First'},
      json: {events: [{tStartMs: 0, dDurationMs: 1500, segs: [{utf8: 'สวัสดี'}]}]}}), VIDEO)
    assert.equal(await flag(), true)

    // a copy that has clips from before the flag looks once, without the document
    await lab.worker.evaluate(async () => {
      await chrome.offscreen.closeDocument()
      await chrome.storage.local.remove('localData')
    })
    assert.equal(await lab.worker.evaluate(() => hasLocalData()), true)
    assert.equal(await documents(), 0)
    assert.equal(await flag(), true)
    await page.close()
    console.log('PASS the local engine stays closed on watch pages until something was stored, and older copies keep their clips')
  } finally {
    await lab.close()
  }
}

async function orphanedAfterReload() {
  const lab = await uilab.launch({port: PORT, local: true})
  try {
    const {page, errors} = await openRaw(lab, 'https://www.youtube.com/watch?v=' + VIDEO, watchHtml())
    const btn = await waitForButton(page)
    const cdp = await lab.ctx.newCDPSession(page)
    const contexts = []
    cdp.on('Runtime.executionContextCreated', ({context}) => contexts.push(context))
    await cdp.send('Runtime.enable')
    const extCtx = contexts.find(c => c.origin?.startsWith('chrome-extension://'))
    assert.ok(extCtx, 'extension isolated world found for listener inspection')
    const listenerTypes = async expr => {
      const {result} = await cdp.send('Runtime.evaluate', {expression: expr, contextId: extCtx.id})
      const {listeners} = await cdp.send('DOMDebugger.getEventListeners', {objectId: result.objectId})
      await cdp.send('Runtime.releaseObject', {objectId: result.objectId})
      return listeners.map(l => l.type)
    }
    const beforeDoc = await listenerTypes('document')
    const beforeWin = await listenerTypes('window')
    const beforeVideo = await listenerTypes('document.querySelector("video")')
    for (const type of ['visibilitychange', 'yt-navigate-finish', 'yt-page-data-updated', 'redub-state']) {
      assert.ok(beforeDoc.includes(type), 'document listener attached before reload: ' + type)
    }
    assert.ok(beforeWin.includes('popstate'), 'window popstate listener attached before reload')
    for (const type of ['loadedmetadata', 'durationchange']) {
      assert.ok(beforeVideo.includes(type), 'video listener attached before reload: ' + type)
    }
    const closed = lab.worker.waitForEvent('close', {timeout: 5000}).catch(() => {})
    await lab.worker.evaluate(() => chrome.runtime.reload()).catch(() => {})
    await closed
    await page.waitForTimeout(200)
    await btn.click()
    await page.getByText('โหลดหน้านี้ใหม่เพื่อใช้ Redub').waitFor({state: 'visible', timeout: 5000})
    // Every DOM listener registered by the button must actually be removed once orphaned
    const afterDoc = await listenerTypes('document')
    const afterWin = await listenerTypes('window')
    const afterVideo = await listenerTypes('document.querySelector("video")')
    for (const type of ['visibilitychange', 'yt-navigate-finish', 'yt-page-data-updated', 'redub-state']) {
      assert.equal(afterDoc.includes(type), false, 'document listener removed when orphaned: ' + type)
    }
    assert.equal(afterWin.includes('popstate'), false, 'window popstate listener removed when orphaned')
    for (const type of ['loadedmetadata', 'durationchange']) {
      assert.equal(afterVideo.includes(type), false, 'video listener removed when orphaned: ' + type)
    }
    await cdp.detach()
    // Other listeners are gone once orphaned (redub-state no longer updates the button)
    await page.evaluate(id => {
      document.dispatchEvent(new CustomEvent('redub-state', {detail: {id, state: 'playing', pct: 0}}))
    }, VIDEO)
    await page.waitForTimeout(100)
    assert.equal((await btn.innerText()).trim(), 'พากย์ไทย', 'redub-state listener removed when orphaned')
    // Reload notice goes away on its own (~6s)
    await page.getByText('โหลดหน้านี้ใหม่เพื่อใช้ Redub').waitFor({state: 'hidden', timeout: 9000})
    assert.deepEqual(errors, [], 'no console errors when clicking orphaned button')
    await page.close()
    console.log('PASS orphaned button shows temporary reload message, removes other listeners, and emits no console errors')
  } finally {
    await lab.close()
  }
}

;(async () => {
  await placementToggleStatesCompactNav()
  await missingBarAndLive()
  await savedLibraryLookup()
  await busyAfterReload()
  await neverUsed()
  await orphanedAfterReload()
})().catch(e => { console.error(e); process.exitCode = 1 })
