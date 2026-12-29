const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const {spawn} = require('node:child_process')
const {createInterface} = require('node:readline')

const library = require('./library.cjs')
const tracks = require('./tracks.cjs')
const health = require('./health.cjs')
const env = require('./env.cjs')
const features = require('./features.cjs')
const {msg,pickLang} = require('./messages.cjs')
const port = Number(env.get('PORT') || 17342)
const host = '127.0.0.1'
const origin=require('./origin.cjs')
const {allowed:allowedOrigin}=require('./origin-allowlist.cjs')
const PROTOCOL=2
const allowedHosts=(e=process.env)=>['127.0.0.1:'+Number(env.get('PORT',e)||17342),
  ...String(env.get('HOSTS',e)||'').split(',').map(h=>h.trim()).filter(Boolean)]
const readJsonFile=file=>{try {return JSON.parse(fs.readFileSync(file,'utf8'))} catch {return undefined}}
const dataDir=()=>env.dataDir()
const serviceVersion=()=>readJsonFile(path.join(__dirname,'package.json')).version
function extensionVersion() {
  const deployed=readJsonFile(path.join(dataDir(),'deployed'))
  if (deployed && typeof deployed.extension==='string' && deployed.extension) return deployed.extension
  return readJsonFile(path.join(process.env.REDUB_EXTENSION_DIR||path.join(__dirname,'extension'),'manifest.json'))?.version||null
}
// The commit a checkout is on, read from .git itself (no git process); null when it cannot be told.
function headCommit(repo) {
  const read=file=>{try {return fs.readFileSync(file,'utf8').trim()} catch {return ''}}
  let dir=path.join(repo,'.git')
  // in a worktree .git is a file pointing at the real directory; shared refs live in its commondir
  const link=read(dir).match(/^gitdir: (.+)$/)
  if (link) dir=path.resolve(repo,link[1])
  const common=path.resolve(dir,read(path.join(dir,'commondir'))||'.')
  let value=read(path.join(dir,'HEAD'))
  const ref=value.match(/^ref: (.+)$/)?.[1]
  if (ref) value=read(path.join(dir,ref)) || read(path.join(common,ref)) ||
    read(path.join(common,'packed-refs')).split('\n').map(l=>l.split(' ')).find(l=>l[1]===ref)?.[0] || ''
  return /^[0-9a-f]{40}$/.test(value) ? value : null
}
// Which process is answering, fixed at start-up: a pull does not change what is already running.
const identity={root:fs.realpathSync(__dirname),pid:process.pid,started:Date.now(),commit:headCommit(path.join(__dirname,'..'))}
const statusPage=(uiLang='th')=>'<!doctype html><html lang="'+uiLang+'"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
  '<title>Redub</title><body style="font-family:sans-serif;padding:16px"><h1>'+msg(uiLang,'status.title')+'</h1>'+
  '<p>service '+serviceVersion()+' · protocol '+PROTOCOL+'</p></body>'
const jobs = new Map()
const queue = []
let active
let activeJob
let activeKillTimer
let probing=Promise.resolve()
// background separation: its own low-priority queue, one at a time, independent of the sub/dub queue
const bgJobs=new Map()
const bgQueue=[]
let bgActive

const voices=require('./voices.cjs')
const VOICES=voices.load().voices.map(v=>v.id)

// mode 'sub' stops after the Thai text; 'dub' also renders voice. Subtitles are shared,
// so a dub after a subtitle job reuses the translation.
// direct: how a paid voice is directed (dub.py/direct.py); not part of where the result is kept
// Subtitle lines behind voice clips: a voice said sentence by sentence (voice.groups) has one clip per sentence.
function subLines(voice,clips){
  if (!Array.isArray(clips)) return 0
  const groups=Array.isArray(voice.groups)?voice.groups:null
  return clips.reduce((n,i)=>{
    const g=groups&&groups[i]
    return n+(Array.isArray(g)&&Number.isInteger(g[0])&&Number.isInteger(g[1])&&g[1]>=g[0]?g[1]-g[0]+1:1)
  },0)
}
const directOf=direct=>['listen','fast'].includes(direct)?direct:'listen'
const PROVIDERS=['local','claude','gemini','openrouter']
// The OpenRouter model a job uses to translate (provider openrouter) and to direct a paid voice: the options
// page's (orModel) > OPENROUTER_MODEL in keys.env > built-in. A bad orModel is a bad job; a bad keys.env value is ignored.
function resolveOrModel(orModel) {
  if (orModel!==undefined && orModel!==null && orModel!=='') {
    if (!library.validOpenRouter(orModel)) throw Error('Invalid job')
    return orModel
  }
  const fromKeys=voices.readKeys().OPENROUTER_MODEL
  return library.validOpenRouter(fromKeys) ? fromKeys : library.DEFAULT_MODEL.openrouter
}
function cleanRange(range) {
  if (range===undefined || range===null) return undefined
  if (typeof range!=='object' || Array.isArray(range)) throw Error('Invalid job (range)')
  const {from,to}=range
  if (typeof from!=='number' || typeof to!=='number' || !Number.isFinite(from) || !Number.isFinite(to) || from<0 || from>=to) throw Error('Invalid job (range)')
  return {from,to}
}
const sameRange=(a,b)=>(!a && !b) || (!!a && !!b && a.from===b.from && a.to===b.to)
function identify({id,lang,provider,model,track='',mode='dub',voice='edge-premwadee',direct,orModel,range}) {
  orModel=resolveOrModel(orModel)
  range=cleanRange(range)
  // an openrouter item named by the library (or the queue) keeps its model; a new job uses the resolved one
  if (provider==='openrouter' && !model) model=orModel
  // the message names the field (never its value) so a refused request can be read in the log
  const bad=(typeof id!=='string' || !/^[\w-]{11}$/.test(id)) ? 'id' : !library.LANGS.includes(lang) ? 'lang' :
    !PROVIDERS.includes(provider) ? 'provider' : !['sub','dub'].includes(mode) ? 'mode' : !VOICES.includes(voice) ? 'voice' :
    (typeof track!=='string' || !/^[\w.:-]{0,80}$/.test(track)) ? 'track' : ''
  if (bad) throw Error('Invalid job ('+bad+')')
  try {model=library.modelFor(provider,model)} catch {throw Error('Invalid job (model)')}
  const paths=library.paths({id,lang,track,provider,model,voice:mode==='dub'?voice:undefined})
  const slot=library.itemName({lang,track,provider,model})+'~'+(mode==='dub'?voice:'sub')
  return {id,lang,provider,model,track,mode,voice,direct:directOf(direct),orModel,slot,...(range?{range}:{}),...paths}
}

