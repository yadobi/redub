// The Chrome Web Store screenshots, 1280x800, from the real panel over a plain player with scripted answers:
// CHROME=<chrome> node store-shots.cjs [outdir]. Nothing goes to YouTube, OpenRouter or the service.
const fs = require('node:fs')
const path = require('node:path')
const {start, launch, settle, scriptLocal} = require('./uilab.cjs')
require('./extension/local/paid-data.js')

const out = process.argv[2] || path.join(__dirname,'dist','store')
const port = 18423
const cues = [[0,4,'เช้านี้เราเดินขึ้นเขากันครับ',0],[4,8,'อีกนิดเดียวก็ถึงยอดแล้ว',1]]
const piper = {id:'piper',provider:'piper',free:true,ready:true,downloadable:true,usd:0}
// what 10 minutes cost at the prices of 2026-12-29, two thirds of the README's 15
const voices = uiLang => ({chars:7500,langReady:true,priceChecked:true,translateUsd:.03,redoTranslateUsd:.03,translators:{openrouter:{ready:true}},
  voices:[...globalThis.REDUB_PAID.voices.map(v => ({id:v.id,provider:'openrouter',label:v.label[uiLang],gender:v.gender,free:false,ready:true,
    usd:v.model.includes('lite') ? .09 : .13,redoUsd:v.model.includes('lite') ? .09 : .13,skippedUsd:null})),{...piper,label:'Piper'}]})
const done = {stage:'ready',cues,subs:cues,covered:[[0,16]],complete:true,provider:'openrouter',created:'2026-12-29T09:00:00.000Z',speeds:{}}
const audio = {audio:fs.readFileSync(path.join(__dirname,'fixtures/line.mp3')).toString('base64'),mime:'audio/mpeg',speed:1}
// a drawn picture in place of a video, which would be somebody's
const SCENE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500" preserveAspectRatio="xMidYMid slice" style="position:absolute;inset:0;width:100%;height:100%"><defs><linearGradient id="s" x2="0" y2="1"><stop stop-color="#23395b"/><stop offset=".6" stop-color="#c8795a"/><stop offset="1" stop-color="#f0b36b"/></linearGradient></defs><rect width="800" height="500" fill="url(#s)"/><circle cx="270" cy="255" r="42" fill="#ffe2a8"/><path d="M0 330 130 215 235 300 360 180 520 320 640 235 800 335V500H0z" fill="#5b4a63"/><path d="M0 400 170 310 330 395 480 300 660 400 800 345V500H0z" fill="#38344f"/><path d="M0 455 220 395 430 460 620 410 800 450V500H0z" fill="#1d2036"/></svg>`
const PICTURES = {
  '1-free':{status:{stage:'idle'},localVoice:'piper'},
  '2-playing':{status:done,press:['#generate','#close']},
  '3-price':{status:{stage:'idle'}},
  '4-voices':{status:{stage:'idle'},press:['#tune','.menu [data-menu=voice]']},
}

;(async () => {
  fs.mkdirSync(out,{recursive:true})
  const svc = await start({port})
  const lab = await launch({port,size:[800,500],local:true})
  try {
    await lab.worker.evaluate(() => chrome.storage.local.set({noService:true}))
    for (const uiLang of ['en','th']) for (const [name,{status,press=[],localVoice='gemini-lite-kore'}] of Object.entries(PICTURES)) {
      await scriptLocal(lab.worker,{library:{items:[],jobs:[]},voices:voices(uiLang),status,audio})
      const p = await lab.open({mode:'dub',uiLang,localVoice},{length:599})
      const cdp = await lab.ctx.newCDPSession(p)
      await cdp.send('Emulation.setDeviceMetricsOverride',{width:800,height:500,deviceScaleFactor:1.6,mobile:false})
      await p.locator('#movie_player').evaluate((player,scene) => player.insertAdjacentHTML('afterbegin',scene),SCENE)
      await settle(p)
      await p.locator('#redub-youtube #generate:enabled').waitFor({timeout:12000})
      for (const button of press) await p.locator('#redub-youtube '+button).click()
      await p.mouse.move(5,5)
      await p.waitForTimeout(name==='2-playing' ? 1200 : 500)
      const {data} = await cdp.send('Page.captureScreenshot',{format:'png'})
      fs.writeFileSync(path.join(out,name+'-'+uiLang+'.png'),Buffer.from(data,'base64'))
      await p.close()
    }
  } finally { await lab.close(); svc.close() }
  console.log('Drew '+out)
})().catch(error => { console.error(error); process.exitCode = 1 })
