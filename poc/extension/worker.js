importScripts('defaults.js','i18n.js','route.js')

const validId=id=>typeof id==='string' && /^[\w-]{11}$/.test(id)
const sleep=ms=>new Promise(r=>setTimeout(r,ms))

const localDocument = 'offscreen.html'
const localUrl = () => chrome.runtime.getURL(localDocument)
const localFailure = () => ({stage:'error', pct:0, kind:'offline', failure:{code:'local-error'}})
const routeFailure = () => ({stage:'rejected',failure:{code:'local-error'}})
const sendLocal = message => chrome.runtime.sendMessage({target:'redub-local', message})
let localOpening, localClose
let localReady = false
let localRequests = 0

async function pingLocal() {
  try { return (await sendLocal({action:'ping'}))?.ready === true } catch { return false }
}

async function waitForLocal() {
  for (let i = 0; i < 100; i++) {
    if (await pingLocal()) return true
    await sleep(50)
  }
  return false
}

globalThis.redubLocalOpen = async () => {
  localRequests++
  try {
    if (localClose) await localClose
    localOpening ??= (async () => {
      if (await pingLocal()) return
      localReady = false
      const pages = await chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT'], documentUrls:[localUrl()]})
      if (pages.length) {
        if (await waitForLocal()) return
        await chrome.offscreen.closeDocument()
      }
      await chrome.offscreen.createDocument({
        url:localDocument, reasons:['WORKERS'],
        justification:redubT('local.offscreenJustification'),
      })
      if (!await waitForLocal()) throw Error('Offscreen document did not become ready')
    })().then(() => { localReady = true }).finally(() => { localOpening = null })
    await localOpening
  } finally { localRequests-- }
}

const openRouter = {origins:['https://openrouter.ai/*']}

globalThis.redubLocal = async message => {
  // The offscreen document cannot ask for permissions; a paid job without it would only fail later.
  // Without a price nothing paid starts: the engine only opens a finished dub or answers `price`.
  if (['voices','create'].includes(message?.action)) {
    const mayFetchPrices = await chrome.permissions.contains(openRouter).catch(() => false)
    if (message.action==='create' && message.provider==='openrouter' && message.acceptedUsd!==undefined && !mayFetchPrices) {
      return {stage:'error', pct:0, failure:{code:'key-permission'}}
    }
    message = {...message,mayFetchPrices}   // whatever the page said about it
  }
  localRequests++
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      // Relay immediately when possible so a click reaches the already-open document.
      if (!localReady || localClose) await redubLocalOpen()
      try {
        const answer = await sendLocal(message)
        if (answer !== undefined) {
          if (['captions','create'].includes(message?.action) && !answer.failure && !answer.kind) rememberLocalData()
          return answer
        }
      } catch {
        // A document that closed between open and send must be reopened.
      }
      localReady = false
    }
  } catch {} finally { localRequests-- }
  return localFailure()
}

// The settings page saved or removed the key. Only a document that is already there (or on its way)
// can hold a paid job, so none is opened for this message.
globalThis.redubKeyChanged = async () => {
  if (!localOpening) {
    const open = await chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT'], documentUrls:[localUrl()]})
    if (!open.length) return {ok:true}
  }
  await redubLocal({action:'key-changed'})
  return {ok:true}
}

// Whether a clip or job was ever stored on this device (storage.local.localData). While it is false,
// a watch page has nothing to look up here, and the offscreen document stays closed.
let localDataKnown = false
function rememberLocalData() {
  if (localDataKnown) return
  localDataKnown = true
  chrome.storage.local.set({localData:true}).catch(() => { localDataKnown = false })
}
async function hasLocalData() {
  const {localData} = await chrome.storage.local.get('localData')
  if (typeof localData === 'boolean') return localData
  // a copy from before this flag: look in the store itself, without opening the document
  let found
  try { found = await anyStoredClip() } catch { return true }
  found ||= localDataKnown   // a clip was stored meanwhile
  await chrome.storage.local.set({localData:found})
  return found
}
async function anyStoredClip() {
  if (!(await indexedDB.databases()).some(db => db.name === 'redub')) return false
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open('redub')
    open.onsuccess = () => resolve(open.result)
    open.onupgradeneeded = () => open.transaction.abort()
    open.onerror = () => {
      if (open.error?.name === 'AbortError') resolve(null)
      else reject(open.error)
    }
  })
  if (!db) return false
  db.onversionchange = () => db.close()
  try {
    return await new Promise((resolve, reject) => {
      const count = db.transaction('videos').objectStore('videos').count()
      count.onsuccess = () => resolve(count.result > 0)
      count.onerror = () => reject(count.error)
    })
  } finally { db.close() }
}