function update(job,line) {
  const parts=line.split(' ')
  const [tag,n,,total]=parts
  if (tag==='TextSource') { job.source=n; return }
  if (tag==='Range') {
    job.windowed=true
    job.rangeTotal=Number(n)
    return
  }
  if (tag==='Window') {
    const k=Number(parts[1]), tot=Number(parts[3]), from=Number(parts[4]), to=Number(parts[5])
    job.windowed=true
    if (Number.isFinite(from) && Number.isFinite(to)) job.doing={from,to}
    if (!job.stopping) {
      job.stage=job.mode==='dub'?'voice':'translate'
      job.pct=tot>0?Math.round(100*(k-1)/tot):100
    }
    return
  }
  if (job.windowed || job.stopping) return
  const set=(stage,pct)=>Object.assign(job,{stage,pct:Math.round(pct)})
  if (tag==='Transcript') set('transcript',20)
  if (tag==='Captions') set('captions',40)
  if (tag==='Translating') set('translate',55)
  if (tag==='Claude' || tag==='Gemini' || tag==='OpenRouter') set('translate',55+(job.mode==='sub'?40:15)*Number(n)/Number(total))
  if (tag==='Voice') set('voice',70+28*Number(n)/Number(total))
}

function killActiveGroup() {
  if (active && active.pid) {
    try {process.kill(-active.pid,'SIGKILL')} catch {}
  }
}
process.on('exit',killActiveGroup)

function stopJob(job) {
  if (!job || job.stage==='ready' || job.stage==='error') return
  if (job.stage==='queued') {
    const i=queue.indexOf(job)
    if (i>=0) queue.splice(i,1)
    if (jobs.get(keyOf(job))===job) jobs.delete(keyOf(job))
    save()
    return
  }
  if (job.stopping) return
  job.stopping=true
  job.stage='stopping'
  if (active && active.pid && activeJob===job) {
    if (job.stopFile) {
      fs.mkdirSync(path.dirname(job.stopFile),{recursive:true})
      fs.writeFileSync(job.stopFile,'')
    }
    const killMs=Number(process.env.REDUB_STOP_KILL_MS)>0?Number(process.env.REDUB_STOP_KILL_MS):360000
    const pid=active.pid
    if (activeKillTimer) clearTimeout(activeKillTimer)
    activeKillTimer=setTimeout(()=>{
      activeKillTimer=null
      try {process.kill(-pid,'SIGKILL')} catch {}
    },killMs)
    activeKillTimer.unref()
  }
  save()
}

function next() {
  if (active || !queue.length) return
  const job=queue.shift()
  if (!job.lang) return resolveTrack(job)
  job.stage='probe'
  job.pct=2
  delete job.failure
  delete job.replacing
  delete job.doing
  delete job.rangeTotal
  job.windowed=false
  job.stopping=false
  job.stopFile=path.join(dataDir(),'stop',crypto.randomBytes(12).toString('hex'))
  save()
  // dry: nothing runs, so the rest of the queue moves too
  if (process.env.REDUB_DRY==='1') return next()
  // keys are read per job, so a key added to the file needs no restart; only the child sees them
  const env=childEnv(job)
  const child=spawn(process.execPath,['prepare.cjs',job.id,job.lang],{cwd:__dirname,stdio:['ignore','pipe','pipe'],env,detached:true})
  active=child
  activeJob=job
  job.started=Date.now()
  createInterface({input:child.stdout}).on('line',line=>update(job,line))
  // The last "SomethingError: message" line the child printed says why a job failed;
  // a REDUB_ERROR line says it as a code the extension puts into words.
  let detail, failure
  createInterface({input:child.stderr}).on('line',line=>{detail=errorLine(line) ?? detail; failure=failureLine(line) ?? failure})
  child.on('error',()=>{if (!job.stopping) job.stage='error'})
  child.on('close',code=>{
    if (activeKillTimer) {clearTimeout(activeKillTimer); activeKillTimer=null}
    if (job.stopFile) try {fs.rmSync(job.stopFile,{force:true})} catch {}
    active=null
    activeJob=null
    for (const q of queue) if (q.id===job.id && q.replacing) delete q.replacing
    if (job.stopping) {
      if (jobs.get(keyOf(job))===job) jobs.delete(keyOf(job))
      save()
    } else finish(job,code,detail,failure)
    next()
  })
}

