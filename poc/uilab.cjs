// UI lab: a fake Redub service plus a fake YouTube player, so the panel can be opened in any state,
// photographed (`npm run shots`) and measured by browser tests. Never touches the real service,
// library or keys.
const {chromium} = require('playwright-core')
const {execFileSync} = require('node:child_process')
const http = require('node:http')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const voices = require('./voices.cjs')
const manifest = require('./extension/manifest.json')
const CHROME = process.env.CHROME || path.join(os.homedir(),'.cache/ms-playwright/chromium-1255/chrome-linux64/chrome')
const VIDEO = 'abcdefghijk'
// one dub line for every cue: a short Thai MP3
const AUDIO = fs.readFileSync(path.join(__dirname,'fixtures/line.mp3')).toString('base64')

const cues = [[0,4,'สวัสดีครับ ทุกคน'],[4,8,'วันนี้เราจะมารีวิวมือถือรุ่นใหม่']]
const ready = {stage:'ready',cues,source:'cc',seconds:41,created:'2026-12-20T09:00:00.000Z',provider:'gemini',model:'gemini-4-neon-medium',hasSubs:true}
const libItem = {lang:'ja',track:'a.ja',provider:'gemini',model:'gemini-4-neon-medium',voices:['edge-premwadee']}
// A job that moves through its stages in real time, from the moment the scene is set.
function running() {
  const t0 = Date.now()
  return m => {
    const e = (Date.now()-t0)/1000
    return {stage:e<2?'queued':e<5?'translate':'voice',pct:Math.min(99,Math.round(e*8)),seconds:Math.round(e),source:'cc'}
  }
}
const SCENES = {
  idle: {status:{stage:'idle'},items:[]},
  get running() { return {status:running(),items:[]} },
  ready: {status:ready,items:[libItem]},
  readyFallback: {status:{...ready,fallback:3,alternate:2,altVoice:'edge-premwadee',altLabel:'Edge • เปรมวดี (หญิง)',altReason:'credit'},items:[libItem]},
  error: {status:{stage:'error',failedAt:'translate',detail:'TranslateError: quota exceeded for gemini-4-neon-medium'},items:[]},
  offline: {status:{stage:'offline'},items:[]},
  missing: {status:{stage:'error',failedAt:'voice',detail:'Error: Command failed: uv run dub.py',failure:{code:'feature-missing',feature:'piper',lines:3}},items:[]},
}

// The fake service. scene.status may be a function of the request; scene.voices replaces the catalog answer.
function start({port, delay=0} = {}) {
  let scene = SCENES.idle
  const calls = []
  const server = http.createServer((req,res) => {
    let body = ''
    req.on('data',d => body += d)
    req.on('end',() => {
      let m = {}
      try { m = JSON.parse(body || '{}') } catch {}
      calls.push(m)
      const a = m.action
      const status = typeof scene.status==='function' ? scene.status(m) : scene.status
      const defaultVoices = () => {
        const chars = typeof m.from==='number' && typeof m.to==='number' && m.to>m.from ? Math.round((m.to-m.from)*voices.load().clipChars/900) : voices.load().clipChars
        return {chars,voices:voices.list({OPENROUTER_API_KEY:'lab'},chars,m.uiLang)}
      }
      const answer = a==='hello' ? {protocol:2}
        : a==='version' ? {protocol:2,extension:scene.extension || manifest.version}
        : a==='voices' ? (typeof scene.voices==='function' ? scene.voices(m) : scene.voices || defaultVoices())
        : a==='library' ? {items:scene.items || [],jobs:scene.libraryJobs || [],background:scene.background || 'none',backgroundFailure:scene.backgroundFailure}
        : a==='videos' ? {videos:scene.videos || []}
        : a==='enqueue' ? (typeof scene.enqueue==='function' ? scene.enqueue(m) : scene.enqueue || {key:'k',stage:'queued',pct:0})
        : a==='queue' ? {jobs:scene.jobs || []}
        : a==='separate' ? {background:'queued',backgroundPct:0}
        : a==='audio' ? (typeof scene.audio==='function' ? scene.audio(m) : scene.audio || {audio:AUDIO})
        : a==='stop' ? (typeof scene.stop==='function' ? scene.stop(m) : scene.stop || {stage:'idle',covered:[],cues:[],subs:[]})
        : a==='create' ? (typeof scene.create==='function' ? scene.create(m) : status)
        : a==='status' ? status : {}
      setTimeout(() => {
        res.writeHead(200,{'Content-Type':'application/json'})
        res.end(JSON.stringify(answer))
      },a==='status' || a==='create' ? delay : 0)
    })
  })
  return new Promise(resolve => server.listen(port,'127.0.0.1',() => resolve({
    server, calls,
    setScene(s) { scene = s },
    close() { server.close() }
  })))
}

