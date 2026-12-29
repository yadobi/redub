// Toolbar popup: watch tab states, non-watch/chrome:// fallback, running job + waiting count,
// 3 recent clips ordered by updated & lastPlayed, single-tab library/settings, Translator creation
// in the click gesture, 60 MB confirmation card, autoplay-blocked popup start, asleep service,
// open-panel tab gate, and Thai/English 340px layout.
const assert = require('node:assert/strict')
const http = require('node:http')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {chromium} = require('playwright-core')
const uilab = require('./uilab.cjs')
const manifest = require('./extension/manifest.json')
const {patchDefaults} = require('./testlib.cjs')

const CHROME = process.env.CHROME || path.join(os.homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome')
const PORT = Number(process.env.POPUP_PORT) || 18455
const HANG_PORT = PORT + 1
const VIDEO = uilab.VIDEO

function watchErrors(page) {
  const errors = []
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
  page.on('pageerror', err => errors.push(err.message))
  return errors
}

const watchHtml = (id, {title = 'Test Clip', tracks = [{languageCode: 'ja', vssId: 'a.ja', kind: 'asr', name: {simpleText: 'Japanese'}}], captions = null} = {}) => `<!doctype html>
<html><head><meta charset="utf-8"><title>${title} - YouTube</title></head>
<body style="margin:0;background:#0f0f0f">
  <div id="movie_player" style="position:relative;width:854px;height:480px;overflow:hidden">
    <video src="/clip.webm" style="width:100%;height:100%;opacity:0"></video>
    <div class="ytp-progress-bar" style="position:absolute;left:12px;right:12px;bottom:36px;height:5px;background:rgba(255,255,255,.2)"></div>
    <div class="ytp-chrome-controls" style="position:absolute;left:12px;right:12px;bottom:0;height:36px;display:flex;align-items:center;justify-content:flex-end">
      <div class="ytp-right-controls" style="display:flex;align-items:center;height:100%">
        <button class="ytp-subtitles-button ytp-button" aria-pressed="false">CC</button>
      </div>
    </div>
  </div>
  <script>
    const player = document.querySelector('#movie_player')
    player.getPlayerResponse = () => ({
      videoDetails: {videoId: ${JSON.stringify(id)}, title: ${JSON.stringify(title)}, lengthSeconds: '120'},
      captions: {playerCaptionsTracklistRenderer: {
        captionTracks: ${JSON.stringify(tracks.map(t => ({...t, baseUrl: '/api/timedtext?v=' + id + '&kind=asr&lang=' + t.languageCode})))}
      }}
    })
    player.getOption = () => ({})
    player.getVideoData = () => ({title: ${JSON.stringify(title)}, author: 'Test Channel'})
    player.getDuration = () => 120
    ${captions ? 'player.setOption = (m, k, t) => { if (t?.baseUrl) fetch(t.baseUrl) }' : ''}
  </script>
</body></html>`

async function launchExt({port, local = true, autoplay = true} = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'redub-popup-'))
  const dir = path.join(tmp, 'extension')
  fs.cpSync(path.join(__dirname, 'extension'), dir, {recursive: true})
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m))
  patchDefaults(dir, port)
  require('./testlib.cjs').routeOpenedClips(dir)   // never the real YouTube
  if (local) fs.appendFileSync(path.join(dir, 'defaults.js'), '\nglobalThis.REDUB_LOCAL_FAKE = true\n')
  const args = ['--disable-extensions-except=' + dir, '--load-extension=' + dir, require('./testlib.cjs').OFFLINE]
  if (autoplay) args.push('--autoplay-policy=no-user-gesture-required')
  const ctx = await chromium.launchPersistentContext('', {
    headless: true,
    executablePath: CHROME,
    viewport: {width: 854, height: 480},
    args,
  })
  // Never contact real YouTube thumbnail servers in tests.
  const thumbSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="#40617a"/></svg>'
  await ctx.route('https://i.ytimg.com/**', route => route.fulfill({contentType: 'image/svg+xml', body: thumbSvg}))
  const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker')
  const extId = new URL(worker.url()).host
  return {
    ctx, worker, extId,
    async close() { await ctx.close(); fs.rmSync(tmp, {recursive: true, force: true}) },
  }
}

async function openWatch(ctx, id, opts = {}) {
  const page = await ctx.newPage()
  const media = uilab.mediaRoute(path.join(__dirname, 'clip.webm'))
  await page.route('https://www.youtube.com/**', route => {
    const url = route.request().url()
    if (url.endsWith('.webm')) return media(route)
    if (opts.captions && url.includes('/api/timedtext')) return route.fulfill({json: {events: opts.captions}})
    return route.fulfill({contentType: 'text/html; charset=utf-8', body: watchHtml(id, opts)})
  })
  await page.goto('https://www.youtube.com/watch?v=' + id, {waitUntil: 'domcontentloaded'})
  return page
}

async function openPopup(ctx, extId, {stubTab, translatorStub, uiLang = 'th'} = {}) {
  const page = await ctx.newPage()
  await page.setViewportSize({width: 340, height: 600})
  const errors = watchErrors(page)
  await page.addInitScript(({stubTab, translatorStub}) => {
    window.__popupClosed = false
    window.close = () => { window.__popupClosed = true }
    if (stubTab !== undefined) {
      const origQuery = chrome.tabs.query.bind(chrome.tabs)
      chrome.tabs.query = async queryInfo => {
        // realId: the tab as Chrome describes it to this extension, with only its own permissions
        if (queryInfo?.active && queryInfo?.currentWindow) return stubTab?.realId ? [await chrome.tabs.get(stubTab.realId)] : stubTab ? [stubTab] : []
        return origQuery(queryInfo)
      }
    }
    if (translatorStub) {
      window.__translatorCalls = []
      window.__callOrder = []
      const origSend = chrome.runtime.sendMessage.bind(chrome.runtime)
      chrome.runtime.sendMessage = (msg, ...rest) => {
        if (msg?.action === 'open-panel') window.__callOrder.push('open-panel')
        return origSend(msg, ...rest)
      }
      window.Translator = {
        async availability(opts) {
          window.__translatorCalls.push({fn: 'availability', opts})
          return translatorStub.availability || 'downloadable'
        },
        create(opts) {
          window.__callOrder.push('translator.create')
          const entry = {fn: 'create', opts, destroyed: false, at: performance.now()}
          window.__translatorCalls.push(entry)
          if (translatorStub.throwSync) throw new Error('sync fail')
          if (translatorStub.reject) return Promise.reject(new Error('async fail'))
          return Promise.resolve({
            destroy() { entry.destroyed = true },
          })
        },
      }
    }
  }, {stubTab, translatorStub})
  await page.goto(`chrome-extension://${extId}/popup.html`, {waitUntil: 'domcontentloaded'})
  return {page, errors}
}

