// Interface language (settings.uiLang) on the UI lab's fake service (Chromium + extension):
// English panel with no Thai, live switch to Thai without a reload (voice names from the service
// too), English settings and library pages.
const assert = require('node:assert/strict')
const uilab = require('./uilab.cjs')
const PORT = 18431
const THAI = /[\u0E00-\u0E7F]/
const panelText = p => p.evaluate(() => document.querySelector('#redub-youtube').shadowRoot.textContent)
const shadowAttrs = p => p.evaluate(() => [...document.querySelector('#redub-youtube').shadowRoot.querySelectorAll('[title],[aria-label]')]
  .map(n => (n.getAttribute('title') || '') + ' ' + (n.getAttribute('aria-label') || '')).join('\n'))
const pageText = p => p.evaluate(() => document.title + '\n' + document.body.innerText + '\n' +
  [...document.querySelectorAll('[title],[placeholder],[aria-label]')].map(n => [n.title, n.placeholder, n.getAttribute('aria-label')].join(' ')).join('\n'))

;(async () => {
  const svc = await uilab.start({port: PORT})
  const lab = await uilab.launch({port: PORT})
  try {
    svc.setScene(uilab.SCENES.idle)
    const p = await lab.open({mode: 'sub', uiLang: 'en'})
    await uilab.settle(p)
    const go = p.locator('#redub-youtube #generate')
    await go.getByText('Dub in Thai').waitFor({timeout: 5000})
    const text = await panelText(p), attrs = await shadowAttrs(p)
    assert(!THAI.test(text), 'Thai in the English panel: ' + text.split('\n').filter(l => THAI.test(l)).join(' | '))
    assert(!THAI.test(attrs), 'Thai in titles/labels: ' + attrs.split('\n').filter(l => THAI.test(l)).join(' | '))
    assert(svc.calls.some(c => c.action === 'voices' && c.uiLang === 'en'), 'the worker sends uiLang to the service')
    assert(svc.calls.every(c => !('uiLang' in c) || ['th', 'en'].includes(c.uiLang)))
    const voiceText = () => p.evaluate(() => document.querySelector('#redub-youtube').shadowRoot.querySelector('#voice option[value=edge-premwadee]').textContent)
    assert.equal(await voiceText(), 'Edge • Premwadee (female)')

    // the settings page changes it: the open panel follows without a reload
    await lab.worker.evaluate(async () => {
      const s = (await chrome.storage.local.get('settings')).settings
      await chrome.storage.local.set({settings: {...s, uiLang: 'th'}})
    })
    await go.getByText('พากย์ไทย').waitFor({timeout: 2000})
    await p.waitForFunction(() => /เปรมวดี/.test(document.querySelector('#redub-youtube').shadowRoot.querySelector('#voice option[value=edge-premwadee]').textContent), null, {timeout: 2000})
    assert.match(await panelText(p), /ปรับแต่ง/)
    // and so does a page that is open
    await p.locator('#redub-youtube #tune').click()
    await lab.worker.evaluate(async () => {
      const s = (await chrome.storage.local.get('settings')).settings
      await chrome.storage.local.set({settings: {...s, uiLang: 'en'}})
    })
    await p.locator('#redub-youtube .menu').getByText('Video language').waitFor({timeout: 2000})
    await p.locator('#redub-youtube .menu').getByText('Premwadee').waitFor({timeout: 2000})
    const page = await panelText(p)
    assert(!THAI.test(page), 'Thai in the open page: ' + page.split('\n').filter(l => THAI.test(l)).join(' | '))
    await p.close()

    // the settings and library pages in English
    const id = new URL(lab.worker.url()).host
    await lab.worker.evaluate(async () => {
      const s = (await chrome.storage.local.get('settings')).settings
      await chrome.storage.local.set({settings: {...s, uiLang: 'en'}})
    })
    for (const page of ['options.html', 'library.html']) {
      const o = await lab.ctx.newPage()
      await o.goto('chrome-extension://' + id + '/' + page)
      await o.waitForTimeout(1500)
      const t = await pageText(o)
      assert(!THAI.test(t), page + ': ' + t.split('\n').filter(l => THAI.test(l)).join(' | '))
      assert.equal(await o.evaluate(() => document.documentElement.lang), 'en', page + ' lang')
      // and back to Thai while open
      await lab.worker.evaluate(async () => {
        const s = (await chrome.storage.local.get('settings')).settings
        await chrome.storage.local.set({settings: {...s, uiLang: 'th'}})
      })
      await o.waitForFunction(() => /[\u0E00-\u0E7F]/.test(document.body.innerText), null, {timeout: 2000})
      await lab.worker.evaluate(async () => {
        const s = (await chrome.storage.local.get('settings')).settings
        await chrome.storage.local.set({settings: {...s, uiLang: 'en'}})
      })
      await o.close()
    }
    // the settings page has the choice
    const o = await lab.ctx.newPage()
    await o.goto('chrome-extension://' + id + '/options.html')
    assert.deepEqual(await o.locator('#uiLang option').evaluateAll(os => os.map(x => x.value)), ['auto', 'th', 'en'])
    await o.locator('#uiLang').selectOption('th')
    await o.waitForFunction(() => document.documentElement.lang === 'th', null, {timeout: 2000})
    assert.equal(await lab.worker.evaluate(async () => (await chrome.storage.local.get('settings')).settings.uiLang), 'th')
    await o.close()
    console.log('PASS uilang: English panel, live switch, settings and library pages')
  } catch (e) { console.error(e); process.exitCode = 1 }
  finally { await lab.close(); svc.close() }
})()