function watchIdFromUrl(url) {
  if (typeof url !== 'string' || !url.startsWith('https://www.youtube.com/watch?')) return null
  try {
    const id = new URL(url).searchParams.get('v')
    return validId(id) ? id : null
  } catch { return null }
}

function watchVideoId(sender) {
  return watchIdFromUrl(sender.tab?.url)
}

function fromExtensionPage(sender) {
  return sender.origin === chrome.runtime.getURL('').slice(0,-1)
}

const localVideoActions = new Set(['create','status','stop','audio','captions','library','background','separate','button-state','open-panel','played'])
const localTabActions = new Set(['voices','hello','version','queue','prepare','engine','open','use-local'])
function allowsDispatch(sender, message) {
  if (fromExtensionPage(sender)) return true
  if (sender.frameId !== 0) return false
  const video = watchVideoId(sender)
  if (!validId(video)) return false
  if (localVideoActions.has(message?.action)) return message.id === video
  if (message?.action === 'remove') {
    return message.id == null && typeof message.key === 'string' ||
      message.id === video && message.source === 'local' && message.key == null
  }
  return localTabActions.has(message?.action) && (message.id == null || message.id === video)
}

// Local panels connect using `redub-local-panel`. The worker relays their presence to
// the offscreen document, including when the panel connects before that document exists.
const localPanels = new Set()
let localKeepalive, localBridge, localBridgeRetry
let localRetryDelay = 1000
function bridgeLocalPanels() {
  if (!localPanels.size || localKeepalive || localBridge || localBridgeRetry) return
  localBridge = redubLocalOpen().then(() => {
    localRetryDelay = 1000
    if (!localPanels.size) return
    const port = chrome.runtime.connect({name:'redub-local-keepalive'})
    localKeepalive = port
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError
      if (localKeepalive !== port) return
      localKeepalive = null
      localReady = false
      bridgeLocalPanels()
    })
  }).catch(() => {
    if (!localPanels.size) return
    localBridgeRetry = setTimeout(() => {
      localBridgeRetry = null
      bridgeLocalPanels()
    }, localRetryDelay)
    localRetryDelay = Math.min(30000, localRetryDelay * 2)
  }).finally(() => { localBridge = null })
}

chrome.runtime.onConnect?.addListener(port => {
  if (port.name !== 'redub-local-panel' || port.sender?.id !== chrome.runtime.id) return
  if (!allowsDispatch(port.sender, {action:'open'})) {
    port.disconnect()
    return
  }
  localPanels.add(port)
  localRetryDelay = 1000
  clearTimeout(localBridgeRetry)
  localBridgeRetry = null
  bridgeLocalPanels()
  port.onDisconnect.addListener(() => {
    localPanels.delete(port)
    if (localPanels.size) return
    clearTimeout(localBridgeRetry)
    localBridgeRetry = null
    const keepalive = localKeepalive
    localKeepalive = null
    keepalive?.disconnect()
  })
})

chrome.runtime.onMessage.addListener((request, sender, respond) => {
  if (request?.target !== 'redub-local-worker' || request.action !== 'idle' ||
      sender.id !== chrome.runtime.id || sender.url !== localUrl() ||
      localRequests || localPanels.size || localClose) return
  localReady = false
  localClose = chrome.offscreen.closeDocument().catch(() => {}).finally(() => { localClose = null })
})

async function installed(details) {
  if (details?.reason==='update') redubPinTranslator('update',details.previousVersion)
  redubRecordUpdate(details)
  if (['install','update'].includes(details?.reason)) redubSetUp()
  makeMenus()
  if (details?.reason==='install') await openExtensionTab('welcome.html')
}
chrome.runtime.onInstalled.addListener(installed)

// Parameterised so an unpacked test can exercise migration without changing its manifest.
globalThis.redubRecordUpdate = async (details, version = '0.21.0') => {
  if (details?.reason !== 'update' || !redubNewer(version,details.previousVersion)) return
  if (!(await chrome.storage.local.get('noService')).noService) await chrome.storage.local.set({serviceKnown:true})
}