async function testStatesAndViews() {
  assert.equal(manifest.action?.default_popup, 'popup.html', 'manifest sets action.default_popup')
  assert.ok(manifest.commands?.['toggle-dubbing'], 'Alt+Shift+S command kept in manifest')

  const svc = await uilab.start({port: PORT})
  const lab = await launchExt({port: PORT, local: true})
  try {
    await lab.worker.evaluate(() => chrome.storage.local.set({settings: {uiLang: 'th'}, noService: true}))

    // 1. Non-watch tabs: regular web page, YouTube home, chrome://, unknown URL
    for (const [label, stubTab] of [
      ['web page', {id: 99, url: 'https://example.com/article', title: 'Example'}],
      ['YouTube home', {id: 99, url: 'https://www.youtube.com/', title: 'YouTube'}],
      ['chrome://', {id: 99, url: 'chrome://extensions/', title: 'Extensions'}],
      ['unknown URL', {id: 99}],
    ]) {
      const {page, errors} = await openPopup(lab.ctx, lab.extId, {stubTab})
      await page.getByText('เปิดคลิป YouTube แล้วกดปุ่มพากย์ไทยใต้วิดีโอ').waitFor({timeout: 5000})
      const primary = page.locator('#primary-action')
      assert.equal((await primary.innerText()).trim(), 'เปิด YouTube', label + ' main button')
      assert.equal(await page.locator('.btn.primary').count(), 1, label + ' has one main button')
      assert.equal(await page.locator('#running-section').isVisible(), false, 'no running section when idle')
      assert.equal(await page.locator('#recent-section').isVisible(), false, 'no recent section when empty')
      // Check 340px no overflow
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)
      assert.equal(overflow, false, label + ' no horizontal overflow at 340px')
      assert.deepEqual(errors, [], label + ' no console errors')
      await page.close()
    }

    // 2. Watch tab states: idle, ready, busy, attention + XSS-safe title
    const xssTitle = '<img src=x onerror=alert(1)> ราเมง'
    const watchCases = [
      ['idle', {items: [], jobs: []}, 'ดูซับไทย'],
      ['ready', {items: [{lang: 'ja', track: 'a.ja', provider: 'chrome', voices: ['piper']}], jobs: []}, 'เล่นเสียงไทย'],
      ['busy', {items: [], jobs: [{id: VIDEO, stage: 'voice', pct: 42}]}, 'เปิดแผง'],
      ['attention', {items: [], jobs: [{id: VIDEO, stage: 'error', failure: {code: 'local-error'}}]}, 'เปิดแผง'],
    ]
    for (const [name, libAns, expectedBtn] of watchCases) {
      await uilab.scriptLocal(lab.worker, {
        library: libAns,
        videos: {videos: []},
        queue: {jobs: [], background: []},
      })
      const {page, errors} = await openPopup(lab.ctx, lab.extId, {
        stubTab: {id: 101, url: 'https://www.youtube.com/watch?v=' + VIDEO, title: xssTitle + ' - YouTube'},
      })
      await page.waitForFunction(expected => {
        const b = document.querySelector('#primary-action')
        return b && b.textContent.trim() === expected
      }, expectedBtn, {timeout: 5000})
      assert.equal((await page.locator('#clip-title').textContent()).trim(), xssTitle, name + ' title textContent safe')
      assert.equal(await page.locator('#clip-title img').count(), 0, 'no HTML injected into title')
      assert.equal(await page.locator('.btn.primary').count(), 1, name + ' one main button')
      assert.deepEqual(errors, [], name + ' no console errors')
      await page.close()
    }

    // 3. Running job + waiting count, and 3 recent clips ordered by updated & lastPlayed
    await uilab.scriptLocal(lab.worker, {
      library: {items: [], jobs: []},
      queue: {
        jobs: [
          {id: 'runjob00001', title: 'กำลังพากย์เกียวโต', stage: 'voice', pct: 39, mode: 'dub'},
          {id: 'waitjob0002', title: 'รอคิว 1', stage: 'queued', pct: 0, mode: 'dub', position: 1},
          {id: 'waitjob0003', title: 'รอคิว 2', stage: 'queued', pct: 0, mode: 'dub', position: 2},
        ],
        background: [],
      },
      videos: {
        videos: [
          {id: 'clip0000001', title: 'เก่าสุดแต่เพิ่งเล่น', updated: '2026-12-01T10:00:00.000Z', items: [{voices: ['piper']}]},
          {id: 'clip0000002', title: 'ใหม่สุดจากพากย์', updated: '2026-12-28T10:00:00.000Z', items: [{voices: ['piper']}]},
          {id: 'clip0000003', title: 'อันดับสาม', updated: '2026-12-20T10:00:00.000Z', items: [{voices: []}]},
          {id: 'clip0000004', title: 'ไม่ควรแสดงอันดับสี่', updated: '2026-12-10T10:00:00.000Z', items: [{voices: ['piper']}]},
        ],
      },
    })
    await lab.worker.evaluate(() => chrome.storage.local.set({
      lastPlayed: {clip0000001: Date.parse('2026-12-29T10:00:00.000Z')},
    }))
    const {page, errors} = await openPopup(lab.ctx, lab.extId, {
      stubTab: {id: 101, url: 'https://www.youtube.com/watch?v=' + VIDEO, title: 'ทำราเมง - YouTube'},
    })
    await page.locator('#running-section').waitFor({state: 'visible', timeout: 5000})
    assert.equal((await page.locator('#running-title').textContent()).trim(), 'กำลังพากย์เกียวโต')
    assert.equal((await page.locator('#waiting-count').textContent()).trim(), 'รอคิวอีก 2 คลิป')
    // No role=status or aria-live on progress percent
    const liveCheck = await page.locator('#running-section').evaluate(el => !!el.querySelector('[role="status"],[aria-live]'))
    assert.equal(liveCheck, false, 'percent/running progress is not announced')

    const recentTitles = await page.locator('#recent-list .item-title').allTextContents()
    assert.deepEqual(recentTitles, ['เก่าสุดแต่เพิ่งเล่น', 'ใหม่สุดจากพากย์', 'อันดับสาม'], '3 recent clips newest first using lastPlayed + updated')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), false, 'no overflow in Thai')

    // Switch to English and check no overflow + English labels
    await lab.worker.evaluate(() => chrome.storage.local.set({settings: {uiLang: 'en'}}))
    await page.reload({waitUntil: 'domcontentloaded'})
    await page.locator('#running-section').waitFor({state: 'visible', timeout: 5000})
    assert.equal((await page.locator('#waiting-count').textContent()).trim(), '2 more in queue')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), false, 'no overflow in English')
    assert.deepEqual(errors, [], 'no console errors')

    // 4. Library and settings buttons open one tab each
    await page.locator('#open-library').click()
    await page.waitForFunction(() => window.__popupClosed === true, null, {timeout: 3000})
    assert.equal(lab.ctx.pages().filter(p => p.url().endsWith('/library.html')).length, 1, 'library opens one tab')

    await page.reload({waitUntil: 'domcontentloaded'})
    await page.locator('#open-library').click()
    await page.waitForFunction(() => window.__popupClosed === true, null, {timeout: 3000})
    assert.equal(lab.ctx.pages().filter(p => p.url().endsWith('/library.html')).length, 1, 'second click focuses existing library tab')

    await page.reload({waitUntil: 'domcontentloaded'})
    await page.locator('#open-settings').click()
    await page.waitForFunction(() => window.__popupClosed === true, null, {timeout: 3000})
    assert.equal(lab.ctx.pages().filter(p => p.url().endsWith('/options.html')).length, 1, 'settings opens one tab')

    await page.reload({waitUntil: 'domcontentloaded'})
    await page.locator('#open-settings').click()
    await page.waitForFunction(() => window.__popupClosed === true, null, {timeout: 3000})
    assert.equal(lab.ctx.pages().filter(p => p.url().endsWith('/options.html')).length, 1, 'second click focuses existing settings tab')

    await page.close()

    // 5. lastPlayed cap at 50 + id validation via worker
    const lpResult = await lab.worker.evaluate(async () => {
      const seed = {}
      for (let i = 1; i <= 55; i++) seed['seedvid' + String(i).padStart(4, '0')] = 1000 + i
      seed['bad-id'] = 999999999
      await chrome.storage.local.set({lastPlayed: seed})
      return seed
    })
    assert.ok(lpResult)
    const watchTab = await openWatch(lab.ctx, VIDEO, {title: 'Played Test'})
    const playAck = await lab.worker.evaluate(async id => {
      const tabs = await chrome.tabs.query({url: 'https://www.youtube.com/watch?*'})
      const tab = tabs.find(t => t.url.includes(id))
      const [res] = await chrome.scripting.executeScript({
        target: {tabId: tab.id},
        args: [id],
        func: id => chrome.runtime.sendMessage({service: 'redub', action: 'played', id}),
      })
      const {lastPlayed} = await chrome.storage.local.get('lastPlayed')
      return {ok: res?.result?.ok, keys: Object.keys(lastPlayed || {}), hasCurrent: Boolean(lastPlayed?.[id]), hasBad: 'bad-id' in (lastPlayed || {})}
    }, VIDEO)
    assert.equal(playAck.ok, true, 'played recorded')
    assert.equal(playAck.keys.length, 50, 'lastPlayed capped at 50 newest')
    assert.equal(playAck.hasCurrent, true, 'current id stored')
    assert.equal(playAck.hasBad, false, 'invalid id stripped')
    await watchTab.close()

    console.log('PASS popup states, non-watch, running+waiting, recent+lastPlayed, single-tab library/settings, 340px th/en')
  } finally {
    await lab.close()
    svc.close()
  }
}

