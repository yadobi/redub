// Settings / onboarding: choose where the service runs, test it with `hello`, then list the
// service's readiness from `health`. A failed connect never touches the stored address.
// Everything from the service goes in through textContent.
const $ = s => document.querySelector(s)
const LOCAL = globalThis.REDUB_CONNECTION.url
const marks = {ok:'✓',missing:'✗',warn:'!',unknown:'?'}
// attempt: the last press or question; only its words are shown. storedRun: the last question to the stored
// address; its answer counts also after a press that was refused.
let attempt = 0, storedRun = 0, healthRun = 0
// What is known about the service. none: not connected. checking: an address is stored and has not answered yet.
// connected: it answered. silent: the stored address does not answer.
let service = {state:'none', url:LOCAL}

const T = (key,params) => redubT(key,params)
function make(tag,cls,text) {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text!=null) e.textContent = text
  return e
}

function say(text,kind) {
  $('#versions').hidden = true
  const r = $('#result')
  r.textContent = text
  r.className = 'result'+(kind ? ' '+kind : '')
}

function showWhere() {
  $('#remote-row').hidden = !$('#where-remote').checked
}

// The address from the form, or an error message. Trailing slashes go; only http(s).
function chosenUrl() {
  if (!$('#where-remote').checked) return {url:LOCAL}
  const raw = $('#url').value.trim() || $('#url').placeholder
  let u
  try { u = new URL(raw) } catch { return {error:T('opt.badUrl')} }
  if (!/^https?:$/.test(u.protocol) || !u.hostname) return {error:T('opt.badUrl')}
  if (u.username || u.password || u.search || u.hash) return {error:T('opt.urlExtras')}
  return {url:(u.origin+u.pathname).replace(/\/+$/,''),origin:u.origin,pattern:u.protocol+'//'+u.hostname+'/*'}
}

const NO_LOCAL = () => T('conn.noLocal')
// What went wrong, in the user's words.
function failure(e,url) {
  if (e?.kind==='forbidden') return T('conn.forbidden')
  if (e?.kind==='http' && e.status===400) return T('conn.serviceOlder')
  if (e?.kind==='http') return T('conn.httpBad',{status:e.status})
  if (url===LOCAL) return NO_LOCAL()
  return T('conn.unreachable',{url})
}

function protocolProblem(hello) {
  const theirs = Number(hello?.protocol), ours = globalThis.REDUB_PROTOCOL
  if (!Number.isFinite(theirs) || theirs<ours) return T('conn.serviceOlderExt')
  if (theirs>ours) return T('conn.extOlder')
  return null
}

// Only a service that answered is "in use", with its place chosen and its own settings below.
function paintService() {
  const {state,url} = service, connected = state==='connected'
  const text = {none:'opt.noService',connected:'opt.current',silent:'opt.silent'}[state]
  $('#where-title').textContent = T(connected ? 'opt.where' : 'opt.connectService')
  $('#current').textContent = text ? T(text,{url}) : ''
  $('#forget').hidden = state==='none'
  $('#model-panel').hidden = !connected
  if (!connected) {
    ++healthRun
    $('#service-picks').hidden = $('#health-panel').hidden = $('#versions').hidden = true
  }
}
// keep: the viewer is busy with the form, so what is chosen and typed there stays.
function setService(state,url = LOCAL,keep = false) {
  const was = service
  service = {state,url}
  if (was.state!==state || was.url!==url) {
    // the choice says where the connected service is; without one it is the viewer's to make
    if (state==='connected' ? !(keep && $('input[name=where]:checked')) : was.state==='connected') {
      $('#where-local').checked = state==='connected' && url===LOCAL
      $('#where-remote').checked = state==='connected' && url!==LOCAL
    }
    if (state!=='none' && url!==LOCAL && !keep) $('#url').value = url
    showWhere()
  }
  paintService()
}
// What storage says: a stored address is asked; nothing stored is no service.
async function readService() {
  const {noService,serviceKnown,connection} = await chrome.storage.local.get(['noService','serviceKnown','connection'])
  const stored = !noService && Boolean(serviceKnown || connection), {url} = await redubConnection()
  if (stored ? service.state!=='none' && service.url===url : service.state==='none') return stored
  ++attempt
  ++storedRun
  setService(stored ? 'checking' : 'none',url)
  if (stored) {
    say(T('opt.connecting',{url}))
    check(url,{save:false})
  } else say('')
  return stored
}