// "ValueError: Invalid Thai line from Claude" (Python) or "Error: ..." (Node), cut to 200
// characters; any other line is undefined.
function errorLine(line) {
  const text=String(line).trim()
  if (!/^[\w.]*(Error|Exception): \S/.test(text)) return undefined
  return text.replace(/Bearer\s+\S+/gi,'Bearer ***').replace(/sk-or-[\w-]+/g,'***').slice(0,200)
}

// Only strings and numbers are kept: these are the {params} of a message.
function cleanFailure(value) {
  if (!value || typeof value.code!=='string') return undefined
  return Object.fromEntries(Object.entries(value).filter(([,v])=>['string','number'].includes(typeof v)))
}
// 'REDUB_ERROR {"code":"feature-missing",...}' (redub_env.fail); any other line is undefined.
function failureLine(line) {
  const text=String(line)
  if (!text.startsWith('REDUB_ERROR ')) return undefined
  try {return cleanFailure(JSON.parse(text.slice('REDUB_ERROR '.length)))} catch {return undefined}
}

// keys are read per job, so a key added to the file needs no restart; only the child sees them
function childEnv(job) {
  const env={...process.env,...childKeys(),REDUB_JOB:'1',REDUB_TRACK:job.track,REDUB_PROVIDER:job.provider,REDUB_MODEL:job.model,REDUB_MODE:job.mode,REDUB_VOICE:job.voice,REDUB_DIRECT_MODE:directOf(job.direct),
    REDUB_OPENROUTER_MODEL:job.orModel||resolveOrModel(),
    REDUB_STOP_FILE:job.stopFile||path.join(dataDir(),'stop',crypto.randomBytes(12).toString('hex'))}
  delete env.REDUB_FROM
  delete env.REDUB_TO
  if (job.range) {env.REDUB_FROM=String(job.range.from); env.REDUB_TO=String(job.range.to)}
  if (job.force) env.REDUB_FORCE='1'
  if (job.repair) env.REDUB_REPAIR='1'
  return env
}

// Child finished. A failed force/repair must not take the existing subtitles away.
function finish(job,code,detail,failure) {
  delete job.detail
  delete job.failure
  delete job.doing
  if (code===0 && (cached(job) || job.rangeTotal===0)) {
    job.stage='ready'
    job.pct=100
    job.force=job.repair=false
    prune(job.id)
  } else if ((job.force || job.repair) && cached(job)) {
    job.lastError=job.stage
    if (failure) job.failure=failure
    job.stage='ready'
    job.pct=100
    job.force=job.repair=false
    console.error('Failed',job.id,job.lastError,code)
  } else {
    job.failedAt=job.stage
    job.stage='error'
    if (detail) job.detail=detail
    if (failure) job.failure=failure
    console.error('Failed',job.id,job.failedAt,code)
  }
  save()
}

// A link job has no track yet: probe finds one, then it becomes a normal job, unless the
// same job is already queued or running, or the library already has it.
function resolveTrack(job) {
  Object.assign(job,{stage:'resolve',pct:1,started:Date.now()})
  active={resolving:job}
  activeJob=job
  save()
  probing=tracks.probe(job.id)
    // codes, not text: the library page and the panel turn them into words in the user's language
    .then(info=>tracks.pickTrack(info)||'no-track',()=>'track-failed')
    .then(pick=>{
      active=null
      activeJob=null
      for (const q of queue) if (q.id===job.id && q.replacing) delete q.replacing
      if (job.stopping) {
        if (jobs.get(job.key)===job) jobs.delete(job.key)
        save()
        next()
        return
      }
      let spec
      if (typeof pick!=='string') {
        // Thai subtitles need no translation; a Gemini model would not fit the local provider
        const th=pick.lang==='th'?{provider:'local',model:undefined}:{}
        try {spec=identify({...job,...pick,...th})} catch {pick='track-failed'}
      }
      if (!spec) {
        Object.assign(job,{stage:'error',failedAt:'resolve',error:pick})
        console.error('Failed',job.id,'resolve',pick)
      } else {
        jobs.delete(job.key)
        const key=keyOf(spec), old=jobs.get(key)
        if (old && old.stage!=='ready' && old.stage!=='error') {}
        else if (cached(spec)) jobs.set(key,{...spec,stage:'ready',pct:100})
        else {
          const fresh={...spec,stage:'queued',pct:0,force:false,repair:false,
            reuse:spec.mode==='dub' && cached({...spec,mode:'sub'}),added:job.added}
          jobs.set(key,fresh)
          queue.unshift(fresh)
        }
      }
      save()
      next()
    })
    .catch(e=>console.error('resolve',job.id,e))
}

// Failed jobs the library now has (what enqueue's library check would call done) are dropped.
function prune(id) {
  const {items}=library.list(id)
  let n=0
  for (const [key,j] of jobs) if (j.id===id && j.stage==='error' && items.some(i=>i.provider===j.provider &&
    i.model===j.model && (j.mode==='sub' || i.voices.includes(j.voice)))) {jobs.delete(key); n++}
  return n
}

// resolves once no probe is pending, including probes started by the one that just ended
async function idle() {
  for (let p; p!==probing;) await (p=probing)
}

