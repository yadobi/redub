// Static content script on YouTube: places the Redub button in the player's right control bar
// before the CC button on /watch pages only, tracks state from redub-state events or the worker,
// and tears down cleanly if the extension context reloads.
;(() => {
  'use strict'

  const BTN_ID = 'redub-player-button'
  const STYLE_ID = 'redub-player-button-style'
  const NOTICE_ID = 'redub-player-notice'
  const VALID_STATES = new Set(['idle', 'busy', 'playing', 'ready', 'attention'])
  const SVG_NS = 'http://www.w3.org/2000/svg'
  const ICONS = {
    dub: 'M4 10v4M8 7v10M12 4v16M16 8v8M20 10v4',
    ready: 'M5 12.5l4.5 4.5L19 7.5',
    attention: 'M12 4L3 20h18L12 4zM12 10v4M12 17h.01',
  }

  let videoId = null
  let queriedId = null
  let hasStateEvent = false
  let currentState = {state: 'idle', pct: 0}
  let savedState = null
  let btn = null
  let iconPath = null
  let labelEl = null
  let barObserver = null
  let barCheckTimer = null
  let resizeObserver = null
  let observedPlayer = null
  let liveObserver = null
  let livePlayer = null
  let watchedVideo = null
  let noticeTimer = null
  let attentionTimer = null
  let opening = false
  let askTimer = null
  let unanswered = 0
  let orphaned = false

  const T = key => typeof globalThis.redubT === 'function' ? globalThis.redubT(key) : key

  function isOrphaned() {
    if (orphaned) return true
    try {
      return !chrome?.runtime?.id
    } catch {
      return true
    }
  }

  function getVideoId() {
    if (location.pathname !== '/watch') return null
    const id = new URLSearchParams(location.search).get('v')
    return typeof id === 'string' && /^[\w-]{11}$/.test(id) ? id : null
  }

  function isLive() {
    const player = document.querySelector('#movie_player')
    if (!player) return false
    if (player.classList.contains('ytp-live')) return true
    if (player.querySelector('.ytp-time-display.ytp-live, .ytp-live')) return true
    const badge = player.querySelector('.ytp-live-badge')
    if (badge && !badge.hidden && getComputedStyle(badge).display !== 'none') return true
    if (document.querySelector('ytd-watch-flexy[is-live]')) return true
    if (player.querySelector('video')?.duration === Infinity) return true
    return false
  }

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return
    const style = document.createElement('style')
    style.id = STYLE_ID
    style.textContent = `
      #${BTN_ID} {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        height: 32px;
        padding: 0 11px;
        margin: auto 4px;
        border: 0;
        border-radius: 99px;
        background: rgba(255, 255, 255, .14);
        color: #f1f1f1;
        font: 600 13px/1 "YouTube Sans", "Roboto", "Noto Sans Thai", "Thonburi", "Leelawadee UI", system-ui, sans-serif;
        font-variant-numeric: tabular-nums;
        vertical-align: middle;
        cursor: pointer;
        white-space: nowrap;
        width: auto;
        min-width: 32px;
        box-sizing: border-box;
        transition: background-color .15s ease, color .15s ease;
      }
      #${BTN_ID}:hover {
        background: rgba(255, 255, 255, .24);
      }
      #${BTN_ID}:focus-visible {
        outline: 2px solid #79e8cb;
        outline-offset: 2px;
      }
      #${BTN_ID}[data-state="playing"],
      #${BTN_ID}[data-state="ready"] {
        background: #79e8cb;
        color: #0f241f;
      }
      #${BTN_ID}[data-state="playing"]:hover,
      #${BTN_ID}[data-state="ready"]:hover {
        background: #9ff0da;
      }
      #${BTN_ID}[data-state="attention"] {
        background: rgba(255, 207, 107, .22);
        color: #ffcf6b;
      }
      #${BTN_ID} svg {
        width: 18px;
        height: 18px;
        fill: none;
        stroke: currentColor;
        stroke-width: 1.8;
        stroke-linecap: round;
        stroke-linejoin: round;
        flex: none;
      }
      #${BTN_ID}[data-compact="true"] {
        padding: 0 7px;
        gap: 0;
      }
      #${BTN_ID}[data-compact="true"] .redub-btn-label {
        display: none;
      }
      #${NOTICE_ID} {
        position: absolute;
        right: 12px;
        bottom: 58px;
        z-index: 66;
        background: rgba(28, 28, 28, .94);
        color: #f1f1f1;
        border: 1px solid rgba(255, 255, 255, .14);
        border-radius: 10px;
        padding: 8px 12px;
        font: 500 13px/1.4 "YouTube Sans", "Roboto", "Noto Sans Thai", "Thonburi", "Leelawadee UI", system-ui, sans-serif;
        box-shadow: 0 4px 16px rgba(0, 0, 0, .45);
        max-width: min(320px, calc(100% - 24px));
      }
      @media (prefers-reduced-motion: reduce) {
        #${BTN_ID} {
          transition: none;
        }
      }
    `
    ;(document.head || document.documentElement).append(style)
  }

  function createButton() {
    if (btn) return btn
    const el = document.createElement('button')
    el.type = 'button'
    el.id = BTN_ID
    el.className = 'ytp-button'
    const svg = document.createElementNS(SVG_NS, 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('aria-hidden', 'true')
    const path = document.createElementNS(SVG_NS, 'path')
    svg.append(path)
    const span = document.createElement('span')
    span.className = 'redub-btn-label'
    el.append(svg, span)
    el.addEventListener('click', onClick)
    btn = el
    iconPath = path
    labelEl = span
    return btn
  }

  function labelFor(state, pct) {
    if (state === 'busy') return pct + '%'
    if (state === 'playing') return T('btn.playing')
    if (state === 'ready') return T('btn.ready')
    if (state === 'attention') return T('btn.attention')
    return T('btn.idle')
  }

  function renderButton() {
    if (!btn || !iconPath || !labelEl) return
    const {state, pct} = currentState
    const text = labelFor(state, pct)
    btn.dataset.state = state
    iconPath.setAttribute('d', state === 'ready' ? ICONS.ready : state === 'attention' ? ICONS.attention : ICONS.dub)
    labelEl.textContent = text
    const accessible = state === 'busy' ? 'Redub: ' + T('btn.busy') : 'Redub: ' + text
    btn.setAttribute('aria-label', accessible)
    btn.setAttribute('title', 'Redub: ' + text)
  }

  function clearAttentionTimer() {
    clearTimeout(attentionTimer)
    attentionTimer = null
    savedState = null
  }

  function flashAttention() {
    if (!savedState) savedState = {...currentState}
    clearTimeout(attentionTimer)
    currentState = {state: 'attention', pct: 0}
    renderButton()
    attentionTimer = setTimeout(() => {
      attentionTimer = null
      if (!savedState || orphaned) return
      currentState = savedState
      savedState = null
      renderButton()
    }, 2500)
  }

  function updateCompact(width) {
    if (!btn) return
    if (width > 0 && width < 600) btn.dataset.compact = 'true'
    else delete btn.dataset.compact
  }

  function watchPlayerWidth() {
    const player = document.querySelector('#movie_player')
    if (!player) return
    updateCompact(player.getBoundingClientRect().width)
    if (observedPlayer === player && resizeObserver) return
    resizeObserver?.disconnect()
    observedPlayer = player
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(entries => {
        const w = entries[0]?.contentRect?.width ?? player.getBoundingClientRect().width
        updateCompact(w)
      })
      resizeObserver.observe(player)
    }
  }

  function stopBarObserver() {
    barObserver?.disconnect()
    barObserver = null
    clearTimeout(barCheckTimer)
    barCheckTimer = null
  }

  function stopLiveWatch() {
    liveObserver?.disconnect()
    liveObserver = null
    livePlayer = null
    if (watchedVideo) {
      watchedVideo.removeEventListener('loadedmetadata', onLiveCheck)
      watchedVideo.removeEventListener('durationchange', onLiveCheck)
      watchedVideo = null
    }
  }

  function watchLiveState() {
    if (orphaned) return
    const player = document.querySelector('#movie_player')
    if (player && player !== livePlayer) {
      liveObserver?.disconnect()
      livePlayer = player
      liveObserver = new MutationObserver(onLiveCheck)
      liveObserver.observe(player, {attributes: true, attributeFilter: ['class']})
    }
    const video = player?.querySelector('video') || null
    if (video !== watchedVideo) {
      if (watchedVideo) {
        watchedVideo.removeEventListener('loadedmetadata', onLiveCheck)
        watchedVideo.removeEventListener('durationchange', onLiveCheck)
      }
      watchedVideo = video
      if (watchedVideo) {
        watchedVideo.addEventListener('loadedmetadata', onLiveCheck)
        watchedVideo.addEventListener('durationchange', onLiveCheck)
      }
    }
  }

  function clearNotice() {
    clearTimeout(noticeTimer)
    noticeTimer = null
    document.getElementById(NOTICE_ID)?.remove()
  }

  function removeButton() {
    stopBarObserver()
    resizeObserver?.disconnect()
    resizeObserver = null
    observedPlayer = null
    // removed during the "needs attention" flash: the button comes back as it was before it
    if (savedState) currentState = savedState
    clearAttentionTimer()
    stopAsking()
    clearNotice()
    for (const stale of document.querySelectorAll('#' + BTN_ID)) stale.remove()
  }

  function showReloadNotice() {
    const msg = T('btn.reload')
    if (btn) {
      btn.setAttribute('aria-label', msg)
      btn.setAttribute('title', msg)
    }
    let notice = document.getElementById(NOTICE_ID)
    if (!notice) {
      notice = document.createElement('div')
      notice.id = NOTICE_ID
      notice.setAttribute('role', 'status')
      ;(document.querySelector('#movie_player') || document.body || document.documentElement).append(notice)
    }
    notice.textContent = msg
    clearTimeout(noticeTimer)
    noticeTimer = setTimeout(clearNotice, 6000)
  }

  function teardownListeners() {
    stopBarObserver()
    stopLiveWatch()
    resizeObserver?.disconnect()
    resizeObserver = null
    observedPlayer = null
    clearAttentionTimer()
    stopAsking()
    document.removeEventListener('visibilitychange', onVisible)
    document.removeEventListener('yt-navigate-finish', onNavigate)
    document.removeEventListener('yt-page-data-updated', onBarCheck)
    document.removeEventListener('redub-state', onRedubState)
    document.removeEventListener('redub-stored', onStored)
    window.removeEventListener('popstate', onNavigate)
    try { chrome.storage?.onChanged?.removeListener(onStorageChange) } catch {}
  }

  // Nobody reports the progress of a clip whose panel is not open in this tab (the page was loaded again
  // while its job ran): look again until the job is over or the panel speaks. A hidden tab waits.
  function stopAsking() {
    clearTimeout(askTimer)
    askTimer = null
  }

  function askAgain() {
    stopAsking()
    if (orphaned || hasStateEvent || !videoId || (savedState || currentState).state !== 'busy') return
    askTimer = setTimeout(() => {
      askTimer = null
      if (btn?.isConnected && !document.hidden) requestButtonState(videoId)
    }, 5000)
  }

  function onVisible() {
    if (isOrphaned()) handleOrphan(false)
    else if (!document.hidden && !askTimer) askAgain()
  }

  function handleOrphan(notify) {
    if (!orphaned) {
      orphaned = true
      teardownListeners()
    }
    if (notify) showReloadNotice()
  }

  function syncVideoId() {
    const id = getVideoId()
    if (id === videoId) return id
    videoId = id
    stopAsking()
    hasStateEvent = false
    unanswered = 0
    currentState = {state: 'idle', pct: 0}
    clearAttentionTimer()
    clearNotice()
    if (!id) queriedId = null
    return id
  }

  async function requestButtonState(id) {
    if (isOrphaned()) {
      handleOrphan(false)
      return
    }
    try {
      const res = await chrome.runtime.sendMessage({service: 'redub', action: 'button-state', id})
      if (orphaned || id !== videoId || hasStateEvent) return
      if (!res || typeof res !== 'object' || !VALID_STATES.has(res.state)) return askAgain()
      // an engine that did not answer says nothing about a job that was running; half a minute of that is enough
      if (res.failed && res.state === 'idle' && (savedState || currentState).state === 'busy' && ++unanswered < 6) return askAgain()
      unanswered = 0
      const pct = typeof res.pct === 'number' && Number.isFinite(res.pct) && res.pct >= 0 && res.pct <= 100
        ? Math.round(res.pct) : 0
      clearAttentionTimer()
      currentState = {state: res.state, pct}
      renderButton()
      askAgain()
    } catch {
      if (isOrphaned()) handleOrphan(false)
      else if (id === videoId) askAgain()
    }
  }

  function mount() {
    if (orphaned) return false
    const id = syncVideoId()
    if (!id) {
      stopLiveWatch()
      removeButton()
      return true
    }
    watchLiveState()
    if (isLive()) {
      removeButton()
      return true
    }
    const controls = document.querySelector('#movie_player .ytp-right-controls') || document.querySelector('.ytp-right-controls')
    if (!controls) return false
    stopBarObserver()
    ensureStyle()
    const el = createButton()
    for (const stale of document.querySelectorAll('#' + BTN_ID)) {
      if (stale !== el) stale.remove()
    }
    const cc = controls.querySelector('.ytp-subtitles-button')
    try {
      if (cc && cc.parentElement) {
        const parent = cc.parentElement
        if (el.parentElement !== parent || el.nextElementSibling !== cc) parent.insertBefore(el, cc)
      } else if (el.parentElement !== controls || controls.firstElementChild !== el) {
        controls.prepend(el)
      }
    } catch {
      return false
    }
    renderButton()
    watchPlayerWidth()
    if (!hasStateEvent && queriedId !== id) {
      queriedId = id
      requestButtonState(id)
    } else if (!askTimer) askAgain()
    return true
  }

  function waitForBar() {
    if (mount() || barObserver || orphaned) return
    const root = document.documentElement
    if (!root) return
    barObserver = new MutationObserver(() => {
      if (barCheckTimer || orphaned) return
      barCheckTimer = setTimeout(() => {
        barCheckTimer = null
        if (orphaned) return
        if (mount()) stopBarObserver()
      }, 150)
    })
    barObserver.observe(root, {childList: true, subtree: true})
  }

  function onLiveCheck() {
    if (isOrphaned()) {
      handleOrphan(false)
      return
    }
    if (!syncVideoId()) {
      stopLiveWatch()
      removeButton()
      return
    }
    if (isLive()) {
      removeButton()
    } else if (!btn?.isConnected) {
      waitForBar()
    }
  }

  function onNavigate() {
    if (isOrphaned()) {
      handleOrphan(false)
      return
    }
    const id = syncVideoId()
    if (!id) {
      stopLiveWatch()
      removeButton()
      return
    }
    stopBarObserver()
    waitForBar()
  }

  function onBarCheck() {
    if (isOrphaned()) {
      handleOrphan(false)
      return
    }
    const id = syncVideoId()
    if (!id) {
      stopLiveWatch()
      removeButton()
      return
    }
    if (!btn?.isConnected || isLive() || queriedId !== id) waitForBar()
  }

  // What is stored for this clip changed, and its panel is closed: the last word of that panel is old.
  function onStored(event) {
    if (event?.detail?.id !== videoId || document.getElementById('redub-youtube')) return
    hasStateEvent = false
    stopAsking()
    requestButtonState(videoId)
  }

  function onRedubState(event) {
    if (isOrphaned()) {
      handleOrphan(false)
      return
    }
    const detail = event?.detail
    if (!detail || typeof detail !== 'object') return
    if (typeof detail.id !== 'string' || detail.id !== videoId) return
    if (typeof detail.state !== 'string' || !VALID_STATES.has(detail.state)) return
    let pct = 0
    if (detail.state === 'busy') {
      if (typeof detail.pct !== 'number' || !Number.isFinite(detail.pct) || detail.pct < 0 || detail.pct > 100) return
      pct = Math.round(detail.pct)
    } else if (detail.pct !== undefined && (typeof detail.pct !== 'number' || !Number.isFinite(detail.pct) || detail.pct < 0 || detail.pct > 100)) {
      return
    }
    hasStateEvent = true
    stopAsking()
    clearAttentionTimer()
    currentState = {state: detail.state, pct}
    if (!btn?.isConnected) mount()
    renderButton()
  }

  async function onClick(event) {
    event.stopPropagation()
    if (isOrphaned()) {
      handleOrphan(true)
      return
    }
    const id = syncVideoId()
    if (!id || opening) return
    opening = true
    try {
      const res = await chrome.runtime.sendMessage({service: 'redub', action: 'open-panel', id})
      if (!orphaned && !res?.ok) flashAttention()
    } catch {
      if (isOrphaned()) handleOrphan(true)
      else flashAttention()
    } finally {
      opening = false
    }
  }

  function onStorageChange(changes, area) {
    if (isOrphaned()) {
      handleOrphan(false)
      return
    }
    if (area !== 'local' || !changes.settings) return
    const prev = changes.settings.oldValue?.uiLang
    const next = changes.settings.newValue?.uiLang
    if (prev === next) return
    if (typeof globalThis.redubSetLang === 'function') {
      globalThis.redubSetLang(next ?? 'auto')
      renderButton()
    }
  }

  function loadLanguage() {
    if (isOrphaned()) {
      handleOrphan(false)
      return
    }
    try {
      chrome.storage?.local?.get('settings').then(({settings} = {}) => {
        if (orphaned) return
        if (typeof globalThis.redubSetLang === 'function' && typeof settings?.uiLang === 'string') {
          globalThis.redubSetLang(settings.uiLang)
          renderButton()
        }
      }, () => { if (isOrphaned()) handleOrphan(false) })
    } catch {
      if (isOrphaned()) handleOrphan(false)
    }
  }

  document.addEventListener('visibilitychange', onVisible)
  document.addEventListener('yt-navigate-finish', onNavigate)
  document.addEventListener('yt-page-data-updated', onBarCheck)
  document.addEventListener('redub-state', onRedubState)
  document.addEventListener('redub-stored', onStored)
  window.addEventListener('popstate', onNavigate)
  try { chrome.storage?.onChanged?.addListener(onStorageChange) } catch {}

  loadLanguage()
  onNavigate()
})()