async function serviceRequest(body, options) {
  const result = await redubAsk({...body,source:'service'},options)
  if (result.kind) throw Object.assign(Error(), {kind:result.kind,status:result.status})
  return result
}

function closeConfirm() {
  $('#forget-confirm').hidden = true
  $('#forget').focus({preventScroll:true})
}
$('#forget').onclick = () => {
  $('#forget-confirm').hidden = false
  $('#forget-confirm').focus({preventScroll:true})
}
$('#forget-no').onclick = closeConfirm
$('#forget-confirm').onkeydown = event => {
  if (event.key==='Escape') closeConfirm()
}
$('#forget-yes').onclick = async () => {
  closeConfirm()
  const result = await redubAsk({action:'forget-service'}).catch(() => null)
  if (!result || result.failure || result.kind) { ++attempt; say(T('opt.forgetFailed'),'bad'); return }
  ++attempt
  ++storedRun
  setService('none')
  $('#where-local').checked = $('#where-remote').checked = false
  $('#url').value = ''
  showWhere()
  $('#where-local').focus({preventScroll:true})
  say(T('route.forgot'),'ok')
}

// Ask an address for `hello`; on success optionally store it, then load the readiness list.
async function check(url,{save}) {
  let mine = ++attempt
  const run = save ? 0 : ++storedRun
  const late = () => mine!==attempt && (save || run!==storedRun)
  let hello
  // a new address that fails leaves the stored one as it is
  const failed = text => {
    if (mine===attempt) say(text,'bad')
    if (!save) setService('silent',url,mine!==attempt)
    return false
  }
  try { hello = await serviceRequest({action:'hello'},{url}) }
  catch (e) { return !late() && failed(failure(e,url)) }
  if (late()) return false
  const problem = protocolProblem(hello)
  if (problem) return failed(problem)
  const quiet = mine!==attempt
  setService('connected',url,quiet)
  if (save) {
    ++storedRun
    await chrome.storage.local.set({connection:{url},serviceKnown:true})
    await chrome.storage.local.remove('noService')
    await chrome.storage.session.remove('useLocal')
  }
  if (quiet) mine = attempt   // a refused press said something meanwhile: its words stay
  else if (mine!==attempt) return false
  else say(T('opt.connected',{version:hello.service || '?'}),'ok')
  loadHealth(url,false)
  loadServicePicks(url,mine)
  showVersions(url,mine)
  return true
}

// Both sides under "connected": this copy of Redub and the one deployed on the service.
async function showVersions(url,mine) {
  let v
  try { v = await serviceRequest({action:'version'},{url}) } catch { return }
  if (mine!==attempt) return
  const here = chrome.runtime.getManifest().version
  $('#versions').textContent = T('opt.versions',{here,there:String(v?.extension || '?')})
    +(redubUpdate(v)==='newer' ? ' • '+T('update.newer') : '')
  $('#versions').hidden = false
  // the model the service uses when the field is empty
  if (redubValidOrModel(v?.openrouterModel)) $('#or-model').placeholder = v.openrouterModel
}

// The OpenRouter model goes in settings.orModel (the panel and library jobs send it); empty removes it.
async function storedSettings() {
  try { return (await chrome.storage.local.get('settings')).settings || {} } catch { return {} }
}
function orNote(text,kind) {
  const n = $('#or-note')
  n.textContent = text
  n.className = 'result'+(kind ? ' '+kind : '')
}
$('#or-form').addEventListener('submit',async event=>{
  event.preventDefault()
  const value = $('#or-model').value.trim()
  if (value && !redubValidOrModel(value)) { orNote(T('opt.badModel'),'bad'); return }
  const settings = await storedSettings()
  if (value) settings.orModel = value
  else delete settings.orModel
  await chrome.storage.local.set({settings})
  $('#or-model').value = value
  orNote(value ? T('opt.saved',{model:value}) : T('opt.serviceModel'),'ok')
})
storedSettings().then(s=>{ if (redubValidOrModel(s.orModel)) $('#or-model').value = s.orModel })

$('#connect-form').addEventListener('submit',async event=>{
  event.preventDefault()
  if (!$('input[name=where]:checked')) { ++attempt; say(T('opt.choose'),'bad'); $('#where-local').focus(); return }
  const chosen = chosenUrl()
  if (chosen.error) { ++attempt; say(chosen.error,'bad'); return }
  const button = $('#connect')
  button.disabled = true
  try {
    if (chosen.pattern) {
      // Nothing else is awaited before this: permissions.request needs the click's user gesture.
      // request resolves true without a dialog when the origin is already granted.
      let granted = false
      try { granted = await chrome.permissions.request({origins:[chosen.pattern]}) }
      catch (e) { console.warn('Redub: permission request failed',e) }
      if (!granted) { ++attempt; say(T('opt.noPermission',{origin:chosen.origin}),'bad'); return }
    }
    say(T('opt.connecting',{url:chosen.url}))
    if (await check(chosen.url,{save:true}) && $('#where-remote').checked) $('#url').value = chosen.url
  } finally { button.disabled = false }
})