// The right-click menus, titled in the interface language: read it first (a worker that just
// woke up has none in memory), and retitle them when the settings page changes it.
async function makeMenus() {
  redubSetLang(await redubStoredLang())
  chrome.contextMenus.removeAll(()=>{
    chrome.contextMenus.create({id:'redub-link',title:redubT('menu.link'),contexts:['link'],
      targetUrlPatterns:['*://*.youtube.com/watch*','*://youtu.be/*','*://*.youtube.com/shorts/*']})
    chrome.contextMenus.create({id:'redub-library',title:redubT('menu.library'),contexts:['action']})
  })
}
chrome.storage.onChanged.addListener((changes,area)=>{
  if (area!=='local' || !changes.settings) return
  const was=changes.settings.oldValue?.uiLang, now=changes.settings.newValue?.uiLang
  if (was===now) return
  redubSetLang(now ?? globalThis.REDUB_DEFAULTS.uiLang)
  chrome.contextMenus.update('redub-link',{title:redubT('menu.link')},()=>void chrome.runtime.lastError)
  chrome.contextMenus.update('redub-library',{title:redubT('menu.library')},()=>void chrome.runtime.lastError)
})

// A panel script with the dictionary and the stored language set before it builds its text.
async function inject(target,file) {
  const uiLang=await redubStoredLang()
  await chrome.scripting.executeScript({target,files:['i18n.js']})
  await chrome.scripting.executeScript({target,func:l=>{globalThis.redubSetLang(l)},args:[uiLang]})
  await chrome.scripting.executeScript({target,files:['route.js',...(file==='youtube.js' ? ['panel-view.js'] : []),file]})
}

// With no address saved yet, remember the first service that answers.
globalThis.redubSetUp = async () => {
  const {connection,noService} = await chrome.storage.local.get(['connection','noService'])
  if (noService || connection?.url) return
  const url = await redubFind()
  if (url) await chrome.storage.local.set({serviceKnown:true,...(url!==REDUB_CONNECTION.url ? {connection:{url}} : {})})
}

chrome.contextMenus.onClicked.addListener(info=>{
  if (info.menuItemId==='redub-link') redubEnqueueLink(info.linkUrl)
  if (info.menuItemId==='redub-library') redubOpenLibrary()
})

// Flash the toolbar icon: a check for 3 s when the link is queued, ! when it is not.
let badgeTimer
async function flash(text,color,ms) {
  clearTimeout(badgeTimer)
  await chrome.action.setBadgeBackgroundColor({color})
  await chrome.action.setBadgeText({text})
  badgeTimer=setTimeout(()=>chrome.action.setBadgeText({text:''}),ms)
}

// The link menu queues the clip with the panel's latest settings. Exported for tests, which
// cannot click Chrome's own context menu.
globalThis.redubEnqueueLink=async url=>{
  try {
    const [id]=parseLinks(url).ids
    if (!id) throw Error('not a clip')
    if (await redubEngineFor()==='local') return await openVideo(id,'local')
    const {settings}=await chrome.storage.local.get('settings')
    await redubCall({action:'enqueue',id,...redubJobSettings(settings)})
    await flash('✓','#1f9d7a',3000)
  } catch {
    await flash('!','#c62828',8000)
  }
}

// One extension tab per page: focus it if it is already open.
async function openExtensionTab(page) {
  const url = chrome.runtime.getURL(page)
  const [open] = await chrome.runtime.getContexts({contextTypes:['TAB'], documentUrls:[url]})
  if (open?.tabId >= 0) {
    const tab = await chrome.tabs.update(open.tabId, {active:true})
    await chrome.windows.update(tab.windowId, {focused:true})
  } else await chrome.tabs.create({url})
}
// With a clip the page opens what is stored of it. The address stays the same: deleting and undo compare it.
globalThis.redubOpenLibrary = async id => {
  if (id) await chrome.storage.session.set({manageClip:id})
  return openExtensionTab('library.html')
}
globalThis.redubOpenOptions = () => openExtensionTab('options.html')

// Open a clip from the library with the panel. youtube.js throws when the player has no
// video yet, so wait for the tab to load and then for #movie_player video.
async function openVideo(id,source,dub,pause) {
  const tab=await chrome.tabs.create({url:'https://www.youtube.com/watch?v='+id})
  const target={tabId:tab.id}
  try {
    await new Promise(resolve=>{
      const done=()=>{chrome.tabs.onUpdated.removeListener(listen);clearTimeout(timer);resolve()}
      const listen=(tabId,change)=>{if (tabId===tab.id && change.status==='complete') done()}
      const timer=setTimeout(done,30000)
      chrome.tabs.onUpdated.addListener(listen)
      chrome.tabs.get(tab.id).then(t=>{if (t.status==='complete') done()},done)
    })
    for (const end=Date.now()+15000; Date.now()<end; await sleep(500)) {
      const [r]=await chrome.scripting.executeScript({target,func:()=>!!document.querySelector('#movie_player video')}).catch(()=>[])
      if (r?.result) break
    }
    if (['local','service'].includes(source)) {
      await chrome.scripting.executeScript({target,func:(source,dub)=>{globalThis.redubItemSource=source;globalThis.redubItemDub=dub},args:[source,dub===true]})
    }
    if (pause) await chrome.scripting.executeScript({target,func:()=>document.querySelector('#movie_player video')?.pause()})
    await inject(target,'youtube.js')
  } catch {
    await chrome.action.setBadgeText({tabId:tab.id,text:'!'}).catch(()=>{})
  }
}