// tracks: caption tracks as YouTube lists them; active: the vssId YouTube shows now (getOption).
// captions: the player asks for the chosen track's text, as YouTube's does, and lab.open answers with these events.
const page = ([w,h], tracks=[{languageCode:'ja',vssId:'a.ja',name:'Japanese (auto-generated)'}], active=null, captions=null) => `<body style="margin:0;background:#0f0f0f"><div id="movie_player" style="position:relative;width:${w}px;height:${h}px;overflow:hidden;background:radial-gradient(120% 90% at 25% 60%,#5b4636 0,#2e2620 45%,#151311 100%)"><video src="/clip.webm" style="width:100%;height:100%;opacity:0"></video><div class="ytp-progress-bar" style="position:absolute;left:12px;right:12px;bottom:36px;height:5px;background:rgba(255,255,255,.2)"></div><div class="ytp-chrome-controls" style="position:absolute;left:12px;right:12px;bottom:0;height:36px;display:flex;align-items:center;justify-content:flex-end"><div class="ytp-right-controls" style="display:flex;align-items:center;height:100%"><div class="ytp-right-controls-left" style="display:flex;align-items:center;height:100%"><button class="ytp-subtitles-button ytp-button" aria-pressed="false" style="width:36px;height:36px;background:none;border:0;color:#fff">CC</button></div></div></div></div><script>document.querySelector("#movie_player").getPlayerResponse=()=>({captions:{playerCaptionsTracklistRenderer:{captionTracks:${JSON.stringify(tracks.map(t=>({languageCode:t.languageCode,vssId:t.vssId,kind:'asr',name:{simpleText:t.name},baseUrl:'/api/timedtext?v='+VIDEO+'&kind=asr&lang='+t.languageCode})))}}}});document.querySelector("#movie_player").getOption=(m,k)=>m==="captions"&&k==="track"&&${JSON.stringify(active)}?{vssId:${JSON.stringify(active)}}:{};${captions ? 'document.querySelector("#movie_player").setOption=(m,k,t)=>{if(t?.baseUrl)fetch(t.baseUrl)}' : ''}</script></body>`

function mediaRoute(clipPath) {
  const clipType = clipPath.endsWith('.mp4') ? 'video/mp4' : 'video/webm'
  const clipBuf = fs.readFileSync(clipPath)
  return route => {
    const range = route.request().headers()['range']
    if (range) {
      const m = /^bytes=(\d+)-(\d*)$/.exec(range)
      if (m) {
        const start = Number(m[1]), end = m[2] ? Math.min(Number(m[2]), clipBuf.length - 1) : clipBuf.length - 1
        return route.fulfill({
          status: 206,
          headers: {'Content-Type':clipType,'Accept-Ranges':'bytes','Content-Range':`bytes ${start}-${end}/${clipBuf.length}`,'Content-Length':String(end-start+1)},
          body: clipBuf.subarray(start, end + 1),
        })
      }
    }
    return route.fulfill({status:200,headers:{'Content-Type':clipType,'Accept-Ranges':'bytes','Content-Length':String(clipBuf.length)},body:clipBuf})
  }
}

