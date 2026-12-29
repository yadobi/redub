// Shared by worker.js (importScripts) and library.html. youtube.js keeps its own copy of the
// defaults because it is injected as a single file; queue.test.cjs checks the two match.
globalThis.REDUB_DEFAULTS = {provider:'openrouter',model:'gemini-4-neon-medium',mode:'sub',subsize:'1',subpos:'bottom',voice:'edge-premwadee',original:'duck',originalVolume:20,dubSubs:true,dubVolume:100,direct:'listen',uiLang:'auto',localVoice:''}

// Where the service lives. The only place the address is written; the settings page (options.html)
// stores the user's choice in chrome.storage.local.connection.
globalThis.REDUB_PROTOCOL = 2
globalThis.REDUB_CONNECTION = {url:'http://127.0.0.1:17342'}
// Where a new install looks for the service: this machine. Another machine is set once in the settings page.
globalThis.REDUB_FIND = [globalThis.REDUB_CONNECTION.url]

// The first address in REDUB_FIND whose service answers hello, or null.
globalThis.redubFind = async () => {
  for (const url of globalThis.REDUB_FIND) {
    try { if ((await globalThis.redubCall({action:'hello'},{url,timeout:3000}))?.protocol) return url } catch {}
  }
  return null
}

globalThis.redubConnection = async () => {
  let stored
  try { stored = (await chrome.storage.local.get('connection')).connection } catch {}
  const url = stored && typeof stored.url==='string' ? stored.url.trim() : ''
  return /^https?:\/\/[^\s/]/i.test(url) ? {...globalThis.REDUB_CONNECTION,...stored,url:url.replace(/\/+$/,'')} : {...globalThis.REDUB_CONNECTION}
}

// settings.uiLang ('auto'|'th'|'en'), read from storage each time: a worker that just woke up
// has nothing in memory. i18n.js resolves 'auto'.
globalThis.redubStoredLang = async () => {
  let s
  try { s = (await chrome.storage.local.get('settings')).settings } catch {}
  return s && typeof s.uiLang==='string' ? s.uiLang : globalThis.REDUB_DEFAULTS.uiLang
}

// POST one job to the service. Errors carry .kind: offline (no answer or timed out), forbidden
// (403: the service does not accept this address) or http (any other non-2xx, with .status).
globalThis.redubCall = async (body, {url, timeout} = {}) => {
  const base = url || (await globalThis.redubConnection()).url
  // the service answers in the interface language (uiLang, never lang: lang is the subtitle language)
  if (globalThis.redubResolveLang) body = {...body, uiLang: globalThis.redubResolveLang(await globalThis.redubStoredLang())}
  const ms = timeout ?? (['audio','background','captions'].includes(body?.action) ? 30000 : 5000)
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), ms)
  const fail = (kind,msg,status) => Object.assign(Error(msg),{kind,status})
  try {
    let r
    try {
      // X-Sabai too, for a 0.17 service that only knows the old header (drop once every service is 0.18+)
      r = await fetch(base.replace(/\/+$/,'')+'/jobs',{method:'POST',headers:{'Content-Type':'application/json','X-Redub':'1','X-Sabai':'1'},
        body:JSON.stringify(body),signal:ctl.signal})
    } catch (e) { throw fail('offline',String(e?.message || e)) }
    if (r.status===403) throw fail('forbidden','forbidden',403)
    if (!r.ok) throw fail('http','http '+r.status,r.status)
    try { return await r.json() } catch (e) { throw ctl.signal.aborted ? fail('offline','timeout') : fail('http','bad json',r.status) }
  } finally { clearTimeout(timer) }
}

// a > b for versions like 0.10.0, each part compared as a number; anything unreadable is false.
globalThis.redubNewer = (a,b) => {
  const parts = v => typeof v==='string' && /^\d+(\.\d+)*$/.test(v.trim()) ? v.trim().split('.').map(Number) : null
  const x = parts(a), y = parts(b)
  if (!x || !y) return false
  for (let i=0; i<Math.max(x.length,y.length); i++) {
    const d = (x[i] || 0)-(y[i] || 0)
    if (d) return d>0
  }
  return false
}

// What the service's `version` answer means for this copy of Redub: 'newer' (a newer extension
// is deployed), 'extension-old' / 'service-old' (the protocols differ), or null (also for an
// answer without a numeric protocol: garbage shows no banner).
globalThis.redubUpdate = version => {
  if (!version || typeof version!=='object') return null
  const theirs = version.protocol, ours = globalThis.REDUB_PROTOCOL
  if (typeof theirs!=='number' || !Number.isFinite(theirs)) return null
  if (theirs!==ours) return theirs>ours ? 'extension-old' : 'service-old'
  return globalThis.redubNewer(version.extension,chrome.runtime.getManifest().version) ? 'newer' : null
}