// --- readiness -----------------------------------------------------------------------------
function row(item) {
  const state = marks[item?.state] ? item.state : 'unknown'
  const li = make('li')
  li.dataset.id = String(item?.id || '')
  li.dataset.state = state
  const mark = make('span','mark',marks[state])
  mark.setAttribute('aria-label',T('mark.'+state))
  const name = make('div','name',String(item?.label || item?.id || ''))
  if (item?.neededFor) name.append(make('small',null,T('opt.usedFor',{what:item.neededFor})))
  li.append(mark,name)
  if (item?.detail) li.append(make('div','detail',String(item.detail)))
  if (state!=='ok') {
    const fix = make('details')
    fix.append(make('summary',null,T('opt.fix')),make('code',null,String(item?.hint || T('opt.noHint'))))
    li.append(fix)
  }
  return li
}

async function loadHealth(url,fresh) {
  const mine = ++healthRun
  $('#health-panel').hidden = false
  $('#recheck').disabled = true
  $('#health-note').hidden = false
  $('#health-note').textContent = T('opt.checking')
  try {
    // each check on the service may take up to 20 s, so wait longer than a normal call
    const r = await serviceRequest({action:'health',...(fresh ? {fresh:true} : {})},{url,timeout:30000})
    if (mine!==healthRun) return
    const items = Array.isArray(r?.items) ? r.items : []
    $('#checks').replaceChildren(...items.map(row))
    const bad = items.filter(i=>i?.state!=='ok').length
    $('#health-note').textContent = bad ? T('opt.toLook',{n:bad}) : ''
    $('#health-note').hidden = !bad
  } catch (e) {
    if (mine!==healthRun) return
    $('#checks').replaceChildren()
    $('#health-note').textContent = T('opt.healthFailed',{why:failure(e,url)})
    if (e.kind==='offline') stillThere()
  } finally {
    if (mine===healthRun) $('#recheck').disabled = false
  }
}

// A connected service that stopped answering is not in use any more; one that is back is.
async function stillThere() {
  const {state,url} = service, mine = attempt, run = storedRun
  if (state==='silent') return check(url,{save:false})
  if (state!=='connected') return
  try { await serviceRequest({action:'hello'},{url}) }
  catch (e) {
    if (run!==storedRun) return
    if (mine===attempt) say(failure(e,url),'bad')
    setService('silent',url,mine!==attempt)
  }
}
document.addEventListener('visibilitychange',() => { if (!document.hidden) stillThere() })

$('#recheck').onclick = async () => loadHealth(await redubConnection().then(c=>c.url),true)

for (const radio of document.querySelectorAll('input[name=where]')) radio.onchange = () => {
  showWhere()
  if ($('#where-remote').checked) $('#url').focus()
}

// --- start: show the stored choice and test it quietly ----------------------------------------
// The interface language: the stored choice first; a change (here or in another tab) redraws the
// page and asks the service again, since the readiness words come from it.
async function useLang() {
  const s = await storedSettings()
  redubSetLang(s.uiLang ?? REDUB_DEFAULTS.uiLang)
  document.documentElement.lang = redubLang()
  redubApplyI18n(document)
  $('#about-version').textContent = T('pages.version',{version:chrome.runtime.getManifest().version})
  $('#subsize').value = ['.8','1','1.3'].includes(s.subsize) ? s.subsize : '1'
  paintStorage()
  paintKey()
  paintService()
  $('#uiLang').value = ['auto','th','en'].includes(s.uiLang) ? s.uiLang : 'auto'
}
$('#uiLang').onchange = async () => {
  const settings = await storedSettings()
  await chrome.storage.local.set({settings:{...settings,uiLang:$('#uiLang').value}})
}
let shownLang, serviceTimer
// Another page may connect or forget the service. What this page does itself is on screen by then.
chrome.storage.onChanged.addListener((changes,area)=>{
  if (area!=='local' || !['connection','noService','serviceKnown'].some(k=>changes[k])) return
  clearTimeout(serviceTimer)
  serviceTimer = setTimeout(readService,200)
})
chrome.storage.onChanged.addListener(async (changes,area)=>{
  if (area!=='local' || !changes.settings) return
  if ((changes.settings.newValue?.uiLang ?? 'auto')===shownLang) return
  await useLang(); shownLang = $('#uiLang').value
  loadVoices()
  if (service.state==='connected') check(service.url,{save:false})
  else if (service.state==='silent') stillThere()
  else say('')
})
async function saveSetting(key,value) {
  const settings = await storedSettings()
  await chrome.storage.local.set({settings:{...settings,[key]:value}})
}
$('#subsize').onchange = event => saveSetting('subsize',event.target.value)