async function testStartTranslator60MbAndGate() {
  const lab = await launchExt({port: PORT, local: true})
  try {
    await lab.worker.evaluate(() => chrome.storage.local.set({settings: {uiLang: 'th', localVoice: 'piper'}, noService: true}))

    // 1. open-panel gate from extension page: mismatched id or non-watch tab rejected
    const nonWatch = await lab.ctx.newPage()
    await nonWatch.route('https://example.com/**', r => r.fulfill({contentType: 'text/html', body: '<h1>hi</h1>'}))
    await nonWatch.goto('https://example.com/')
    const watchPage = await openWatch(lab.ctx, VIDEO, {
      title: 'Ramen Clip',
      captions: [{tStartMs: 0, dDurationMs: 3000, segs: [{utf8: 'こんにちは'}]}],
    })
    const tabIds = await lab.worker.evaluate(async id => {
      const tabs = await chrome.tabs.query({})
      return {
        watch: tabs.find(t => t.url?.includes('/watch?v=' + id))?.id,
        other: tabs.find(t => t.url?.startsWith('https://example.com'))?.id,
      }
    }, VIDEO)
    const {page: gatePopup} = await openPopup(lab.ctx, lab.extId, {stubTab: {id: tabIds.other, url: 'https://example.com/'}})
    const gateRes = await gatePopup.evaluate(async ({watchId, otherId, videoId}) => {
      const wrongVideo = await chrome.runtime.sendMessage({service: 'redub', action: 'open-panel', tabId: watchId, id: 'othervideo1', start: true})
      const notWatch = await chrome.runtime.sendMessage({service: 'redub', action: 'open-panel', tabId: otherId, id: videoId, start: true})
      return {wrongVideo, notWatch}
    }, {watchId: tabIds.watch, otherId: tabIds.other, videoId: VIDEO})
    assert.equal(gateRes.wrongVideo.ok, false, 'open-panel rejects mismatched video id')
    assert.equal(gateRes.notWatch.ok, false, 'open-panel rejects non-watch tab')
    await gatePopup.close()
    await nonWatch.close()

    // 2. With no voice (modelReady: false): clicking "พากย์ไทย" opens panel with 60 MB card first
    await uilab.scriptLocal(lab.worker, {
      voices: uilab.localVoices(false, false),
      library: {items: [], jobs: []},
      status: {stage: 'idle'},
      videos: {videos: []},
      queue: {jobs: [], background: []},
    })
    const {page: pop60} = await openPopup(lab.ctx, lab.extId, {
      stubTab: {id: tabIds.watch, url: 'https://www.youtube.com/watch?v=' + VIDEO, title: 'Ramen Clip - YouTube'},
      translatorStub: {availability: 'downloadable'},
    })
    await pop60.waitForFunction(() => document.querySelector('#primary-action')?.dataset.lang === 'ja', null, {timeout: 5000})
    assert.equal((await pop60.locator('#primary-action').textContent()).trim(), 'พากย์ไทย')
    await pop60.locator('#primary-action').click()
    await pop60.waitForFunction(() => window.__popupClosed === true, null, {timeout: 5000})
    await watchPage.waitForFunction(() => {
      const r = document.querySelector('#redub-youtube')?.shadowRoot
      return r?.querySelector('.card')?.dataset.view === 'first'
    }, null, {timeout: 10000})
    assert.equal(await watchPage.locator('#redub-youtube #generate').textContent(), 'โหลดแล้วพากย์เลย · ฟรี', 'shows 60 MB card first')
    await pop60.close()
    await watchPage.close()

    // 3. With voice ready + Translator stub: creates Translator synchronously on click, destroys it, opens panel and starts job
    const watch2 = await openWatch(lab.ctx, 'startclip01', {
      title: 'Start Clip',
      captions: [{tStartMs: 0, dDurationMs: 3000, segs: [{utf8: 'おはよう'}]}],
    })
    const watch2Id = await lab.worker.evaluate(async () => {
      const tabs = await chrome.tabs.query({url: 'https://www.youtube.com/watch?*'})
      return tabs.find(t => t.url.includes('startclip01'))?.id
    })
    await lab.worker.evaluate(() => {
      globalThis.redubLocal = globalThis.localEngine || globalThis.redubLocal
    })
    const {page: popStart} = await openPopup(lab.ctx, lab.extId, {
      stubTab: {id: watch2Id, url: 'https://www.youtube.com/watch?v=startclip01', title: 'Start Clip - YouTube'},
      translatorStub: {availability: 'downloadable'},
    })
    await popStart.waitForFunction(() => document.querySelector('#primary-action')?.dataset.lang === 'ja', null, {timeout: 5000})
    await popStart.locator('#primary-action').click()
    await popStart.waitForFunction(() => window.__popupClosed === true, null, {timeout: 5000})
    const {calls, order} = await popStart.evaluate(() => ({calls: window.__translatorCalls, order: window.__callOrder}))
    const createCall = calls.find(c => c.fn === 'create')
    assert.ok(createCall, 'Translator.create called on click')
    assert.deepEqual(createCall.opts, {sourceLanguage: 'ja', targetLanguage: 'th'})
    assert.equal(createCall.destroyed, true, 'Translator session destroyed after creation')
    assert.deepEqual(order, ['translator.create', 'open-panel'], 'Translator.create called before open-panel')
    await watch2.waitForFunction(() => {
      const r = document.querySelector('#redub-youtube')?.shadowRoot
      const v = r?.querySelector('.card')?.dataset.view
      return v === 'preparing' || v === 'playing' || v === 'done'
    }, null, {timeout: 15000})

    // 3b. "เปิดแผง" shows the panel without toggling it hidden (already open stays open; hidden becomes visible)
    // Also: a clip that is playing its dub shows "เปิดแผง" (not "เล่นเสียงไทย")
    await watch2.waitForFunction(() => {
      const r = document.querySelector('#redub-youtube')?.shadowRoot
      return r?.querySelector('.card')?.dataset.view === 'playing' || r?.querySelector('.card')?.dataset.view === 'done'
    }, null, {timeout: 15000})
    // Ensure panel is visible and playing
    await watch2.evaluate(() => {
      const host = document.querySelector('#redub-youtube')
      host.dispatchEvent(new Event('redub-show'))
    })
    const {page: popOpen1} = await openPopup(lab.ctx, lab.extId, {
      stubTab: {id: watch2Id, url: 'https://www.youtube.com/watch?v=startclip01', title: 'Start Clip - YouTube'},
    })
    await popOpen1.waitForFunction(() => document.querySelector('#primary-action')?.textContent.trim() === 'เปิดแผง', null, {timeout: 5000})
    await popOpen1.locator('#primary-action').click()
    await popOpen1.waitForFunction(() => window.__popupClosed === true, null, {timeout: 5000})
    assert.equal(await watch2.evaluate(() => document.querySelector('#redub-youtube').hidden), false, 'clicking เปิดแผง keeps already-open panel visible')
    await popOpen1.close()

    // Hide the panel, then click เปิดแผง again -> becomes visible
    await watch2.locator('#redub-youtube #close').click()
    await watch2.waitForFunction(() => document.querySelector('#redub-youtube').hidden === true, null, {timeout: 5000})
    const {page: popOpen2} = await openPopup(lab.ctx, lab.extId, {
      stubTab: {id: watch2Id, url: 'https://www.youtube.com/watch?v=startclip01', title: 'Start Clip - YouTube'},
    })
    await popOpen2.waitForFunction(() => document.querySelector('#primary-action')?.textContent.trim() === 'เปิดแผง', null, {timeout: 5000})
    await popOpen2.locator('#primary-action').click()
    await popOpen2.waitForFunction(() => window.__popupClosed === true, null, {timeout: 5000})
    assert.equal(await watch2.evaluate(() => document.querySelector('#redub-youtube').hidden), false, 'clicking เปิดแผง shows hidden panel')
    await popOpen2.close()

    // 3c. Clicking the running job when it is the active tab's clip shows the panel instead of opening a new tab
    await uilab.scriptLocal(lab.worker, {
      queue: {jobs: [{id: 'startclip01', title: 'Start Clip', stage: 'voice', pct: 55, mode: 'dub'}], background: []},
      library: {items: [], jobs: [{id: 'startclip01', stage: 'voice', pct: 55}]},
    })
    await watch2.locator('#redub-youtube #close').click()
    await watch2.waitForFunction(() => document.querySelector('#redub-youtube').hidden === true, null, {timeout: 5000})
    const tabsBefore = lab.ctx.pages().length
    const {page: popRun} = await openPopup(lab.ctx, lab.extId, {
      stubTab: {id: watch2Id, url: 'https://www.youtube.com/watch?v=startclip01', title: 'Start Clip - YouTube'},
    })
    await popRun.locator('#running-item').waitFor({state: 'visible', timeout: 5000})
    await popRun.locator('#running-item').click()
    await popRun.waitForFunction(() => window.__popupClosed === true, null, {timeout: 5000})
    assert.equal(lab.ctx.pages().length, tabsBefore + 1, 'did not open a new watch tab for active clip')
    assert.equal(await watch2.evaluate(() => document.querySelector('#redub-youtube').hidden), false, 'showed panel in active tab')
    await popRun.close()

    // 3d. Alt+Shift+S command handler toggles dubbing on the watch tab
    await lab.worker.evaluate(async tabId => {
      const tab = await chrome.tabs.get(tabId)
      await globalThis.redubOnCommand('toggle-dubbing', tab)
    }, watch2Id)
    await watch2.waitForFunction(() => !document.querySelector('#redub-youtube')?.shadowRoot?.querySelector('.card.playing'), null, {timeout: 5000})

    await popStart.close()
    await watch2.close()

    // 4. Unknown clip language (no tracks): opens panel without starting (even on service engine), no Translator.create
    await lab.worker.evaluate(() => {
      globalThis.redubLocal = globalThis.localEngine || globalThis.redubLocal
    })
    const watchNoTrack = await openWatch(lab.ctx, 'notrack0001', {title: 'No Track Clip', tracks: []})
    const watchNoTrackId = await lab.worker.evaluate(async () => {
      const tabs = await chrome.tabs.query({url: 'https://www.youtube.com/watch?*'})
      return tabs.find(t => t.url.includes('notrack0001'))?.id
    })
    const {page: popNoTrack} = await openPopup(lab.ctx, lab.extId, {
      stubTab: {id: watchNoTrackId, url: 'https://www.youtube.com/watch?v=notrack0001', title: 'No Track Clip - YouTube'},
      translatorStub: {availability: 'downloadable'},
    })
    await popNoTrack.waitForFunction(() => document.querySelector('#primary-action')?.dataset.langChecked === 'true', null, {timeout: 5000})
    await popNoTrack.locator('#primary-action').click()
    await popNoTrack.waitForFunction(() => window.__popupClosed === true, null, {timeout: 5000})
    const noTrackCalls = await popNoTrack.evaluate(() => window.__translatorCalls.filter(c => c.fn === 'create'))
    assert.equal(noTrackCalls.length, 0, 'no Translator.create when language unknown')
    await watchNoTrack.waitForFunction(() => {
      const r = document.querySelector('#redub-youtube')?.shadowRoot
      return r?.querySelector('.card')?.dataset.view === 'nocaptions'
    }, null, {timeout: 10000})
    await popNoTrack.close()
    await watchNoTrack.close()

    // 5. No player on watch page: worker answers ok:false, popup stays open with reload message
    const brokenWatch = await lab.ctx.newPage()
    await brokenWatch.route('https://www.youtube.com/**', r => r.fulfill({contentType: 'text/html', body: '<html><head><title>Broken - YouTube</title></head><body>no player</body></html>'}))
    await brokenWatch.goto('https://www.youtube.com/watch?v=brokenclip1', {waitUntil: 'domcontentloaded'})
    const brokenTabId = await lab.worker.evaluate(async () => {
      const tabs = await chrome.tabs.query({url: 'https://www.youtube.com/watch?*'})
      return tabs.find(t => t.url.includes('brokenclip1'))?.id
    })
    const {page: popBroken} = await openPopup(lab.ctx, lab.extId, {
      stubTab: {id: brokenTabId, url: 'https://www.youtube.com/watch?v=brokenclip1', title: 'Broken - YouTube'},
    })
    await popBroken.waitForFunction(() => document.querySelector('#primary-action')?.dataset.langChecked === 'true', null, {timeout: 5000})
    await popBroken.locator('#primary-action').click()
    await popBroken.locator('#popup-error').waitFor({state: 'visible', timeout: 5000})
    assert.equal(await popBroken.evaluate(() => window.__popupClosed), false, 'popup stays open on open-panel failure')
    assert.match((await popBroken.locator('#popup-error').textContent()).trim(), /โหลดหน้า YouTube ใหม่/)
    await popBroken.close()
    await brokenWatch.close()

    console.log('PASS 60 MB card, Translator gesture create+destroy, unknown-lang open, and open-panel gate')
  } finally {
    await lab.close()
  }
}