// A Chromium with a copy of the extension pointed at the fake service on `port`.
async function launch({port, size=[854,480], clip, local=false, patchExtension, extensionDir} = {}) {
  const fulfillClip = mediaRoute(clip || path.join(__dirname,'clip.webm'))
  const fulfillAd = mediaRoute(path.join(__dirname,'clip.webm'))
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'redub-uilab-'))
  const dir = path.join(tmp,'extension')
  fs.cpSync(extensionDir || path.join(__dirname,'extension'),dir,{recursive:true})
  require('./testlib.cjs').patchDefaults(dir,port ?? (local ? 18446 : undefined))
  if (local) fs.appendFileSync(path.join(dir,'defaults.js'),'\nglobalThis.REDUB_LOCAL_FAKE = true\n')
  patchExtension?.(dir)
  const ctx = await chromium.launchPersistentContext('',{headless:true,executablePath:CHROME,viewport:{width:size[0],height:size[1]},
    args:['--disable-extensions-except='+dir,'--load-extension='+dir, require('./testlib.cjs').OFFLINE,'--autoplay-policy=no-user-gesture-required']})
  const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker')
  // localVoice: a viewer who chose the free voice of this device; without it, and without a key, subtitles come first
  const base = {provider:'gemini',model:'gemini-4-neon-medium',subsize:'1',subpos:'bottom',voice:'edge-premwadee',original:'duck',dubVolume:100,localVoice:'piper'}
  return {
    ctx, worker,
    async open(settings = {}, {id=VIDEO, time, tracks, active, captions, deferPanel=false, length=clip ? 2460 : 16, ad=false, unloaded=false, t, injectPanel=true} = {}) {
      await worker.evaluate(s => chrome.storage.local.set({settings:s}),{...base,...settings})
      const p = await ctx.newPage()
      // length: the clip length the player response states, 0 for none. ad: the video starts with an advertisement.
      // unloaded: autoplay is off, nothing of the video is loaded. t: the start time in the address.
      const shape = html => {
        if (length) html = html.replace('getPlayerResponse=()=>({',`getPlayerResponse=()=>({videoDetails:{videoId:'${id}',lengthSeconds:'${length}'},`)
        if (unloaded) html = html.replace('<video ','<video preload="none" ')
        return ad ? html.replace('id="movie_player"','id="movie_player" class="ad-showing"').replace('/clip.webm','/ad.webm') : html
      }
      await p.route('https://www.youtube.com/**',route => route.request().url().endsWith('.webm')
        ? (route.request().url().endsWith('/ad.webm') ? fulfillAd : fulfillClip)(route)
        : captions && route.request().url().includes('/api/timedtext') ? route.fulfill({json:{events:captions}})
        : route.fulfill({contentType:'text/html',body:shape(page(size,tracks,active,captions)).replaceAll('timedtext?v='+VIDEO,'timedtext?v='+id)}))
      await p.goto('https://www.youtube.com/watch?v='+id+(t ? '&t='+t : ''))
      if (typeof time === 'number') {
        await p.evaluate(t => new Promise(resolve => {
          const v = document.querySelector('video')
          const seek = () => { v.addEventListener('seeked', () => resolve(), {once:true}); v.currentTime = t }
          if (v.readyState >= 1) seek()
          else v.addEventListener('loadedmetadata', seek, {once:true})
        }), time)
      }
      if (!injectPanel) return p
      const inject = worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({active:true,url:'https://www.youtube.com/*'})
        await chrome.scripting.executeScript({target:{tabId:tab.id},files:['i18n.js','route.js','panel-view.js','youtube.js']})
      })
      if (!deferPanel) await inject
      else inject.catch(()=>{})

      return p
    },
    async close() { await ctx.close(); fs.rmSync(tmp,{recursive:true,force:true}) }
  }
}

// Waits until the panel has its first answer from the service.
async function settle(p) {
  await p.waitForFunction(() => {
    const root = document.querySelector('#redub-youtube')?.shadowRoot
    return root?.querySelector('.card').dataset.view && !/กำลังตรวจคลิปนี้|Checking this video/.test(root.querySelector('#view-detail').textContent)
  },null,{timeout:10000}).catch(() => {})
  await p.waitForTimeout(300)
}

// Answers of the engine on this device, by action; the rest goes to the real one. Its calls are in localCalls.
const scriptLocal = (worker, answers) => worker.evaluate(answers => {
  globalThis.localEngine ??= redubLocal
  globalThis.localCalls ??= []
  globalThis.redubLocal = message => {
    localCalls.push(message)
    return answers[message.action] ?? localEngine(message)
  }
},answers)
const localVoices = (ready, langReady=true) => ({chars:0,langReady,voices:[{id:'piper',provider:'piper',label:'Piper',free:true,ready,downloadable:true,usd:0}],translators:{}})