// Remember each deletion before replying. Tab close/navigation commits it early, and
// a worker restart reconstructs the timers from the saved deadlines.
const DELETE_WINDOW = 8000
const deleteTimers = new Map()
let deletes = Promise.resolve()
function editDeletes(run) {
  const next = deletes.then(async () => {
    const {libraryDeletes = {}} = await chrome.storage.local.get('libraryDeletes')
    return run(libraryDeletes)
  })
  deletes = next.catch(() => {})
  return next
}

// Takes the panels in watch tabs down: every panel stops its sound, gives the video its own volume and speed
// back and removes itself. With an id only the panels that show what this device made of that clip, and with
// part, {name, voice?}, of those only the ones that show these subtitles (with this voice).
// Waits at most 1 s. Answers with the tabs whose panel was closed.
function closePanels(id, exceptTab, part) {
  return inWatchTabs(id,exceptTab,(id,part) => {
    const panel = document.getElementById('redub-youtube')
    if (!panel || id && panel.dataset.source!=='local') return false
    if (part && (panel.dataset.part!==part.name || part.voice!=null && panel.dataset.voice!==part.voice)) return false
    panel.dispatchEvent(new Event('redub-teardown'))
    return true
  },part)
}
// Answers with the tabs in which func was true.
function inWatchTabs(id, exceptTab, func, part) {
  const found = []
  const done = chrome.tabs.query({url:'https://www.youtube.com/watch?*'}).then(tabs => Promise.all(tabs
    .filter(tab => tab.id!==exceptTab && (!id || watchIdFromUrl(tab.url)===id || watchIdFromUrl(tab.pendingUrl)===id))
    .map(tab => chrome.scripting.executeScript({target:{tabId:tab.id},args:[id || null,part || null],func})
      .then(([answer]) => { if (answer?.result===true) found.push(tab.id) }).catch(() => {}))))
  return Promise.race([done.catch(() => {}),sleep(1000)]).then(() => found)
}

async function clipDeleteProblem(id) {
  const {jobs} = await redubLocal({action:'queue'})
  if (!Array.isArray(jobs)) return 'unavailable'
  if (jobs.some(job => job.id===id && job.stage!=='error')) return 'busy'
}

function scheduleDelete(id, deadline) {
  clearTimeout(deleteTimers.get(id))
  deleteTimers.set(id,setTimeout(() => finishDeletes({id}).catch(() => {}),Math.max(0,deadline-Date.now())))
}

// A panel may be open on the clip: it goes first, so nothing plays what is being deleted. A clip with a
// running or queued job is left as it is, its panel too.
async function removeClip(id, askingTab) {
  const queue = await redubLocal({action:'queue'})
  if (queue?.kind==='offline') return queue
  if (queue?.jobs?.some(job => job.id===id && job.stage!=='error')) return {failure:{code:'clip-busy'}}
  await closePanels(id,askingTab)
  const result = await redubLocal({action:'remove',id,ifIdle:true})
  await tellStored(id)
  return result
}

// A button without a panel beside it asks what there is now: the service may still have a dub.
function tellStored(id) {
  return inWatchTabs(id,null,id => { document.dispatchEvent(new CustomEvent('redub-stored',{detail:{id}})) })
}

// Deletes one voice, or without voice one set of subtitles with its voices. While a job works on these
// subtitles or waits for them nothing is touched. Panels that show the part open again on what is left, also
// when the deletion was refused after all.
async function removePart({id, name, voice}) {
  const {jobs} = await redubLocal({action:'queue'})
  if (!Array.isArray(jobs)) return {ok:false,reason:'unavailable'}
  // a job's key is id:name~voice
  if (jobs.some(job => job.stage!=='error' && job.key.startsWith(id+':'+name+'~'))) return {ok:false,reason:'busy'}
  const closed = await closePanels(id,null,{name,voice})
  const result = await redubLocal({action:'remove-part',id,name,voice})
  await Promise.race([Promise.all(closed.map(tabId => openPanelForTab(tabId,id,false,false).catch(() => {}))),sleep(1000)])
  await tellStored(id)
  if (result?.removed) return {ok:true}
  return {ok:false,reason:result?.failure?.code==='clip-busy' ? 'busy' : 'unavailable'}
}