async function testPopupStartWithoutAutoplayFlag() {
  // Run WITHOUT --autoplay-policy=no-user-gesture-required:
  // job starts; if the browser blocks sound, the panel stays open with "เล่นเสียงไทย" and nothing errors.
  const lab = await launchExt({port: PORT, local: true, autoplay: false})
  try {
    await lab.worker.evaluate(() => chrome.storage.local.set({settings: {uiLang: 'th', localVoice: 'piper'}, noService: true}))
    const watchPage = await openWatch(lab.ctx, 'autoplay001', {
      title: 'Autoplay Test',
      captions: [{tStartMs: 0, dDurationMs: 3000, segs: [{utf8: 'こんにちは'}]}],
    })
    const watchErrorsList = watchErrors(watchPage)
    const tabId = await lab.worker.evaluate(async () => {
      const tabs = await chrome.tabs.query({url: 'https://www.youtube.com/watch?*'})
      return tabs.find(t => t.url.includes('autoplay001'))?.id
    })
    const {page: pop, errors: popErrors} = await openPopup(lab.ctx, lab.extId, {
      stubTab: {id: tabId, url: 'https://www.youtube.com/watch?v=autoplay001', title: 'Autoplay Test - YouTube'},
    })
    await pop.waitForFunction(() => document.querySelector('#primary-action')?.dataset.lang === 'ja', null, {timeout: 5000})
    await pop.locator('#primary-action').click()
    await pop.waitForFunction(() => window.__popupClosed === true, null, {timeout: 5000})

    // Wait for job to finish; panel must be visible and either playing or done with เล่นเสียงไทย
    await watchPage.waitForFunction(() => {
      const host = document.querySelector('#redub-youtube')
      const r = host?.shadowRoot
      const view = r?.querySelector('.card')?.dataset.view
      return view === 'done' || view === 'playing'
    }, null, {timeout: 15000})
    const state = await watchPage.evaluate(() => {
      const host = document.querySelector('#redub-youtube')
      const r = host?.shadowRoot
      return {
        hidden: host.hidden,
        view: r.querySelector('.card').dataset.view,
        btn: r.querySelector('#generate').textContent.trim(),
      }
    })
    assert.ok(['done', 'playing'].includes(state.view), 'job completed or started playing')
    if (state.view === 'done') {
      assert.equal(state.hidden, false, 'panel stays open when autoplay blocked')
      assert.equal(state.btn, 'เล่นเสียงไทย', 'primary button is เล่นเสียงไทย when autoplay blocked')
    }
    assert.deepEqual(popErrors, [], 'no popup errors')
    assert.deepEqual(watchErrorsList, [], 'no watch page errors')
    await pop.close()
    await watchPage.close()

    // Explicit browser autoplay-block check WHILE JOB STILL RUNS:
    // main button must be "เล่นเสียงไทย" (not "หยุดพากย์") with fitting text (not "play the video first").
    const runningBlockedWatch = await openWatch(lab.ctx, 'autoplay003', {
      title: 'Autoplay Blocked Running',
      captions: [{tStartMs: 0, dDurationMs: 3000, segs: [{utf8: 'こんにちは'}]}],
    })
    const runningBlockedErrors = watchErrors(runningBlockedWatch)
    const runningBlockedTabId = await lab.worker.evaluate(async () => {
      const tabs = await chrome.tabs.query({url: 'https://www.youtube.com/watch?*'})
      return tabs.find(t => t.url.includes('autoplay003'))?.id
    })
    await lab.worker.evaluate(tabId => chrome.scripting.executeScript({
      target: {tabId},
      func: () => {
        HTMLMediaElement.prototype.play = () => Promise.reject(new DOMException('Not allowed', 'NotAllowedError'))
      },
    }), runningBlockedTabId)
    await lab.worker.evaluate(voices => {
      globalThis.localEngine ??= redubLocal
      let created = false
      const running = {stage: 'voice', pct: 40, covered: [[0, 3]], cues: [[0, 3, 'สวัสดีครับ', 0]], subs: [[0, 3, 'สวัสดีครับ', 0]], complete: false}
      globalThis.redubLocal = m => {
        if (m.action === 'library') return {items: [], jobs: []}
        if (m.action === 'voices') return voices
        if (m.action === 'prepare') return {langReady: true, modelReady: true, pct: 100}
        if (m.action === 'captions') return {stored: true, events: 1}
        if (m.action === 'create') { created = true; return running }
        if (m.action === 'status') return created ? running : {stage: 'idle'}
        return localEngine(m)
      }
    }, uilab.localVoices(true, true))
    const {page: popRunBlocked, errors: popRunBlockedErrors} = await openPopup(lab.ctx, lab.extId, {
      stubTab: {id: runningBlockedTabId, url: 'https://www.youtube.com/watch?v=autoplay003', title: 'Autoplay Blocked Running - YouTube'},
    })
    await popRunBlocked.waitForFunction(() => document.querySelector('#primary-action')?.dataset.lang === 'ja', null, {timeout: 5000})
    await popRunBlocked.locator('#primary-action').click()
    await popRunBlocked.waitForFunction(() => window.__popupClosed === true, null, {timeout: 5000})
    await runningBlockedWatch.waitForFunction(() => {
      const r = document.querySelector('#redub-youtube')?.shadowRoot
      return r?.querySelector('#generate')?.textContent.trim() === 'เล่นเสียงไทย'
    }, null, {timeout: 10000})
    const runBlockedState = await runningBlockedWatch.evaluate(() => {
      const host = document.querySelector('#redub-youtube')
      const r = host?.shadowRoot
      return {
        hidden: host.hidden,
        btn: r.querySelector('#generate').textContent.trim(),
        detail: r.querySelector('#view-detail').textContent.trim(),
        msg: r.querySelector('#message').textContent.trim(),
      }
    })
    assert.equal(runBlockedState.hidden, false, 'panel stays open while job runs and sound is blocked')
    assert.equal(runBlockedState.btn, 'เล่นเสียงไทย', 'primary button is เล่นเสียงไทย while job runs and sound is blocked')
    assert.doesNotMatch(runBlockedState.detail, /พร้อมแล้วจะเล่นให้เอง/, 'detail does not falsely promise autoplay')
    assert.doesNotMatch(runBlockedState.msg, /กดเล่นวิดีโอก่อน/, 'no "play video first" message')
    assert.deepEqual(popRunBlockedErrors, [], 'no popup errors')
    assert.deepEqual(runningBlockedErrors, [], 'no watch errors')
    await popRunBlocked.close()
    await runningBlockedWatch.close()

    // Explicit browser autoplay-block check when job finishes:
    await lab.worker.evaluate(() => { globalThis.redubLocal = globalThis.localEngine || globalThis.redubLocal })
    const blockedWatch = await openWatch(lab.ctx, 'autoplay002', {
      title: 'Autoplay Blocked Test',
      captions: [{tStartMs: 0, dDurationMs: 3000, segs: [{utf8: 'こんにちは'}]}],
    })
    const blockedErrors = watchErrors(blockedWatch)
    const blockedTabId = await lab.worker.evaluate(async () => {
      const tabs = await chrome.tabs.query({url: 'https://www.youtube.com/watch?*'})
      return tabs.find(t => t.url.includes('autoplay002'))?.id
    })
    await lab.worker.evaluate(tabId => chrome.scripting.executeScript({
      target: {tabId},
      func: () => {
        HTMLMediaElement.prototype.play = () => Promise.reject(new DOMException('Not allowed', 'NotAllowedError'))
      },
    }), blockedTabId)
    const {page: popBlocked, errors: popBlockedErrors} = await openPopup(lab.ctx, lab.extId, {
      stubTab: {id: blockedTabId, url: 'https://www.youtube.com/watch?v=autoplay002', title: 'Autoplay Blocked Test - YouTube'},
      translatorStub: {throwSync: true},
    })
    await popBlocked.waitForFunction(() => document.querySelector('#primary-action')?.dataset.lang === 'ja', null, {timeout: 5000})
    await popBlocked.locator('#primary-action').click()
    await popBlocked.waitForFunction(() => window.__popupClosed === true, null, {timeout: 5000})
    await blockedWatch.waitForFunction(() => {
      const host = document.querySelector('#redub-youtube')
      return host?.shadowRoot?.querySelector('.card')?.dataset.view === 'done'
    }, null, {timeout: 15000})
    const blockedState = await blockedWatch.evaluate(() => {
      const host = document.querySelector('#redub-youtube')
      const r = host?.shadowRoot
      return {hidden: host.hidden, view: r.querySelector('.card').dataset.view, btn: r.querySelector('#generate').textContent.trim(),
        title: r.querySelector('#view-title').textContent, detail: r.querySelector('#view-detail').textContent}
    })
    assert.equal(blockedState.title, 'เสียงไทยพร้อมฟังแล้ว', 'a finished clip whose sound is blocked is not "already dubbed"')
    assert.match(blockedState.detail, /กดเล่นเสียงไทยเพื่อเริ่มฟัง/, 'and says what to press')
    assert.equal(blockedState.hidden, false, 'panel stays open when play() is blocked')
    assert.equal(blockedState.view, 'done', 'view settles on done when play() is blocked')
    assert.equal(blockedState.btn, 'เล่นเสียงไทย', 'primary button is เล่นเสียงไทย when play() is blocked')
    assert.deepEqual(popBlockedErrors, [], 'no popup errors even if Translator.create throws')
    assert.deepEqual(blockedErrors, [], 'no watch page errors when play() is blocked')
    await popBlocked.close()
    await blockedWatch.close()
    console.log('PASS popup start without autoplay flag (view=' + state.view + ', blocked=done+open)')
  } finally {
    await lab.close()
  }
}

