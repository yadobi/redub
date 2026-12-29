const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const crypto=require('node:crypto')

const root=()=>require('./env.cjs').libraryDir()
const LANGS=['ja','en','zh','ko','th']
const track=t=>t||'_'
const GEMINI_MODELS=['gemini-4-carbon-low','gemini-4-neon-low','gemini-4-neon-medium','gemini-4-neon-high']
const DEFAULT_MODEL={gemini:'gemini-4-neon-medium',claude:'default',local:'nllb',openrouter:'google/gemini-3.8-flash'}
const ALLOWED={gemini:GEMINI_MODELS,claude:['default'],local:['nllb']}
// An OpenRouter id (same rule as providers/openrouter.py valid_model); never holds __ or _-, so encode is reversible.
const validOpenRouter=m=>typeof m==='string'&&m.length<=100&&/^[a-z0-9-]+\/[\w.:-]+$/.test(m)&&!m.includes('__')&&!m.includes('_-')
const encode=m=>m.replace(/\//g,'__').replace(/:/g,'_-')
const decode=n=>n.replace(/_-/g,':').replace(/__/g,'/')
function modelFor(provider,model){
  if(!Object.hasOwn(DEFAULT_MODEL,provider))throw Error('Invalid model')
  if(model===undefined||model===null||model==='')return DEFAULT_MODEL[provider]
  if(provider==='openrouter'?!validOpenRouter(model):!ALLOWED[provider].includes(model))throw Error('Invalid model')
  return model
}
// file-name form of an item's model: OpenRouter ids are encoded
const modelPart=(provider,model)=>{const m=model||DEFAULT_MODEL[provider]; return provider==='openrouter'?encode(m):m}
const itemName=({lang,track:t,provider,model})=>[lang,track(t),provider,modelPart(provider,model)].join('~')

function paths({id,lang,track:t,provider,model,voice}){
  const video=path.join(root(),id)
  const source=lang?path.join(video,'source',`${lang}~${track(t)}.json`):null
  const name=lang&&provider?itemName({lang,track:t,provider,model}):null
  const subs=name?path.join(video,'subs',`${name}.json`):null
  const voiceDir=subs&&voice?path.join(video,'voice',`${name}~${voice}`):null
  return {video,meta:path.join(video,'meta.json'),source,subs,voiceDir,background:path.join(video,'background.webm')}
}

function writeJsonAtomic(file,data){
  fs.mkdirSync(path.dirname(file),{recursive:true})
  const tmp=`${file}.tmp-${process.pid}`
  fs.writeFileSync(tmp,JSON.stringify(data))
  fs.renameSync(tmp,file)
}

function readJson(file){
  try{return JSON.parse(fs.readFileSync(file,'utf8'))}catch{return null}
}

const TMP=/\.tmp-\d+$/, OLD=/\.old-\d+$/
const transient=n=>TMP.test(n)||OLD.test(n)
const readdir=d=>{try{return fs.readdirSync(d)}catch{return []}}
const textHash=text=>crypto.createHash('sha256').update(String(text),'utf8').digest('hex')

function overlapping(bounds,rows,from,to){
  const hits=[]
  for(let wi=0;wi<bounds.length;wi++){
    const [a,b]=bounds[wi]
    for(let i=a;i<=b&&i<rows.length;i++){
      if((to==null||rows[i][0]<to)&&(from==null||rows[i][1]>from)){hits.push(wi);break}
    }
  }
  if(hits.length)return hits
  for(let wi=0;wi<bounds.length;wi++){
    const [a,b]=bounds[wi]
    for(let i=a;i<=b&&i<rows.length;i++){
      if(from==null||rows[i][0]>=from)return [wi]
    }
  }
  return []
}

function fileNonEmpty(file){
  try{return fs.statSync(file).size>0}catch{return false}
}

function voice1Ready(subs,voice,dir){
  return Boolean(subs&&voice&&voice.format!==2&&
    typeof subs.hash==='string'&&subs.hash&&voice.subsHash===subs.hash&&
    Array.isArray(voice.cues)&&voice.cues.length&&
    voice.cues.every((_,i)=>fileNonEmpty(path.join(dir,i+'.mp3'))))
}

// Valid format 2 clips: file r<row>.mp3 exists and non-empty, and textHash matches sha256 of current subs text.
function validClips(subs,voice,dir){
  if(!subs||subs.format!==2||!voice||voice.format!==2||!dir)return []
  const cues=Array.isArray(subs.cues)?subs.cues:[]
  const out=[]
  for(const [key,clip] of Object.entries(voice.clips||{})){
    if(!clip||typeof clip!=='object')continue
    const row=Number(key)
    if(!Number.isInteger(row)||row<0)continue
    const [first,last]=Array.isArray(clip.rows)&&clip.rows.length===2?clip.rows:[row,row]
    const clipCues=cues.filter(c=>c[3]>=first&&c[3]<=last).sort((a,b)=>(a[0]-b[0])||(a[3]-b[3]))
    if(!clipCues.length)continue
    const currentText=first===last?String(clipCues[0][2]):clipCues.map(c=>String(c[2]).trim()).join(' ')
    if(clip.textHash!==textHash(currentText))continue
    const file=path.join(dir,`r${key}.mp3`)
    if(!fileNonEmpty(file))continue
    out.push({row,first,last,start:clip.start,end:clip.end,text:clip.text,via:clip.via,file})
  }
  return out.sort((a,b)=>(a.start-b.start)||(a.row-b.row))
}

function findClip(subs,voice,dir,row){
  return validClips(subs,voice,dir).find(c=>c.first<=row&&row<=c.last)||null
}

// Format 2 voice covers every wanted window (or all windows): window translated, marked done,
// and every cue row in those windows covered by a valid (hash-matching, non-empty) clip.
function voice2Ready(subs,voice,dir,want){
  if(!subs||subs.format!==2||!voice||voice.format!==2||!dir)return false
  const bounds=Array.isArray(subs.bounds)?subs.bounds:[]
  const indices=want||bounds.map((_,i)=>i)
  const winSet=new Set(Array.isArray(subs.windows)?subs.windows:[])
  const doneSet=new Set(Array.isArray(voice.done)?voice.done:[])
  for(const wi of indices){
    const b=bounds[wi]
    if(!b||!winSet.has(b[0])||!doneSet.has(b[0]))return false
  }
  if(!indices.length)return true
  const cues=Array.isArray(subs.cues)?subs.cues:[]
  const clipRows=new Set()
  for(const c of validClips(subs,voice,dir)){
    for(let r=c.first;r<=c.last;r++)clipRows.add(r)
  }
  for(const wi of indices){
    const [a,b]=bounds[wi]
    for(const c of cues){
      if(Number.isInteger(c[3])&&c[3]>=a&&c[3]<=b&&!clipRows.has(c[3]))return false
    }
  }
  return true
}

// Covered time spans [[from,to],...] in seconds.
// Format 2: a row counts when its window is in subs.windows and (sub mode, or it has no Thai cue, or
// the clip covering it has a file and a textHash equal to sha256 of the current text).
// Spans run from a row's start to the next row's start, merged.
function covered(subs,voice,dir){
  if(!subs)return []
  if(subs.format!==2){
    if(dir)return voice1Ready(subs,voice,dir)?[[voice.cues[0][0],voice.cues[voice.cues.length-1][1]]]:[]
    if(!Array.isArray(subs.cues)||!subs.cues.length)return []
    return [[subs.cues[0][0],subs.cues[subs.cues.length-1][1]]]
  }
  const rows=Array.isArray(subs.rows)?subs.rows:[]
  const bounds=Array.isArray(subs.bounds)?subs.bounds:[]
  const winSet=new Set(Array.isArray(subs.windows)?subs.windows:[])
  const cues=Array.isArray(subs.cues)?subs.cues:[]
  if(!rows.length)return []
  if(dir&&voice&&voice.format===1){
    return voice1Ready(subs,voice,dir)?[[voice.cues[0][0],voice.cues[voice.cues.length-1][1]]]:[]
  }
  const inWin=new Uint8Array(rows.length)
  for(const [a,b] of bounds){
    if(!winSet.has(a))continue
    for(let r=a;r<=b&&r<rows.length;r++)inWin[r]=1
  }
  const hasCue=new Uint8Array(rows.length)
  for(const c of cues)if(Number.isInteger(c[3])&&c[3]>=0&&c[3]<rows.length)hasCue[c[3]]=1
  let clipCov=null
  if(dir){
    clipCov=new Uint8Array(rows.length)
    for(const c of validClips(subs,voice,dir)){
      for(let r=c.first;r<=c.last&&r<rows.length;r++)clipCov[r]=1
    }
  }
  const spans=[]
  for(let r=0;r<rows.length;r++){
    if(!inWin[r])continue
    if(dir&&hasCue[r]&&!clipCov[r])continue
    const from=rows[r][0]
    const to=r+1<rows.length?Math.max(from,rows[r+1][0]):rows[r][1]
    if(spans.length&&from<=spans[spans.length-1][1]){
      if(to>spans[spans.length-1][1])spans[spans.length-1][1]=to
    }else spans.push([from,to])
  }
  return spans
}

function list(id){
  const {video,meta}=paths({id})
  const items=[]
  const voiceNames=readdir(path.join(video,'voice')).filter(n=>!transient(n))
  for(const f of readdir(path.join(video,'subs'))){
    if(!f.endsWith('.json')||transient(f))continue
    const parts=f.slice(0,-5).split('~')
    const [lang,t,provider,model]=parts
    if(parts.length!==4||!lang||!t||!provider||!model)continue
    const subs=readJson(path.join(video,'subs',f))
    if(!subs)continue
    const prefix=`${lang}~${t}~${provider}~${model}~`
    const item={lang,track:t==='_'?'':t,provider,model:provider==='openrouter'?decode(model):model,created:subs.created,lines:(subs.cues||[]).length,voices:[],staleVoices:[],partialVoices:[],rangeVoices:[]}
    for(const n of voiceNames){
      if(!n.startsWith(prefix))continue
      const vdir=path.join(video,'voice',n)
      const vj=readJson(path.join(vdir,'voice.json'))
      if(!vj)continue
      const name=n.slice(prefix.length)
      if(vj.format===2){
        if(subs.format!==2){item.staleVoices.push(name);continue}
        if(vj.complete===true&&subs.complete===true&&voice2Ready(subs,vj,vdir)){
          item.voices.push(name)
          if(Object.values(vj.clips||{}).some(c=>c&&c.via==='piper'))item.partialVoices.push(name)
        }else{
          const cov=covered(subs,vj,vdir)
          if(cov.length)item.rangeVoices.push({voice:name,covered:cov})
        }
      }else if(typeof subs.hash==='string'&&subs.hash&&vj.subsHash===subs.hash){
        item.voices.push(name)
        if((vj.fallbackLines||[]).length)item.partialVoices.push(name)
      }else item.staleVoices.push(name)
    }
    items.push(item)
  }
  items.sort((a,b)=>String(b.created).localeCompare(String(a.created)))
  const m=readJson(meta)
  return {title:m&&m.title!=null?m.title:null,items}
}

function sweep(dir){
  const names=readdir(dir)
  for(const n of names){
    if(TMP.test(n))fs.rmSync(path.join(dir,n),{recursive:true,force:true})
  }
  for(const n of names){
    if(!OLD.test(n))continue
    const real=path.join(dir,n.replace(OLD,''))
    if(fs.existsSync(real))fs.rmSync(path.join(dir,n),{recursive:true,force:true})
    else fs.renameSync(path.join(dir,n),real)
  }
}

// Library names gained a 4th part (the model) on 2026-12-16. Rename older entries in place.
// Safe to call repeatedly; never overwrites an existing target.
function migrate(video){
  const subsDir=path.join(video,'subs'), voiceDir=path.join(video,'voice')
  const move=(from,to)=>{
    if(fs.existsSync(to)){console.error(`migrate: ${from}: ${path.basename(to)} already exists, left as is`);return}
    fs.renameSync(from,to)
  }
  for(const f of readdir(subsDir)){
    if(!f.endsWith('.json')||transient(f))continue
    const parts=f.slice(0,-5).split('~')
    if(parts.length!==3)continue
    const provider=parts[2]
    if(!Object.hasOwn(DEFAULT_MODEL,provider))continue
    const data=readJson(path.join(subsDir,f))
    // only Gemini ever recorded a model; claude/local files get their fixed name
    const model=provider==='gemini'&&data&&typeof data.model==='string'&&/^[\w.-]{1,60}$/.test(data.model)?data.model:DEFAULT_MODEL[provider]
    move(path.join(subsDir,f),path.join(subsDir,`${parts.join('~')}~${model}.json`))
  }
  const subsFiles=readdir(subsDir).filter(f=>f.endsWith('.json')&&!transient(f)&&f.split('~').length===4)
  for(const n of readdir(voiceDir)){
    if(transient(n))continue
    const parts=n.split('~')
    if(parts.length!==4)continue
    const [lang,t,provider,voice]=parts
    if(!Object.hasOwn(DEFAULT_MODEL,provider))continue
    const hash=(readJson(path.join(voiceDir,n,'voice.json'))||{}).subsHash
    const prefix=`${lang}~${t}~${provider}~`
    const same=subsFiles.filter(f=>f.startsWith(prefix))
    // by hash; a stale voice (no hash match) follows the only subs of its item, so it stays listed as stale
    const match=(hash&&same.find(f=>(readJson(path.join(subsDir,f))||{}).hash===hash))||(same.length===1?same[0]:null)
    const model=match?match.slice(prefix.length,-5):DEFAULT_MODEL[provider]
    move(path.join(voiceDir,n),path.join(voiceDir,`${prefix}${model}~${voice}`))
  }
}

function recover(){
  for(const id of readdir(root())){
    const video=path.join(root(),id)
    try{
      sweep(video)
      for(const sub of ['source','subs','voice'])sweep(path.join(video,sub))
      const voiceRoot=path.join(video,'voice')
      for(const n of readdir(voiceRoot)){
        if(transient(n))continue
        const vdir=path.join(voiceRoot,n)
        if(/\.listen(?:-|$)/.test(n)){
          fs.rmSync(vdir,{recursive:true,force:true})
          continue
        }
        try{
          if(!fs.statSync(vdir).isDirectory())continue
          for(const f of readdir(vdir)){
            if(f.includes('.tmp'))fs.rmSync(path.join(vdir,f),{recursive:true,force:true})
          }
        }catch{}
      }
      migrate(video)
    }catch(e){console.error(`recover: ${video}: ${e.message}`)}
  }
  const stopDir=path.join(require('./env.cjs').dataDir(),'stop')
  for(const f of readdir(stopDir)){
    try{fs.rmSync(path.join(stopDir,f),{recursive:true,force:true})}catch{}
  }
}

function metaFromInfo(id,info){
  return {format:1,id,title:info.title||null,channel:info.channel||info.uploader||null,
    description:(info.description||'').slice(0,600),duration:info.duration||null,updated:new Date().toISOString()}
}

// json3 captions from the viewer's browser: only the fields read_source uses survive, and
// null unless some line has text. extension/worker.js captionBody mirrors this rule.
function stripJson3(json){
  if(!json || typeof json!=='object' || !Array.isArray(json.events)) return null
  const num=v=>typeof v==='number' && Number.isFinite(v)
  let text=false
  const events=json.events.filter(e=>e && typeof e==='object').map(e=>{
    const out={}
    for(const k of ['tStartMs','dDurationMs','aAppend','wpWinPosId']) if(num(e[k])) out[k]=e[k]
    if(Array.isArray(e.segs)){
      const segs=e.segs.filter(s=>s && typeof s.utf8==='string').map(s=>{
        if(s.utf8.trim()) text=true
        return num(s.tOffsetMs)?{utf8:s.utf8,tOffsetMs:s.tOffsetMs}:{utf8:s.utf8}
      })
      if(segs.length) out.segs=segs
    }
    return out
  })
  return text?{events}:null
}
// title/channel/duration from the player; bad values are dropped, never an error
function cleanMeta(meta){
  const out={}
  if(!meta || typeof meta!=='object') return out
  for(const k of ['title','channel']) if(typeof meta[k]==='string' && meta[k].length<=300) out[k]=meta[k]
  if(typeof meta.duration==='number' && Number.isFinite(meta.duration) && meta.duration>=1 && meta.duration<=86400) out.duration=meta.duration
  return out
}

module.exports={LANGS,GEMINI_MODELS,DEFAULT_MODEL,modelFor,encode,decode,validOpenRouter,migrate,metaFromInfo,root,itemName,paths,writeJsonAtomic,readJson,list,recover,stripJson3,cleanMeta,textHash,overlapping,voice1Ready,voice2Ready,validClips,findClip,covered}