// From the panel of the clip itself, which has asked the viewer already.
function removeFromPanel(id, tabId) {
  return editDeletes(async pending => {
    const result = await removeClip(id,tabId)
    if (result?.removed && pending[id]) {
      clearTimeout(deleteTimers.get(id))
      deleteTimers.delete(id)
      delete pending[id]
      await chrome.storage.local.set({libraryDeletes:pending})
    }
    return result
  })
}

function finishDeletes({id, closedTab, restart = false} = {}) {
  return editDeletes(async pending => {
    for (const [clip, entry] of Object.entries(pending)) {
      if (id && clip!==id) continue
      const tab = restart ? await chrome.tabs.get(entry.tabId).catch(() => null) : null
      const closed = entry.tabId===closedTab || restart && tab?.url!==chrome.runtime.getURL('library.html')
      if (!closed && entry.deadline>Date.now()) {
        scheduleDelete(clip,entry.deadline)
        continue
      }
      const result = await removeClip(clip)
      // A temporarily unavailable offscreen document can be retried without losing the request.
      if (result?.kind==='offline') {
        scheduleDelete(clip,Date.now()+2000)
        continue
      }
      clearTimeout(deleteTimers.get(clip))
      deleteTimers.delete(clip)
      delete pending[clip]
      await chrome.storage.local.set({libraryDeletes:pending})
      if (!result?.removed) {
        const reason = result?.failure?.code==='clip-busy' ? 'busy' : 'unavailable'
        chrome.runtime.sendMessage({action:'library-delete-refused',id:clip,reason}).catch(() => {})
      }
    }
  })
}

function requestDelete(id, tabId, undo) {
  return editDeletes(async pending => {
    const entry = pending[id]
    if (undo) {
      if (!entry || entry.deadline<=Date.now()) return {ok:false,reason:'expired'}
      clearTimeout(deleteTimers.get(id))
      deleteTimers.delete(id)
      delete pending[id]
    } else {
      if (entry) return {ok:true}
      const reason = await clipDeleteProblem(id)
      if (reason) return {ok:false,reason}
      const deadline = Date.now()+DELETE_WINDOW
      pending[id] = {tabId,deadline}
      scheduleDelete(id,deadline)
    }
    await chrome.storage.local.set({libraryDeletes:pending})
    if (!undo && !(await chrome.tabs.get(tabId).catch(() => null))) {
      finishDeletes({closedTab:tabId}).catch(() => {})
    }
    return {ok:true}
  })
}

if (chrome.tabs?.onRemoved) {
  chrome.tabs.onRemoved.addListener(tabId => finishDeletes({closedTab:tabId}).catch(() => {}))
  finishDeletes({restart:true}).catch(() => {})
}

// After a reload an old panel cannot talk to the extension, and it would keep a new one from opening.
globalThis.redubReload=async()=>{
  await closePanels()
  chrome.runtime.reload()
}

// Messages from the extension's own pages: the library page and the panel.
chrome.runtime.onMessage.addListener((message,sender,respond)=>{
  if (sender.id!==chrome.runtime.id) return
  if (message?.service==='redub' && message.action==='open-library') {
    redubOpenLibrary(validId(message.id) ? message.id : undefined).then(()=>respond({ok:true}),()=>respond({ok:false}))
    return true
  }
  if (message?.service==='redub' && message.action==='open-options') {
    redubOpenOptions().then(()=>respond({ok:true}),()=>respond({ok:false}))
    return true
  }
  if (message?.service==='redub' && message.action==='reload') {
    respond({ok:true})
    redubReload()
    return
  }
  if (['library-delete','library-undo','library-close'].includes(message?.action)) {
    if (!fromExtensionPage(sender) || sender.url!==chrome.runtime.getURL('library.html') ||
        !Number.isInteger(sender.tab?.id)) return
    const task = message.action==='library-close' ? finishDeletes({closedTab:sender.tab.id}) :
      validId(message.id) ? requestDelete(message.id,sender.tab.id,message.action==='library-undo') :
      Promise.resolve({ok:false})
    task.then(respond,() => respond({ok:false}))
    return true
  }
  if (message?.action==='library-remove-part') {
    if (!fromExtensionPage(sender) || sender.url!==chrome.runtime.getURL('library.html')) return
    const {id,name,voice} = message, text = value => typeof value==='string' && value!==''
    // a voice that is there but unusable must not read as "all voices"
    const task = validId(id) && text(name) && (voice===undefined || text(voice)) ?
      editDeletes(() => removePart({id,name,voice})) : Promise.resolve({ok:false,reason:'unavailable'})
    task.then(respond,() => respond({ok:false,reason:'unavailable'}))
    return true
  }
  if (message?.action==='open-video') {
    if (!validId(message.id)) return respond({ok:false})
    openVideo(message.id,message.source,message.dub,message.pause===true)
    respond({ok:true})
    return
  }
  if (message?.service==='redub' && message.action==='button-state') {
    if (!validId(message.id) || !allowsDispatch(sender, message)) {
      respond({...routeFailure(), state:'idle', pct:0})
      return
    }
    buttonState(message.id).then(respond, () => respond({state:'idle', pct:0}))
    return true
  }
  if (message?.service==='redub' && message.action==='played') {
    if (!validId(message.id) || !allowsDispatch(sender, message)) {
      respond({ok:false})
      return
    }
    recordPlayed(message.id).then(() => respond({ok:true}), () => respond({ok:false}))
    return true
  }
  if (message?.service==='redub' && message.action==='clip-lang') {
    if (!fromExtensionPage(sender) || !Number.isInteger(message.tabId) || !validId(message.id)) {
      respond({lang:null, playing:false})
      return
    }
    clipTabInfo(message.tabId, message.id).then(respond, () => respond({lang:null, playing:false}))
    return true
  }
  if (message?.service==='redub' && message.action==='open-panel') {
    if (!allowsDispatch(sender, message)) {
      respond({ok:false})
      return
    }
    if (fromExtensionPage(sender)) {
      if (!Number.isInteger(message.tabId) || !validId(message.id)) {
        respond({ok:false})
        return
      }
      openPanelForTab(message.tabId, message.id, message.start === true, true).then(ok => respond({ok}), () => respond({ok:false}))
      return true
    }
    const tabId = sender.tab?.id
    if (tabId == null) {
      respond({ok:false})
      return
    }
    openPanel(tabId, message.start === true, false).then(ok => respond({ok}), () => respond({ok:false}))
    return true
  }
})