async function loadServicePicks(url,mine) {
  const data = await serviceRequest({action:'voices'},{url}).catch(() => null)
  const stored = await storedSettings()
  if (mine===attempt && service.state==='connected') paintServicePicks(stored,data)
}
function paintServicePicks(stored,data) {
  const settings = redubJobSettings(stored)
  const labels = {openrouter:'OpenRouter',gemini:'Gemini',claude:'Claude Code',local:T('provider.local')}
  function fill(selector, choices, selected) {
    const select = $(selector)
    if (document.activeElement===select && select.options.length) return
    select.replaceChildren(...choices.map(([id,label]) => {
      const option = make('option',null,label)
      option.value = id
      return option
    }))
    select.value = selected
  }
  fill('#service-provider',Object.entries(labels),settings.provider)
  fill('#service-model',REDUB_MODELS.map(id => [id,id]),REDUB_MODELS.includes(stored.model) ? stored.model : REDUB_DEFAULTS.model)
  $('#gemini-model').hidden = settings.provider!=='gemini'
  const voices = new Map([
    ['edge-premwadee',T('voice.premwadee')],['edge-niwat',T('voice.niwat')],
    ['piper',T('pages.localVoiceName')],
  ])
  if (!voices.has(settings.voice)) voices.set(settings.voice,settings.voice)
  for (const voice of data?.voices || []) {
    if (typeof voice.id==='string' && typeof voice.label==='string') voices.set(voice.id,voice.label)
  }
  fill('#service-voice',[...voices],settings.voice)
  $('#service-direct').value = settings.direct
  if (data) $('#key-state').textContent = T(data.translators?.openrouter?.ready ? 'pages.keyReady' : 'pages.keyMissing')
  $('#service-picks').hidden = false
}
for (const [selector,key] of [['#service-provider','provider'],['#service-model','model'],['#service-voice','voice'],['#service-direct','direct']]) {
  $(selector).onchange = event => {
    if (key==='provider') $('#gemini-model').hidden = event.target.value!=='gemini'
    saveSetting(key,event.target.value)
  }
}