globalThis.REDUB_MODELS =['gemini-4-carbon-low','gemini-4-neon-low','gemini-4-neon-medium','gemini-4-neon-high']

// An OpenRouter model id the options page may store (same rule as the service's library.validOpenRouter).
globalThis.redubValidOrModel = m => typeof m==='string' && m.length<=100 && /^[a-z0-9-]+\/[\w.:-]+$/.test(m) &&
  !m.includes('__') && !m.includes('_-')

// Before v0.16 the translator default was Gemini (agy) and only a changed control was saved, so most
// installs never stored a provider. An update keeps them on Gemini; only a fresh install gets OpenRouter.
// Only an update from before 0.16 (or of unknown origin): a reload of an unpacked 0.16+ install is also 'update'.
globalThis.redubPinTranslator = async (reason, previousVersion) => {
  if (reason!=='update') return
  if (previousVersion && !globalThis.redubNewer('0.16.0',previousVersion)) return
  let stored = {}
  try { stored = (await chrome.storage.local.get('settings')).settings || {} } catch { return }
  if (stored.provider) return
  const model = globalThis.REDUB_MODELS.includes(stored.model) ? stored.model : 'gemini-4-neon-medium'
  await chrome.storage.local.set({settings:{...stored,provider:'gemini',model}})
}

// What a job from the library page or the link menu uses: the panel's latest settings, checked
// the way the panel checks them, with a model only for Gemini (like spec() in the panel).
globalThis.redubJobSettings = stored => {
  const d = globalThis.REDUB_DEFAULTS
  const s = {...d,...(stored && typeof stored==='object' ? stored : {})}
  const provider = ['openrouter','gemini','claude','local'].includes(s.provider) ? s.provider : d.provider
  const mode = s.mode==='dub' ? 'dub' : 'sub'
  // any catalog-shaped id: the service knows the list and refuses one it does not have
  const voice = typeof s.voice==='string' && /^[a-z0-9][a-z0-9.-]{0,40}$/.test(s.voice) ? s.voice : d.voice
  const out = {provider,mode,voice,direct:s.direct==='fast' ? 'fast' : 'listen'}
  if (provider==='gemini') out.model = globalThis.REDUB_MODELS.includes(s.model) ? s.model : d.model
  // the director of a paid voice uses it too, so any provider carries it
  if (globalThis.redubValidOrModel(s.orModel)) out.orModel = s.orModel
  return out
}

// One link (or a bare 11-character id) per line. Other query parameters are ignored and
// repeated ids are dropped; lines that are not a YouTube clip come back in `bad`.
globalThis.parseLinks = text => {
  const ids = [], bad = []
  const valid = id => typeof id==='string' && /^[\w-]{11}$/.test(id)
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    let id = null
    if (valid(line)) id = line
    else {
      try {
        const url = new URL(/^[a-z][\w+.-]*:\/\//i.test(line) ? line : 'https://'+line)
        const host = /^https?:$/.test(url.protocol) ? url.hostname.toLowerCase() : ''
        const parts = url.pathname.split('/').filter(Boolean)
        if (host==='youtu.be') id = parts[0]
        else if (/^((www|m|music)\.)?youtube\.com$/.test(host)) {
          if (parts[0]==='watch') id = url.searchParams.get('v')
          else if (['shorts','embed','live'].includes(parts[0])) id = parts[1]
        }
      } catch {}
    }
    if (!valid(id)) bad.push(line)
    else if (!ids.includes(id)) ids.push(id)
  }
  return {ids,bad}
}

// Piper Thai voice, at one fixed commit of its repository. Only these data files are downloaded at runtime.
globalThis.REDUB_VOICE_MODEL = {
  url:'https://huggingface.co/rhasspy/piper-voices/resolve/6992629d6fdfcf57cbf19cae34e747a532a390f6/th/th_TH/tsync2/medium/th_TH-tsync2-medium.onnx',
  onnx:{size:63221984, sha256:'9ffac13ddf0996c0016e0447c40017562221fd8ecd6f2a7682100d7b43d5aede'},
  json:{size:6013, sha256:'e0585782a8e6aa10d4ef290a8f41baf4b047feb0ff2dfda602773823142350d4'},
}

// Shared by the library and first-run page.
globalThis.REDUB_SAMPLE = '36U6Q3cP_lU'
