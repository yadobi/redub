// Manual test. Use installed Google Chrome with a disposable profile so component downloads
// and user activation behave as they do in a regular install. CHROME selects the
// deterministic gesture check with the fake Translator for Chrome for Testing.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {chromium} = require('playwright-core')
const {patchDefaults} = require('./testlib.cjs')

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'redub-local-gesture-'))
  const dir = path.join(tmp, 'extension')
  let ctx
  try {
    fs.cpSync(path.join(__dirname, 'extension'), dir, {recursive:true, filter:file => path.basename(file) !== 'runtime'})
    patchDefaults(dir, 18443)
    const executablePath = process.env.CHROME
    if (executablePath) fs.appendFileSync(path.join(dir,'defaults.js'),'\nglobalThis.REDUB_LOCAL_FAKE = true\n')
    const file = path.join(dir, 'manifest.json')
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
    manifest.content_scripts = [{matches:['https://www.youtube.com/*'], js:['gesture-test.js']}]
    fs.writeFileSync(file, JSON.stringify(manifest))
    fs.writeFileSync(path.join(dir, 'gesture-test.js'), `
      const send = (action, fields) => chrome.runtime.sendMessage({service:'redub',ask:{action,...fields}})
      const button = document.querySelector('button')
      const out = document.querySelector('output')
      button.disabled = true
      send('open').then(result => { if (result?.ready) button.disabled = false })
      const panel = chrome.runtime.connect({name:'redub-local-panel'})
      button.onclick = async () => {
        const activation = navigator.userActivation.isActive
        const prepared = await send('prepare', {source:'local', lang:'ja'})
        out.textContent = JSON.stringify({activation, prepared})
      }
    `)
    const options = executablePath ? {
      executablePath, headless:true,
      args:['--disable-extensions-except='+dir,'--load-extension='+dir, require('./testlib.cjs').OFFLINE],
    } : {
      channel:'chrome', headless:true,
      ignoreDefaultArgs:['--disable-component-update', '--disable-background-networking', '--disable-extensions'],
      args:['--enable-unsafe-extension-debugging'],
    }
    ctx = await chromium.launchPersistentContext(path.join(tmp,'profile'), options)
    if (!executablePath) {
      const cdp = await ctx.browser().newBrowserCDPSession()
      await cdp.send('Extensions.loadUnpacked', {path:dir})
    }
    const page = await ctx.newPage()
    await page.route('https://www.youtube.com/**', route => route.fulfill({
      contentType:'text/html', body:'<!doctype html><button disabled>Prepare</button><output></output>',
    }))
    await page.goto('https://www.youtube.com/watch?v=aaaaaaaaaaa')
    await page.locator('button:enabled').waitFor()
    // Let any implicit activation from opening the page expire.
    await new Promise(resolve => setTimeout(resolve, 7000))
    await page.mouse.click(40, 18)
    try {
      await page.locator('output:not(:empty)').waitFor({timeout:40_000})
      const result = JSON.parse(await page.locator('output').textContent())
      console.log(JSON.stringify(result))
      if (!result.activation || !result.prepared?.langReady) process.exitCode = 1
    } catch {
      console.log('Timed out waiting for prepare after the Chrome click. Language pack readiness was not confirmed.')
      process.exitCode = 1
    }
  } finally {
    await ctx?.close()
    fs.rmSync(tmp, {recursive:true, force:true})
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