const local = (action,fields) => redubAsk({action,source:'local',...fields})
let usage, sampleRun = 0, sampleBusy = false, sampleAudio
function paintStorage() {
  const mb = bytes => new Intl.NumberFormat(redubLang(),{maximumFractionDigits:1}).format(bytes/1000000)
  $('#storage-voice').textContent = usage ? T('pages.storageVoice',{mb:mb(usage.model)}) : T('pages.storageLoading')
  $('#storage-clips').textContent = usage ? T('pages.storageClips',{mb:mb(usage.clips)}) : ''
  $('#delete-model').disabled = !usage?.model || sampleBusy
  $('#voice-sample').disabled = !usage || sampleBusy
  // a copy without the Thai voice part has nothing to play, and must not offer the download
  $('#voice-sample').hidden = Boolean(usage?.runtimeMissing)
  $('#no-voice').hidden = !usage?.runtimeMissing
  $('#voice-sample').textContent = T(usage?.model ? 'pages.sampleVoice' : 'pages.downloadVoice')
}
function note(selector,key) {
  const target = $(selector)
  target.textContent = key ? T(key) : ''
  target.hidden = !key
}
async function refreshUsage() {
  const result = await local('storage').catch(() => null)
  if (Number.isFinite(result?.model) && Number.isFinite(result?.clips)) usage = result
  else note('#storage-note','pages.storageFailed')
  paintStorage()
}
$('#voice-sample').onclick = async () => {
  const mine = ++sampleRun
  sampleBusy = true
  paintStorage()
  $('#cancel-sample').hidden = false
  try {
    if (!usage.model) {
      note('#sample-note','pages.voiceDownloading')
      const progress = $('#voice-progress')
      progress.value = 0
      progress.hidden = false
      let ready = await local('prepare',{lang:'th',download:true,sampleDownload:true})
      while (mine===sampleRun && !ready?.modelReady) {
        if (ready?.failure || ready?.kind || !ready) throw Error()
        if (ready.downloading===false) {
          note('#sample-note','pages.downloadStopped')
          return
        }
        progress.value = Number(ready.pct) || 0
        await new Promise(resolve => setTimeout(resolve,400))
        if (mine!==sampleRun) return
        ready = await local('prepare',{lang:'th',sampleDownload:true})
      }
    }
    if (mine!==sampleRun) return
    $('#voice-progress').hidden = true
    note('#sample-note','pages.samplePreparing')
    const result = await local('sample')
    if (mine!==sampleRun) return
    if (!result?.audio || result.mime!=='audio/wav') throw Error()
    const audio = sampleAudio = new Audio('data:audio/wav;base64,'+result.audio)
    const ended = new Promise(resolve => {
      audio.onended = audio.onpause = () => resolve(true)
      audio.onerror = () => resolve(false)
    })
    await audio.play()
    if (mine===sampleRun) note('#sample-note','pages.samplePlaying')
    // The sample is short, but keep the cancel button usable until playback ends.
    if (!await ended) throw Error()
  } catch {
    if (mine===sampleRun) note('#sample-note','pages.sampleFailed')
  } finally {
    if (mine===sampleRun) {
      sampleBusy = false
      sampleAudio = null
      $('#cancel-sample').hidden = $('#voice-progress').hidden = true
      if ($('#sample-note').textContent===T('pages.samplePlaying')) note('#sample-note')
      await refreshUsage()
    }
  }
}
$('#cancel-sample').onclick = async () => {
  ++sampleRun
  sampleAudio?.pause()
  sampleAudio = null
  sampleBusy = false
  $('#cancel-sample').hidden = $('#voice-progress').hidden = true
  note('#sample-note','pages.sampleCancelled')
  paintStorage()
  $('#voice-sample').focus({preventScroll:true})
  await local('cancel-sample-download').catch(() => {})
  refreshUsage()
}
$('#delete-model').onclick = async () => {
  $('#delete-model').disabled = true
  const result = await local('delete-model').catch(() => null)
  const key = result?.removed ? 'pages.voiceDeleted' : result?.failure?.code==='voice-busy' ?
    'pages.voiceDeleteBusy' : 'pages.deviceUnavailable'
  note('#storage-note',key)
  await refreshUsage()
}

// --- the voice for dubbing on this device ---------------------------------------------------
let voiceRun = 0
async function loadVoices() {
  const mine = ++voiceRun
  const result = await local('voices',{lang:'th',uiLang:redubLang()}).catch(() => null)
  const {localVoice = ''} = await storedSettings()
  if (mine!==voiceRun) return
  const option = (value,text,disabled) => Object.assign(make('option',null,text),{value,disabled:Boolean(disabled)})
  const better = (result?.voices || []).filter(voice => voice.free===false)
  const group = make('optgroup')
  group.label = T(better.some(voice => voice.ready) ? 'pages.voiceBetter' : 'pages.voiceBetterLocked')
  group.append(...better.map(voice => option(voice.id,String(voice.label),!voice.ready)))
  const select = $('#local-voice')
  const auto = T(better.some(voice => voice.ready) ? 'pages.voiceAutoBetter' : 'pages.voiceAutoBasic')
  select.replaceChildren(option('',auto),option('piper',T('pages.voiceBasic')),...(better.length ? [group] : []))
  select.value = localVoice
  select.disabled = false
}
$('#local-voice').onchange = event => saveSetting('localVoice',event.target.value)

// --- the OpenRouter key ----------------------------------------------------------------------
// The key itself is only in the field and in redubKey: never in a message, storage, an error or the console.
const OPENROUTER = {origins:['https://openrouter.ai/*']}
// limit: what OpenRouter says, {problem} when it cannot be read, or null while it is not known.
let keySaved = false, keyLimit = null, keyNote = null, keyBusy = false, keyRun = 0, keyCheck
// What keeps a saved key from working. A limit that merely cannot be read is not one of these.
const BROKEN = new Set(['better.savedRejected','better.needPermission'])