let playedWrite = Promise.resolve()
function recordPlayed(id) {
  if (!validId(id)) return Promise.resolve()
  const next = playedWrite.then(async () => {
    const stored = (await chrome.storage.local.get('lastPlayed')).lastPlayed
    const entries = Object.entries(stored && typeof stored === 'object' ? stored : {})
      .filter(([k, v]) => validId(k) && typeof v === 'number' && Number.isFinite(v))
    const map = new Map(entries)
    map.set(id, Date.now())
    const trimmed = Object.fromEntries([...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, 50))
    await chrome.storage.local.set({lastPlayed: trimmed})
  })
  playedWrite = next.catch(() => {})
  return next
}

const SUPPORTED_LANGS = new Set(['ja', 'en', 'zh', 'ko', 'th'])
const baseLangCode = code => String(code || '').replace(/^a?\./, '').split('.')[0].split('-')[0]
async function clipTabInfo(tabId, id) {
  const tab = await chrome.tabs.get(tabId).catch(() => null)
  if (watchIdFromUrl(tab?.url) !== id) return {lang:null, playing:false}
  const [capRes, domRes] = await Promise.all([
    chrome.scripting.executeScript({target: {tabId}, world: 'MAIN', func: captions, args: ['list', '']}).catch(() => []),
    chrome.scripting.executeScript({
      target: {tabId},
      func: () => document.getElementById('redub-player-button')?.dataset.state === 'playing' ||
        !!document.getElementById('redub-youtube')?.shadowRoot?.querySelector('.card.playing'),
    }).catch(() => []),
  ])
  const raw = capRes[0]?.result
  let lang = null
  if (Array.isArray(raw) && raw.length) {
    const tracks = raw.map(t => ({...t, code: baseLangCode(t.code)}))
    const current = tracks.find(t => t.current)
    const picked = (current && SUPPORTED_LANGS.has(current.code) ? current : null) ||
      tracks.find(t => t.code === 'th') || tracks.find(t => SUPPORTED_LANGS.has(t.code))
    lang = picked?.code || null
  }
  return {lang, playing: domRes[0]?.result === true}
}

async function openPanelForTab(tabId, id, start, show) {
  const tab = await chrome.tabs.get(tabId).catch(() => null)
  if (watchIdFromUrl(tab?.url) !== id) return false
  return openPanel(tabId, start, show)
}

async function buttonState(id) {
  try {
    const {noService, serviceKnown, connection} = await chrome.storage.local.get(['noService', 'serviceKnown', 'connection'])
    const service = !noService && Boolean(serviceKnown || connection), local = await hasLocalData()
    if (!service && !local) return {state:'idle', pct:0}
    const result = await redubRoute({action:'library', id, ...(service && local ? {} : {source:service ? 'service' : 'local'})})
    const state = redubLibraryButtonState(result)
    return result.kind || result.failure || result.localFailure || result.serviceFailure ? {...state,failed:true} : state
  } catch {}
  return {state:'idle', pct:0, failed:true}
}