// npm run shots [outdir]: what a viewer meets, at both sizes and in both languages.
async function shots(out = path.join(__dirname,'shots')) {
  fs.mkdirSync(out,{recursive:true})
  const port = 18422
  const svc = await start({port})
  const local = status => ({library:{items:[],jobs:[]},voices:localVoices(true),status})
  const {ready} = SCENES
  // press: the buttons to press before the picture. long: a 41-minute clip.
  const pictures = {
    idle:{local:local({stage:'idle'})},
    long:{local:local({stage:'idle'}),long:true},
    first:{local:{...local({stage:'idle'}),voices:localVoices(false,false)},press:['#generate']},
    loading:{local:local({stage:'model',pct:38})},
    preparing:{local:local({stage:'voice',pct:45})},
    done:{scene:ready},
    playing:{scene:ready,press:['#generate']},
    partial:{scene:{...ready,status:{...ready.status,stage:'idle',complete:false,covered:[[0,8]]}}},
    tune:{scene:SCENES.idle,press:['#tune']},
    voices:{scene:SCENES.idle,press:['#tune','.menu [data-menu=voice]']},
    error:{scene:SCENES.missing},
    details:{scene:SCENES.missing,press:['#technical summary']},
    offline:{scene:SCENES.offline},
    nocaptions:{local:local({stage:'idle'}),tracks:[]},
  }
  try {
    for (const size of [[854,480],[1280,720]]) for (const long of [false,true]) {
      const lab = await launch({port,size,local:true,...(long ? {clip:ensureClip()} : {})})
      try {
        for (const [name,picture] of Object.entries(pictures)) for (const uiLang of ['th','en']) {
          if (!!picture.long!==long) continue
          svc.setScene(picture.scene || SCENES.idle)
          await lab.worker.evaluate(noService => chrome.storage.local[noService ? 'set' : 'remove'](noService ? {noService} : 'noService'),!!picture.local)
          await scriptLocal(lab.worker,picture.local || {})
          const p = await lab.open({mode:'dub',uiLang},{tracks:picture.tracks})
          await settle(p)
          for (const button of picture.press || []) await p.locator('#redub-youtube '+button).click()
          await p.waitForTimeout(name==='playing' ? 1200 : 300)
          await p.screenshot({path:path.join(out,[size.join('x'),name,uiLang].join('-')+'.png')})
          await p.close()
        }
      } finally { await lab.close() }
    }
  } finally { svc.close() }
  console.log('shots in '+out)
}

// Scripted running job whose covered span grows by `step` s per poll (default 10 s).
function progressive({from=0, to=2460, range=null, step=10, initial=0, cuesStep=5, extraCues=[], pendingOnce=[]} = {}) {
  let end = from + initial, frozen = false, stage = 'idle', replacing = false
  const pending = new Set(pendingOnce)
  const makeCues = (a, b) => {
    const out = [...extraCues]
    for (let t = a; t < b; t += cuesStep) {
      const row = Math.floor(t / cuesStep)
      out.push([t, Math.min(t + cuesStep, b), 'บรรทัดที่ ' + (row + 1), row])
    }
    return out
  }
  const build = advance => {
    if (stage === 'idle') return {stage:'idle',covered:[],cues:[],subs:[],range:null,doing:null,complete:false,pct:0}
    if (stage === 'stopping') {
      const cov = end > from ? [[from, end]] : []
      const list = end > from ? makeCues(from, end) : extraCues
      return {stage:'stopping',pct:Math.min(99,Math.round(100*(end-from)/Math.max(1,to-from))),range,doing:null,covered:cov,cues:list,subs:list,complete:false,seconds:5}
    }
    if (advance && !frozen && !replacing) end = Math.min(to, end + step)
    const cov = end > from ? [[from, end]] : []
    const list = end > from ? makeCues(from, end) : extraCues
    const pct = Math.min(99, Math.round(100 * (end - from) / Math.max(1, to - from)))
    return {stage,pct,range,doing:{from:end,to:Math.min(to,end+step)},covered:cov,cues:list,subs:list,complete:false,
      seconds:Math.max(1,Math.round((end-from)/Math.max(1,step))*2),...(replacing ? {replacing:true} : {})}
  }
  return {
    status: () => build(true),
    create: () => {
      if (stage === 'stopping') { stage = 'queued'; replacing = true; return build(false) }
      stage = 'voice'
      return build(true)
    },
    stop: () => { stage = 'stopping'; return build(false) },
    audio: m => {
      const r = m.row !== undefined ? m.row : m.index
      if (pending.has(r)) { pending.delete(r); return {audio:null,pending:true} }
      return {audio:AUDIO}
    },
    items: [],
    setFrozen(v) { frozen = v },
    setStage(s) { stage = s },
    setReplacing(v) { replacing = v },
    setEnd(v) { end = v },
    get end() { return end },
  }
}

// Long silent clip (2460 s = 41 min) cached in os.tmpdir() for progressive-dub browser tests.
function ensureClip() {
  const clip = path.join(os.tmpdir(), 'redub-progressive-clip-2460-g5.mp4')
  if (fs.existsSync(clip) && fs.statSync(clip).size > 1000) return clip
  const tmp = clip + '.' + process.pid + '.tmp.mp4'
  execFileSync('ffmpeg', [
    '-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=black:s=64x36:r=1',
    '-f', 'lavfi', '-i', 'anullsrc=r=16000',
    '-t', '2460',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '5', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '32k', '-movflags', '+faststart',
    tmp
  ])
  fs.renameSync(tmp, clip)
  return clip
}

module.exports = {start, launch, settle, scriptLocal, localVoices, shots, progressive, ensureClip, mediaRoute, SCENES, VIDEO}
if (require.main === module) shots(process.argv[2]).catch(e => { console.error(e); process.exit(1) })
