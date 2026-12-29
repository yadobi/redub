const {transcript} = require('./transcript.cjs')
const { chromium } = require('playwright-core')
const { execFileSync } = require('node:child_process')
const path = require('node:path')
const fs = require('node:fs')
const library = require('./library.cjs')
const os = require('node:os')
const [id,lang='ja'] = process.argv.slice(2)
if (!/^[\w-]{11}$/.test(id) || !library.LANGS.includes(lang))
  throw Error('Usage: node prepare.cjs VIDEO_ID LANGUAGE')
const service = process.env.REDUB_JOB === '1'
const trackId = process.env.REDUB_TRACK || ''
const provider = process.env.REDUB_PROVIDER || 'local'
const model = library.modelFor(provider, process.env.REDUB_MODEL)
const textOnly = process.env.REDUB_MODE === 'sub'
const voice = process.env.REDUB_VOICE || 'edge-premwadee'
const p = library.paths({id,lang,track:trackId,provider,model,voice:textOnly?undefined:voice})
const captions = p.source
function saveMeta(info) {
  if (!fs.existsSync(p.meta)) library.writeJsonAtomic(p.meta,library.metaFromInfo(id,info))
}
function saveSource(body) {
  const tmp = `${captions}.tmp-${process.pid}`
  fs.mkdirSync(path.dirname(captions),{recursive:true})
  fs.writeFileSync(tmp,body)
  fs.renameSync(tmp,captions)
}
async function probe() {
  const browser = await chromium.launch({executablePath:process.env.CHROME,args:['--autoplay-policy=no-user-gesture-required']})
  try {
    const page = await browser.newPage({locale:'en-US'})
    const pending = page.waitForResponse(async response=>{
      const url = new URL(response.url())
      if (url.pathname !== '/api/timedtext' || url.searchParams.get('v') !== id ||
          (url.searchParams.get('tlang') || url.searchParams.get('lang')) !== lang) return false
      if (trackId && (url.searchParams.get('kind')==='asr') !== trackId.startsWith('a.')) return false
      const data = await response.json().catch(()=>null)
      return data?.events?.some(e=>e.segs?.some(s=>s.utf8?.trim())) || false
    },{timeout:18000}).catch(()=>null)
    await page.goto('https://www.youtube.com/watch?v='+id,{waitUntil:'domcontentloaded'})
    await page.waitForFunction(id=>{
      const player = document.querySelector('#movie_player')
      return player?.getVideoData?.().video_id===id && !player.classList.contains('ad-showing') &&
        Number.isFinite(player.querySelector('video')?.duration)
    },id)
    const info=await page.evaluate(({lang,trackId})=>{
      const m=document.querySelector('#movie_player')
      const tracks=m.getPlayerResponse?.()?.captions?.playerCaptionsTracklistRenderer?.captionTracks || []
      const track=tracks.find((t,i)=>t.languageCode===lang && (!trackId || (t.vssId || String(i))===trackId))
      if (track) {
        const cc=m.querySelector('.ytp-subtitles-button')
        if (cc?.getAttribute('aria-pressed')==='false') cc.click()
        m.setOption?.('captions','track',track)
      }
      const vd=m.getVideoData?.() || {}
      return {title:vd.title,author:vd.author,selected:!!track,name:track?.name?.simpleText || track?.name?.runs?.map(r=>r.text).join(''),seconds:Math.ceil(m.querySelector('video').duration),languages:tracks.map(t=>t.languageCode)}
    },{lang,trackId})
    console.log('YouTube',info)
    saveMeta({title:info.title,channel:info.author,duration:info.seconds})
    if (!info.selected) throw Error('No matching CC')
    const response=await Promise.race([pending,new Promise(resolve=>setTimeout(resolve,3500))])
    if (response) {
      saveSource(await response.body())
      console.log('TextSource cc')
    } else {
      console.log('Transcript')
      const rows=await transcript(page,info.seconds,info.languages.length,info.name)
      if (!rows.length) throw Error('No matching transcript')
      saveSource(JSON.stringify(rows))
      console.log('TextSource transcript')
    }
    return info.seconds
  } finally {await browser.close()}
}
// yt-dlp returns the raw JSON3 track with per-word timing, which a headless player often
// receives empty. Ask for one track only, so a single request is made.
function ytdlp() {
  if (process.env.REDUB_NO_YTDLP === '1') return false
  const auto = !trackId || trackId.startsWith('a.')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'redub-ytdlp-'))
  try {
    for (const want of auto ? [lang+'-orig',lang] : [lang]) {
      try {
        execFileSync('uvx',['yt-dlp','--force-ipv4','--js-runtimes','node','--skip-download','--write-info-json','--no-warnings',
          auto ? '--write-auto-subs' : '--write-subs','--sub-langs',want,'--sub-format','json3',
          '-o',path.join(tmp,'s.%(ext)s'),'https://www.youtube.com/watch?v='+id],
          {stdio:['ignore','ignore','pipe'],timeout:120000})
      } catch (e) {
        console.log('yt-dlp', want, String(e.stderr || e.message).trim().split('\n').at(-1))
      }
      try {saveMeta(JSON.parse(fs.readFileSync(path.join(tmp,'s.info.json'))))} catch {}
      const file = fs.readdirSync(tmp).find(f => f.endsWith('.'+want+'.json3'))
      if (!file) continue
      const body = fs.readFileSync(path.join(tmp,file))
      const data = JSON.parse(body)
      if (!data.events?.some(e => e.segs?.some(s => s.utf8?.trim()))) continue
      saveSource(body)
      console.log('TextSource cc')
      return true
    }
    return false
  } finally {fs.rmSync(tmp,{recursive:true,force:true})}
}
function stopRequested() {
  return Boolean(process.env.REDUB_STOP_FILE && fs.existsSync(process.env.REDUB_STOP_FILE))
}
function run(bin,...args) {
  execFileSync(bin,args,{cwd:__dirname,stdio:'inherit'})
}
;(async()=>{
  if (stopRequested()) return
  if (!fs.existsSync(captions)) {
    const got = ytdlp()
    if (stopRequested()) return
    if (!got) await probe()
  }
  if (stopRequested()) return
  console.log('Captions')
  const rangeArgs = [
    ...(process.env.REDUB_FROM !== undefined && process.env.REDUB_FROM !== '' ? ['--from', process.env.REDUB_FROM] : []),
    ...(process.env.REDUB_TO !== undefined && process.env.REDUB_TO !== '' ? ['--to', process.env.REDUB_TO] : []),
  ]
  run('uv','run','dub.py',captions,'--subs',p.subs,'--lang',lang,'--provider',provider,'--model',model,
    ...(fs.existsSync(p.meta)?['--meta',p.meta]:[]),
    ...(textOnly?[]:['--voice',voice,'--voice-dir',p.voiceDir,'--video-id='+id]),
    ...rangeArgs,
    ...(process.env.REDUB_FORCE==='1'?['--force']:[]),
    ...(process.env.REDUB_REPAIR==='1'?['--repair']:[]))
  if (service || stopRequested()) return
  console.log('Saved in the library:',textOnly ? p.subs : p.voiceDir)
})()