// Redub has no `tabs` or `activeTab` permission: what the popup, the shortcut and the menus know about a
// tab comes from the host permission for www.youtube.com alone.
async function testHostPermissionIsEnough() {
  assert.deepEqual([...manifest.permissions].sort(), ['contextMenus', 'offscreen', 'scripting', 'storage', 'unlimitedStorage'])
  const lab = await launchExt({port: PORT, local: true})
  try {
    await lab.worker.evaluate(() => chrome.storage.local.set({settings: {uiLang: 'th', localVoice: 'piper'}, noService: true}))
    const watch = await openWatch(lab.ctx, 'permission1', {title: 'Permission clip'})
    const watchId = await lab.worker.evaluate(async () =>
      (await chrome.tabs.query({active: true, currentWindow: true}))[0]?.id)
    const other = await lab.ctx.newPage()
    await other.route('https://example.com/**', route => route.fulfill({contentType: 'text/html', body: '<title>Other site</title>'}))
    await other.goto('https://example.com/')
    const otherTab = await lab.worker.evaluate(async () => (await chrome.tabs.query({active: true, currentWindow: true}))[0])
    assert.equal(otherTab.url, undefined, 'the address of another site stays hidden')

    const {page: onClip} = await openPopup(lab.ctx, lab.extId, {stubTab: {realId: watchId}})
    await onClip.waitForFunction(() => document.querySelector('#primary-action')?.dataset.lang === 'ja', null, {timeout: 5000})
    assert.equal((await onClip.locator('#primary-action').textContent()).trim(), 'พากย์ไทย')
    assert.equal(await onClip.locator('#clip-title').textContent(), 'Permission clip')
    await onClip.close()
    const {page: onOther} = await openPopup(lab.ctx, lab.extId, {stubTab: {realId: otherTab.id}})
    await onOther.waitForFunction(() => document.querySelector('#primary-action')?.textContent.trim() === 'เปิด YouTube', null, {timeout: 5000})
    await onOther.close()

    // Alt+Shift+S arrives as chrome.commands.onCommand with the tab
    assert.equal(await lab.worker.evaluate(() => chrome.commands.onCommand.hasListener(redubOnCommand)), true)
    await lab.worker.evaluate(async id => { await redubOnCommand('toggle-dubbing', await chrome.tabs.get(id)) }, watchId)
    await watch.locator('#redub-youtube').waitFor({state: 'attached', timeout: 5000})
    await watch.waitForFunction(() => document.querySelector('#redub-youtube').shadowRoot.querySelector('.card').dataset.view, null, {timeout: 8000})
    // on another site the shortcut does nothing
    await lab.worker.evaluate(async id => { await redubOnCommand('toggle-dubbing', await chrome.tabs.get(id)) }, otherTab.id)
    assert.equal(await lab.worker.evaluate(id => chrome.action.getBadgeText({tabId: id}), otherTab.id), '')

    // the right-click menus
    const click = info => lab.worker.evaluate(info => chrome.contextMenus.onClicked.dispatch(info), info)
    const media = uilab.mediaRoute(path.join(__dirname, 'clip.webm'))
    await lab.ctx.route('https://www.youtube.com/**', route => route.request().url().endsWith('.webm') ? media(route)
      : route.fulfill({contentType: 'text/html', body: watchHtml('menuclip001')}))
    let opened = lab.ctx.waitForEvent('page')
    await click({menuItemId: 'redub-link', linkUrl: 'https://youtu.be/menuclip001'})
    const clip = await opened
    await clip.waitForURL('https://www.youtube.com/watch?v=menuclip001')
    await clip.locator('#redub-youtube').waitFor({state: 'attached', timeout: 20000})
    opened = lab.ctx.waitForEvent('page')
    await click({menuItemId: 'redub-library'})
    await (await opened).waitForURL(/library\.html$/)
    console.log('PASS popup, shortcut and menus with the YouTube host permission alone')
  } finally {
    await lab.close()
  }
}

