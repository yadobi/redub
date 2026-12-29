// The worker decides where a request goes. Pages use the same message envelope.
globalThis.redubAsk = (ask, options) => chrome.runtime.sendMessage({service:'redub',ask,options})

globalThis.redubHasVoice = items => Array.isArray(items) &&
  items.some(item => item?.voices?.length || item?.partialVoices?.length || item?.rangeVoices?.length)

globalThis.redubLibraryButtonState = result => {
  const jobs = Array.isArray(result?.jobs) ? result.jobs : []
  const active = jobs.find(j => j && !['idle', 'ready', 'error'].includes(j.stage))
  if (active) {
    const pct = Number.isFinite(active.pct) ? Math.max(0, Math.min(100, Math.round(active.pct))) : 0
    return {state:'busy', pct}
  }
  if (globalThis.redubHasVoice(result?.items)) return {state:'ready', pct:0}
  if (jobs.some(j => j?.stage === 'error')) return {state:'attention', pct:0}
  return {state:'idle', pct:0}
}

// This script can be injected more than once into the same watch tab.
;(function () {
  if (typeof importScripts !== 'function') return

  async function probeEngine() {
    const {useLocal} = await chrome.storage.session.get('useLocal')
    if (useLocal) return {engine:'local'}
    const {noService, serviceKnown, connection} = await chrome.storage.local.get(['noService','serviceKnown','connection'])
    if (noService) return {engine:'local'}
    let kind = 'offline'
    try {
      if ((await redubCall({action:'hello'}))?.protocol) {
        await chrome.storage.local.set({serviceKnown:true})
        return {engine:'service'}
      }
    } catch (error) { kind = error.kind || 'http' }
    return serviceKnown || connection ? {engine:'ask',kind} : {engine:'local'}
  }

  globalThis.redubEngineFor = async () => (await probeEngine()).engine

  globalThis.redubUseLocal = on => chrome.storage.session.set({useLocal:on === true})
  globalThis.redubForgetService = async () => {
    await chrome.storage.local.set({noService:true})
    await chrome.storage.local.remove(['connection','serviceKnown'])
    await chrome.storage.session.remove('useLocal')
  }

  const serviceOnly = new Set(['background','separate','health','enqueue'])
  const engineNames = new Set(['service','local','ask'])

  async function askEngine(source, message, options) {
    // Keep source provenance out of the engine's request. Its status source describes the captions.
    const {source: ignoredSource, engine: ignoredEngine, ...body} = message
    if (source === 'local') {
      const {source: captionSource, ...result} = await redubLocal(body)
      return {...result,...(result.kind==='offline' ? {stage:'offline'} : {}),captionSource,engine:source,source}
    }
    try {
      const {source: captionSource, ...result} = await redubCall(body,options)
      if (message.action === 'version') result.update = redubUpdate(result)
      return {...result,captionSource,engine:source,source}
    } catch (error) {
      return {stage:error.kind === 'offline' ? 'offline' : 'rejected',kind:error.kind || 'http',...(error.status ? {status:error.status} : {}),engine:source,source}
    }
  }

  const listFields = {library:['items','jobs'],videos:['videos'],queue:['jobs','background']}
  async function listLocal(message) {
    let timer
    const unavailable = {source:'local',kind:'offline'}
    try {
      return await Promise.race([
        askEngine('local',message),
        new Promise(resolve => { timer = setTimeout(()=>resolve(unavailable),2000) }),
      ])
    } catch { return unavailable }
    finally { clearTimeout(timer) }
  }

  const withSource = (entry, source) => ({
    ...entry,source,...(Array.isArray(entry.items) ? {items:entry.items.map(item=>withSource(item,source))} : {}),
  })

  globalThis.redubRoute = async (message, options) => {
    const {action,source} = message
    if (action === 'engine') return probeEngine()
    if (action === 'use-local') {
      await redubUseLocal(message.on)
      return {engine:message.on ? 'local' : await redubEngineFor()}
    }
    if (action === 'forget-service') {
      await redubForgetService()
      return {engine:'local'}
    }
    if (action === 'open') {
      try { await redubLocalOpen(); return {ready:true,engine:'local',source:'local'} }
      catch { return {...localFailure(),engine:'local',source:'local'} }
    }
    if (source != null && !['service','local'].includes(source)) return {stage:'rejected',failure:{code:'local-error'}}
    const fields = listFields[action]
    if (fields && !source) {
      const {noService,serviceKnown,connection} = await chrome.storage.local.get(['noService','serviceKnown','connection'])
      const [service, local] = await Promise.all([
        noService ? null : askEngine('service',message), listLocal(message),
      ])
      const serviceData = service?.kind ? null : service
      const merged = {...serviceData,engine:message.engine ?? (serviceData ? 'service' : 'local'),
        source:null,serviceFailure:(serviceKnown || connection) ? service?.kind : undefined,serviceStatus:service?.status,
        localFailure:local.kind || (local.stage==='error' ? local.failure?.code || 'local-error' : undefined)}
      for (const field of fields) merged[field] = [service,local].flatMap(result =>
        Array.isArray(result?.[field]) ? result[field].map(item=>withSource(item,result.source)) : [])
      return merged
    }
    if (serviceOnly.has(action) && source === 'local') return {stage:'unsupported',engine:'local',source}
    const preferred = source ?? (serviceOnly.has(action) ? 'service' : message.engine)
    const {engine,kind} = engineNames.has(preferred) ? {engine:preferred} : await probeEngine()
    if (engine === 'ask') return {stage:kind && kind!=='offline' ? 'rejected' : 'offline',kind,engine,source:null}
    const result = await askEngine(engine,message,options)
    for (const field of fields || []) {
      if (Array.isArray(result[field])) result[field] = result[field].map(item=>withSource(item,engine))
    }
    return result
  }
})()
