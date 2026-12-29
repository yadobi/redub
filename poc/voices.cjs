// The voice catalog: voices.json is the one list of voices (also read by tts.py). Keys for paid
// voices live in a file on the service machine and never leave it.
const fs=require('node:fs'), path=require('node:path'), os=require('node:os')
const library=require('./library.cjs')

const FILE=path.join(__dirname,'voices.json')
let catalog
const load=()=>catalog||(catalog=JSON.parse(fs.readFileSync(FILE,'utf8')))
const byId=id=>load().voices.find(v=>v.id===id)
const keysFile=()=>require('./env.cjs').keysFile()
const {msg,langOf}=require('./messages.cjs')
// labels are {th,en} in voices.json; callers get the string for their interface language
const label=(id,uiLang)=>{const l=byId(id)?.label; return l && (l[langOf(uiLang)] ?? l.th)}

// NAME=value lines; "export " and surrounding quotes are allowed, anything else is skipped.
function readKeys(file=keysFile()) {
  let text
  try {text=fs.readFileSync(file,'utf8')} catch {return {}}
  const out={}
  for (const raw of text.split('\n')) {
    const m=/^\s*(?:export\s+)?([A-Za-z_]\w*)=(.*)$/.exec(raw.replace(/\r$/,''))
    if (!m) continue
    out[m[1]]=m[2].trim().replace(/^(['"])(.*)\1$/,'$2')
  }
  return out
}

// What the panel may show: never a key, only whether one is there.
function list(keys,chars,uiLang) {
  const {voices,clipChars}=load()
  return voices.map(v=>{
    const ready=v.free || !!(v.key && keys[v.key])
    const out={id:v.id,provider:v.provider,label:v.label[langOf(uiLang)] ?? v.label.th,gender:v.gender,free:v.free,ready,
      usd:Math.round(v.usdPerClip*chars/clipChars*100)/100}
    if (!ready) out.why=msg(uiLang,'voice.noKey',{key:v.key})
    return out
  })
}

// Thai characters a dub would speak: the subtitles if made, else the clip length at the catalog's rate.
function charsFor({id,lang,track='',provider,model,from,to,range}) {
  const f = from ?? range?.from, t = to ?? range?.to
  const hasRange = typeof f==='number' && typeof t==='number' && Number.isFinite(f) && Number.isFinite(t) && f>=0 && f<t
  try {
    const subs=lang && library.readJson(library.paths({id,lang,track,provider,model:library.modelFor(provider,model)}).subs)
    if (subs && Array.isArray(subs.cues)) {
      const covered = subs.format!==2 || subs.complete===true || (hasRange && Array.isArray(subs.bounds) && Array.isArray(subs.rows) &&
        library.overlapping(subs.bounds,subs.rows,f,t).every(wi=>(subs.windows||[]).includes(subs.bounds[wi][0])))
      if (covered) {
        const cues = hasRange ? subs.cues.filter(c=>c[0]<t && c[1]>f) : subs.cues
        return cues.reduce((n,c)=>n+String(c[2]||'').length,0)
      }
    }
  } catch {}
  const meta=library.readJson(library.paths({id}).meta)
  const {clipChars}=load()
  const seconds = hasRange
    ? (meta && Number.isFinite(meta.duration) ? Math.max(0,Math.min(t,meta.duration)-f) : t-f)
    : (meta && Number.isFinite(meta.duration) ? meta.duration : 0)
  return seconds>0 ? Math.round(seconds*clipChars/900) : 0
}

module.exports={load,byId,label,readKeys,list,charsFor,keysFile}