function cached(job) {
  try {
    const subs=library.readJson(job.subs)
    if (!subs) return false
    if (subs.format===2) {
      const bounds=Array.isArray(subs.bounds)?subs.bounds:[]
      const rows=Array.isArray(subs.rows)?subs.rows:[]
      const want=job.range?library.overlapping(bounds,rows,job.range.from,job.range.to):bounds.map((_,i)=>i)
      const winSet=new Set(Array.isArray(subs.windows)?subs.windows:[])
      if (!want.every(wi=>winSet.has(bounds[wi][0]))) return false
      if (job.mode==='sub' || !want.length) return true
      const voice=library.readJson(path.join(job.voiceDir,'voice.json'))
      if (!voice) return false
      if (voice.format===2) return library.voice2Ready(subs,voice,job.voiceDir,want)
      return library.voice1Ready(subs,voice,job.voiceDir)
    }
    if (!Array.isArray(subs.cues) || !subs.cues.length) return false
    if (job.mode==='sub') return true
    const voice=library.readJson(path.join(job.voiceDir,'voice.json'))
    return library.voice1Ready(subs,voice,job.voiceDir)
  } catch {return false}
}

// slot has no video id, so the map is keyed by id + slot; a link job has no slot yet
const keyOf=spec=>spec.lang?spec.id+':'+spec.slot:spec.key
const autoKey=({id,provider,model,mode,voice})=>id+':auto~'+provider+'~'+model+'~'+(mode==='dub'?voice:'sub')
const jobsFor=spec=>jobs.get(keyOf(identify(spec)))

const validId=id=>typeof id==='string' && /^[\w-]{11}$/.test(id)

function linkJob({id,provider,model,mode='dub',voice='edge-premwadee',direct,orModel,range}) {
  orModel=resolveOrModel(orModel)
  range=cleanRange(range)
  if (provider==='openrouter' && !model) model=orModel
  if (!validId(id) || !PROVIDERS.includes(provider) ||
      !['sub','dub'].includes(mode) || !VOICES.includes(voice)) throw Error('Invalid job')
  try {model=library.modelFor(provider,model)} catch {throw Error('Invalid job')}
  const job={id,provider,model,mode,voice}
  return {...job,direct:directOf(direct),orModel,...(range?{range}:{}),key:autoKey(job)}
}

// Captions read in the viewer's browser (v0.17). The source file is shared by every provider and
// voice of the track, so an existing one is kept unless the job is Make again (replace).
const trackLang=track=>track.replace(/^a?\./,'').split('.')[0].split('-')[0]
function storeCaptions({id,lang,track,json,meta,replace}) {
  if (!validId(id) || !library.LANGS.includes(lang) || typeof track!=='string' ||
      !/^[\w.:-]{1,80}$/.test(track) || trackLang(track)!==lang) throw Error('Invalid captions')
  const stripped=library.stripJson3(json)
  if (!stripped) throw Error('Invalid captions')
  const p=library.paths({id,lang,track})
  const info=library.cleanMeta(meta)
  if (Object.keys(info).length && !fs.existsSync(p.meta)) library.writeJsonAtomic(p.meta,library.metaFromInfo(id,info))
  if (fs.existsSync(p.source) && replace!==true) return {stored:false,kept:true}
  fs.mkdirSync(path.dirname(p.source),{recursive:true})
  library.writeJsonAtomic(p.source,stripped)
  return {stored:true,events:stripped.events.length}
}

const now=()=>new Date().toISOString()
const QUEUE_FILE=()=>path.join(library.root(),'queue.json')
const rank=j=>j.stage==='queued'?1:j.stage==='error'?2:0

// unfinished jobs: running, then the queue in order, then failed
function pending() {
  return [...jobs.values()].filter(j=>j.stage!=='ready')
    .sort((a,b)=>rank(a)-rank(b) || (rank(a)===1?queue.indexOf(a)-queue.indexOf(b):0))
}

function save() {
  const out=pending().filter(j=>j.stage!=='stopping').map(j=>({id:j.id,lang:j.lang,track:j.track,provider:j.provider,model:j.model,mode:j.mode,voice:j.voice,direct:directOf(j.direct),orModel:j.orModel,
    range:j.range,force:j.force===true,repair:j.repair===true,stage:j.stage,failedAt:j.failedAt,error:j.error,detail:j.detail,failure:j.failure,added:j.added}))
  try {library.writeJsonAtomic(QUEUE_FILE(),{format:1,jobs:out})} catch (e) {console.error('queue: save',e.message)}
}