// A copy without the Thai voice part: the popup offers the panel, not a dub.
async function testNoVoicePart() {
  const lab = await launchExt({port: PORT, local: true})
  try {
    await lab.worker.evaluate(() => chrome.storage.local.set({settings: {uiLang: 'th'}, noService: true}))
    const voices = uilab.localVoices(false, true)
    Object.assign(voices.voices[0], {downloadable: false, runtimeMissing: true})
    await uilab.scriptLocal(lab.worker, {voices, library: {items: [], jobs: []}, status: {stage: 'idle'}, videos: {videos: []}, queue: {jobs: [], background: []}})
    const watch = await openWatch(lab.ctx, 'novoice0001', {title: 'No voice'})
    const realId = await lab.worker.evaluate(async () => (await chrome.tabs.query({url: 'https://www.youtube.com/watch?*'}))[0].id)
    const {page: popup} = await openPopup(lab.ctx, lab.extId, {stubTab: {realId}, translatorStub: {availability: 'downloadable'}})
    await popup.waitForFunction(() => {
      const button = document.querySelector('#primary-action')
      return button.dataset.lang === 'ja' && button.textContent.trim() === 'เปิดแผง'
    }, null, {timeout: 5000})
    await popup.locator('#primary-action').click()
    await popup.waitForFunction(() => window.__popupClosed === true, null, {timeout: 5000})
    assert.equal(await popup.evaluate(() => window.__translatorCalls.filter(call => call.fn === 'create').length), 0)
    await watch.locator('#redub-youtube .card[data-view=novoice]').waitFor({timeout: 8000})
    const calls = await lab.worker.evaluate(() => localCalls.map(call => call.action))
    assert(!calls.includes('create') && !calls.includes('prepare'), 'nothing starts by itself')
    console.log('PASS popup without the voice part opens the panel only')
  } finally {
    await lab.close()
  }
}

