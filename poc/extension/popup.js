// Toolbar popup on every tab: current clip status + one main action, running job + waiting count,
// 3 recent clips (newest by lastPlayed or updated), and single-tab links to Library and Settings.
;(() => {
  'use strict'

  const $ = s => document.querySelector(s)
  const T = (key, params) => redubT(key, params)
  const SVG_NS = 'http://www.w3.org/2000/svg'
  const ICONS = {
    dub: 'M4 10v4M8 7v10M12 4v16M16 8v8M20 10v4',
    play: 'M8 5l11 7-11 7z',
  }
  const LANGS = new Set(['ja', 'en', 'zh', 'ko', 'th'])
  const STAGES = ['model', 'queued', 'resolve', 'probe', 'transcript', 'captions', 'translate', 'voice', 'stopping']
  const STATE_RANK = {idle: 0, attention: 1, ready: 2, busy: 3, playing: 4}

  const validId = id => typeof id === 'string' && /^[\w-]{11}$/.test(id)
  const watchIdFromUrl = url => {
    if (typeof url !== 'string' || !url.startsWith('https://www.youtube.com/watch?')) return null
    try {
      const id = new URL(url).searchParams.get('v')
      return validId(id) ? id : null
    } catch { return null }
  }
  const cleanTitle = (raw, fallback) => {
    const text = String(raw || '').replace(/^\(\d+\)\s*/, '').replace(/\s*-\s*YouTube\s*$/, '').trim()
    return text || fallback
  }
  const thumbUrl = id => 'https://i.ytimg.com/vi/' + encodeURIComponent(id) + '/mqdefault.jpg'
  const stageName = s => STAGES.includes(s) ? T('stage.' + s) : T('lib.working')

  function svgIcon(name) {
    const svg = document.createElementNS(SVG_NS, 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('aria-hidden', 'true')
    const path = document.createElementNS(SVG_NS, 'path')
    path.setAttribute('d', ICONS[name])
    svg.append(path)
    return svg
  }

  let activeTab = null
  let clipId = null
  let clipState = 'idle'
  let clipEngine = 'local'   // null: a service is known, and the engine for this clip is not yet
  let clipLang = null
  let voices = null, keyed = false, wantedVoice = ''   // voices: null until this device has answered
  let langAvailable = false
  let lastPlayed = {}
  let localVideos = []
  let serviceVideos = []
  let localJobs = []
  let serviceJobs = []
  let currentRunning = null
  let acting = false

  function mergeClipState(next) {
    if (!(next in STATE_RANK)) return
    if (STATE_RANK[next] > STATE_RANK[clipState]) {
      clipState = next
      renderPrimary()
    }
  }

  // The main button of the panel for a clip with nothing made yet: {id, label, paid}. On this device the panel's
  // own view says it; null when that is not a start but something to explain. The service has one offer.
  function offer() {
    if (clipState !== 'idle') return null
    if (clipEngine !== 'local') return {id: 'start', label: T('pv.start'), paid: false}
    // whether there is a key is not known yet; only the basic voice is offered the same way with and without one
    if (!voices && wantedVoice !== 'piper') return null
    const list = voices || [], voice = redubPanelView.localVoice(list, wantedVoice)
    const facts = redubPanelView.localFacts({voices: list, voice, keyed, wanted: wantedVoice})
    const {primary, button} = redubPanelView({engine: 'local', stage: 'idle', ...facts})
    return primary && button.state === 'idle' ? {id: primary.id, label: primary.label, paid: facts.paid} : null
  }

  function renderPrimary() {
    const btn = $('#primary-action')
    if (!clipId) {
      $('#watch-view').hidden = true
      $('#other-view').hidden = false
      btn.replaceChildren(T('popup.openYouTube'))
      return
    }
    $('#watch-view').hidden = false
    $('#other-view').hidden = true
    const next = offer()
    if (clipState === 'ready') btn.replaceChildren(svgIcon('play'), T('pv.play'))
    else if (next) btn.replaceChildren(...(next.id === 'start' ? [svgIcon('dub')] : []), next.label)
    else btn.replaceChildren(T('popup.openPanel'))
  }

  function renderRunning() {
    const all = [...localJobs, ...serviceJobs].filter(j => j && validId(j.id) && !['idle', 'ready', 'error'].includes(j.stage))
    const section = $('#running-section')
    if (!all.length) {
      currentRunning = null
      section.hidden = true
      return
    }
    const active = all.find(j => j.stage !== 'queued') || all[0]
    currentRunning = active
    const waiting = all.length - 1
    $('#running-thumb').src = thumbUrl(active.id)
    $('#running-title').textContent = active.title || active.id
    const pct = Number.isFinite(Number(active.pct)) ? Math.max(0, Math.min(100, Math.round(Number(active.pct)))) : 0
    $('#running-state').textContent = active.stage === 'queued' ? stageName('queued') : stageName(active.stage) + ' · ' + pct + '%'
    $('#running-bar').style.width = (active.stage === 'queued' ? 0 : pct) + '%'
    const waitEl = $('#waiting-count')
    waitEl.hidden = waiting <= 0
    if (waiting > 0) waitEl.textContent = T('popup.waitingCount', {n: waiting})
    section.hidden = false
  }

  function renderRecent() {
    const byId = new Map()
    for (const [source, list] of [['local', localVideos], ['service', serviceVideos]]) {
      for (const v of list) {
        if (!v || !validId(v.id)) continue
        const items = Array.isArray(v.items) ? v.items : []
        const prev = byId.get(v.id)
        const updatedMs = Date.parse(v.updated) || 0
        const voice = redubHasVoice(items)
        if (!prev) {
          byId.set(v.id, {id: v.id, title: v.title || null, updatedMs, voice, source})
        } else {
          if (!prev.title && v.title) prev.title = v.title
          if (updatedMs > prev.updatedMs) prev.updatedMs = updatedMs
          if (voice && !prev.voice) { prev.voice = true; prev.source = source }
        }
      }
    }
    const sorted = [...byId.values()].map(v => {
      const playedMs = typeof lastPlayed[v.id] === 'number' && Number.isFinite(lastPlayed[v.id]) ? lastPlayed[v.id] : 0
      return {...v, sortAt: Math.max(playedMs, v.updatedMs)}
    }).sort((a, b) => b.sortAt - a.sortAt).slice(0, 3)

    const section = $('#recent-section')
    const list = $('#recent-list')
    if (!sorted.length) {
      section.hidden = true
      list.replaceChildren()
      return
    }
    list.replaceChildren(...sorted.map(v => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'item'
      const img = document.createElement('img')
      img.className = 'thumb'
      img.alt = ''
      img.loading = 'lazy'
      img.src = thumbUrl(v.id)
      const body = document.createElement('div')
      body.className = 'item-body'
      const title = document.createElement('strong')
      title.className = 'item-title'
      title.textContent = v.title || v.id
      const meta = document.createElement('span')
      meta.className = 'mu'
      meta.textContent = v.voice ? T('btn.ready') : T('lib.modeSub')
      body.append(title, meta)
      btn.append(img, body)
      btn.onclick = async () => {
        if (acting) return
        acting = true
        await chrome.runtime.sendMessage({action: 'open-video', id: v.id, source: v.source, dub: v.voice}).catch(() => {})
        window.close()
      }
      return btn
    }))
    section.hidden = false

    // If the active watch tab had no title yet, fill it from library metadata.
    if (clipId && byId.has(clipId) && byId.get(clipId).title && $('#clip-title').textContent === clipId) {
      $('#clip-title').textContent = byId.get(clipId).title
    }
  }

  function openActivePanel(start) {
    const errEl = $('#popup-error')
    errEl.hidden = true
    chrome.runtime.sendMessage({
      service: 'redub',
      action: 'open-panel',
      id: clipId,
      tabId: activeTab?.id,
      start,
    }).then(res => {
      if (res?.ok) {
        window.close()
      } else {
        acting = false
        errEl.textContent = T('popup.openFailed')
        errEl.hidden = false
      }
    }, () => {
      acting = false
      errEl.textContent = T('popup.openFailed')
      errEl.hidden = false
    })
  }

  $('#primary-action').onclick = () => {
    if (acting) return
    acting = true
    if (!clipId) {
      chrome.tabs.create({url: 'https://www.youtube.com/'}).then(() => window.close(), () => window.close())
      return
    }
    const next = offer()
    const langKnown = LANGS.has(clipLang)
    // what costs money starts in the panel, where its price is
    const starting = next && !next.paid && langKnown
    const shouldStart = clipState === 'ready' || Boolean(starting)
    const modelReady = voices?.find(v => v.id === 'piper')?.ready
    // Synchronously in the click gesture (before any await): create the translator for the clip's
    // language when the local engine will translate it, and release the session once created.
    if (starting && clipEngine === 'local' && clipLang !== 'th' &&
        (next.id === 'subs' || modelReady !== false) && !langAvailable && typeof globalThis.Translator?.create === 'function') {
      try {
        const created = globalThis.Translator.create({sourceLanguage: clipLang, targetLanguage: 'th'})
        Promise.resolve(created).then(t => t?.destroy?.(), () => {})
      } catch {}
    }
    openActivePanel(shouldStart)
  }

  $('#running-item').onclick = () => {
    if (acting || !currentRunning) return
    acting = true
    if (currentRunning.id === clipId && Number.isInteger(activeTab?.id)) {
      openActivePanel(false)
      return
    }
    chrome.runtime.sendMessage({
      action: 'open-video',
      id: currentRunning.id,
      source: currentRunning.source,
      dub: currentRunning.mode !== 'sub',
    }).catch(() => {}).finally(() => window.close())
  }

  $('#open-library').onclick = () => {
    if (acting) return
    acting = true
    chrome.runtime.sendMessage({service: 'redub', action: 'open-library'}).catch(() => {}).finally(() => window.close())
  }

  $('#open-settings').onclick = () => {
    if (acting) return
    acting = true
    chrome.runtime.sendMessage({service: 'redub', action: 'open-options'}).catch(() => {}).finally(() => window.close())
  }

  async function init() {
    const [tabs, stored] = await Promise.all([
      chrome.tabs.query({active: true, currentWindow: true}).catch(() => []),
      chrome.storage.local.get(['settings', 'lastPlayed', 'noService', 'serviceKnown', 'connection']).catch(() => ({})),
    ])
    redubSetLang(stored.settings?.uiLang ?? REDUB_DEFAULTS.uiLang)
    document.documentElement.lang = redubLang()
    redubApplyI18n(document)

    activeTab = Array.isArray(tabs) ? tabs[0] || null : null
    clipId = watchIdFromUrl(activeTab?.url)
    lastPlayed = stored.lastPlayed && typeof stored.lastPlayed === 'object' ? stored.lastPlayed : {}

    if (clipId) {
      $('#clip-thumb').src = thumbUrl(clipId)
      $('#clip-title').textContent = cleanTitle(activeTab?.title, clipId)
    }
    const tryService = !stored.noService
    wantedVoice = stored.settings?.localVoice ?? REDUB_DEFAULTS.localVoice
    if (tryService && (stored.serviceKnown || stored.connection)) clipEngine = null
    renderPrimary()

    // Local queries answer immediately; service queries run in parallel so an asleep service never slows the popup.
    // Without sizes: reading them walks every stored sound, and nothing here shows them.
    redubAsk({action: 'videos', source: 'local', sizes: false}).then(res => {
      if (Array.isArray(res?.videos)) { localVideos = res.videos; renderRecent() }
    }, () => {})

    redubAsk({action: 'queue', source: 'local'}).then(res => {
      if (Array.isArray(res?.jobs)) { localJobs = res.jobs; renderRunning() }
    }, () => {})

    if (tryService) {
      redubAsk({action: 'videos', source: 'service'}).then(res => {
        if (Array.isArray(res?.videos)) { serviceVideos = res.videos; renderRecent() }
      }, () => {})
      redubAsk({action: 'queue', source: 'service'}).then(res => {
        if (Array.isArray(res?.jobs)) { serviceJobs = res.jobs; renderRunning() }
      }, () => {})
    }

    if (!clipId) return

    redubAsk({action: 'library', id: clipId, source: 'local', sizes: false}).then(res => {
      if (res && typeof res === 'object') mergeClipState(redubLibraryButtonState(res).state)
    }, () => {})

    redubAsk({action: 'voices', id: clipId, source: 'local'}).then(res => {
      if (!Array.isArray(res?.voices)) return
      voices = res.voices
      keyed = res.translators?.openrouter?.ready === true
      renderPrimary()
    }, () => {})

    if (Number.isInteger(activeTab?.id)) {
      chrome.runtime.sendMessage({service: 'redub', action: 'clip-lang', id: clipId, tabId: activeTab.id}).then(res => {
        if (res?.playing === true) mergeClipState('playing')
        if (LANGS.has(res?.lang)) {
          clipLang = res.lang
          $('#primary-action').dataset.lang = clipLang
          if (clipLang !== 'th' && typeof globalThis.Translator?.availability === 'function') {
            globalThis.Translator.availability({sourceLanguage: clipLang, targetLanguage: 'th'})
              .then(av => { langAvailable = av === 'available' }, () => {})
          }
        }
        $('#primary-action').dataset.langChecked = 'true'
      }, () => { $('#primary-action').dataset.langChecked = 'true' })
    }

    if (tryService && (stored.serviceKnown || stored.connection)) {
      redubAsk({action: 'engine', id: clipId}).then(res => {
        if (res?.engine) clipEngine = res.engine
        renderPrimary()
      }, () => {})
      chrome.runtime.sendMessage({service: 'redub', action: 'button-state', id: clipId}).then(res => {
        if (res?.state) mergeClipState(res.state)
      }, () => {})
    }
  }

  init()
})()