// Start-up: jobs cut off mid-run go first, then the queue as it was; failed jobs are kept to be shown.
function load() {
  jobs.clear()
  queue.length=0
  const file=QUEUE_FILE()
  if (!fs.existsSync(file)) return
  let data
  try {
    data=JSON.parse(fs.readFileSync(file,'utf8'))
    if (!data || !Array.isArray(data.jobs)) throw Error('no jobs')
  } catch (e) {
    const bad=file+'.bad-'+Date.now()
    try {fs.renameSync(file,bad)} catch {}
    console.error('queue: unreadable,',e.message,'- moved to',bad)
    return
  }
  const cut=[], waiting=[]
  for (const saved of data.jobs) {
    try {
      if (saved && saved.stage==='stopping') continue
      const base=saved.lang?identify(saved):linkJob(saved)
      const job={...base,stage:'queued',pct:0,force:saved.force===true,repair:saved.repair===true,added:saved.added}
      if (base.lang) job.reuse=job.mode==='dub' && !job.force && cached({...base,mode:'sub'})
      if (jobs.has(keyOf(job))) continue
      jobs.set(keyOf(job),job)
      if (saved.stage==='error') {
        job.stage='error'
        if (typeof saved.failedAt==='string') job.failedAt=saved.failedAt
        if (typeof saved.error==='string') job.error=saved.error
        if (typeof saved.detail==='string') job.detail=saved.detail.slice(0,200)
        if (cleanFailure(saved.failure)) job.failure=cleanFailure(saved.failure)
      } else (saved.stage==='queued'?waiting:cut).push(job)
    } catch {console.error('queue: skipped',JSON.stringify(saved))}
  }
  queue.push(...cut,...waiting)
  let n=0
  for (const id of new Set([...jobs.values()].filter(j=>j.stage==='error').map(j=>j.id))) n+=prune(id)
  if (n) save()
}

// Only the keys the catalog names go to a job: the file may hold others (another provider's key, a
// stray PATH=) that must not reach translators or override the service's own environment.
function childKeys() {
  const need=new Set(voices.load().voices.map(v=>v.key).filter(Boolean))
  return Object.fromEntries(Object.entries(voices.readKeys()).filter(([k])=>need.has(k)))
}

// A paid voice, or the OpenRouter translator, without its key cannot start a job.
function needReady({mode,voice,provider}) {
  if (provider==='openrouter' && !voices.readKeys().OPENROUTER_API_KEY) throw Error('Translator not ready')
  if (mode==='dub' && !voices.list(voices.readKeys(),0).find(v=>v.id===voice)?.ready) throw Error('Voice not ready')
}

function enqueue(data) {
  const spec=linkJob(data)
  needReady(spec)
  const same=j=>j.id===spec.id && j.provider===spec.provider && j.model===spec.model &&
    j.mode===spec.mode && (spec.mode==='sub' || j.voice===spec.voice)
  const old=[...jobs.values()].find(j=>same(j) && j.stage!=='ready' && j.stage!=='error' && j.stage!=='stopping')
  if (old) return {key:keyOf(old),stage:old.stage,pct:old.pct,duplicate:true}
  // the library check ignores the track: the clip already covers this spec (and range)
  const item=library.list(spec.id).items.find(i=>{
    if (i.provider!==spec.provider || i.model!==spec.model) return false
    try {return cached(identify({...spec,lang:i.lang,track:i.track}))} catch {return false}
  })
  if (item) {
    let key=spec.key
    try {key=keyOf(identify({...spec,lang:item.lang,track:item.track}))} catch {}
    return {key,stage:'ready',pct:100,duplicate:true}
  }
  const job={...spec,stage:'queued',pct:0,force:false,repair:false,added:now()}
  jobs.set(job.key,job)
  queue.push(job)
  save()
  next()
  return {key:job.key,stage:job.stage,pct:job.pct}
}

function remove(key) {
  const job=typeof key==='string' && jobs.get(key)
  if (!job || (job.stage!=='queued' && job.stage!=='error')) throw Error('Cannot remove')
  const i=queue.indexOf(job)
  if (i>=0) queue.splice(i,1)
  jobs.delete(key)
  save()
  return {removed:true}
}

const titleOf=id=>library.readJson(library.paths({id}).meta)?.title ?? null

function listQueue() {
  return {jobs:pending().map(j=>({key:keyOf(j),id:j.id,title:titleOf(j.id),stage:j.stage,pct:j.pct,
    position:j.stage==='queued'?queue.indexOf(j)+1:null,mode:j.mode,provider:j.provider,model:j.model,
    voice:j.voice,direct:directOf(j.direct),lang:j.lang,track:j.track,range:j.range,replacing:j.replacing||undefined,
    failedAt:j.failedAt,error:j.error,detail:j.detail,failure:j.failure})),
    background:[...bgJobs.values()].filter(j=>j.state==='queued' || j.state==='running').map(({id,state,phase})=>({id,state,phase}))}
}

// queue.json and stray files live in the root too, so only video-id folders count
function videos() {
  const list=[]
  let names=[]
  try {names=fs.readdirSync(library.root(),{withFileTypes:true})} catch {}
  for (const d of names) {
    if (!validId(d.name) || !d.isDirectory()) continue
    const {items}=library.list(d.name)
    if (!items.length) continue
    const meta=library.readJson(library.paths({id:d.name}).meta) || {}
    list.push({id:d.name,title:meta.title ?? null,channel:meta.channel ?? null,duration:meta.duration ?? null,
      updated:items[0].created ?? null,items,background:backgroundState(d.name).background==='ready'})
  }
  return {videos:list.sort((a,b)=>String(b.updated).localeCompare(String(a.updated)))}
}

function backgroundState(id) {
  if (fs.existsSync(library.paths({id}).background)) return {background:'ready',backgroundPct:100}
  const job=bgJobs.get(id)
  if (!job || job.state==='ready') return {background:'none',backgroundPct:0}
  return job.state==='error'
    ? {background:'error',backgroundPct:job.pct,backgroundError:job.error,backgroundFailure:job.failure}
    : {background:job.state,backgroundPct:job.pct,backgroundPhase:job.phase}
}