// The main button says what the panel's says on this device, and starts it only when it is free.
async function testOfferFollowsPanel() {
  const lab = await launchExt({port: PORT, local: true})
  try {
    const answer = (keyed, usd) => ({chars: 100, langReady: true, translateUsd: .01, redoTranslateUsd: .01, translators: {openrouter: {ready: keyed}}, voices: [
      {id: 'piper', provider: 'piper', label: 'Piper', free: true, ready: true, downloadable: true, usd: 0},
      {id: 'gemini-lite-kore', provider: 'openrouter', label: 'Kore', free: false, ready: keyed, usd, redoUsd: usd, skippedUsd: null}]})
    const cases = [
      ['no key', '', false, 'ดูซับไทย', ['sub', 'chrome']],
      ['a better voice without a key', 'gemini-lite-kore', false, 'ดูซับไทย', ['sub', 'chrome']],
      ['the basic voice', 'piper', false, 'พากย์ไทย', ['dub', 'chrome']],
      ['the basic voice, with a key', 'piper', true, 'พากย์ไทย', ['dub', 'chrome']],
      ['a key', '', true, 'พากย์ไทย', null],
      ['a key and a better voice', 'gemini-lite-kore', true, 'พากย์ไทย', null],
    ]
    for (const [i, [name, localVoice, keyed, label, started]] of cases.entries()) {
      const id = 'offerclip0' + i
      await lab.worker.evaluate(localVoice => chrome.storage.local.set({settings: {uiLang: 'th', localVoice}, noService: true}), localVoice)
      await uilab.scriptLocal(lab.worker, {voices: answer(keyed, .2), library: {items: [], jobs: []}, videos: {videos: []}, queue: {jobs: [], background: []},
        status: {stage: 'idle'}, captions: {stored: true}, prepare: {langReady: true, modelReady: true}, create: {stage: 'translate', pct: 1}})
      await lab.worker.evaluate(() => { localCalls.length = 0 })
      const watch = await openWatch(lab.ctx, id)
      const realId = await lab.worker.evaluate(async id => (await chrome.tabs.query({url: 'https://www.youtube.com/watch?*'})).find(t => t.url.includes(id)).id, id)
      const {page: popup, errors} = await openPopup(lab.ctx, lab.extId, {stubTab: {realId}, translatorStub: {availability: 'downloadable'}})
      const primary = popup.locator('#primary-action')
      await popup.waitForFunction(label => {
        const b = document.querySelector('#primary-action')
        return b.dataset.lang === 'ja' && b.textContent.trim() === label
      }, label, {timeout: 5000}).catch(async () => assert.fail(name + ': the popup says ' + await primary.textContent()))
      await primary.click()
      await popup.waitForFunction(() => window.__popupClosed === true, null, {timeout: 5000})
      const creates = () => lab.worker.evaluate(() => localCalls.filter(m => m.action === 'create').map(m => [m.mode, m.provider]))
      // the panel shows the job as starting before its create is sent
      const created = async () => {
        for (let i = 0; i < 80 && !(await creates()).length; i++) await watch.waitForTimeout(100)
        return creates()
      }
      const card = watch.locator('#redub-youtube .card')
      if (started) {
        await watch.locator('#redub-youtube .card[data-view=preparing]').waitFor({timeout: 8000})
        assert.deepEqual(await created(), [started], name)
      } else {
        await watch.locator('#redub-youtube #view-detail', {hasText: '$0.20'}).waitFor({timeout: 8000})
        await watch.waitForTimeout(500)
        assert.deepEqual(await creates(), [], name + ': nothing paid starts from the popup')
        assert(await card.isVisible(), name + ': the panel is open')
        assert.equal((await watch.locator('#redub-youtube #generate').textContent()).trim(), label + ' · ≈ $0.21', name + ': the panel says the same, with the price')
        await watch.locator('#redub-youtube #generate').click()
        await watch.locator('#redub-youtube .card[data-view=preparing]').waitFor({timeout: 8000})
        assert.deepEqual(await created(), [['dub', 'openrouter']], name + ': one press in the panel')
      }
      assert.equal(await popup.evaluate(() => window.__translatorCalls.filter(c => c.fn === 'create').length), started ? 1 : 0, name + ': the translator')
      assert.deepEqual(errors, [], name)
      await popup.close()
      await watch.close()
    }
    // before this device has said whether there is a key, nothing is guessed: the button opens the panel
    for (const [i, [localVoice, keyed, before, after]] of [['', true, 'เปิดแผง', 'พากย์ไทย'], ['', false, 'เปิดแผง', 'ดูซับไทย'],
      ['gemini-lite-kore', true, 'เปิดแผง', 'พากย์ไทย'], ['piper', false, 'พากย์ไทย', 'พากย์ไทย']].entries()) {
      const id = 'offerlate0' + i, why = JSON.stringify([localVoice, keyed])
      await lab.worker.evaluate(localVoice => chrome.storage.local.set({settings: {uiLang: 'th', localVoice}, noService: true}), localVoice)
      await uilab.scriptLocal(lab.worker, {library: {items: [], jobs: []}, videos: {videos: []}, queue: {jobs: [], background: []},
        status: {stage: 'idle'}, captions: {stored: true}, prepare: {langReady: true, modelReady: true}, create: {stage: 'translate', pct: 1}})
      await lab.worker.evaluate(voices => {
        const answers = redubLocal
        localCalls.length = 0
        const late = new Promise(resolve => { globalThis.answerVoices = () => resolve(voices) })
        globalThis.redubLocal = m => m.action === 'voices' ? late : answers(m)
      }, answer(keyed, .2))
      const watch = await openWatch(lab.ctx, id)
      const realId = await lab.worker.evaluate(async id => (await chrome.tabs.query({url: 'https://www.youtube.com/watch?*'})).find(t => t.url.includes(id)).id, id)
      const open = async () => {
        const {page} = await openPopup(lab.ctx, lab.extId, {stubTab: {realId}, translatorStub: {availability: 'downloadable'}})
        await page.waitForFunction(() => document.querySelector('#primary-action').dataset.lang === 'ja', null, {timeout: 5000})
        await page.waitForTimeout(200)
        return page
      }
      const says = async page => (await page.locator('#primary-action').textContent()).trim()
      const watching = await open()
      assert.equal(await says(watching), before, why + ' before the answer')
      if (before === 'เปิดแผง') {
        const early = await open()
        await early.locator('#primary-action').click()
        await early.waitForFunction(() => window.__popupClosed === true, null, {timeout: 5000})
        assert.equal(await early.evaluate(() => window.__translatorCalls.filter(c => c.fn === 'create').length), 0, why + ': no translator')
        await early.close()
      }
      await lab.worker.evaluate(() => answerVoices())
      await watching.waitForFunction(label => document.querySelector('#primary-action').textContent.trim() === label, after, {timeout: 5000})
      if (before === 'เปิดแผง') {
        await watch.locator('#redub-youtube .card[data-view=idle] #generate:not([disabled])').waitFor({timeout: 8000})
        await watch.waitForTimeout(400)
        assert.equal(await lab.worker.evaluate(() => localCalls.filter(m => m.action === 'create').length), 0, why + ': an early press starts nothing')
      }
      await watching.close()
      await watch.close()
    }
    console.log('PASS the popup offers what the panel offers, and starts nothing that costs money')
  } finally {
    await lab.close()
  }
}