function paintKey() {
  $('#better-saved').hidden = !keySaved
  const broken = BROKEN.has(keyLimit?.problem)
  $('#better-saved').classList.toggle('broken',broken)
  $('#better-connected').textContent = keySaved ? T(broken ? 'better.broken' : 'better.connected') : ''
  $('#better-allow').hidden = keyLimit?.problem!=='better.needPermission'
  const usd = value => '$'+value.toFixed(2)
  const unlimited = keyLimit?.limit===null
  $('#better-limit').textContent = !keySaved || !keyLimit ? '' : keyLimit.problem ? T(keyLimit.problem) :
    unlimited ? T('better.noLimit') : keyLimit.remaining===null ? '' :
    T('better.remaining',{remaining:usd(keyLimit.remaining),limit:usd(keyLimit.limit)})
  $('#better-limit').className = 'muted'+(unlimited ? ' warn' : '')
  $('#better-note').textContent = keyNote ? T(keyNote.key) : ''
  $('#better-note').className = 'result'+(keyNote?.kind ? ' '+keyNote.kind : '')
  $('#better-save').disabled = $('#better-remove').disabled = $('#better-allow').disabled = keyBusy
}
function keySay(key,kind) {
  keyNote = {key,kind}
  paintKey()
}
// Paid work stops or may start: tell the engine (without the key) and list the voices again.
async function keyChanged() {
  await redubAsk({action:'key-changed'}).catch(() => {})
  await loadVoices()
}

$('#better-form').onsubmit = async event => {
  event.preventDefault()
  if (keyBusy) return
  const key = $('#better-key').value.trim()
  if (!/^sk-or-[\w-]{10,200}$/.test(key)) { keySay('better.badFormat','bad'); return }
  keyBusy = true
  paintKey()
  try {
    // Nothing is awaited before this: permissions.request needs the click's user gesture.
    let granted = false
    try { granted = await chrome.permissions.request(OPENROUTER) } catch {}
    if (!granted) { keySay('better.noPermission','bad'); return }
    keySay('better.checking')
    const limit = await redubOpenRouter().limits(key,{signal:AbortSignal.timeout(20000)})
    await redubKey.set(key)
    stopKeyCheck()
    $('#better-key').value = ''
    keySaved = true
    keyLimit = limit
    keySay('better.saved','ok')
    await keyChanged()
  } catch (error) {
    // a stopped check is a DOMException, whose code is a number
    keySay(error?.code==='key-bad' ? 'better.rejected' :
      String(error?.code).startsWith('key-store') ? 'better.storeFailed' : 'better.checkFailed','bad')
  } finally {
    keyBusy = false
    paintKey()
  }
}

$('#better-remove').onclick = async () => {
  if (keyBusy) return
  keyBusy = true
  paintKey()
  try {
    await redubKey.remove()
    stopKeyCheck()
    keySaved = false
    keyLimit = null
    keySay('better.removed')
  } catch {
    keySay('better.storeFailed','bad')
    return
  } finally {
    keyBusy = false
    paintKey()
  }
  $('#better-key').focus({preventScroll:true})
  await keyChanged()
}

$('#better-allow').onclick = async () => {
  if (keyBusy) return
  keyBusy = true
  paintKey()
  // Nothing is awaited before this: permissions.request needs the click's user gesture.
  let granted = false
  try { granted = await chrome.permissions.request(OPENROUTER) } catch {}
  keyBusy = false
  if (!granted) { keySay('better.notAllowed','bad'); return }
  keyNote = null
  await loadKey()
}

// Drops the answer of a limit check that is still running, and cancels its request.
function stopKeyCheck() {
  ++keyRun
  keyCheck?.abort()
}

async function loadKey() {
  stopKeyCheck()
  const mine = keyRun
  const check = keyCheck = new AbortController()
  let saved, allowed
  try {
    saved = await redubKey.ready()
    allowed = saved && await chrome.permissions.contains(OPENROUTER)
  } catch { keySay('better.storeFailed','bad'); return }
  if (mine!==keyRun) return
  keySaved = saved
  keyLimit = saved && !allowed ? {problem:'better.needPermission'} : null
  paintKey()
  if (!allowed) return
  let limit
  try {
    limit = await redubOpenRouter().limits(await redubKey.get(),{signal:check.signal})
  } catch (error) {
    limit = {problem:error?.code==='key-bad' ? 'better.savedRejected' : 'better.limitFailed'}
  }
  if (mine!==keyRun) return
  keyLimit = limit
  paintKey()
}

async function start() {
  await useLang(); shownLang = $('#uiLang').value
  $('#local-url').textContent = LOCAL
  showWhere()
  refreshUsage()
  loadVoices()
  loadKey()
  $('#advanced').open = await readService()
}
start()