function bgNext() {
  if (bgActive || !bgQueue.length) return
  const job=bgQueue.shift()
  const final=library.paths({id:job.id}).background
  const tmp=final+'.tmp-'+process.pid
  job.state='running'
  job.error=job.failure=undefined
  const errLines=[]
  let done=false
  const end=ok=>{
    if (done) return
    done=true
    bgActive=null
    try {
      if (!ok || !fs.existsSync(tmp)) throw Error('separate failed')
      fs.renameSync(tmp,final)
      job.state='ready'
      job.pct=100
      job.failure=undefined
    } catch {
      fs.rmSync(tmp,{force:true})
      job.state='error'
      job.error=errLines.join('\n') || 'separate failed'
      console.error('Failed background',job.id,job.error)
    }
    bgNext()
  }
  try {
    fs.mkdirSync(path.dirname(final),{recursive:true})
    const fake=process.env.REDUB_SEPARATE_FAKE
    // without the Demucs weights the job would download them unasked
    if (!fake && !features.ready('demucs')) {
      job.failure={code:'feature-missing',feature:'demucs'}
      return end(false)
    }
    const [cmd,args,childVars]=fake
      ? ['python3',['separate.py',job.id,tmp],process.env]
      : ['nice',['-n','10','uv','run','separate.py',job.id,tmp],{...process.env,OMP_NUM_THREADS:'6',TORCH_HOME:path.join(env.cacheDir(),'torch')}]
    const child=spawn(cmd,args,{cwd:__dirname,stdio:['ignore','pipe','pipe'],env:childVars})
    bgActive=child
    createInterface({input:child.stdout}).on('line',line=>bgLine(job,line))
    createInterface({input:child.stderr}).on('line',line=>{
      if (!line.trim()) return
      job.failure=failureLine(line) ?? job.failure
      errLines.push(line.slice(0,300))
      if (errLines.length>5) errLines.shift()
    })
    child.on('error',e=>{errLines.push(String(e.message));end(false)})
    child.on('close',code=>end(code===0))
  } catch (e) {
    errLines.push(String(e.message))
    end(false)
  }
}

// separate.py prints Download, then Separate 0 while Demucs loads, then Separate <pct>, then Encode
function bgLine(job,line) {
  const [tag,n]=line.split(' ')
  if (tag==='Download') Object.assign(job,{phase:'download',pct:2})
  if (tag==='Separate' && Number.isFinite(Number(n))) {
    const pct=Math.min(95,Math.round(Number(n)))
    if (pct>0) Object.assign(job,{phase:'separate',pct})
    else job.phase='load'
  }
  if (tag==='Encode') Object.assign(job,{phase:'encode',pct:96})
}

function separate(id) {
  if (!validId(id)) throw Error('Invalid job')
  if (!fs.existsSync(library.paths({id}).background)) {
    const job=bgJobs.get(id)
    if (!job || job.state==='error' || job.state==='ready') {
      const fresh={id,state:'queued',pct:0}
      bgJobs.set(id,fresh)
      bgQueue.push(fresh)
      bgNext()
    }
  }
  return backgroundState(id)
}

function backgroundChunk(id,offset) {
  if (!validId(id)) throw Error('Invalid job')
  const size=Number(process.env.REDUB_CHUNK_BYTES)>0?Number(process.env.REDUB_CHUNK_BYTES):1572864
  const file=library.paths({id}).background
  const total=fs.statSync(file).size
  if (!Number.isInteger(offset) || offset<0 || offset>=total) throw Error('Invalid offset')
  const buf=Buffer.alloc(Math.min(size,total-offset))
  const fd=fs.openSync(file,'r')
  try {fs.readSync(fd,buf,0,buf.length,offset)} finally {fs.closeSync(fd)}
  return {total,data:buf.toString('base64')}
}

// health: cached 60 s; concurrent callers share one promise; fresh:true skips the cache
const healthCache={}
function healthCheck(fresh,uiLang) {
  const lang=uiLang==='en'?'en':'th', hit=healthCache[lang]
  if (!fresh && hit && Date.now()-hit.at<60000) return hit.promise
  const entry={at:Date.now(),promise:health.check({uiLang:lang})}
  healthCache[lang]=entry
  return entry.promise
}