async function testAsleepServiceDoesNotSlowPopup() {
  // Server accepts connections and never replies (simulates asleep remote service)
  const sockets = new Set()
  const hang = http.createServer(() => {})
  hang.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)) })
  await new Promise(r => hang.listen(HANG_PORT, '127.0.0.1', r))
  const lab = await launchExt({port: HANG_PORT, local: true})
  try {
    await lab.worker.evaluate(port => chrome.storage.local.set({
      settings: {uiLang: 'th'},
      serviceKnown: true,
      connection: {url: 'http://127.0.0.1:' + port},
    }), HANG_PORT)
    await uilab.scriptLocal(lab.worker, {
      videos: {videos: [{id: 'fastlocal01', title: 'คลิปในเครื่องมาทันที', updated: '2026-12-28T10:00:00.000Z', items: [{voices: ['piper']}]}]},
      queue: {jobs: [], background: []},
      library: {items: [], jobs: []},
    })
    const watchPage = await openWatch(lab.ctx, VIDEO, {title: 'Fast Clip'})
    const watchTabId = await lab.worker.evaluate(async id => {
      const tabs = await chrome.tabs.query({url: 'https://www.youtube.com/watch?*'})
      return tabs.find(t => t.url.includes(id))?.id
    }, VIDEO)
    const t0 = Date.now()
    const {page} = await openPopup(lab.ctx, lab.extId, {
      stubTab: {id: watchTabId, url: 'https://www.youtube.com/watch?v=' + VIDEO, title: 'Fast Clip - YouTube'},
    })
    await page.getByText('คลิปในเครื่องมาทันที').waitFor({timeout: 1500})
    const renderMs = Date.now() - t0
    assert.equal((await page.locator('#primary-action').textContent()).trim(), 'พากย์ไทย', 'someone with a service sees the same button as before')
    assert.ok(renderMs < 1500, 'local clips appeared quickly despite asleep service (' + renderMs + 'ms)')

    // Clicking the main button must NOT hang waiting for the asleep service (<= 1s)
    const tClick = Date.now()
    await page.locator('#primary-action').click()
    await page.waitForFunction(() => window.__popupClosed === true, null, {timeout: 1200})
    const clickMs = Date.now() - tClick
    assert.ok(clickMs < 1000, 'open-panel answered quickly despite asleep service (' + clickMs + 'ms)')
    assert.equal(await watchPage.evaluate(() => !!document.getElementById('redub-youtube')), true, 'panel injected immediately')
    await page.close()
    await watchPage.close()
    console.log('PASS asleep service does not slow popup (render=' + renderMs + 'ms, click=' + clickMs + 'ms)')
  } finally {
    await lab.close()
    for (const s of sockets) s.destroy()
    hang.close()
  }
}

;(async () => {
  await testStatesAndViews()
  await testStartTranslator60MbAndGate()
  await testPopupStartWithoutAutoplayFlag()
  await testHostPermissionIsEnough()
  await testNoVoicePart()
  await testOfferFollowsPanel()
  await testAsleepServiceDoesNotSlowPopup()
})().catch(e => { console.error(e); process.exit(1) })