async function openPanel(tabId, start = false, show = false) {
  const target = {tabId}
  if (start || show) {
    await chrome.scripting.executeScript({
      target,
      args: [start === true, show === true],
      func: (s, sh) => {
        if (s) globalThis.redubStart = true
        if (sh) globalThis.redubShow = true
      },
    })
  }
  await inject(target, 'youtube.js')
  const [check] = await chrome.scripting.executeScript({
    target,
    func: () => !!document.getElementById('redub-youtube'),
  })
  if (!check?.result) return false
  await chrome.action.setBadgeText({tabId, text: ''}).catch(() => {})
  return true
}

// Read metadata in MAIN. Keep signed track URLs inside the player.
function captions(action, selected) {
  const player = document.querySelector('#movie_player')
  const list = player?.getPlayerResponse?.()?.captions?.playerCaptionsTracklistRenderer
  const tracks = list?.captionTracks || []
  const active = player?.getOption?.('captions','track')
  const thai = list?.translationLanguages?.find(l => l.languageCode === 'th')
  if (action === 'length') {   // of the clip, also while an ad plays; 0: not known
    const details = player?.getPlayerResponse?.()?.videoDetails
    return details?.videoId === new URL(location.href).searchParams.get('v') ? Number(details.lengthSeconds) || 0 : 0
  }
  if (action === 'list') return tracks.map((t,i) => ({
    id: t.vssId || String(i),
    code: t.languageCode,
    name: t.name?.simpleText || t.name?.runs?.map(r=>r.text).join('') || t.languageCode,
    auto: t.kind === 'asr',
    current: !!active?.vssId && active.vssId === t.vssId,
    translate: !!thai && t.isTranslatable
  }))
  const track = tracks.find((t,i)=>(t.vssId || String(i)) === selected)
  if (!track || !player.setOption) return false
  const translate = action === 'thai' && track.languageCode !== 'th'
  if (translate && !(thai && track.isTranslatable)) return false
  const cc = player.querySelector('.ytp-subtitles-button')
  if (cc?.getAttribute('aria-pressed') === 'false') cc.click()
  player.loadModule?.('captions')
  player.setOption('captions','track',translate ?
    {...track,translationLanguage:{languageCode:'th',languageName:'Thai'}} : track)
  return true
}