function buildStatus(spec,job,uiLang,hasSubs) {
  const subs=library.readJson(spec.subs)
  const voice=spec.mode==='dub'?library.readJson(path.join(spec.voiceDir,'voice.json')):null
  const covered=library.covered(subs,voice,spec.mode==='dub'?spec.voiceDir:null)
  const subCues=!subs||!Array.isArray(subs.cues)?[]:(subs.format===2?subs.cues:subs.cues.map((c,i)=>[c[0],c[1],c[2],i]))
  let cues=[]
  if (spec.mode==='sub') cues=subCues
  else if (voice && voice.format===2 && subs && subs.format===2) {
    cues=library.validClips(subs,voice,spec.voiceDir).map(c=>[c.start,c.end,c.text,c.row])
  } else if (voice && voice.format!==2 && subs && typeof subs.hash==='string' && subs.hash && voice.subsHash===subs.hash && Array.isArray(voice.cues)) {
    cues=voice.cues.map((c,i)=>[c[0],c[1],c[2],i])
  }
  let complete=false
  if (subs) {
    if (subs.format===2) {
      complete=spec.mode==='sub' ? subs.complete===true
        : (subs.complete===true && (voice?.format===2 ? (voice.complete===true && library.voice2Ready(subs,voice,spec.voiceDir)) : cached({...spec,range:undefined})))
    } else complete=cached({...spec,range:undefined})
  }
  const stage=job?job.stage:'idle'
  const pct=job?job.pct:0
  const out={stage,pct,range:job?.range??null,doing:job&&stage!=='ready'&&stage!=='error'?(job.doing??null):null,
    covered,cues,subs:subCues,complete}
  if (!job) {
    out.hasSubs=hasSubs
    return out
  }
  if (stage!=='ready') {
    Object.assign(out,{failedAt:job.failedAt,detail:job.detail,failure:job.failure,reuse:job.reuse===true,
      source:job.source,seconds:job.started?Math.floor((Date.now()-job.started)/1000):0})
    if (job.replacing) out.replacing=true
    return out
  }
  const input=library.readJson(job.source)
  Object.assign(out,{created:subs?.created,provider:subs?.provider||job.provider,model:subs?.model||job.model,
    source:Array.isArray(input)?'transcript':input?'cc':undefined})
  if (voice) {
    out.voice=job.voice
    if (voice.format===2) {
      const clipList=Object.values(voice.clips||{})
      const lineCount=c=>Array.isArray(c?.rows)&&c.rows.length===2?Math.max(1,c.rows[1]-c.rows[0]+1):1
      out.fallback=clipList.filter(c=>c&&c.via==='piper').reduce((n,c)=>n+lineCount(c),0)
      out.alternate=clipList.filter(c=>c&&c.via==='alt').reduce((n,c)=>n+lineCount(c),0)
      const dirs=voice.direction&&typeof voice.direction==='object'?Object.values(voice.direction):[]
      const d=dirs.find(x=>x&&['listen','fast'].includes(x.mode))
      if (d) {
        const fb=dirs.find(x=>x&&['download','listen'].includes(x.fellBack))?.fellBack
        out.direction={mode:d.mode,...(fb?{fellBack:fb}:{})}
      }
    } else {
      out.fallback=subLines(voice,voice.fallbackLines)
      out.alternate=subLines(voice,voice.altVoiceLines)
      const d=voice.direction
      if (d && typeof d==='object' && ['listen','fast'].includes(d.mode))
        out.direction={mode:d.mode,...(['download','listen'].includes(d.fellBack)?{fellBack:d.fellBack}:{})}
    }
    if (out.alternate) {
      out.altVoice=voice.altVoice
      out.altLabel=voices.label(voice.altVoice,uiLang) || voice.altVoice
      if (typeof voice.altReason==='string') out.altReason=voice.altReason
    }
  }
  if (job.lastError) out.lastError=job.lastError
  if (job.failure) out.failure=job.failure
  return out
}

