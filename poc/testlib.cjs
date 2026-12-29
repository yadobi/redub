// Shared by the browser tests: point a copied extension at the test service without
// contacting the installed service. The address lives only in defaults.js.
const fs = require('fs')
function replaceOnce(file, from, to) {
  const text = fs.readFileSync(file,'utf8')
  if (!text.includes(from)) throw Error('test copy: "'+from+'" not found in '+file)
  fs.writeFileSync(file,text.replace(from,to))
}
exports.replaceOnce = replaceOnce
// Every test browser starts with this: no name resolves but this machine, so a request that a test does not
// answer fails instead of reaching the network.
exports.OFFLINE = '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost'
exports.patchDefaults = (dir, port) => {
  const file = dir+'/defaults.js'
  if (!Number.isInteger(port) || port===17342 || port<1 || port>65535) throw Error('invalid test service port')
  replaceOnce(file,'17342',String(port))
  thaiUi(dir)
  noTailnet(dir)
}
// The test Chromium runs in English, and 'auto' would follow it; the older tests check Thai text,
// so their copy starts in Thai. uilang.test.cjs sets settings.uiLang itself.
function thaiUi(dir) {
  for (const f of ['defaults.js','youtube.js']) replaceOnce(dir+'/'+f,"uiLang:'auto'","uiLang:'th'")
}
exports.thaiUi = thaiUi
// A test copy must never find the real service through Tailscale: the source has no owner host,
// and a copy that somehow has one is refused rather than patched.
function noTailnet(dir) {
  if (/host\.example\.net/i.test(fs.readFileSync(dir+'/defaults.js','utf8'))) throw Error('test copy: owner host in '+dir+'/defaults.js')
}
exports.noTailnet = noTailnet
// Sets one of the panel's stored controls as a pick in its menu does. They are never on screen.
exports.choose = (panel, selector, value) => panel.locator(selector).evaluate((control, value) => {
  if (![...control.options].some(o => o.value===value && !o.disabled)) throw Error('no such choice: '+value)
  control.value = value
  control.dispatchEvent(new Event('change',{bubbles:true}))
}, value)
// OpenRouter's price list for a copy with a key: the built-in prices. The worker counts the requests with countPrices.
exports.fakePrices = dir => replaceOnce(dir+'/local/prices.js','fetch = (...args) => root.fetch(...args)',`fetch = async (url,init) => {
      await chrome.runtime.sendMessage({priceCall:{url,init:{...init,signal:undefined}}})
      const {prompt,completion} = builtIn[url.split('/models/')[1].replace('/endpoints','')]
      return Response.json({data:{endpoints:[{tag:'test',pricing:{prompt:String(prompt),completion:String(completion)}}]}})
    }`)
exports.countPrices = worker => worker.evaluate(() => {
  globalThis.priceCalls = []
  chrome.runtime.onMessage.addListener(message => { if (message.priceCall) priceCalls.push(message.priceCall) })
})
// Route the first watch request through Playwright before the worker navigates its new tab.
exports.routeOpenedClips = dir => replaceOnce(dir+'/worker.js',
  "const tab=await chrome.tabs.create({url:'https://www.youtube.com/watch?v='+id})",
  "const tab=await chrome.tabs.create({url:'about:blank'}); await sleep(500); await chrome.tabs.update(tab.id,{url:'https://www.youtube.com/watch?v='+id})")