// v0.17: read the chosen track's json3 inside the page, from the player's own signed timed-text
// request (it carries the PO token), so the service needs neither yt-dlp nor a headless browser.
// Runs in MAIN world, injected alone: the strip rule is a copy of library.cjs stripJson3. Only the
// stripped JSON and the clip's title, channel and length leave the page; the URL never does.
async function captionBody(vssId, {wait=6000, step=250}={}) {
  const sleep = ms => new Promise(r => setTimeout(r, ms))
  const player = document.querySelector('#movie_player')
  const tracks = player?.getPlayerResponse?.()?.captions?.playerCaptionsTracklistRenderer?.captionTracks || []
  const track = tracks.find((t,i) => (t.vssId || String(i)) === vssId)
  if (!track || !player.setOption) return {ok:false, why:'no-track'}
  const video = new URL(location.href).searchParams.get('v')
  let name = ''
  try { name = new URL(track.baseUrl, location.href).searchParams.get('name') || '' } catch {}
  const fits = href => {
    let u
    try { u = new URL(href, location.href) } catch { return false }
    const q = u.searchParams
    return u.pathname === '/api/timedtext' && q.get('v') === video && !q.get('tlang') &&
      q.get('lang') === track.languageCode && (q.get('kind') === 'asr') === (track.kind === 'asr') &&
      (q.get('name') || '') === name
  }
  let found = null
  const seen = list => { for (const e of list) if (fits(e.name)) found = e.name }
  // the resource buffer holds 250 entries and a YouTube tab fills it; an observer still sees new ones
  let observer
  try {
    observer = new PerformanceObserver(list => seen(list.getEntries()))
    observer.observe({type:'resource', buffered:true})
  } catch {}
  try {
    seen(performance.getEntriesByType('resource'))
    if (!found) await sleep(step)
    if (!found) {
      const cc = player.querySelector('.ytp-subtitles-button')
      const wasOn = cc ? cc.getAttribute('aria-pressed') === 'true' : false
      const before = player.getOption?.('captions','track')
      try {
        // the player may not ask again for the track it already shows
        if (before?.vssId && before.vssId === track.vssId) { player.unloadModule?.('captions'); player.loadModule?.('captions') }
        // like captions(): turn CC on first, the player may not load a track while CC is off
        if (cc && !wasOn) cc.click()
        player.loadModule?.('captions')
        player.setOption('captions','track',track)
        for (let t = 0; !found && t < wait; t += step) { await sleep(step); seen(performance.getEntriesByType('resource')) }
      } finally {
        if (!wasOn) { if (cc?.getAttribute('aria-pressed') === 'true') cc.click() }
        // always put the viewer's track back: it may be the same track translated to Thai
        else if (before?.languageCode) player.setOption('captions','track',before)
      }
    }
  } finally { observer?.disconnect() }
  if (!found) return {ok:false, why:'no-request'}
  const url = new URL(found, location.href)
  url.searchParams.set('fmt','json3')
  url.searchParams.delete('tlang')
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), 15000)
  let json
  try {
    const r = await fetch(url.href, {credentials:'include', signal:ctl.signal})
    if (!r.ok) return {ok:false, why:'http-'+r.status}
    json = await r.json().catch(() => null)
  } catch { return {ok:false, why:ctl.signal.aborted ? 'timeout' : 'http-0'} }
  finally { clearTimeout(timer) }
  const num = v => typeof v === 'number' && Number.isFinite(v)
  let text = false
  const events = Array.isArray(json?.events) ? json.events.filter(e => e && typeof e === 'object').map(e => {
    const out = {}
    for (const k of ['tStartMs','dDurationMs','aAppend','wpWinPosId']) if (num(e[k])) out[k] = e[k]
    if (Array.isArray(e.segs)) {
      const segs = e.segs.filter(s => s && typeof s.utf8 === 'string').map(s => {
        if (s.utf8.trim()) text = true
        return num(s.tOffsetMs) ? {utf8:s.utf8, tOffsetMs:s.tOffsetMs} : {utf8:s.utf8}
      })
      if (segs.length) out.segs = segs
    }
    return out
  }) : []
  if (!text) return {ok:false, why:'empty'}
  const data = player.getVideoData?.() || {}
  // an ad's length is not the clip's; meta.json is written once, so leave it out rather than guess
  const seconds = player.classList?.contains('ad-showing') ? undefined : player.getDuration?.() ?? player.querySelector('video')?.duration
  return {ok:true, json:{events}, meta:{title:data.title, channel:data.author, duration:num(seconds) ? Math.ceil(seconds) : undefined}}
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.frameId !== 0 || !['list','length','source','thai','body'].includes(message?.action) ||
      !sender.tab?.url?.startsWith('https://www.youtube.com/watch?')) return
  const body = message.action === 'body'
  chrome.scripting.executeScript({
    target: {tabId: sender.tab.id}, world: 'MAIN',
    func: body ? captionBody : captions, args: body ? [message.selected || ''] : [message.action,message.selected || '']
  }).then(results => respond(results[0]?.result ?? (body ? {ok:false,why:'timeout'} : undefined)),
    () => respond(body ? {ok:false,why:'timeout'} : false))
  return true
})

chrome.runtime.onMessage.addListener((message,sender,respond)=>{
  if (message?.service !== 'redub' || !Object.hasOwn(message,'ask')) return
  const ask = message.ask
  if (sender.id !== chrome.runtime.id || typeof ask?.action !== 'string' || !allowsDispatch(sender,ask)) {
    respond(routeFailure())
    return
  }
  if (ask.action==='key-changed') {
    // allowsDispatch lets only extension pages send it
    redubKeyChanged().then(respond,()=>respond(routeFailure()))
    return true
  }
  if (ask.action==='remove' && ask.id!=null && !fromExtensionPage(sender)) {
    removeFromPanel(ask.id,sender.tab.id).then(respond,()=>respond(routeFailure()))
    return true
  }
  const options = fromExtensionPage(sender) && ['hello','version','health'].includes(ask.action) ? message.options : undefined
  redubRoute(ask,options).then(respond,()=>respond(routeFailure()))
  return true
})

// The command's tab carries its address: Redub has host access to www.youtube.com.
globalThis.redubOnCommand = async (command, tab) => {
  if (command!=='toggle-dubbing' || !tab?.url?.startsWith('https://www.youtube.com/watch?')) return
  const target={tabId:tab.id}
  try {
    const [result]=await chrome.scripting.executeScript({target,func:()=>{
      const existing=document.getElementById('redub-youtube')
      if (existing) {
        existing.dispatchEvent(new Event('redub-listen'))
        return true
      }
      globalThis.redubListen=true
      return false
    }})
    if (!result.result) await inject(target,'youtube.js')
  } catch {
    await chrome.action.setBadgeText({tabId:tab.id,text:'!'})
  }
}
chrome.commands?.onCommand.addListener(globalThis.redubOnCommand)