function dispatch(data) {
  if (data.action==='health') return healthCheck(data.fresh===true,data.uiLang)
  if (data.action==='voices') {
    const chars=validId(data.id) ? voices.charsFor(data) : 0
    const keys=voices.readKeys()
    // the OpenRouter translator needs the same key as the paid voices; never the key itself
    const translators={openrouter:keys.OPENROUTER_API_KEY ? {ready:true} : {ready:false,why:msg(data.uiLang,'translator.noKey',{file:env.keysFile()})}}
    return {chars,voices:voices.list(keys,chars,data.uiLang),translators}
  }
  if (data.action==='hello') return {protocol:PROTOCOL,service:serviceVersion(),...identity}
  if (data.action==='version') return {protocol:PROTOCOL,service:serviceVersion(),extension:extensionVersion(),openrouterModel:resolveOrModel(),...identity}
  if (data.action==='separate') return separate(data.id)
  if (data.action==='background') return backgroundChunk(data.id,data.offset)
  if (data.action==='captions') return storeCaptions(data)
  if (data.action==='enqueue') return enqueue(data)
  if (data.action==='queue') return listQueue()
  if (data.action==='videos') return videos()
  if (data.action==='remove') return remove(data.key)
  if (data.action==='library') {
    if (!validId(data.id)) throw Error('Invalid job')
    const unfinished=pending().filter(j=>j.id===data.id).map(j=>({key:keyOf(j),stage:j.stage,pct:j.pct,
      position:j.stage==='queued'?queue.indexOf(j)+1:null,lang:j.lang,track:j.track,provider:j.provider,model:j.model,mode:j.mode,voice:j.voice,direct:directOf(j.direct),
      range:j.range,replacing:j.replacing||undefined}))
    return {...library.list(data.id),...backgroundState(data.id),jobs:unfinished}
  }
  const spec=identify(data)
  // a dub over subtitles already in the library only renders the voice
  const hasSubs=spec.mode==='dub' && cached({...spec,mode:'sub'})
  if (data.action==='audio') {
    if (spec.mode==='sub') throw Error('No audio for subtitles')
    const row=data.row!==undefined?data.row:data.index
    if (!Number.isInteger(row) || row<0) throw Error('Invalid index')
    const subs=library.readJson(spec.subs)
    const voice=library.readJson(path.join(spec.voiceDir,'voice.json'))
    if (voice && voice.format===2 && subs && subs.format===2) {
      const found=library.findClip(subs,voice,spec.voiceDir,row)
      if (found) return {audio:fs.readFileSync(found.file).toString('base64')}
      return {audio:null,pending:true}
    }
    if (voice && voice.format!==2 && subs && typeof subs.hash==='string' && subs.hash && voice.subsHash===subs.hash) {
      if (!voice.cues || !voice.cues[row]) {
        if (jobs.get(keyOf(spec))?.stage==='ready' || cached(spec)) throw Error('Invalid index')
        return {audio:null,pending:true}
      }
      const file=path.join(spec.voiceDir,row+'.mp3')
      if (fs.existsSync(file) && fs.statSync(file).size>0)
        return {audio:fs.readFileSync(file).toString('base64')}
    }
    return {audio:null,pending:true}
  }
  if (data.action==='stop') {
    const cur=jobs.get(keyOf(spec))
    if (cur && !['ready','error'].includes(cur.stage)) stopJob(cur)
    const after=jobs.get(keyOf(spec))
    return buildStatus(spec,after,data.uiLang,hasSubs)
  }
  let job=jobs.get(keyOf(spec))
  if (job?.stage==='ready' && !cached(job) && job.rangeTotal!==0) {
    jobs.delete(keyOf(spec))
    job=undefined
  }
  if (data.action==='create') {
    needReady(spec)
    const again=data.force===true || data.repair===true
    if (!again && cached(spec) && (!job || job.stage==='ready' || job.stage==='error')) {
      job={...spec,stage:'ready',pct:100}
      jobs.set(keyOf(job),job)
      return buildStatus(spec,job,data.uiLang,hasSubs)
    }
    // Same slot already running or queued with same range (and not stopping): don't stack
    if (job && !['ready','error','stopping'].includes(job.stage) && sameRange(job.range,spec.range)) {
      return buildStatus(spec,job,data.uiLang,hasSubs)
    }
    // Check for any running or queued job of the same video -> replace
    const sameVideo=[...jobs.values()].filter(j=>j.id===spec.id && !['ready','error'].includes(j.stage))
    let runningSameVideo=activeJob && activeJob.id===spec.id ? activeJob : null
    for (const other of sameVideo) {
      if (other.stage==='queued') {
        const idx=queue.indexOf(other)
        if (idx>=0) queue.splice(idx,1)
        if (jobs.get(keyOf(other))===other) jobs.delete(keyOf(other))
      } else {
        if (!runningSameVideo) runningSameVideo=other
        stopJob(other)
      }
    }
    if (runningSameVideo && !runningSameVideo.stopping) stopJob(runningSameVideo)
    const replacing=Boolean(runningSameVideo && active)
    job={...spec,stage:'queued',pct:0,force:data.force===true,repair:data.repair===true,reuse:hasSubs && data.force!==true,added:now(),...(replacing?{replacing:true}:{})}
    jobs.set(keyOf(job),job)
    if (runningSameVideo) queue.unshift(job)
    else queue.push(job)
    save()
    next()
    return buildStatus(spec,job,data.uiLang,hasSubs)
  }
  if (!job && cached(spec)) {
    job={...spec,stage:'ready',pct:100}
    jobs.set(keyOf(job),job)
  }
  return buildStatus(spec,job,data.uiLang,hasSubs)
}

function serve() {
  process.umask(0o077)
  library.recover()
  load()
  next()
  for (const sig of ['SIGTERM','SIGINT']) {
    process.on(sig,()=>{
      killActiveGroup()
      process.exit(0)
    })
  }
  http.createServer(async (req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Content-Type','application/json')
    // a refused request leaves one line in the log (never the body: it can hold captions)
    const refuse=(code,why)=>{console.error('Refused',code,why);return res.writeHead(code).end()}
    if (!allowedHosts().includes(req.headers.host)) return refuse(403,'host '+String(req.headers.host).slice(0,80))
    if (req.method==='GET' && req.url==='/') {
      res.setHeader('Content-Type','text/html; charset=utf-8')
      try {return res.end(statusPage(pickLang(req.headers['accept-language'])))} catch {return res.writeHead(500).end()}
    }
    if (req.method!=='POST' || req.url!=='/jobs') return refuse(403,req.method+' '+String(req.url).slice(0,80))
    if (!allowedOrigin(req.headers.origin)) return refuse(403,'origin '+String(req.headers.origin).slice(0,80))
    if (req.headers['x-redub']!=='1' && req.headers['x-sabai']!=='1') return refuse(403,'no X-Redub header')
    let action='?'
    try {
      // decode once: a chunk may end mid-character (Thai is 3 bytes each)
      const chunks=[]
      let bytes=0
      for await (const chunk of req) {
        chunks.push(chunk)
        bytes+=chunk.length
        // only captions may be large (json3 of a long clip); every other action stays small
        if (bytes>4*1024*1024) return refuse(413,'body over 4 MB')
      }
      const text=Buffer.concat(chunks).toString('utf8')
      const data=JSON.parse(text)
      action=String(data?.action).slice(0,20)
      if (data.action!=='captions' && bytes>2048) return refuse(413,action+' body '+bytes+' bytes')
      if (!['create','status','audio','library','separate','background','captions','enqueue','queue','videos','remove','hello','version','health','voices','stop'].includes(data.action)) throw Error('Invalid action')
      res.end(JSON.stringify(await dispatch(data)))
    } catch (e) {refuse(400,action+': '+String(e?.message||e).slice(0,200))}
  }).listen(port,host,()=>console.log('Redub',host,port))
}
if (require.main===module) serve()
module.exports={PROTOCOL,allowedHosts,headCommit,identify,dispatch,update,origin,jobsFor,finish,errorLine,childKeys,childEnv,bgLine,idle,load,QUEUE_FILE,failureLine}
