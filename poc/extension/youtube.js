;(() => {
  // text comes from i18n.js and the states from panel-view.js (both injected first); the language is
  // set again from settings once they load
  const ask = globalThis.redubAsk || (ask => chrome.runtime.sendMessage({service:'redub',ask}))
  const T = (key, params) => globalThis.redubT(key, params)
  const listenNow=globalThis.redubListen===true
  delete globalThis.redubListen
  // the button or the toolbar menu asked for a start: the main button is pressed once its state is known
  let startQueued = globalThis.redubStart===true
  delete globalThis.redubStart
  const showNow = globalThis.redubShow===true
  delete globalThis.redubShow
  let itemSource = globalThis.redubItemSource
  delete globalThis.redubItemSource
  const itemDub = globalThis.redubItemDub
  delete globalThis.redubItemDub
  const id = 'redub-youtube'
  const old = document.getElementById(id)
  if (old) return old.dispatchEvent(new Event(startQueued ? 'redub-start' : showNow ? 'redub-show' : 'toggle-panel'))
  const player = document.querySelector('#movie_player')
  const video = player?.querySelector('video')
  if (!video) throw Error('YouTube player unavailable')
  const key = () => new URL(location.href).searchParams.get('v')
  // same rule as defaults.js redubValidOrModel (this file is injected alone)
  const redubOrModel = m => typeof m==='string' && m.length<=100 && /^[a-z0-9-]+\/[\w.:-]+$/.test(m) && !m.includes('__') && !m.includes('_-')
  const videoId = key()

  // Subtitle layer lives outside the panel, so hiding the panel never hides the subtitles.
  const subsHost = document.createElement('div')
  subsHost.id = 'redub-subs'
  subsHost.style.cssText = 'position:absolute;left:0;right:0;z-index:60;pointer-events:none;display:flex;justify-content:center'
  player.append(subsHost)
  const subsRoot = subsHost.attachShadow({mode:'open'})
  subsRoot.innerHTML = `<style>
    p{margin:0;max-width:88%;text-align:center;line-height:1.4;color:#fff;
      font-family:"Noto Sans Thai","Sarabun","Thonburi","Leelawadee UI",sans-serif;font-weight:500}
    span{background:#000000b8;border-radius:.2em;padding:.06em .45em;box-decoration-break:clone;
      -webkit-box-decoration-break:clone;text-shadow:0 1px 2px #000}
    p:empty{display:none}
  </style><p></p>`
  const subsLine = subsRoot.querySelector('p')

  // Buffering overlay lives outside the panel, so it remains visible when the panel is hidden.
  const waitHost = document.createElement('div')
  waitHost.id = 'redub-wait'
  waitHost.hidden = true
  waitHost.style.cssText = 'position:absolute;inset:0;z-index:62;pointer-events:none;display:grid;place-items:center'
  player.append(waitHost)
  const waitRoot = waitHost.attachShadow({mode:'open'})
  waitRoot.innerHTML = `<style>
    :host([hidden]){display:none!important}
    .pill{background:rgba(15,15,15,.84);color:#f1f1f1;border-radius:24px;padding:10px 20px;
      font:500 15px/1.4 "YouTube Sans","Roboto","Noto Sans Thai","Thonburi","Leelawadee UI",system-ui,sans-serif;
      box-shadow:0 4px 20px #0008;display:flex;align-items:center;gap:10px}
    .spin{width:16px;height:16px;border-radius:50%;border:2px solid rgba(255,255,255,.25);border-top-color:#79e8cb;
      animation:spin .8s linear infinite;flex:none}
    @media(prefers-reduced-motion:reduce){.spin{animation:none}}
    .pill button{pointer-events:auto;color:inherit;background:transparent;border:0;text-decoration:underline;cursor:pointer;font:inherit}
    @keyframes spin{to{transform:rotate(360deg)}}
  </style><div class="pill" role="status"><span class="spin"></span><span id="msg"></span><button type="button"></button></div>`
  const waitMsg = waitRoot.querySelector('#msg')

  for (const event of ['click','dblclick','keydown','pointerdown']) waitHost.addEventListener(event,e => e.stopPropagation())

  // Timeline strip over/just above YouTube's progress bar (fallback: player bottom).
  const stripHost = document.createElement('div')
  stripHost.id = 'redub-strip'
  stripHost.hidden = true
  stripHost.style.cssText = 'position:absolute;z-index:61;pointer-events:none;box-sizing:border-box;height:6px'
  player.append(stripHost)
  const stripRoot = stripHost.attachShadow({mode:'open'})
  stripRoot.innerHTML = `<style>
    :host([hidden]){display:none!important}
    .track{position:relative;width:100%;height:6px;pointer-events:none}
    .cov{position:absolute;top:0;bottom:0;background:#3fb950;border-radius:1px;pointer-events:none}
    .doing{position:absolute;top:0;bottom:0;background:repeating-linear-gradient(-45deg,#d29922 0 4px,#8a6514 4px 8px);border-radius:1px;pointer-events:none}
    .range-box{position:absolute;top:-1px;bottom:-1px;border:1.5px solid #58a6ff;background:rgba(88,166,255,.18);border-radius:2px;box-sizing:border-box;pointer-events:none}
    .handle{position:absolute;top:-5px;width:12px;height:16px;margin-left:-6px;border-radius:3px;background:#58a6ff;border:1.5px solid #fff;box-sizing:border-box;pointer-events:auto;cursor:ew-resize;box-shadow:0 1px 4px #0008}
    .handle:hover,.handle.active{background:#79c0ff}
  </style><div class="track"></div>`
  const stripTrack = stripRoot.querySelector('.track')

  const host = document.createElement('div')
  host.id = id
  host.style.cssText = 'position:absolute;bottom:62px;right:12px;z-index:65;width:min(320px,calc(100% - 24px));display:flex;flex-direction:column'
  if (listenNow) host.hidden=true
  player.append(host)
  const root = host.attachShadow({mode:'open'})
  // Line icons, one stroke family (no text glyphs standing in for icons).
  const ICON = {
    dub:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 10v4"/></svg>',
    lib:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h4v14H4zM10 5h4v14h-4zM16.5 5.5l3.5 1-3.5 13-3.4-1"/></svg>',
    x:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    chev:'<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
    back:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>',
    ck:'<svg class="ck" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  }
  root.innerHTML = `<style>
    :host{--menu:rgba(28,28,28,.94);--hover:rgba(255,255,255,.1);--line:rgba(255,255,255,.12);--text:#f1f1f1;--dim:#b8b8b8;--faint:#9a9a9a;
      --accent:#79e8cb;--accent-ink:#0f241f;--accent-deep:#2f6f60;--warn:#ffcf6b;--bad:#ff8f87;
      --font:"YouTube Sans","Roboto","Noto Sans Thai","Thonburi","Leelawadee UI",system-ui,sans-serif}
    *{box-sizing:border-box}
    :host([hidden]),[hidden]{display:none!important}
    .card{background:var(--menu);border-radius:12px;box-shadow:0 8px 24px #0007;color:var(--text);font:14px/1.5 var(--font);
      white-space:normal;min-height:0;display:flex;flex-direction:column;overflow:hidden}
    h3,p{margin:0}
    button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;text-align:left}
    button:disabled{cursor:default}
    :focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
    svg{fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;flex:none}
    .top{display:flex;align-items:center;gap:8px;padding:10px 10px 4px 16px;flex:none;font-weight:600}
    .top svg{width:20px;height:20px}
    .top .brand{flex:1}
    .icon{width:32px;height:32px;border-radius:8px;display:grid;place-items:center;flex:none}
    .icon:hover,.row:hover:not(:disabled){background:var(--hover)}
    .main{display:flex;flex-direction:column;min-height:0;flex:0 1 auto}
    .in-menu .main,.in-menu .top,.menu{display:none} .in-menu .menu{display:flex}
    .view{min-height:0;overflow:auto;overscroll-behavior:contain;padding:2px 16px 0}
    #view-title{font-size:16px;font-weight:600;line-height:1.4}
    #view-detail,#message{color:var(--dim)}
    #message:empty,#view-detail:empty{display:none}
    #message{color:var(--warn)}
    #view-progress{display:block;width:100%;height:6px;margin:12px 0 8px;appearance:none;border:0;border-radius:9px;overflow:hidden;background:rgba(255,255,255,.14)}
    #view-progress::-webkit-progress-bar{background:none}
    #view-progress::-webkit-progress-value{background:var(--accent);transition:width .25s ease-out}
    .seg{display:grid;grid-template-columns:1fr 1fr;background:rgba(255,255,255,.08);border-radius:10px;padding:3px;margin-top:10px}
    .seg button{min-height:34px;padding:0 4px;border-radius:8px;font-size:13px;text-align:center}
    .seg [aria-pressed=true]{background:#f1f1f1;color:#1c1c1c;font-weight:600}
    .actions{flex:none;padding:0 16px 12px}
    .go{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;min-height:44px;margin-top:12px;padding:4px 14px;
      border-radius:99px;background:var(--accent);color:var(--accent-ink);font-weight:700;text-align:center}
    .go:hover:not(:disabled){background:#9ff0da}
    .go:disabled{background:rgba(255,255,255,.12);color:var(--dim)}
    .go svg{width:20px;height:20px}
    .quiet,.go.calm{display:block;width:100%;min-height:40px;margin-top:4px;padding:4px 8px;border-radius:99px;background:none;
      color:var(--accent);font-size:14px;font-weight:600;text-align:center}
    .quiet:hover:not(:disabled),.go.calm:hover:not(:disabled){background:var(--hover)}
    .quiet:disabled,.go.calm:disabled{color:var(--faint);background:none}
    .price{white-space:nowrap}
    #price-note{margin-top:4px;text-align:center;font-size:12.5px;color:var(--warn)}
    #price-note:empty{display:none}
    .row{display:flex;width:100%;align-items:center;gap:10px;min-height:40px;padding:0 10px 0 16px}
    .row .k{flex:1 0 auto}
    .row .v{color:var(--dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
    .row .chev{width:18px;height:18px;stroke:var(--dim)}
    #tune{width:calc(100% + 32px);margin:4px -16px -4px}
    .note{margin-top:8px;padding:7px 10px;border-radius:8px;background:rgba(255,207,107,.1);color:var(--warn);font-size:13px}
    .note button,.link{color:var(--text);font-weight:500;text-decoration:underline;text-underline-offset:3px;min-height:24px}
    #repair{display:block}
    details{margin-top:8px;color:var(--dim);font-size:13px}
    summary{cursor:pointer;min-height:28px}
    #detail{font:12px/1.4 ui-monospace,monospace;color:var(--dim);overflow-wrap:anywhere;white-space:pre-wrap;user-select:text}
    #technical .link{margin-right:14px}

    .picker{margin-top:10px;padding:8px 10px;border-radius:10px;background:rgba(255,255,255,.06)}
    .picker-row{display:flex;align-items:center;gap:8px}
    .picker-lbl,.dash,#range-hint{color:var(--dim)}
    .time-in{width:76px;height:32px;padding:0 6px;border-radius:8px;border:1px solid var(--line);background:rgba(0,0,0,.35);color:var(--text);font:500 14px/1 var(--font);font-variant-numeric:tabular-nums;text-align:center}
    .time-in.bad{border-color:var(--bad)}
    .menu{flex-direction:column;min-height:0;flex:0 1 auto}
    .back{flex:none;display:flex;align-items:center;gap:6px;height:44px;padding:0 10px;font-weight:600;width:100%}
    .back svg{width:20px;height:20px;stroke-width:2}
    .menu-body{overflow:auto;overscroll-behavior:contain;min-height:0;padding:0 0 8px}
    .group{padding:8px 16px 2px;font-size:12.5px;color:var(--faint)}
    .opt{display:flex;align-items:center;width:100%;min-height:40px;padding:4px 16px 4px 10px;gap:6px}
    .opt:hover:not([aria-disabled=true]){background:var(--hover)}
    .opt .ck{width:24px;height:20px;stroke-width:2.2}
    .opt[aria-checked=false] .ck{visibility:hidden}
    .opt .k{flex:1}
    .opt .v{color:var(--dim);font-size:12.5px;font-variant-numeric:tabular-nums;white-space:nowrap}
    .opt[aria-disabled=true]{color:var(--faint);cursor:default}
    .opt .why{display:block;font-size:12px;line-height:1.35}
    .note-line{padding:4px 16px 6px;font-size:13px;color:var(--faint)}
    .range{display:flex;align-items:center;gap:10px;min-height:40px}
    .menu .range{padding:0 16px}
    .range .k{flex:0 0 96px;white-space:nowrap}
    .range .v{width:42px;text-align:right;color:var(--dim);font-variant-numeric:tabular-nums}
    input[type=range]{flex:1;min-width:0;height:24px;margin:0;background:none;appearance:none;cursor:pointer;--fill:50%}
    input[type=range]::-webkit-slider-runnable-track{height:4px;border-radius:2px;background:linear-gradient(90deg,var(--accent) var(--fill),rgba(255,255,255,.25) var(--fill))}
    input[type=range]::-webkit-slider-thumb{appearance:none;width:15px;height:15px;border-radius:50%;background:#fff;margin-top:-5.5px}
    .switch{display:flex;width:100%;align-items:center;min-height:40px}
    .switch .k{flex:1}
    .sw{width:38px;height:22px;border-radius:99px;background:#666;position:relative;flex:none}
    .sw::after{content:"";position:absolute;width:16px;height:16px;border-radius:50%;background:#fff;left:3px;top:3px;transition:left .15s}
    [aria-checked=true] .sw{background:#2ba583} [aria-checked=true] .sw::after{left:19px}
    .store{display:none}
    @media(prefers-reduced-motion:reduce){*,*::after,::-webkit-progress-value{transition:none!important}}
  </style><section class="card" aria-label="Redub">
  <div class="top">${ICON.dub}<span class="brand"></span>
    <button class="icon" id="library" data-i18n-title="panel.libraryTitle" data-i18n-aria-label="panel.library">${ICON.lib}</button>
    <button class="icon" id="close" data-i18n-title="pv.hide" data-i18n-aria-label="pv.hide">${ICON.x}</button>
  </div>
  <div class="main">
    <div class="view">
      <h3 id="view-title" role="status"></h3>
      <div id="play-controls" hidden>
        <label class="range"><span class="k" data-i18n="pv.dubVolume"></span><input id="dub-volume" type="range" min="0" max="200" step="10" value="100"><span class="v">100%</span></label>
        <label class="range" id="original-row"><span class="k" data-i18n="pv.originalVolume"></span><input id="original-volume" type="range" min="0" max="100" step="5" value="20"><span class="v">20%</span></label>
        <button class="switch" id="dub-subs" role="switch" aria-checked="true"><span class="k" data-i18n="pv.subSwitch"></span><span class="sw"></span></button>
      </div>
      <progress id="view-progress" max="100" aria-hidden="true" hidden></progress>
      <p id="view-detail"></p>
      <p id="message" role="status"></p>
      <div class="seg" hidden><button id="range-here"></button><button id="range-whole"></button></div>
      <div id="range-picker" class="picker" hidden>
        <div class="picker-row">
          <span class="picker-lbl" data-i18n="range.label"></span>
          <input id="range-from" class="time-in" type="text" inputmode="numeric" spellcheck="false" data-i18n-aria-label="range.start">
          <span class="dash">–</span>
          <input id="range-to" class="time-in" type="text" inputmode="numeric" spellcheck="false" data-i18n-aria-label="range.end">
        </div>
        <span id="range-hint"></span>
      </div>
      <div id="fb" class="note" hidden><span id="fbtext"></span><button id="repair" hidden></button></div>
      <p id="update" class="note" role="status" hidden></p>
      <details id="technical" hidden><summary data-i18n="pv.details"></summary><p id="detail"></p>
        <button id="copy-detail" class="link" data-i18n="pv.copy"></button><button id="settings" class="link" data-i18n="pv.settings" hidden></button></details>
    </div>
    <div class="actions"><button id="generate" class="go" disabled></button><div id="secondary"></div>
      <p id="price-note" role="status"></p>
      <button class="row" id="tune" hidden><span class="k" data-i18n="pv.tune"></span><span class="v" data-i18n="pv.tuneValue"></span>${ICON.chev}</button></div>
  </div>
  <div class="menu"><button class="back" id="back">${ICON.back}<span class="title"></span></button><div class="menu-body" role="menu"></div></div>
  <div class="store" aria-hidden="true">
    <select id="track"></select>
    <select id="provider"><option value="openrouter">OpenRouter</option><option value="gemini">Gemini</option><option value="claude">Claude Code</option><option value="local" data-i18n="provider.local"></option></select>
    <select id="model"><option value="gemini-4-carbon-low" data-i18n="model.fastest"></option><option value="gemini-4-neon-low" data-i18n="model.fast"></option><option value="gemini-4-neon-medium" selected data-i18n="model.balanced"></option><option value="gemini-4-neon-high" data-i18n="model.thorough"></option></select>
    <select id="voice"><option value="edge-premwadee" data-i18n="voice.premwadeeLabel"></option><option value="edge-niwat" data-i18n="voice.niwatLabel"></option><option value="piper" data-i18n="voice.piperLabel"></option></select>
    <select id="direct"><option value="listen" data-i18n="direct.listen"></option><option value="fast" data-i18n="direct.fast"></option></select>
    <select id="original"><option value="duck" data-i18n="original.duck"></option><option value="mute" data-i18n="original.mute"></option><option value="music" disabled data-i18n="original.music"></option></select>
    <select id="subsize"><option value=".8" data-i18n="subsize.small"></option><option value="1" selected data-i18n="subsize.medium"></option><option value="1.3" data-i18n="subsize.large"></option></select>
    <select id="subpos"><option value="bottom" data-i18n="subpos.bottom"></option><option value="top" data-i18n="subpos.top"></option></select>
  </div></section>`
  const el = selector => root.querySelector(selector)
  globalThis.redubApplyI18n(root)
  const card = el('.card')
  const select = el('#track')
  const audio = new Audio()
  audio.preservesPitch = true
  // starting: the play() call still waiting to begin. Until it settles, or stopAudio() drops it,
  // sync() starts and seeks nothing.
  let clipSpeed = 1, starting = null, nextSeek = 0
  function stopAudio() { starting = null; audio.pause() }
  // the dub goes through a gain node (0-200 %), so its media must be CORS-clean
  audio.crossOrigin = 'anonymous'
  const bgAudio = new Audio()
  let wantThai, request = 0
  const events = new AbortController()
  // speeds: how many times too long each row's clip is for its time. Only the engine on this device sends them.
  let speeds = {}
  let cues = [], current = -1, currentRow = -1, pendingRow = -1, dubActive = false, frame, until = 0, failed = false
  let lang = 'ja'
  const provider = el('#provider')
  const modelSelect = el('#model')
  // A model's plain name is its option text (Fastest / Fast / Balanced / Thorough).
  const modelName = m => [...modelSelect.options].find(o=>o.value===m)?.text || String(m).replace(/^gemini-4-/,'')
  const LANG = new Set(['ja','en','zh','ko','th'])
  const trackName = t => t.name + (t.auto ? ' · '+T('panel.auto') : '')
  const short = text => String(text||'').split('•').pop().replace(/\(.*?\)/g,'').trim()
  const setText = (node,text) => { if (node.textContent!==text) node.textContent=text }
  // Values on the rows under "ปรับแต่ง", read from the stored controls.
  const rowValues = {
    voice:() => activeSource()==='local' && localVoice==='piper' ? T('pv.basicVoice') : short(el('#voice').selectedOptions[0]?.text),
    track:() => {
      const shown = pinned ? tracks.find(t=>t.id===pinned.track && t.code===pinned.lang) : tracks[select.selectedIndex]
      const code = shown?.code || (pinned ? pinned.lang : lang)
      return LANG.has(code) ? T('lang.'+code)+(shown?.auto ? ' · '+T('panel.auto') : '') : (shown?.name || code)
    },
    translate:() => {
      const who = spec().provider
      return lang==='th' ? T('panel.noTranslate') : who==='chrome' ? T('pv.auto') : who==='gemini' ? 'Gemini · '+modelName(modelSelect.value)
        : who==='openrouter' ? 'OpenRouter'+(orShown() ? ' · '+orShown().split('/').pop() : '') : provider.selectedOptions[0]?.text || who
    },
    subs:() => el('#subsize').selectedOptions[0]?.text+' · '+el('#subpos').selectedOptions[0]?.text,
    original:() => el('#original').selectedOptions[0]?.text || '',
    direct:() => el('#direct').selectedOptions[0]?.text || '',
  }
  function syncRows() {
    for (const node of el('.menu-body').querySelectorAll('[data-menu]')) {
      const value = node.querySelector('.v'), text = rowValues[node.dataset.menu]?.()
      if (text!==undefined && value.textContent!==text) value.textContent = value.title = text
    }
  }
  const generate = el('#generate')
  const progress = el('#view-progress')
  let settings = {}, pinned = null, libraryLoaded = false, tracks = [], poll, generation=0, generated, loading=false, disconnected=false, finding='', findTimer
  let userChose = false
  // voice, provider, model, mode: chosen by the user in this panel. A late answer about the library never replaces them.
  let chosen = {}
  let engine, engineFailure, engineSelection = 0, choosingLocal = false, jobSource
  let localPort, localOpen, localReady = false, localRetry
  const activeSource = () => jobSource || pinned?.source || itemSource || engine
  const localUnavailable = () => activeSource()==='local' && !localReady
  async function openLocal(source = activeSource()) {
    if (source!=='local' || !host.isConnected) return
    if (localOpen) return localOpen
    if (!localPort) {
      const port = chrome.runtime.connect({name:'redub-local-panel'})
      localPort = port
      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError
        if (port!==localPort) return
        localPort = null
        localOpen = null
        localReady = false
        if (activeSource()==='local' && host.isConnected) {
          label()
          localRetry = setTimeout(async () => {
            await openLocal()
            if (host.isConnected && activeSource()==='local') refresh('status',undefined,{poll:true})
          },1000)
        }
      })
    }
    const port = localPort
    const opening = ask({action:'open',id:videoId}).then(result => {
      if (port===localPort) localReady = result?.ready === true
    },()=>{}).finally(()=>{ if (localOpen===opening) localOpen = null })
    localOpen = opening
    return opening
  }
  async function selectEngine() {
    if (choosingLocal) return
    const selection = ++engineSelection
    const result = await ask({action:'engine',id:videoId}).catch(()=>null)
    if (selection!==engineSelection || !host.isConnected) return
    engine = result?.engine || 'ask'
    engineFailure = result?.kind
    await openLocal()
  }
  let subsReady = false, jobBusy = false, jobStage = 'idle', jobRange = null, jobDoing = null, jobCovered = [], jobPct = 0, jobReplacing = false, jobComplete, jobSkipped = 0
  let wantPlay = false, skipWait = false, skipGap = false
  let waiting = false, redubPaused = false, userPaused = false, pausingByRedub = false, resumingByRedub = false
  let pickerOpen = false, pickerBlank = false, pickerFrom = 0, pickerTo = 540
  let draggingHandle = null, lastStripKey = '', voiceReq = 0, voiceTimer = null
  // During an ad the video element holds the ad: its time and length are not the clip's. statedLength
  // comes from the player response; clipAt is where the clip was last seen (undefined: not yet).
  let statedLength = 0, clipAt, heldStart = null
  const inAd = () => player.classList.contains('ad-showing')
  // The class and the ad's own media do not change in the same moment. A length that never fits is not an ad.
  let lengthFits = false, adSeen = 0
  function adLoaded() {
    if (!statedLength || !Number.isFinite(video.duration)) return false
    const fits = Math.abs(video.duration-statedLength)<=2
    if (fits) lengthFits = true
    return !fits && (lengthFits || Date.now()-adSeen<3000)
  }
  // A length that is not the stated one may be an ad's whose class is late, or still to go. It counts as
  // the clip's once it has stayed for three seconds without an ad.
  let seenLength, seenSince = 0
  function lengthSettled() {
    const now = inAd() ? NaN : video.duration
    if (!(Math.abs(now-seenLength)<=2)) { seenLength = now; seenSince = Date.now() }
    return Number.isFinite(now) && Date.now()-seenSince>=3000
  }
  function clipLoaded() {
    const settled = lengthSettled()
    return !inAd() && !adLoaded() && Number.isFinite(video.duration) &&
      (settled || statedLength>0 && Math.abs(video.duration-statedLength)<=2)
  }
  const clipLength = () => clipLoaded() ? video.duration : statedLength || NaN
  const isLive = () => !inAd() && !statedLength && video.duration===Infinity
  function clipTime() {
    if (clipLoaded() || !inAd() && video.duration===Infinity) clipAt = video.currentTime
    // nothing loaded and no ad (autoplay is off): the clip will start where its address says
    return clipAt ?? (inAd() || adSeen || Number.isFinite(video.duration) ? undefined : video.currentTime || addressTime())
  }
  // The page may state the length later than the panel opens.
  let lengthAsked = 0
  function askLength() {
    if (statedLength || Date.now()-lengthAsked<1000) return
    lengthAsked = Date.now()
    chrome.runtime.sendMessage({action:'length'}).then(length => {
      if (host.isConnected && key()===videoId) statedLength ||= Number(length) || 0
    },()=>{})
  }
  function addressTime() {
    const t = new URLSearchParams(location.search).get('t') || '', [,h,m,s] = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(t) || []
    return (h || 0)*3600+(m || 0)*60+Number(s || 0)
  }
  // Without a length nobody knows whether the clip is long. A long clip is dubbed from where it stands;
  // while an ad is loaded that may not be known.
  const clockMissing = () => Number.isNaN(clipLength()) || isLongClip() && clipTime()===undefined
  const clipBack = () => !inAd() && !adLoaded() && (!adSeen || video.readyState>0)
  const isLongClip = () => Number.isFinite(clipLength()) && clipLength() >= 600
  const rowOf = (c, i) => Number.isInteger(c?.[3]) ? c[3] : i
  const fmtTime = globalThis.redubPanelView.clock
  function parseTime(str) {
    const s = String(str || '').trim()
    let m = /^(\d+):([0-5]\d)$/.exec(s)
    if (m) return Number(m[1]) * 60 + Number(m[2])
    m = /^(\d+):([0-5]\d):([0-5]\d)$/.exec(s)
    if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
    return NaN
  }
  function initPickerAt(time) {
    const {from, to} = globalThis.redubPanelView.range(time, clipLength() || 0)
    pickerFrom = from
    pickerTo = to
    el('#range-from').value = fmtTime(from)
    el('#range-to').value = fmtTime(to)
  }
  function pickedRange() {
    const from = parseTime(el('#range-from').value)
    const to = parseTime(el('#range-to').value)
    const dur = clipLength()
    const valid = Number.isFinite(from) && Number.isFinite(to) && from >= 0 && to > from && Number.isFinite(dur) && to <= dur
    return {from, to, valid}
  }
  const rangeAlreadyCovered = (from, to) => jobCovered.some(([a, b]) => a <= from && b >= to)
  function scheduleVoices(ms = 180) {
    clearTimeout(voiceTimer)
    voiceTimer = setTimeout(() => { voiceTimer = null; loadVoices() }, ms)
  }
  function layoutStrip() {
    const dur = clipLength()
    const activeRange = jobBusy ? jobRange : (pickerOpen ? pickedRange() : jobRange)
    const hasRange = activeRange && (activeRange.valid !== false) && Number.isFinite(activeRange.from) && Number.isFinite(activeRange.to) && activeRange.to > activeRange.from
    const hasContent = pickerOpen || jobCovered.length > 0 || !!jobDoing || hasRange
    if (!Number.isFinite(dur) || dur <= 0 || !hasContent || player.classList.contains('ytp-autohide')) {
      stripHost.hidden = true
      return
    }
    stripHost.hidden = false
    const pRect = player.getBoundingClientRect()
    const bar = player.querySelector('.ytp-progress-bar')
    const bRect = bar?.getBoundingClientRect()
    if (bRect && bRect.width > 0) {
      stripHost.style.left = (bRect.left - pRect.left) + 'px'
      stripHost.style.width = bRect.width + 'px'
      stripHost.style.right = ''
      stripHost.style.top = Math.max(0, bRect.top - pRect.top - 7) + 'px'
      stripHost.style.bottom = ''
    } else {
      stripHost.style.left = '12px'
      stripHost.style.right = '12px'
      stripHost.style.width = ''
      stripHost.style.top = ''
      stripHost.style.bottom = '12px'
    }
  }
  function renderStrip() {
    layoutStrip()
    if (draggingHandle) return
    const dur = clipLength()
    if (!Number.isFinite(dur) || dur <= 0) {
      if (lastStripKey !== '') { stripTrack.replaceChildren(); lastStripKey = '' }
      return
    }
    const pr = pickerOpen ? pickedRange() : null
    const rangeBox = jobBusy ? jobRange : (pr?.valid ? {from: pr.from, to: pr.to} : jobRange)
    const showHandles = pickerOpen && !jobBusy && pr?.valid
    const key = JSON.stringify([Math.round(dur), jobCovered, jobDoing, rangeBox, showHandles])
    if (key === lastStripKey) return
    lastStripKey = key
    const pctOf = t => (Math.max(0, Math.min(dur, t)) / dur * 100) + '%'
    const nodes = []
    for (const [a, b] of jobCovered) {
      if (!(b > a)) continue
      const d = document.createElement('div')
      d.className = 'cov'
      d.style.left = pctOf(a)
      d.style.width = ((Math.min(dur, b) - Math.max(0, a)) / dur * 100) + '%'
      nodes.push(d)
    }
    if (jobDoing && jobDoing.to > jobDoing.from) {
      const d = document.createElement('div')
      d.className = 'doing'
      d.style.left = pctOf(jobDoing.from)
      d.style.width = ((Math.min(dur, jobDoing.to) - Math.max(0, jobDoing.from)) / dur * 100) + '%'
      nodes.push(d)
    }
    if (rangeBox && rangeBox.to > rangeBox.from) {
      const d = document.createElement('div')
      d.className = 'range-box'
      d.style.left = pctOf(rangeBox.from)
      d.style.width = ((Math.min(dur, rangeBox.to) - Math.max(0, rangeBox.from)) / dur * 100) + '%'
      nodes.push(d)
    }
    if (showHandles) {
      for (const side of ['start', 'end']) {
        const h = document.createElement('div')
        h.className = 'handle ' + side
        h.dataset.side = side
        h.style.left = pctOf(side === 'start' ? rangeBox.from : rangeBox.to)
        nodes.push(h)
      }
    }
    stripTrack.replaceChildren(...nodes)
  }
  const pickedInvalid = () => pickerOpen && !pickedRange().valid
  function syncPicker() {
    if (pickerOpen && (jobBusy || disconnected || finding)) pickerOpen = false
    el('#range-picker').hidden = !pickerOpen
    if (pickerOpen) {
      const {from, to, valid} = pickedRange()
      if (valid) { pickerFrom = from; pickerTo = to }
      el('#range-from').classList.toggle('bad', !valid)
      el('#range-to').classList.toggle('bad', !valid)
      setText(el('#range-hint'), valid ? T('pv.minutes', {min:Math.max(1, Math.round((to - from) / 60))}) : T('pv.badRange'))
    }
    renderStrip()
    label()
  }
  stripTrack.addEventListener('pointerdown', e => {
    const side = e.target?.dataset?.side
    if (!side || !pickerOpen || jobBusy) return
    e.preventDefault()
    e.stopPropagation()
    draggingHandle = side
    e.target.classList.add('active')
    e.target.setPointerCapture?.(e.pointerId)
  }, {signal: events.signal})
  stripTrack.addEventListener('click', e => { if (e.target?.dataset?.side) e.stopPropagation() }, {signal: events.signal})
  stripTrack.addEventListener('pointermove', e => {
    if (!draggingHandle) return
    const dur = clipLength()
    if (!Number.isFinite(dur) || dur <= 0) return
    const rect = stripTrack.getBoundingClientRect()
    if (!rect.width) return
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    const maxSec = Math.floor(dur)
    const sec = Math.round(ratio * dur)
    if (draggingHandle === 'start') {
      pickerFrom = Math.max(0, Math.min(sec, Math.max(0, pickerTo - 1)))
      el('#range-from').value = fmtTime(pickerFrom)
    } else {
      pickerTo = Math.min(maxSec, Math.max(sec, Math.min(maxSec, pickerFrom + 1)))
      el('#range-to').value = fmtTime(pickerTo)
    }
    const pctOf = t => (Math.max(0, Math.min(dur, t)) / dur * 100) + '%'
    const rb = stripTrack.querySelector('.range-box')
    if (rb) { rb.style.left = pctOf(pickerFrom); rb.style.width = ((pickerTo - pickerFrom) / dur * 100) + '%' }
    const hs = stripTrack.querySelector('.handle.start'), he = stripTrack.querySelector('.handle.end')
    if (hs) hs.style.left = pctOf(pickerFrom)
    if (he) he.style.left = pctOf(pickerTo)
    syncPicker()
  }, {signal: events.signal})
  for (const ev of ['pointerup', 'pointercancel']) {
    stripTrack.addEventListener(ev, e => {
      if (!draggingHandle) return
      draggingHandle = null
      e.target?.classList?.remove('active')
      lastStripKey = ''
      renderStrip()
      scheduleVoices(0)
    }, {signal: events.signal})
  }
  const rangeBounds = () => {
    const dur = clipLength() > 0 ? clipLength() : Infinity
    return jobRange ? {from: jobRange.from, to: jobRange.to} : {from: 0, to: dur}
  }
  const inJobRange = time => {
    const {from, to} = rangeBounds()
    return time >= from && time < to
  }
  const spanAt = time => jobCovered.find(([a, b]) => time >= a && time < b) || null
  const readyToResume = time => {
    const span = spanAt(time)
    if (!span) return false
    const {to} = rangeBounds()
    return span[1] >= time + 3 || span[1] >= to - 0.5
  }
  const cueInRange = (c, r) => !r || (c[1] > r.from && c[0] < r.to)
  function enterWait() {
    if (waiting) return
    waiting = true
    redubPaused = true
    userPaused = false
    stopAudio()
    restoreRate()
    bgAudio.pause()
    if (!video.paused) {
      pausingByRedub = true
      video.pause()
      setTimeout(() => { pausingByRedub = false }, 200)
    }
    waitMsg.textContent = T('dub.waiting')
    waitOriginal.textContent = T('pv.waitOriginal')
    waitHost.hidden = false
    label()
  }
  function clearWait() {
    if (!waiting && waitHost.hidden) return
    waiting = false
    redubPaused = false
    waitHost.hidden = true
    label()
  }
  // Ends the wait, and starts the video again unless the user paused it.
  function resumeWait() {
    const shouldPlay = redubPaused && !userPaused && video.paused
    clearWait()
    if (shouldPlay) { resumingByRedub = true; video.play().catch(()=>{ resumingByRedub = false }) }
  }
  let generatedSubs = null, subCues = null, subsOn = false, autoShow = false, shown = ''
  const clips = new Map()
  let loads = 0   // the last sound asked for: an earlier answer is not played
  // Vocal-free background from Demucs: bg is the service's state, bgUrl the assembled object URL.
  let bg = {state:'none',pct:0}, bgUrl = null, bgLoading = null, bgPoll, requesting = false, bgFails = 0, bgMsg = ''
  // 'dub', or 'sub' after "Thai subtitles only"
  let kind = 'dub'
  const mode = () => kind
  // '.en-US' / 'a.en' / 'en-US' → 'en', the language Redub works in
  const baseCode = code => String(code || '').replace(/^a?\./,'').split('.')[0].split('-')[0]
  function spec() {
    const chosen = tracks[select.selectedIndex]
    const track = pinned ? pinned.track : chosen?.code===lang ? chosen.id : ''
    const local = activeSource()==='local'
    const chosenProvider = local ? localProvider() : lang==='th' ? 'local' : provider.value
    // the model only means something for Gemini; the service rejects a Gemini model for others.
    // OpenRouter: a library item keeps its model; otherwise the service resolves it (orModel first).
    const orModel = chosenProvider==='openrouter' && (local ? own?.provider : pinned?.provider)==='openrouter' && (local ? own : pinned).model
    return {id:videoId,lang:pinned?pinned.lang:lang,provider:chosenProvider,
      engine,...(activeSource()!=='ask' && activeSource() ? {source:activeSource()} : {}),
      ...(chosenProvider==='gemini'?{model:modelSelect.value}:{}),...(orModel?{model:orModel}:{}),
      ...(!local && redubOrModel(settings.orModel)?{orModel:settings.orModel}:{}),
      track,mode:mode(),voice:voiceId(),direct:el('#direct').value}
  }
  // the OpenRouter model shown in the panel: the library item's, else the options page's (the service's otherwise)
  function orShown() {
    if (activeSource()==='local') return own?.model || ''
    if (pinned?.provider==='openrouter' && pinned.model) return pinned.model
    return redubOrModel(settings.orModel) ? settings.orModel : ''
  }
  // --- this device: two pairs, Chrome with the basic voice and OpenRouter with a Gemini one ---
  // own: what the item or job this panel opened on is made of: its translator, model and voice.
  // pairHeld: a job runs or lines are here, so the translator, and a dub's voice, stay what they are made with.
  let own = null, pairHeld = false, localVoice = 'piper', localSubs = 'chrome'
  const voiceId = () => activeSource()==='local' ? localVoice : el('#voice').value
  // The stored subtitles and the voice this panel shows and plays, named as local/engine.js names them (subsName).
  function shownPart() {
    if (activeSource()!=='local') return {part:'',voice:''}
    const {lang,track,provider,model=provider==='openrouter' ? translatorModel : 'chrome',mode,voice} = spec()
    return {part:[lang,track || '_',provider,String(model).replace(/\//g,'__').replace(/:/g,'_-')].join('~'),voice:mode==='dub' ? voice : ''}
  }
  const localProvider = () => mode()==='sub' ? localSubs : localVoice==='piper' ? 'chrome' : 'openrouter'
  const keySaved = () => voicesFrom==='local' && translatorInfo.openrouter?.ready===true
  // The subtitles the next press would show are stored already. After a refused price nobody knows.
  function subsStored() {
    const range = nextRange()
    return failure?.code!=='price' && (jobComplete===true || subsReady || !!range && rangeAlreadyCovered(range.from,range.to))
  }
  const thaiClip = () => (pinned ? pinned.lang : lang)==='th'
  // Which translator "subtitles only" uses: what is stored or begun, else the one of the chosen pair.
  // A Thai clip has nothing to translate, so nothing to pay for.
  function nextSubs() {
    if (subsStored()) return localProvider()
    if (thaiClip()) return 'chrome'
    return own?.provider!=='chrome' && localVoice!=='piper' && keySaved() ? 'openrouter' : 'chrome'
  }
  // The voice for this clip: its own, else the chosen one, else the first better voice, else the basic one.
  // The choice of a better voice without a key is kept for when a key returns.
  function chooseLocal() {
    if (pairHeld && mode()==='dub') return
    localVoice = globalThis.redubPanelView.localVoice(voicesFrom==='local' ? [...voiceInfo.values()] : [],settings.localVoice,own?.voice)
    if (!pairHeld) localSubs = own?.provider || nextSubs()
  }
  const localFacts = () => globalThis.redubPanelView.localFacts({voices:voicesFrom==='local' ? [...voiceInfo.values()] : [],
    voice:localVoice,keyed:keySaved(),wanted:settings.localVoice,own:own?.voice})
  function pickLocal(voice) {
    own = null
    pairHeld = false
    localVoice = voice
    localSubs = nextSubs()
  }
  // Sends the last request as it was: "ลองอีกครั้ง", and the main button after a refused price.
  const repeats = action => action==='retry' || view?.name==='repriced' && view.primary?.id===action
  // What a press on this button asks for, beside the voice and the translator: act() sends it and partsOf() prices it.
  function jobOf(action) {
    if (repeats(action)) return lastRequest()
    if (action==='retrySkipped') return {retrySkipped:true}
    const range = action==='continue' ? goOnRange() : nextRange()
    const force = action==='resub' || action!=='subs' && forced(range)
    return {...(range ? {range} : {}),...(force ? {force:true} : {})}
  }
  // The button that stands for a request whose price was refused. A finished clip whose request is not known has none.
  function refused() {
    const last = lastRequest()
    if (jobStage==='ready' && !requested?.force && !requested?.retrySkipped) return undefined
    return mode()==='sub' ? last.force ? 'resub' : 'subs' : last.retrySkipped ? 'retrySkipped' : 'start'
  }
  // Whether this button starts something that is paid with the viewer's key.
  function costs(action) {
    if (activeSource()!=='local') return false
    if (repeats(action)) return mode()==='sub' ? localSubs==='openrouter' : paidVoice()
    if (action==='subs') return !subsHere() && !subsStored() && nextSubs()==='openrouter'
    if (action==='resub') return redoSubs()==='openrouter'
    return action==='start' && playsPicked() ? false : ['start','continue','retrySkipped'].includes(action) && paidVoice()
  }
  // The price of this button in dollars, for the voice and for the translation. 0: free. null: not known.
  function partsOf(action) {
    if (!costs(action)) return {voice:0,fee:0}
    const {force,retrySkipped} = jobOf(action), subs = ['subs','resub'].includes(action) || repeats(action) && mode()==='sub'
    const fee = translateFees[force ? 'redo' : 'made']
    return {voice:subs ? 0 : shownUsd(retrySkipped ? 'skippedUsd' : force ? 'redoUsd' : 'usd'),
      fee:retrySkipped || thaiClip() ? 0 : pricesCount() && Number.isFinite(fee) ? fee : null}
  }
  const offered = () => [view?.primary,...(view?.secondary || [])].filter(Boolean)
  // What the view prices together: the button that dubs, or tries the last request again.
  const mainAction = () => offers('retry') ? 'retry' : offers('continue') ? 'continue' : 'start'
  function viewPrices() {
    const subs = offered().find(a=>['resub','retry','subs'].includes(a.id))?.id || 'subs'
    return {...partsOf(mainAction()),skipped:partsOf('retrySkipped').voice,subs:partsOf(subs).fee}
  }
  // What a press on this button accepts to pay: the number on it. undefined: it costs nothing. null: not known, or too old.
  function accepts(action) {
    if (!costs(action)) return undefined
    const {voice,fee} = partsOf(action)
    return voice===null || fee===null || pricesOld() ? null : offered().find(a=>a.id===action)?.usd ?? null
  }
  // The price at hand of the chosen voice in dollars, or null.
  const pricesCount = () => priceKnown() && !(activeSource()==='local' && clockMissing())
  function shownUsd(field = 'usd') {
    const usd = voiceInfo.get(voiceId())?.[field]
    return pricesCount() && Number.isFinite(usd) ? usd : null
  }
  // What translating costs in dollars: what is not translated yet (made), or all of it again (redo).
  let translateFees = {}
  // The prices of this device's voices are asked for again after an hour.
  const PRICE_AGE = 3600000
  let pricedAt = 0, priceChecked
  const pricesOld = () => activeSource()==='local' && !!pricedFor && !(Date.now()-pricedAt<PRICE_AGE && Date.now()>=pricedAt)
  // What the voice page shows: the price of the voice on the main screen. The skipped sentences are of one voice only.
  const pageField = () => activeSource()==='local' && jobOf(mainAction()).force ? 'redoUsd' : 'usd'
  const money = usd => Number.isFinite(usd) ? '$'+usd.toFixed(2) : ''
  // The OpenRouter translator needs the key on the service machine; the voices answer says whether it is there.
  let translatorInfo = {}, translatorModel   // the model that translates when none is asked for
  const orBlocked = () => activeSource()!=='local' && spec().provider==='openrouter' && translatorInfo.openrouter?.ready===false
  // Voices come from the service (voices.json there); the three in the HTML stay if it does not answer.
  let voiceInfo = new Map(), voiceChars = 0, voicesFrom
  const paidVoice = () => activeSource()==='local' ? localFacts().paid : voiceInfo.get(el('#voice').value)?.free===false
  // This copy lacks the part that speaks Thai (a source checkout); the panel then offers subtitles only.
  // A voice of OpenRouter needs a key instead.
  const noVoice = () => activeSource()==='local' && localFacts().noVoice
  const priceKnown = () => voiceChars>0 && samePrice(pricedFor,question())
  function voicePrivacy() {
    const v = voiceInfo.get(voiceId())
    // no estimate when neither the subtitles nor the clip length are known
    if (v?.provider==='openrouter') return T('privacy.voiceOpenrouter')+(shownUsd(pageField())!==null ? ' • ≈ '+money(shownUsd(pageField())) : '')
    return voiceId()==='piper' || activeSource()==='local' ? T('privacy.voiceLocal') : T('privacy.voiceEdge')
  }
  // Where the text to translate goes, or why the chosen translator cannot run.
  const translatePrivacy = () => orBlocked() ? String(translatorInfo.openrouter.why || T('privacy.orNotReady')) : T('privacy.'+spec().provider)
  // This device prices by the clip's length, which only the page knows.
  const clipSeconds = () => activeSource()==='local' && Number.isFinite(clipLength()) ? {duration:clipLength()} : {}
  async function loadVoices() {
    const req = ++voiceReq, run = priceRun
    const next = nextRange(), asking = question()
    askedFor = asking.key
    voicesLang = spec().lang
    const r = await send('voices', undefined, {...(next && {from:next.from, to:next.to}),...clipSeconds(),
      ...(activeSource()==='local' && {uiLang:globalThis.redubLang()})})
    if (req !== voiceReq || !host.isConnected) return
    if (!Array.isArray(r?.voices) || !r.voices.length) {
      failedFor = asking
      // the panel says there is no estimate, and asks again
      if (paidVoice() || offered().some(a=>costs(a.id))) scheduleVoices(5000)
      return label()
    }
    // a price asked for again leaves the voice alone: it may be the clip's own, not the remembered one
    const select = el('#voice'), keep = select.value, again = voicesFrom===activeSource()
    voicesFrom = activeSource()
    const local = voicesFrom==='local'
    const group = (label, list) => {
      const g = document.createElement('optgroup')
      g.label = label
      for (const v of list) {
        const o = new Option(local && v.id==='piper' ? T('pv.basicVoice') : v.label, v.id)
        if (!v.ready && !v.downloadable) { o.disabled = true; o.title = v.why || '' }
        g.append(o)
      }
      return g
    }
    voiceInfo = new Map(r.voices.map(v=>[v.id,v]))
    translatorInfo = r.translators && typeof r.translators==='object' ? r.translators : {}
    const orOption = [...provider.options].find(o=>o.value==='openrouter')
    if (orOption) orOption.title = translatorInfo.openrouter?.ready===false ? String(translatorInfo.openrouter.why || '') : ''
    translatorModel = r.translatorModel
    voiceChars = Number(r.chars) || 0
    translateFees = {made:r.translateUsd,redo:r.redoTranslateUsd}
    priceChecked = r.priceChecked
    pricedAt = Date.now()
    if (priceChecked && Number.isFinite(r.pricedAt)) pricedAt = r.pricedAt   // the age of the price, not of the answer
    langReady = r.langReady
    const before = localVoice
    if (local) chooseLocal()
    const groups = [group(T('voices.free'), r.voices.filter(v=>v.free))]
    // without a key the better voices are one row in "ปรับแต่ง", not a list of names that cannot be chosen
    const paid = r.voices.filter(v=>!v.free && (!local || v.ready || v.id===localVoice))
    if (paid.length) groups.push(group(T('voices.paid'), paid))
    select.replaceChildren(...groups)
    // the saved choice first: at startup the menu held only the built-in voices, so a saved paid
    // voice could not be picked before this list arrived
    select.value = ''
    if (local) select.value = localVoice
    if (!local) {
      if (!select.value && again) pick(select, keep)
      if (!select.value) pick(select, settings.voice)
      if (!select.value) pick(select, keep)
    }
    if (!select.value) select.value = local ? 'piper' : 'edge-premwadee'
    // every voice has its own price for this range, also one that was only now selected
    pricedFor = run===priceRun ? asking : null
    askedFor = run===priceRun ? asking.key : ''
    failedFor = null
    // nothing starts without a price on this device: ask until there is one
    if (local && !clockMissing() && offered().some(a=>Object.values(partsOf(a.id)).includes(null))) scheduleVoices(5000)
    syncRows()
    if (local && updated && !pending && mode()==='dub' && localVoice!==before) return refresh()
    if (menuStack.at(-1)==='voice') rerender()
    label()
  }
  // Chrome's translator has one pack for each language. The voices are asked for before the clip's
  // language is known, so the first-download card needs the answer again for that language.
  let voicesLang
  function checkLanguagePack() {
    const {lang:now} = spec()
    if (activeSource()!=='local' || now===voicesLang || !LANG.has(now)) return
    langReady = undefined
    loadVoices()
  }
  function send(action,index,extra) {
    return ask({...spec(),action,index,...extra}).catch(()=>null)
  }
  // The state on screen comes from panel-view.js. pending: no answer about this clip yet.
  let view = null, buttonState, pending = true, confirmDownload = false, redoing = false, langReady, captionsAvailable, autoplayBlocked = false
  let failure, failedAt, technicalText = ''
  // pricedFor: what the prices at hand are for. askedFor: the last question, answered or not.
  // failedFor: the question that got no prices.
  let pricedFor = null, askedFor = '', failedFor = null
  // What is stored has changed, and so what the next job costs: no old price stays on a button, and an answer that
  // is still on its way does not count.
  let priceRun = 0
  function forgetPrices() {
    priceRun++
    pricedFor = null
    askedFor = ''
  }
  // A job was running when this panel last heard of it: stopDub() and a lost connection clear jobBusy before it ends.
  const jobSeen = () => jobBusy || jobStage==='stopping' || lostJob
  // What was stored for this translator and voice at the last answer without a job; another tab can add to it.
  let storedFor = '', storedThen = ''
  // whole: "the whole clip" is chosen. asked: the last range asked for (null: the whole clip, undefined: none yet).
  let whole = false, asked
  const offers = (...ids) => offered().some(a=>ids.includes(a.id))
  const fromHere = () => !pickerOpen && !['partial','repriced'].includes(view?.name) && !offers('retry','retrySkipped') && isLongClip() && !whole
  // The range the next job would cover (undefined: the whole clip), for the job itself and its price.
  function nextRange() {
    if (pickerOpen) {
      const {from,to,valid} = pickedRange()
      return valid ? {from,to} : undefined
    }
    if (view?.name==='partial') return goOnRange()
    if (offers('retrySkipped')) return undefined
    if (offers('retry') || view?.name==='repriced') return lastRequest().range
    return fromHere() ? globalThis.redubPanelView.range(clipTime(),clipLength()) : undefined
  }
  // What "ลองอีกครั้ง" sends: the last request as it was, or after a reload the part of the failed job.
  let requested
  const lastRequest = () => requested || (jobRange ? {range:jobRange} : {})
  // Going on: what was asked for and is not finished, else the next nine minutes, else the first gap.
  function goOnRange() {
    if (asked && !rangeAlreadyCovered(asked.from,asked.to)) return asked
    if (asked===null || !isLongClip()) return undefined
    const {range} = globalThis.redubPanelView, end = clipLength(), time = clipTime()
    const from = (spanAt(time) || jobCovered.at(-1))?.[1] ?? time
    if (!(from>end-60)) return range(from,end)
    let gap = 0
    for (const [a,b] of [...jobCovered].sort((x,y)=>x[0]-y[0])) {
      if (a-gap>=1) return {from:Math.floor(gap),to:Math.min(Math.ceil(a),Math.floor(gap)+540)}
      gap = Math.max(gap,b)
    }
    return end-gap>=1 ? {from:Math.floor(gap),to:Math.floor(end)} : undefined
  }
  // What a price is for. An answer has a price for every voice, so the voice is not part of it.
  // "From here" moves on with the video: it is asked for again every minute.
  function question() {
    const range = nextRange(), here = fromHere(), near = sec => here ? Math.round(sec/60) : sec
    const from = range ? range.from : 0, length = range ? range.to-range.from : 0
    const made = JSON.stringify([pinned?.lang || lang,select.value,provider.value,modelSelect.value,
      ...(activeSource()==='local' ? [Math.round(clipLength()) || 0,own?.model] : [])])
    return {here,from,length,made,key:JSON.stringify([made,near(from),near(length)])}
  }
  // The price at hand stays while playing moves the start on, not after a seek or for another picked part.
  const samePrice = (had,now) => !!had && had.made===now.made &&
    (had.here && now.here ? Math.abs(had.from-now.from)<90 : had.from===now.from && had.length===now.length)
  // Works while the engine is still opening, or never answers.
  const ALWAYS = new Set(['mute','original','later','back','library','track','reconnect','check','settings','credits'])
  const CALM = new Set(['cancel','stop','mute'])
  // A paid job waits for its price; when the service gives none, the panel says so and lets it start.
  const PAID = ['start','continue','retry','resub']
  // On this device the view itself says which buttons wait for a price.
  const pricing = () => activeSource()!=='local' && paidVoice() && (clockMissing() || !samePrice(pricedFor,question()) && !samePrice(failedFor,question()))
  const unpriced = action => offered().some(a=>a.id===action && a.disabled)
  const locked = action => pending || choosingLocal || unpriced(action) || PAID.includes(action) && (heldStart || pricing()) || !ALWAYS.has(action) && (action!=='local' && localUnavailable() || ['start','subs','basic'].includes(action) && pickedInvalid())
  function label() {
    const voice = voiceInfo.get(voiceId()), local = activeSource()==='local'
    if (pricesOld()) forgetPrices()
    let paid
    const draw = () => (paid = local && offers('retry','resub') ? costs(offers('resub') ? 'resub' : 'retry') : paidVoice(),globalThis.redubPanelView({
      engine:activeSource(),stage:jobStage,pct:jobPct,failure,failedAt,canRetry:!!requested?.force,pending,finding,
      covered:jobCovered,range:jobRange,complete:jobComplete,replacing:jobReplacing,playing:dubActive,waiting,
      duration:clipLength(),currentTime:clipTime(),noLength:Number.isNaN(clipLength()),live:isLive(),
      hasSubs:captionsAvailable!==false || !!pinned,tracks,saved:!!generated?.length,subOnly:mode()==='sub',subsOn,
      confirm:confirmDownload && localVoice==='piper',redo:redoing,picking:pickerOpen,modelReady:voice?.ready,langReady,voices:[...voiceInfo.values()],
      keyMissing:orBlocked(),paid,...(local ? {prices:viewPrices(),priceChecked,refused:refused()} : {price:paid && shownUsd()!==null ? '≈ '+money(shownUsd()) : ''}),
      noKey:local && !keySaved(),basicChosen:local && localFacts().basicChosen,
      losesDub:redoSubs()===localSubs && spokenWith.has(localSubs),stored:removable(),skipped:jobSkipped,
      pinned:lostJob,canTranslate:'Translator' in globalThis,autoplayBlocked,noVoice:noVoice(),
    }))
    view = draw()
    if (paid || local) view = draw()   // what is priced follows from the view
    card.dataset.view = view.name
    // for the worker, which closes the panels of a deleted clip, or of a deleted part of it
    host.dataset.source = activeSource() || ''
    Object.assign(host.dataset,shownPart())
    const playing = view.name==='playing' && !waiting
    setText(el('.brand'),playing ? view.title : 'Redub')
    setText(el('#view-title'),view.title)
    el('#view-title').hidden = playing
    setText(el('#view-detail'),view.detail)
    progress.hidden = view.progress===null
    if (view.progress!==null && progress.value!==view.progress) progress.value = view.progress
    el('#play-controls').hidden = !playing
    showTechnical()
    el('.seg').hidden = !view.showRange
    if (view.showRange) {
      setText(el('#range-here'),view.range.label)
      setText(el('#range-whole'),view.range.whole)
      el('#range-here').setAttribute('aria-pressed',String(!whole))
      el('#range-whole').setAttribute('aria-pressed',String(whole))
    }
    const action = view.primary?.id || ''
    generate.hidden = !action
    const held = root.activeElement
    generate.disabled = locked(action)
    if (generate.dataset.action!==action) {
      generate.dataset.action = action
      generate.classList.toggle('calm',CALM.has(action))
      generate.replaceChildren(...(action==='start' ? [icon('dub')] : []),words())
    }
    if (view.primary) putWords(generate,view.primary)
    const secondary = el('#secondary')
    const signature = JSON.stringify(view.secondary.map(a=>a.id))
    if (secondary.dataset.actions!==signature) {
      const had = [...secondary.children].indexOf(root.activeElement)
      secondary.dataset.actions = signature
      secondary.replaceChildren(...view.secondary.map(({id})=>{
        const button = make('button',{className:'quiet',onclick:e=>press(e,id)},words())
        button.dataset.action = id
        return button
      }))
      // the pressed button is gone: keep focus in the panel, so Escape still reaches it
      if (had>=0) (generate.hidden || generate.disabled ? el('#close') : generate).focus({preventScroll:true})
    }
    view.secondary.forEach((action,i) => {
      putWords(secondary.children[i],action)
      secondary.children[i].disabled = locked(action.id)
    })
    // a button that waits for its price again gives the focus up: keep it in the panel
    if (held?.disabled && held.isConnected) el('#close').focus({preventScroll:true})
    setText(el('#price-note'),view.note)
    el('#tune').hidden = !view.showTune
    el('#tune').disabled = choosingLocal
    placePanel()
    if (!pending && !view.showTune && !jobBusy && menuStack.includes('tune')) closeMenus()
    if (pending) return
    if ((offered().some(a=>costs(a.id)) || paid && (!dubActive || offers(...PAID))) && !jobBusy && !clockMissing() && !pickedInvalid() && question().key!==askedFor) {
      askedFor = question().key
      scheduleVoices()
    }
    if (startQueued && !choosingLocal) queueMicrotask(startNow)
    // the button in the player bar follows, also while the panel is hidden; another clip gets no word of this one
    const {state,pct} = view.button
    if (buttonState===state+':'+pct || key()!==videoId || !host.isConnected) return
    buttonState = state+':'+pct
    document.dispatchEvent(new CustomEvent('redub-state',{detail:{id:videoId,state,pct}}))
  }
  // The words on a button: its label and its price, which never breaks over two lines.
  const words = () => make('span',{className:'words'},make('span',{}),make('span',{className:'price'}))
  function putWords(button,{label,price}) {
    const [name,cost] = button.querySelector('.words').children
    setText(name,label+(price ? ' · ' : ''))
    setText(cost,price || '')
  }
  function showTechnical() {
    const text = view.name==='novoice' ? T('pv.novoiceDetail') : view.name==='key' ? String(translatorInfo.openrouter?.why || '') : ['error','service','translate','download','storage','unsupported','first'].includes(view.name) || failure ? technicalText : ''
    el('#technical').hidden = !text
    if (!text) el('#technical').open = false
    setText(el('#detail'),text)
    el('#settings').hidden = !['service','key'].includes(view.name)
  }
  // Right-aligned above the control bar, as tall as the player allows.
  function placePanel() {
    if (host.hidden) return
    const box = player.getBoundingClientRect(), bar = player.querySelector('.ytp-progress-bar')?.getBoundingClientRect()
    const bottom = bar?.width ? Math.max(52,Math.min(96,Math.round(box.bottom-bar.top)+12)) : 62
    host.style.bottom = bottom+'px'
    host.style.maxHeight = 'calc(100% - '+(bottom+12)+'px)'
  }
  // Sub-menus in the style of YouTube's settings. Each page is built from the stored controls when
  // it opens; picking sets the control and sends it a change event, so the old handlers still run.
  const menuStack = []
  const TITLES = {tune:'pv.tune',track:'pv.trackRow',translate:'pv.translateRow',voice:'pv.dubVolume',direct:'menu.direct',original:'pv.duck',subs:'pv.subsRow'}
  const make = (tag,props,...kids) => { const n = Object.assign(document.createElement(tag),props); n.append(...kids); return n }
  const icon = name => { const t = document.createElement('template'); t.innerHTML = ICON[name]; return t.content.firstChild }
  const group = text => make('div',{className:'group',textContent:text})
  const line = text => make('div',{className:'note-line',textContent:text})
  function menuRow(name) {
    const row = make('button',{className:'row',onclick:()=>openMenu(name)},make('span',{className:'k',textContent:T(TITLES[name])}),
      make('span',{className:'v',textContent:rowValues[name](),title:rowValues[name]()}),icon('chev'))
    row.dataset.menu = name
    return row
  }
  // One radio item per option. stay: re-render this page after a pick (pages with more on them).
  function choices(select,{stay=false,why=()=>'',price=()=>'',show=()=>true}={}) {
    const items = []
    const add = o => {
      if (!show(o)) return
      const off = o.disabled || select.disabled
      const reason = off ? (o.title || why(o)) : ''
      const label = make('span',{className:'k',textContent:o.text})
      if (reason) label.append(make('small',{className:'why',textContent:reason}))
      const item = make('button',{className:'opt',title:reason},icon('ck'),label,make('span',{className:'v',textContent:off ? '' : price(o)}))
      item.setAttribute('role','menuitemradio')
      item.setAttribute('aria-checked',String(o.selected))
      if (off) item.setAttribute('aria-disabled','true')
      item.onclick = () => {
        if (off) return
        if (select.value!==o.value) { select.value = o.value; select.dispatchEvent(new Event('change',{bubbles:true})) }
        stay ? rerender() : back()
      }
      items.push(item)
    }
    for (const child of select.children) {
      if (child.tagName==='OPTGROUP') { items.push(group(child.label)); [...child.children].forEach(add) }
      else add(child)
    }
    return items
  }
  // While a job runs only what does not change the job stays on the page.
  const pages = {
    tune: () => {
      const service = activeSource()==='service'
      if (jobBusy) return ['subs','original'].map(menuRow)
      return [
        ...['voice','track','translate','subs','original'].map(menuRow),
        make('button',{id:'pick-range',className:'row',onclick:openPicker},make('span',{className:'k',textContent:T('pv.range')}),icon('chev')),
        ...(service ? [
          ...(voiceInfo.get(el('#voice').value)?.provider==='openrouter' ? [menuRow('direct')] : []),
          separateButton,bgNote,
          ...(jobStage==='ready' && generated?.length ? [redoButton,...(madeBy ? [line(madeBy)] : [])] : []),
        ] : []),
        ...(redoable() ? [againRow()] : []),
        ...(removable() ? [manageRow(),removeButton] : []),
      ]
    },
    track: () => [...choices(select),
      ...(tracks.length ? [make('button',{id:'source',className:'row',textContent:T('menu.openCc'),onclick:()=>{ closeMenus(); choose('source') }})] : []),
      ...(ytThai ? [make('button',{id:'translate',className:'row',textContent:T('panel.ytThai'),onclick:()=>{ closeMenus(); choose('thai') }})] : [])],
    translate: () => activeSource()==='local'
      ? [line(lang==='th' ? T('menu.thaiClip') : spec().provider==='openrouter' ? T('privacy.openrouter') : T('pv.auto')+' · '+T('privacy.chrome'))]
      : [...(lang==='th' ? [line(T('menu.thaiClip'))] : []),
        ...choices(provider,{stay:true}),
        ...(spec().provider==='gemini' ? [group(T('menu.geminiModel')),...choices(modelSelect,{stay:true})] : []),
        line(translatePrivacy())],
    voice: () => {
      const value = make('span',{className:'v',textContent:settings.dubVolume+'%'})
      const range = make('input',{type:'range',min:0,max:200,step:10,value:settings.dubVolume,ariaLabel:T('panel.volume')})
      range.style.setProperty('--fill',range.value/2+'%')
      range.oninput = () => { setDubVolume(range.value); value.textContent = range.value+'%'; range.style.setProperty('--fill',range.value/2+'%') }
      return [make('label',{className:'range'},make('span',{className:'k',textContent:T('panel.volume')}),range,value),
        ...choices(el('#voice'),{stay:true,price:o=>{
          const v = voiceInfo.get(o.value)
          return v?.provider==='openrouter' && priceKnown() && Number.isFinite(v[pageField()]) ? '≈ '+money(v[pageField()]) : ''
        }}),
        ...(activeSource()==='local' && voicesFrom==='local' && !keySaved() ? [make('button',{id:'better',className:'row',onclick:()=>act('settings')},
          make('span',{className:'k',textContent:T('pv.better')}),icon('chev'))] : []),
        line(voicePrivacy())]
    },
    // a paid voice listens to the original speaker (slower) or keeps one steady delivery (fast)
    direct: () => [...choices(el('#direct'),{price:o=>o.value==='listen' ? T('menu.directListen') : T('menu.directFast')}),
      line(T('menu.directNote'))],
    original: () => choices(el('#original'),{why:o=>o.value==='music' ? T('menu.musicFirst') : '',show:o=>o.value!=='music' || activeSource()==='service'}),
    subs: () => [group(T('menu.size')),...choices(el('#subsize'),{stay:true}),group(T('menu.position')),...choices(el('#subpos'),{stay:true})],
  }
  // Dubbing or translating again, for what this device made. Subtitles alone are translated again.
  const againSubs = () => mode()==='sub' || !generated?.length
  const redoable = () => activeSource()==='local' && !jobBusy && !disconnected && jobStage!=='stopping' &&
    (!!generated?.length || !!generatedSubs?.length || subsReady) && !(againSubs() && thaiClip())
  const againRow = () => make('button',{id:'again',className:'row',onclick:e=>press(e,'again')},
    make('span',{className:'k',textContent:T(againSubs() ? 'pv.resub' : 'pv.again')}))
  function renderMenu() {
    const name = menuStack.at(-1)
    drawLater = false
    card.classList.toggle('in-menu',!!name)
    scheduleHide()
    if (!name) return el('.menu-body').replaceChildren()
    setText(el('.menu .title'),T(TITLES[name]))
    el('#back').setAttribute('aria-label',T('panel.back')+' · '+T(TITLES[name]))
    el('.menu-body').replaceChildren(...pages[name]())
  }
  // Re-building a page removes the focused item: focus the item at the same place afterwards,
  // so the next key (Escape, Tab) still reaches the panel and not YouTube.
  // Drawing the rows again under a held pointer would lose the press: it waits for the click, or for a release without one.
  let pressing = false, drawLater = false
  el('.menu-body').addEventListener('pointerdown',() => { pressing = true },{signal:events.signal})
  el('.menu-body').addEventListener('click',() => { pressing = false },{capture:true,signal:events.signal})
  for (const event of ['pointerup','pointercancel']) window.addEventListener(event,() => {
    if (!pressing) return
    setTimeout(() => {
      pressing = false
      if (drawLater) rerender()
    })
  },{capture:true,signal:events.signal})
  const focusable = () => [...el('.menu-body').querySelectorAll('button,input')]
  function rerender() {
    if (pressing) { drawLater = true; return }
    const at = focusable().indexOf(root.activeElement)
    const top = el('.menu-body').scrollTop
    renderMenu()
    el('.menu-body').scrollTop = top
    if (at>=0) (focusable()[at] || el('#back')).focus({preventScroll:true})
  }
  function openMenu(name) {
    menuStack.push(name)
    if (name==='voice' && (activeSource()==='service' || keySaved()) && !priceKnown()) scheduleVoices(0)
    renderMenu()
    ;(el('.menu-body').querySelector('button:not([aria-disabled=true]),input') || el('#back')).focus({preventScroll:true})
  }
  function back() {
    const from = menuStack.pop()
    renderMenu()
    // keep focus inside the panel, so the next Escape still reaches it
    if (menuStack.length) (el('.menu-body [data-menu='+from+']') || el('#back')).focus({preventScroll:true})
    else [el('#tune'),generate,el('#close')].find(n=>!n.hidden && !n.disabled).focus({preventScroll:true})
  }
  function closeMenus() {
    if (!menuStack.length) return
    const focused = !!root.activeElement
    menuStack.length = 0
    renderMenu()
    if (focused) [generate,el('#close')].find(n=>!n.hidden && !n.disabled).focus({preventScroll:true})
  }
  // v0.17: the service machine is bot-flagged by YouTube, so the captions are read here, in the
  // viewer's page, and sent before create. Any failure leaves the service's own fallback in place.
  async function sendCaptions(token,extra) {
    const s=spec()
    if (!s.track || baseCode(s.track)!==s.lang) return
    // the service keeps an existing source anyway; do not switch the viewer's CC for nothing
    if (subsReady && extra?.force!==true) return
    const b=await chrome.runtime.sendMessage({action:'body',selected:s.track}).catch(()=>null)
    if (token!==generation || !host.isConnected) return
    if (!b?.ok) { console.debug('Redub captions',b?.why); return }
    await send('captions',undefined,{json:b.json,meta:b.meta,replace:extra?.force===true})
  }
  // A source language the service does not translate: say so, and never ask the service
  // (it refuses the request, and the panel would read that as a lost connection).
  function unsupported() {
    generation++
    clearTimeout(poll)
    forgetJob()
    jobStage = 'unsupported'
    pending = false
    syncPicker()
  }
  function forgetJob() {
    const held = heldStart
    if (activeSource()==='local' && jobSeen()) forgetPrices()
    generated = generatedSubs = null
    failure = failedAt = undefined
    technicalText = ''
    jobBusy = jobReplacing = autoplayBlocked = false
    jobStage = 'idle'
    jobPct = 0
    jobRange = jobDoing = heldStart = null
    jobCovered = []
    jobComplete = undefined
    jobSkipped = 0
    subsReady = false
    madeBy = ''
    note('')
    say('')
    // on this device the start that was waiting may cost something now: the panel shows what
    if (held && activeSource()==='local') show()
  }
  // poll: the next look at the same job. It never blanks the panel (that was the flicker); it only
  // writes what changed. Every other call is a reset, made by the user's own change or click.
  async function refresh(action='status',extra,{poll:polling=false}={}) {
    if (!LANG.has(spec().lang)) return unsupported()
    const token=++generation
    clearTimeout(poll)
    const known = disconnected
    let kept
    if (!polling) {
      putAside = false
      const saved = jobCovered
      kept = {covered:saved,cues:generated,subs:generatedSubs,speeds,complete:jobComplete,skipped:jobSkipped}
      if (action!=='create') {
        wantPlay=false
        // another voice or translator: the same part, but nothing forced
        if (requested) requested = requested.range ? {range:requested.range} : {}
      }
      skipGap=false
      clearWait()
      pendingRow=-1
      clips.clear()
      forgetJob()
      disarmRedo()
      disarmRemove()
      provider.disabled=modelSelect.disabled=lang==='th' || activeSource()==='local'
      modelSelect.hidden=spec().provider!=='gemini'
      // a pressed button answers at once: the job shows as starting, and can be stopped
      if (action==='create') { jobStage='starting'; jobBusy=true; jobCovered=saved; pending=false }
      else pending=true
      if (finding) pending=false
      syncRows()
      syncPicker()
      if (finding) return
    }
    if (!pinned && activeSource()==='ask' && known) await selectEngine()
    if (localUnavailable()) await openLocal()
    if (token!==generation || !host.isConnected) return
    const unavailable = localUnavailable() ? {stage:'rejected',engine:'local',source:'local'} :
      activeSource()==='ask' ? {
        stage:engineFailure && engineFailure!=='offline' ? 'rejected' : 'offline',engine:'ask',source:null,kind:engineFailure,
      } : null
    if (unavailable) return update(token,unavailable,action,extra)
    if (action==='create') {
      const prepared = await extra?.preparation
      if (token!==generation || !host.isConnected) return
      if (prepared?.stage==='error') return update(token,{...kept,...prepared})
      const {preparation, ...rest} = extra || {}
      extra = rest
      await sendCaptions(token,extra)
      if (token!==generation || !host.isConnected) return
      jobSource = activeSource()
    }
    const answer = await send(action,undefined,extra) || {stage:'offline'}
    // this device refused the job before it began: what was here still is
    const refused = action==='create' && answer.source==='local' && answer.stage==='error' && !answer.covered
    if (refused && token===generation) wantPlay = false
    return update(token,refused ? {...kept,...answer} : answer,action,extra)
  }
  // Short messages (ads, playback, CC) take their own line until the next state.
  let madeBy = ''
  function say(text) { setText(el('#message'),text) }
  // The main line says why a paid job on this device failed.
  const paidFailure = why => activeSource()==='local' && (globalThis.redubPanelView.paidFailures.has(why?.code) || why?.code==='price' && !!refused())
  // What the finished dub is made of, when it is not what was asked for.
  function note(text,repair='') {
    el('#fb').hidden = !text
    setText(el('#fbtext'),text)
    el('#repair').hidden = !repair
    setText(el('#repair'),repair)
  }
  function describe({created,provider:made,model:madeModel,lastError,failure:why,alternate,altVoice,altLabel,altReason,fallback,direction}) {
    const dub = mode()==='dub'
    // a paid voice's stand-in lines (altReason set) get the same note and retry as Piper lines
    const paidAlt = dub && alternate>0 && typeof altReason==='string'
    const notes = [], redo = paidAlt || dub && fallback>0
    if (dub && fallback>0) notes.push(T('note.localVoice',{n:fallback}))
    if (paidAlt) notes.push(T('note.altVoice',{voice:short(altLabel || altVoice),n:alternate})+({credit:' ('+T('note.credit')+')',key:' ('+T('note.key')+')'}[altReason] || ''))
    if (dub && alternate>0 && !paidAlt) notes.push(T('job.otherEdge',{voice:({'edge-niwat':T('voice.niwat'),'edge-premwadee':T('voice.premwadee')}[altVoice] || T('voice.otherEdge')),n:alternate}))
    if (dub && direction?.fellBack) notes.push(direction.fellBack==='model' ? T('job.modelCantListen') : T('job.cantListen'))
    // a failed Make again keeps the old result and says so
    if (lastError && !paidFailure(why)) notes.push(T(dub && lastRequest().retrySkipped ? 'job.skippedFailed' : 'job.redoFailed'))
    note(notes.join(' • '),redo ? T(paidAlt ? 'note.retryChosen' : 'note.retryEdge') : '')
    const day = new Date(created)
    madeBy = made && !isNaN(day) ? T('pv.made',{
      name:(made==='chrome' ? T('pv.auto') : [...provider.options].find(o=>o.value===made)?.text || made)
        +(made==='gemini' && madeModel ? ' · '+modelName(madeModel) : made==='openrouter' && madeModel ? ' · '+String(madeModel).split('/').pop() : ''),
      date:day.toLocaleDateString(globalThis.redubLang()==='th' ? 'th-TH' : 'en-GB',{day:'numeric',month:'short'}),
    }) : ''
  }
  // The words behind "ดูรายละเอียด": what the service or this device said, for whoever looks into it.
  function explain({stage,kind,status,detail,failure:why}) {
    const lines = [globalThis.redubFailureText(why)]
    if (kind==='forbidden') lines.push(T('conn.forbidden'))
    else if (kind==='http') lines.push(T('conn.httpBad',{status:status ?? '?'}))
    if (typeof detail==='string') lines.push(detail)
    if (why?.code) lines.push(why.code)
    if (stage==='offline' || stage==='rejected') lines.push(T('pv.lastTry',{time:new Date().toLocaleTimeString('en-GB')}))
    return lines.filter(Boolean).join('\n')
  }
  // The promised start, at the first finished lines. An ad is waited for.
  function autoplay() {
    if (!wantPlay || dubActive || jobReplacing || !clipBack() || !generated?.some(c => jobStage==='ready' || cueInRange(c, jobRange))) return
    wantPlay = false
    start()
  }
  async function update(token,result,action,extra) {
    if (token!==generation || !host.isConnected) return
    const {stage,pct,cues:statusCues,subs,hasSubs,range,doing,covered,complete,replacing}=result
    updated = true
    disconnected = stage==='offline' || stage==='rejected'
    const wasBusy = jobSeen()
    lostJob = disconnected && (lostJob || jobBusy && action!=='create')
    if (disconnected && action==='create') jobSource = null   // nobody took the job
    if (!disconnected && !libraryLoaded && !jobSource) {
      // The service was down when the panel opened: read the voices and library now, then redo this refresh.
      await loadVoices()
      await loadLibrary()
      if (token!==generation || !host.isConnected) return
      if (pinned) {
        selectPinned()
        lang = pinned.lang
        return refresh(action,extra)
      }
    }
    say('')
    failure = result.failure
    failedAt = result.failedAt
    // opened after the failure, this panel did not send the request that failed
    if (activeSource()==='local' && failure && action!=='create' && !requested?.force && !requested?.retrySkipped && (result.force || result.retrySkipped)) {
      requested = {...(range ? {range} : {}),...(result.retrySkipped ? {retrySkipped:true} : {force:true})}
    }
    technicalText = explain(result)
    jobStage = stage
    jobRange = range ?? null
    jobDoing = doing ?? null
    if (!disconnected) jobCovered = Array.isArray(covered) ? covered : []
    jobPct = Number(pct) || 0
    jobComplete = complete
    jobSkipped = Number(result.skipped) || 0
    jobReplacing = replacing === true
    subsReady = stage==='idle' && hasSubs===true
    jobBusy = !['ready','idle','error','offline','rejected','stopping'].includes(stage) || jobReplacing
    // a lost connection keeps the lines already here; every other answer says what there is
    if (!disconnected) {
      generated = Array.isArray(statusCues) && statusCues.length ? statusCues : null
      generatedSubs = Array.isArray(subs) && subs.length ? subs : generated
      // without new lines the old ones go on sounding, at their own rate
      if (generated) speeds = result.speeds || {}
    }
    if (activeSource()==='local') {
      if (!disconnected && (generated || generatedSubs || subsReady)) {
        remember(localProvider(),mode()==='dub' && !!generated)
      }
      if (!disconnected) pairHeld = jobBusy || !!generated
      // a finished job changes what the next one costs, and a refused price is not shown again
      if (wasBusy!==jobBusy || failure?.code==='price') forgetPrices()
      if (!jobBusy && !disconnected) {
        const {lang,track,provider,model,mode,voice} = spec()
        const about = JSON.stringify([lang,track,provider,model,mode,voice])
        const now = JSON.stringify([jobCovered,jobComplete,subsReady,jobSkipped,generatedSubs?.length])
        if (about===storedFor && now!==storedThen) forgetPrices()
        storedFor = about
        storedThen = now
      }
    }
    // past the download the voice is on this device
    if (['translate','voice','ready'].includes(stage) && activeSource()==='local' && localVoice==='piper' && mode()==='dub' && voiceInfo.has('piper')) voiceInfo.get('piper').ready = true
    if (stage==='ready') describe(result)
    // the start that was promised was for the new lines; the old ones wait for a press, beside the reason
    if (stage==='ready' && paidFailure(failure)) wantPlay = false
    if (['error','offline','rejected'].includes(stage) || stage==='idle') autoShow = autoShow==='library' && stage==='idle' ? autoShow : false
    if (dubActive && generated) {
      const was = cues[current], now = generated.find((c,i) => rowOf(c,i)===currentRow)
      cues = generated
      // a redo put another sentence under this row: sync() loads the one that is on now
      if (was && !(now && sameLine(was,now))) {
        stopAudio()
        current = currentRow = pendingRow = -1
        loading = failed = false
        loads++
      }
      if (pendingRow>=0 && currentRow===pendingRow) {
        const index = cues.findIndex((c,i) => rowOf(c,i)===pendingRow)
        if (index>=0) loadAudio(index)
      }
    }
    pending = false
    if (voicesLate && !jobBusy && !disconnected && stage!=='stopping') { voicesLate = false; loadVoices() }
    if (!jobBusy) {
      if (stage!=='ready') autoplayBlocked = false   // a finished clip still says which button starts it
      skipWait = skipGap = false
      if (waiting) resumeWait()
    }
    // an open page follows what it lists: a job locks most rows, a finished one can be made again
    const rows = [jobBusy,stage==='ready' && !!generated?.length,madeBy,redoable(),againSubs(),removable()].join('|')
    if (menuStack.length && rows!==menuRows) {
      if (jobBusy && menuStack.some(name=>!['tune','subs','original'].includes(name))) closeMenus()
      else rerender()
    }
    menuRows = rows
    syncPicker()
    if (mode()==='sub') {
      if (autoShow && !jobReplacing && generated?.some(c => stage==='ready' || cueInRange(c, jobRange))) {
        const quiet = autoShow==='library'
        autoShow = false
        showSubs(true,!quiet)
      } else if (subsOn) subCues = generated
    } else autoplay()
    if (!jobBusy && stage!=='stopping' && (stage!=='ready' || clipBack())) wantPlay = false
    // Keep trying while the panel is open; "ดูรายละเอียด" shows the time of the last try.
    if (disconnected) poll=setTimeout(()=>refresh('status',undefined,{poll:true}),5000)
    else if (jobBusy || stage==='stopping') poll=setTimeout(()=>refresh('status',undefined,{poll:true}),2000)
  }
  // lostJob: the service went away while it was making this clip, so nothing else should start on it.
  let updated = false, menuRows = '', lostJob = false
  function showSubs(on,play=true) {
    subsOn=on
    subCues=on ? generated : null
    if (on && play && video.paused) video.play().catch(()=>{})
    label()
  }
  // A row number names another sentence after a redo that moved the lines.
  const sameLine = (a,b) => a[0]===b[0] && a[2]===b[2]
  function clip(index) {
    const cue = cues[index], row = rowOf(cue,index)
    if (clips.has(row) && !sameLine(clips.get(row).cue,cue)) clips.delete(row)
    if (!clips.has(row)) {
      if (clips.size>=6) clips.delete(clips.keys().next().value)
      // the engine on this device gives a clip only for these words; the service is asked as ever
      clips.set(row,{cue,sound:send('audio',row,{row,...(activeSource()==='local' ? {text:cue[2]} : {})}).then(r=>{
        if (r?.audio) return {src:'data:'+(r.mime || 'audio/mpeg')+';base64,'+r.audio,speed:r.speed || 1}
        if (r?.pending) return {pending:true}
        if (['offline','rejected'].includes(r?.stage)) return {unreachable:r.source}
        return null
      })})
    }
    return clips.get(row).sound
  }
  function loadAudio(index) {
    pendingRow=-1
    loading=false
    clipSpeed=1
    if (index<0) return
    const row = rowOf(cues[index], index)
    loading=true
    const token=request, load=++loads
    clip(index).then(res=>{
      if (token!==request || load!==loads || currentRow!==row || !dubActive || !host.isConnected) return
      loading=false
      if (res?.src) { clipSpeed=res.speed; audio.src=res.src }
      else if (res?.pending) { clips.delete(row); pendingRow=row }
      else {
        clips.delete(row)
        if (res?.unreachable) {
          reset()
          disconnected = true
          clearTimeout(poll)
          update(++generation,{stage:'offline',engine:res.unreachable,source:res.unreachable})
        } else failed=true
      }
    })
    if (index+1<cues.length) clip(index+1)
  }
  async function stopDub() {
    wantPlay = skipWait = skipGap = autoplayBlocked = false
    autoShow = false
    // seen running: without an answer it may still run on the service
    if (jobBusy && jobStage!=='starting') lostJob = true
    heldStart = null
    jobBusy = jobReplacing = false   // the lines that are finished go on sounding
    jobStage = 'stopping'
    const token = ++generation
    clearTimeout(poll)
    syncPicker()
    const res = await send('stop')
    if (token!==generation || !host.isConnected) return
    return update(token, res || {stage:'offline'})
  }
  // Turns the Thai sound off: the video gets its own volume back, and goes on if it was waiting.
  function mute() {
    const resume = redubPaused && !userPaused && video.paused
    wantPlay = false
    reset()
    renderSubs('')
    if (resume) { resumingByRedub = true; video.play().catch(()=>{ resumingByRedub = false }) }
    label()
  }
  const waitOriginal = waitRoot.querySelector('button')
  function goOnOriginal() {
    skipWait = true
    resumeWait()
  }
  waitOriginal.onclick = e => { if (e.isTrusted) goOnOriginal() }
  // The clip goes to this device, whatever was chosen or running for it before.
  async function useLocal() {
    // sent first, while the click still counts: Chrome's translator may only start in one
    // With any other choice nothing starts below: the better voice costs money, and without a key subtitles come first.
    const preparation = settings.localVoice==='piper' ? send('prepare',undefined,{source:'local',provider:'chrome'}) : undefined
    const was = {pinned,jobSource,itemSource,engine,userChose,chosen}
    userChose = false
    chosen = {mode:chosen.mode}
    ++engineSelection
    const token = ++generation
    clearTimeout(poll)
    choosingLocal = true
    label()
    try {
      const result = await ask({action:'use-local',on:true,id:videoId})
      if (!host.isConnected) return
      if (result?.engine!=='local') throw Error('Could not select the local engine')
      engine = result.engine
      pinned = own = null
      pairHeld = false
      jobSource = itemSource = undefined
      await openLocal()
      if (localUnavailable()) throw Error('Could not open the local engine')
      await loadVoices()
      await refresh()
    } catch {
      ;({pinned,jobSource,itemSource,engine,userChose,chosen} = was)
      if (token===generation && host.isConnected) {
        await update(token,{stage:'offline',engine:activeSource(),source:null})
        say(T('route.localUnavailable'))
      }
      return
    } finally {
      choosingLocal = false
      label()
    }
    if (view.primary?.id==='start' && !paidVoice()) act('start',preparation)
  }
  // A key or a voice may have changed when the viewer comes back from the settings page.
  // voicesLate: that was during a job, so the voices are read when it ends.
  let inSettings = false, voicesLate = false
  function openSettings() {
    inSettings = true
    return chrome.runtime.sendMessage({service:'redub',action:'open-options'}).catch(()=>{})
  }
  function backFromSettings() {
    if (!inSettings || document.hidden) return
    inSettings = false
    if (activeSource()!=='local') return
    if (jobBusy) { voicesLate = true; return }
    if (['key-bad','key-removed','model-missing','key-permission'].includes(failure?.code)) { jobStage = jobComplete ? 'ready' : 'idle'; failure = undefined }
    loadVoices()
  }
  // An idle panel does not ask again by itself, and another tab may have worked on this clip meanwhile.
  // putAside: the viewer closed the question about a failure, and this device would tell of it again.
  let putAside = false
  function lookAgain() {
    if (document.hidden || host.hidden || activeSource()!=='local' || !updated || pending || putAside || disconnected ||
      jobSeen() || heldStart || finding || choosingLocal) return
    refresh('status',undefined,{poll:true})
  }
  document.addEventListener('visibilitychange',lookAgain,{signal:events.signal})
  window.addEventListener('focus',lookAgain,{signal:events.signal})
  document.addEventListener('visibilitychange',backFromSettings,{signal:events.signal})
  window.addEventListener('focus',backFromSettings,{signal:events.signal})
  el('#settings').onclick = openSettings
  for (const input of [el('#range-from'), el('#range-to')]) {
    input.addEventListener('input', () => { pickerBlank = false; syncPicker(); if (pickedRange().valid) scheduleVoices() })
    input.addEventListener('change', () => { syncPicker(); if (pickedRange().valid) scheduleVoices(0) })
  }
  // The start that waits for the end of an ad was for the range shown then.
  function dropHeld() { if (heldStart) { heldStart = null; say('') } }
  function openPicker() {
    closeMenus()
    dropHeld()
    pickerOpen = true
    pickerBlank = !(clipLength()>0)
    initPickerAt(clipTime())
    syncPicker()
    scheduleVoices(0)
    el('#range-from').focus({preventScroll:true})
  }
  function closeAsking() {
    dropHeld()
    pickerOpen = false
    endRedo()
    syncPicker()
    scheduleHide()
  }
  // Making it again starts from the whole clip; the choice of a part made before comes back afterwards.
  let wholeBefore
  function endRedo() {
    if (wholeBefore!==undefined) whole = wholeBefore
    wholeBefore = undefined
    redoing = false
  }
  // It only opens the view with the price. The old dub goes on playing until a job starts.
  async function askAgain() {
    closeMenus()
    dropHeld()
    if (mode()==='dub' && !generated?.length) {
      // only subtitles are here: read those
      const made = localProvider()
      chosen.mode = kind = 'sub'
      localSubs = made
      await refresh()
      if (!redoable()) return
    }
    wholeBefore ??= whole
    redoing = whole = true
    pickerOpen = false
    syncPicker()
  }
  // Without a key subtitles are translated again by Chrome.
  const redoSubs = () => localSubs==='openrouter' && !keySaved() ? 'chrome' : localSubs
  // Only a job of Chrome's translator needs it made ready.
  const prepare = provider => activeSource()==='local' && provider==='chrome' ? send('prepare',undefined,{provider}) : undefined
  // Starts a job for the current mode. prepare goes out before anything is awaited (see useLocal).
  // acceptedUsd comes from a press on a button with its price on screen, and is good for that press only.
  function requestCreate({preparation,acceptedUsd,...extra} = {}) {
    if (localUnavailable()) return
    // whatever asked for this, the viewer has not pressed a button with its price: show that button instead
    if (acceptedUsd===undefined && activeSource()==='local' && (mode()==='sub' ? localSubs==='openrouter' && !subsStored() : paidVoice())) return show()
    pairHeld = true
    preparation ??= prepare(localProvider())
    if (dubActive) mute()
    if (subsOn) showSubs(false)
    if (kind==='dub' && settings.mode!=='dub') saveSettings({mode:'dub'})
    asked = extra.range ?? null
    requested = extra
    confirmDownload = pickerOpen = false
    endRedo()
    skipWait = skipGap = false
    wantPlay = mode()==='dub'
    if (!wantPlay) autoShow = true
    return refresh('create',{...extra,preparation,...clipSeconds(),...(acceptedUsd===undefined ? {} : {acceptedUsd})})
  }
  // "พากย์ไทย" always dubs. A missing voice is asked about first; nothing is downloaded before the answer.
  // range: undefined is the whole clip; left out, it is what the screen offers.
  function begin({download = false,preparation,acceptedUsd,...given} = {}) {
    const range = 'range' in given ? given.range : nextRange()
    chosen.mode = 'dub'
    if (kind!=='dub') { kind = 'dub'; generated = null; jobCovered = [] }
    if (activeSource()==='local' && localVoice==='piper' && voiceInfo.get('piper')?.ready!==true && !download) {
      confirmDownload = true
      heldRange = range
      failure = undefined
      if (jobStage==='error') jobStage = 'idle'
      label()
      return
    }
    // the same part again: only a forced job does anything
    const force = forced(range)
    return requestCreate({preparation,acceptedUsd,...(range ? {range} : {}),...(force ? {force:true} : {}),...(download ? {download:true} : {})})
  }
  const forced = range => redoing && (activeSource()==='local' || (range ? rangeAlreadyCovered(range.from,range.to) : jobComplete!==false))
  // The basic voice, chosen on the main screen: for this clip and the next ones.
  function useBasic(preparation) {
    const range = nextRange()
    if (dubActive) mute()
    pickLocal('piper')
    el('#voice').value = localVoice
    saveSettings({localVoice})
    // the lines here belong to another voice
    forgetJob()
    endRedo()
    return begin({range,preparation})
  }
  let heldRange
  // accepted: the price on the pressed button (see accepts).
  function act(action,preparation,accepted) {
    say('')
    // The part to dub follows from the clip, not from an ad. Chrome's translator is prepared in the click.
    if (['start','continue','subs','basic','resub'].includes(action) && !pickerOpen && clockMissing() && !(action==='subs' && subsHere())) {
      if (isLive()) { heldStart = null; say(T('pv.live')); return label() }
      heldStart = {action,preparation:preparation ?? prepare(action==='basic' || (action==='subs' ? nextSubs()==='chrome' : action==='resub' ? redoSubs()==='chrome' : localVoice==='piper') ? 'chrome' : 'openrouter')}
      say(T(inAd() ? 'pv.afterAd' : 'pv.readingClip'))
      return label()
    }
    const job = jobOf(action)
    if (repeats(action)) return requestCreate({...job,preparation,acceptedUsd:accepted})
    switch (action) {
      case 'start': {
        const {range} = job
        if (playsPicked()) {
          closeAsking()
          return start(range.from)
        }
        return begin({range,preparation,acceptedUsd:accepted})
      }
      case 'downloadStart': return confirmDownload ? begin({download:true,range:heldRange}) : requestCreate({...lastRequest(),download:true})
      case 'retryDownload': return requestCreate({...lastRequest(),download:true})
      case 'later':
        confirmDownload = false
        putAside = true
        if (jobStage==='error' || failure?.code==='price') { jobStage = jobComplete ? 'ready' : 'idle'; failure = undefined }
        return label()
      case 'play': return start(playFrom())
      case 'mute': return mute()
      case 'cancel':
      case 'stop': return stopDub()
      case 'original': return goOnOriginal()
      case 'check': return loadTracks()
      case 'reconnect': return dubActive ? refresh('status',undefined,{poll:true}) : refresh()
      case 'continue': return begin({range:job.range,preparation,acceptedUsd:accepted})
      case 'retrySkipped': return requestCreate({...job,acceptedUsd:accepted})
      case 'basic': return useBasic(preparation)
      case 'settings': return openSettings()
      case 'credits': return window.open('https://openrouter.ai/settings/credits','_blank','noopener')
      case 'local': return useLocal()
      case 'library': return chrome.runtime.sendMessage({service:'redub',action:'open-library'}).catch(()=>{})
      case 'track': return openMenu('track')
      case 'redo': redoing = true; return label()
      case 'again': return askAgain()
      case 'resub': {
        const made = redoSubs()
        if (made!==localSubs) { own = null; localSubs = made }
        return requestCreate({...job,preparation,acceptedUsd:accepted})
      }
      case 'back': return closeAsking()
      case 'subs': return subtitlesOnly(preparation,accepted)
    }
  }
  // A picked part that is finished already plays.
  function playsPicked() {
    const range = nextRange()
    return pickerOpen && !redoing && mode()==='dub' && !!generated?.length && !!range && rangeAlreadyCovered(range.from,range.to)
  }
  // The button only shows or hides the subtitles that are here.
  const subsHere = () => mode()==='sub' && generated?.length &&
    (subsOn || !jobCovered.length || jobComplete || jobBusy || !!spanAt(clipTime()))
  function subtitlesOnly(preparation,acceptedUsd) {
    chosen.mode = 'sub'
    if (subsHere()) return showSubs(!subsOn)
    const range = nextRange()
    localSubs = nextSubs()
    kind = 'sub'
    saveSettings({mode:'sub'})
    return requestCreate({preparation,acceptedUsd,...(range ? {range} : {})})
  }
  // Where "play" begins: here, or at a finished part when the video stands far from one.
  function playFrom() {
    const time = video.currentTime
    if (jobBusy || jobComplete!==false || !jobCovered.length || spanAt(time)) return
    const [from] = jobCovered.find(([a])=>a>time) || jobCovered[0]
    return from-time>15 || from<time ? from : undefined
  }
  // A press on the player button or in the toolbar menu: only what the view offers, never a paid job, and
  // never with a stand-in for the saved voice (the service gave no list, or one without it).
  function startNow() {
    if (!startQueued || pending || choosingLocal) return
    startQueued = false
    // it never makes anything again
    if (redoing && activeSource()==='local') closeAsking()
    const id = view.primary?.id
    if (activeSource()==='local') {
      // subtitles that are on already stay on
      if (id==='play' || id==='start' && !paidVoice() ||
        id==='subs' && view.name==='idle' && voicesFrom==='local' && !subsOn && !costs('subs')) act(id)
    } else if (id==='play' || id==='start' && el('#voice').value===settings.voice && voiceInfo.get(settings.voice)?.free!==false) act(id)
  }
  // The second click of a double click would press what the first one put there.
  function press(e,action) {
    if (!e.isTrusted || e.detail>=2) return
    const accepted = accepts(action)
    if (accepted===null) return label()   // the price went away under the pointer
    act(action,undefined,accepted)
  }
  // A key that is held down presses once: its repeats are trusted clicks too, on whatever has the focus by then.
  root.addEventListener('keydown',e => { if (e.repeat && e.key==='Enter' && e.target.closest('button')) e.preventDefault() })
  generate.onclick = e => press(e,view.primary?.id)
  el('#tune').onclick = () => openMenu('tune')
  for (const [selector,all] of [['#range-here',false],['#range-whole',true]]) {
    el(selector).onclick = () => { whole = all; dropHeld(); label() }
  }
  el('#copy-detail').onclick = async () => {
    const text = el('#detail').textContent
    try { await navigator.clipboard.writeText(text) } catch {
      // the page may refuse the clipboard API: select the text and copy it the old way
      const range = document.createRange()
      range.selectNodeContents(el('#detail'))
      const selection = getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      document.execCommand('copy')
    }
    setText(el('#copy-detail'),T('pv.copied'))
    setTimeout(()=>setText(el('#copy-detail'),T('pv.copy')),2000)
  }
  el('#repair').onclick=e=>{ if (e.isTrusted) requestCreate({repair:true,...(jobRange ? {range:jobRange} : {})}) }
  el('#voice').onchange=()=>{ chosen.voice=true; if (activeSource()==='local') pickLocal(el('#voice').value); if (dubActive) reset(); refresh() }
  // the library item's model belongs to its own translator: gone with another one, back with this one
  provider.onchange=()=>{ chosen.provider=true; if (pinned) { pinned.provider=provider.value; pinned.model=pinned.made.provider===provider.value ? pinned.made.model : undefined } if (subsOn) showSubs(false); if (dubActive) reset(); refresh() }
  modelSelect.onchange=()=>{ chosen.model=true; if (pinned) pinned.model=modelSelect.value; if (subsOn) showSubs(false); if (dubActive) reset(); refresh() }
  // Re-translating costs about a minute: the first click asks, a second within 4 s does it.
  let redoArmed=null
  const redoButton=make('button',{id:'redo',className:'row',textContent:T('panel.redo')})
  function disarmRedo() { clearTimeout(redoArmed); redoArmed=null; redoButton.textContent=T('panel.redo') }
  redoButton.onclick=e=>{
    if (!e.isTrusted) return
    if (!redoArmed) {
      const name=provider.selectedOptions[0].text+(spec().provider==='gemini' ? ' · '+modelName(modelSelect.value) : '')
      redoButton.textContent=T('panel.redoConfirm',{name})
      redoArmed=setTimeout(disarmRedo,4000)
      return
    }
    disarmRedo()
    closeMenus()
    requestCreate({force:true,...(jobRange ? {range:jobRange} : {})})
  }
  // What this device keeps of the clip: whether anything is stored, whether some of it was paid for, and
  // which translators' subtitles have a voice.
  let stored = '', removing = false
  const spokenWith = new Set()
  function remember(provider,spoken) {
    stored = stored==='paid' || provider==='openrouter' ? 'paid' : 'free'
    if (spoken) spokenWith.add(provider)
  }
  const removable = () => activeSource()==='local' && !!stored && !jobBusy && !disconnected
  // Deleting asks like redoButton: a second press within 4 s does it.
  let removeArmed = null
  const manageRow = () => make('button',{id:'manage-clip',className:'row',
    onclick:()=>{ chrome.runtime.sendMessage({service:'redub',action:'open-library',id:videoId}).catch(()=>{}) }},
    make('span',{className:'k',textContent:T('pv.manage')}),icon('chev'))
  const removeButton = make('button',{id:'remove-clip',className:'row',textContent:T('pv.remove')})
  function disarmRemove() { clearTimeout(removeArmed); removeArmed=null; removeButton.textContent=T('pv.remove') }
  removeButton.onclick = async e => {
    if (!e.isTrusted || removing) return
    if (!removeArmed) {
      removeButton.textContent = T(stored==='paid' ? 'pv.removePaid' : 'pv.removeConfirm')
      removeArmed = setTimeout(disarmRemove,4000)
      return
    }
    // the second click of a double click is not an answer
    if (e.detail>=2) return
    disarmRemove()
    dropHeld()   // a start that waits for an ad must not begin on a clip that is being deleted
    removing = true
    const result = await ask({action:'remove',id:videoId,source:'local'}).catch(()=>null)
    removing = false
    if (!host.isConnected) return
    if (!result?.removed) {
      closeMenus()
      return say(T(result?.failure?.code==='clip-busy' ? 'pv.removeBusy' : 'pv.removeFailed'))
    }
    // nothing here is true any more: a new panel starts from what is stored now
    close()
    document.getElementById('redub-player-button')?.focus({preventScroll:true})
    chrome.runtime.sendMessage({service:'redub',action:'open-panel',id:videoId}).catch(()=>{})
  }
  const separateButton = make('button',{id:'separate',className:'row'})
  const bgNote = make('div',{id:'bgnote',className:'note-line'})
  const bgReady = () => bg.state==='ready'
  function estimate() {
    // only a label: a length that has not settled yet will do
    const d = clipLength() || (inAd() ? NaN : video.duration)
    // measured: 1.3–1.8 × the clip length, plus download and model load
    return Number.isFinite(d) && d>0 ? T('bg.separateFor',{min:Math.ceil(d*1.6/60)+1}) : T('bg.separate')
  }
  function bgBusyText() {
    if (bg.state==='queued') return T('bg.queued')
    return (['download','load','encode'].includes(bg.phase) ? T('bg.'+bg.phase) : '')
      || T('bg.running',{pct:Math.round(bg.pct||0)})
  }
  function showBackground() {
    const busy = bg.state==='queued' || bg.state==='running'
    separateButton.hidden = requesting || !(bg.state==='none' || bg.state==='error')
    if (!separateButton.hidden) { const text = estimate(); if (separateButton.textContent!==text) separateButton.textContent = text }
    const note = requesting ? T('bg.requesting') : bg.state==='error' ? globalThis.redubFailureText(bg.failure) || T('bg.failed') : busy ? bgBusyText() : bgMsg && T(bgMsg)
    if (bgNote.textContent!==note) bgNote.textContent = note
    bgNote.hidden = !note
    el('#original').querySelector('[value=music]').disabled = !bgReady()
  }
  async function refreshBackground() {
    clearTimeout(bgPoll)
    const result = await ask({id:videoId,action:'library',source:'service'}).catch(()=>null)
    if (!host.isConnected) return
    if (!result?.background) {
      // One failed poll must not stop the polling; back off up to 30 s while a job is in flight.
      if (bg.state==='queued' || bg.state==='running') bgPoll = setTimeout(refreshBackground,Math.min(30000,3000*2**Math.min(++bgFails,4)))
      return
    }
    bgFails = 0
    take(result.background,result.backgroundPct,result.backgroundError,result.backgroundPhase,result.backgroundFailure)
  }
  // Takes a service state; first time it is ready the stored "music" choice applies.
  function take(state,pct,error,phase,failure) {
    const was = bg.state
    if (!state) return
    bg = {state,pct,error,phase,failure}
    showBackground()
    if (state==='ready' && was!=='ready' && settings.original==='music') pick(el('#original'),'music')
    syncRows()
    clearTimeout(bgPoll)
    if (state==='queued' || state==='running') bgPoll = setTimeout(refreshBackground,3000)
  }
  separateButton.onclick = async e => {
    if (!e.isTrusted) return
    if (requesting || activeSource()!=='service') return
    requesting = true
    showBackground()
    const result = await send('separate',undefined,{source:'service'})
    requesting = false
    if (!host.isConnected) return
    if (result?.background) take(result.background,result.backgroundPct,result.backgroundError,result.backgroundPhase,result.backgroundFailure)
    else take('error',0)
  }
  // Fetches background.webm in chunks and keeps one object URL for the clip; false when it fails.
  function loadBackground() {
    if (activeSource()!=='service') return Promise.resolve(false)
    if (bgUrl) return Promise.resolve(true)
    bgMsg = ''
    if (bgLoading) return bgLoading
    bgLoading = (async () => {
      const parts = []
      let offset = 0, total = Infinity
      while (offset < total) {
        const r = await send('background',undefined,{offset,source:'service'})
        if (!r?.data || !r.total) throw Error('no data')
        const bytes = Uint8Array.from(atob(r.data),c => c.charCodeAt(0))
        if (!bytes.length) throw Error('empty chunk')
        parts.push(bytes)
        offset += bytes.length
        total = r.total
        if (!host.isConnected) throw Error('closed')
      }
      bgUrl = URL.createObjectURL(new Blob(parts,{type:'audio/webm'}))
      bgAudio.src = bgUrl
      return true
    })().catch(() => { bgMsg = 'bg.loadFailed'; showBackground(); return false }).finally(() => { bgLoading = null })
    return bgLoading
  }
  // Keeps the background in step with the video: seek past 0.25 s of drift, same rate, silent when the video is not playing.
  function syncBackground(time) {
    const on = bgUrl && el('#original').value==='music' && bgReady() && !video.paused && !video.seeking && video.readyState>=3
    if (!on || (Number.isFinite(bgAudio.duration) && time >= bgAudio.duration)) { bgAudio.pause(); return }
    if (saved) { bgAudio.volume = saved.volume; bgAudio.muted = saved.muted }
    if (Math.abs(bgAudio.currentTime-time) > .25) bgAudio.currentTime = time
    bgAudio.playbackRate = video.playbackRate
    if (bgAudio.paused) bgAudio.play().catch(() => {})
  }
  el('#original').addEventListener('change',e=>{ if (e.target.value==='music') loadBackground() })
  // The video's own sound while the Thai dub plays. hold/release bracket a dub; apply runs every
  // frame. Duck ramps the volume to the "original audio" level (20 % of the user's own) over ~150 ms
  // during a dubbed line; mute silences it.
  // saved keeps the user's own volume and muted state, and follows any change the user makes.
  const RAMP = 150, SILENT = .0001
  const ducked = () => settings.originalVolume/100
  let saved = null, level = 1, rampAt = 0, written = 1, audibleAt = 0, HOLD = 350
  function write(volume) { video.volume = volume; written = video.volume }
  // A volume that is not the last one written here came from the user; it becomes the new base.
  function reconcile() {
    if (video.volume !== written) { saved.volume = video.volume; level = 1; written = video.volume }
    saved.muted = video.muted
  }
  // music only counts once the background is loaded; until then the original just ducks.
  const original = () => { const v = el('#original').value; return v==='music' && !(bgUrl && bgReady()) ? 'duck' : v }
  // The video's own speed. A sentence that is too long is spoken at most 1.25 times faster; the video
  // slows down for the rest. rate.user is the speed the user chose, rate.written the last one written
  // here, rate.slowed the last slow one, rate.before what a change during a slow sentence replaced.
  // Null until a sentence needs it: other dubs never touch the speed.
  let rate = null, reloaded = false, settled = 0
  // A speed that is not the last one written here came from the user. Not so after the media was loaded
  // again or an ad ended: the browser goes back to 1, and for a second YouTube may set the slow speed it
  // saw last.
  function reconcileRate() {
    const now = video.playbackRate, fresh = reloaded || !video.readyState
    if (reloaded && video.readyState) { reloaded = false; settled = performance.now()+1000 }
    const slowAgain = now === rate.slowed && (fresh || performance.now() < settled)
    if (now === rate.written || slowAgain || fresh && now === 1) return
    // Hold for 2x: afterwards the page puts back the slow speed it saw before. That one was ours too.
    const before = rate.before
    if (now === before?.slowed) { rate.user = before.user; rate.before = null }
    else if (now !== rate.user) {
      rate.before = rate.written < rate.user ? {slowed:rate.written,user:rate.user} : null
      rate.user = now
    }
  }
  function writeRate(value) {
    if (video.playbackRate !== value) video.playbackRate = value
    rate.written = value
  }
  function slowVideo(ratio) {
    const factor = Math.max(.7,Math.min(1,1.25/ratio))
    // nothing loaded, or still the ad's media: the speed on the element is not the clip's
    if (!video.readyState || adLoaded() || !rate && factor === 1) return
    if (!rate) { rate = {user:video.playbackRate,written:video.playbackRate}; reloaded = false }
    reconcileRate()
    writeRate(rate.user*factor)
    if (factor < 1 && performance.now() >= settled) rate.slowed = rate.written
  }
  function restoreRate() {
    if (!rate) return
    reconcileRate()
    writeRate(rate.user)
  }
  function holdOriginal() {
    if (saved) return
    saved = {volume:video.volume,muted:video.muted}
    audibleAt = 0
    level = 1
    written = video.volume
    rampAt = performance.now()
  }
  function releaseOriginal() {
    // Once when an ad starts. Then its speed is neither read nor written until sync() sees the clip again.
    if (!adWait) restoreRate()
    if (!saved) return
    reconcile()
    write(saved.volume)
    saved = null
  }
  function applyOriginal(active) {
    if (!saved) return
    const now = performance.now()
    const dt = Math.min(now-rampAt,RAMP)
    rampAt = now
    reconcile()
    if (original() === 'mute' || original() === 'music') {
      // Silence by volume, not by muted, so the user's own mute press stays visible on the element.
      // Not exactly 0: a user move to 0 would then be a change we can see and keep.
      level = 0
      if (video.volume !== SILENT) write(SILENT)
      return
    }
    const target = active ? ducked() : 1
    const step = (1-ducked())*dt/RAMP
    if (level === 0) level = 1
    level = level < target ? Math.min(target,level+step) : Math.max(target,level-step)
    const volume = saved.volume*level
    if (Math.abs(video.volume-volume) > .001) write(volume)
  }
  // Three seconds after the Thai sound starts the panel leaves the picture: once for each start, and
  // never while it is in use. Hiding is not closing: sound, subtitles and jobs go on.
  let hideTimer, playedAudio = false, allowAutoHide = false, pointerInside = false
  function scheduleHide() {
    clearTimeout(hideTimer)
    if (!playedAudio || !allowAutoHide || host.hidden || menuStack.length || redoing && activeSource()==='local' || pointerInside || root.activeElement?.matches(':focus-visible')) return
    hideTimer = setTimeout(hide,3000)
  }
  function hide() {
    clearTimeout(hideTimer)
    allowAutoHide = pointerInside = false
    const focused = root.activeElement
    host.hidden = true
    if (focused) document.getElementById('redub-player-button')?.focus({preventScroll:true})
  }
  function show() {
    clearTimeout(hideTimer)
    allowAutoHide = false
    host.hidden = false
    label()
  }
  // The keyboard shortcut: the dub on or off, with the panel out of the way.
  async function listen() {
    if (dubActive) return mute()
    chosen.mode = 'dub'
    if (mode()!=='dub') { kind = 'dub'; await refresh() }
    if (generated?.length) start(playFrom())
    else { show(); say(T('say.noVoice')) }
  }
  host.addEventListener('redub-listen',listen)
  host.addEventListener('toggle-panel',()=>{ if (host.hidden) show(); else hide() })
  host.addEventListener('redub-show',show)
  host.addEventListener('redub-start',()=>{ startQueued = true; show() })
  for (const type of ['pointerenter','pointermove','pointerleave']) {
    host.addEventListener(type,()=>{
      const inside = type!=='pointerleave'
      if (inside===pointerInside) return
      pointerInside = inside
      scheduleHide()
    })
  }
  for (const type of ['focusin','focusout']) root.addEventListener(type,()=>queueMicrotask(scheduleHide))
  function close() {
    // gone first: nothing below may report a state for this clip
    host.remove()
    reset()
    clearTimeout(poll)
    clearTimeout(findTimer)
    clearTimeout(voiceTimer)
    clearTimeout(localRetry)
    clearTimeout(hideTimer)
    disarmRedo()
    clearTimeout(removeArmed)
    localPort?.disconnect()
    localPort = null
    cancelAnimationFrame(frame)
    events.abort()
    resized.disconnect()
    stopAudio()
    clearTimeout(bgPoll)
    bgAudio.pause()
    if (bgUrl) URL.revokeObjectURL(bgUrl)
    bgUrl = null
    bgAudio.removeAttribute('src')
    bgAudio.load()
    subsHost.remove()
    waitHost.remove()
    stripHost.remove()
  }
  host.addEventListener('close',close,{once:true})
  // Sent by the worker to every watch tab just before the extension reloads.
  host.addEventListener('redub-teardown',close,{once:true})
  for (const event of ['click','dblclick','keydown','pointerdown']) {
    host.addEventListener(event,e => e.stopPropagation())
  }
  el('#close').onclick = hide
  el('#library').onclick = () => act('library')
  const options = {signal:events.signal}
  // full screen and theatre mode move the control bar
  const resized = new ResizeObserver(placePanel)
  resized.observe(player)
  for (const event of ['pause','waiting','seeking','ended']) {
    video.addEventListener(event,() => { stopAudio(); bgAudio.pause() },options)
  }
  video.addEventListener('emptied',() => { reloaded = true },options)
  video.addEventListener('pause',() => {
    if (pausingByRedub) { pausingByRedub = false; return }
    userPaused = true
    if (waiting) clearWait()
  },options)
  video.addEventListener('play',() => {
    if (resumingByRedub) { resumingByRedub = false; return }
    userPaused = false
    if (waiting) {
      clearWait()
      skipGap = true
    }
  },options)
  video.addEventListener('seeking',() => {
    if (waiting) {
      const wasPaused = video.paused
      clearWait()
      userPaused = wasPaused
    }
  },options)
  for (const event of ['loadedmetadata','durationchange']) {
    video.addEventListener(event,() => {
      syncPicker()
      // no frames in a hidden tab: a held start looks now, and when the length has settled (the tab may be hidden by then)
      if (document.hidden && heldStart) sync()
      setTimeout(()=>{ if (heldStart && host.isConnected) sync() },3100)
    },options)
  }
  window.addEventListener('pagehide',close,options)
  video.addEventListener('ended',()=>{if (dubActive) { reset(); renderSubs(''); label() }},options)
  video.addEventListener('timeupdate',()=>{if (document.hidden && (dubActive || subsOn || heldStart || wantPlay)) sync()},options)
  // the range button names the minutes from where the video is
  video.addEventListener('timeupdate',()=>{if (!host.hidden && (!dubActive || redoing) && !pending) label()},options)
  document.addEventListener('yt-navigate-finish',() => {if (key() !== videoId) close()},options)
  function reset() {
    clearWait()
    skipGap = false
    stopAudio()
    bgAudio.pause()
    releaseOriginal()
    if (!adWait) rate = null
    clearTimeout(hideTimer)
    playedAudio = false
    current = -1
    currentRow = -1
    pendingRow = -1
    failed = dubActive = false
    card.classList.remove('playing')
  }
  // Dub volume: audio.volume stops at 100 %, so a Web Audio gain node carries it. The context is made
  // inside the click that starts a dub (autoplay rules); until then, and if it fails, audio.volume is used.
  let audioCtx = null, gainNode = null
  function applyGain() {
    const percent = settings.dubVolume ?? 100
    const g = percent/100
    if (gainNode) gainNode.gain.value = g
    else audio.volume = Math.min(1, g)
    host.dataset.dubGain = String(g)
    host.dataset.dubPath = gainNode ? 'gain' : 'volume'
    const slider = el('#dub-volume')
    if (slider.value!==String(percent)) slider.value = String(percent)
    slider.style.setProperty('--fill',percent/2+'%')
    setText(slider.nextElementSibling,percent+'%')
  }
  function setDubVolume(value) { saveSettings({dubVolume:Number(value)}); applyGain() }
  function ensureGain() {
    // a context made without a user gesture on this page stays suspended and would mute the dub
    // (the keyboard shortcut in a tab never clicked): use audio.volume until the page is activated
    if (!audioCtx && !navigator.userActivation?.hasBeenActive) return applyGain()
    if (!audioCtx) {
      try {
        audioCtx = new AudioContext()
        gainNode = audioCtx.createGain()
        audioCtx.createMediaElementSource(audio).connect(gainNode).connect(audioCtx.destination)
        audio.volume = 1
      } catch { audioCtx = gainNode = null }
    }
    audioCtx?.resume().catch(()=>{})
    applyGain()
  }
  el('#dub-volume').oninput = e => setDubVolume(e.target.value)
  // The original's level under the dub: 0 is "off", anything else lowers it to that much of the user's own volume.
  function showOriginal() {
    const slider = el('#original-volume'), percent = el('#original').value==='mute' ? 0 : settings.originalVolume
    if (slider.value!==String(percent)) slider.value = String(percent)
    slider.style.setProperty('--fill',percent+'%')
    setText(slider.nextElementSibling,percent+'%')
    el('#original-row').hidden = el('#original').value==='music'
    setText(el('#dub-subs .k'),T('pv.subSwitch'))
    el('#dub-subs').setAttribute('aria-checked',String(settings.dubSubs!==false))
  }
  el('#original-volume').oninput = e => {
    const percent = Number(e.target.value)
    if (percent) saveSettings({originalVolume:percent,original:'duck'})
    else saveSettings({original:'mute'})
    el('#original').value = percent ? 'duck' : 'mute'
    showOriginal()
  }
  el('#original').addEventListener('change',showOriginal)
  el('#dub-subs').onclick = () => { saveSettings({dubSubs:settings.dubSubs===false}); showOriginal() }
  // from: move the video there first (a finished part that is not where the viewer stands).
  function start(from) {
    request++
    autoplayBlocked = false
    ensureGain()
    reset()
    if (inAd()) {
      label()
      say(T('say.afterAd'))
      return
    }
    if (subsOn) showSubs(false)
    until = 0
    skipWait = false
    skipGap = false
    userPaused = false
    dubActive = true
    allowAutoHide = !host.hidden
    cues = generated
    card.classList.add('playing')
    holdOriginal()
    if (el('#original').value==='music') loadBackground()
    if (from!==undefined) video.currentTime = from
    else if (!jobBusy && video.currentTime >= cues.at(-1)[1]) video.currentTime = cues[0][0]
    showOriginal()
    label()
    video.play().catch(e => {
      if (!dubActive || !video.paused) return
      reset()
      if (e?.name==='NotAllowedError') { autoplayBlocked = true; show() }
      else { label(); say(T('say.playFirst')) }
    })
  }
  async function choose(action) {
    const token = ++request
    reset()
    until = 0
    wantThai = action === 'thai'
    say(T('say.openingCc'))
    label()
    const ok = await chrome.runtime.sendMessage({action,selected:select.value}).catch(() => false)
    if (request !== token) return
    if (ok) until = Date.now()+10000
    else say(T('say.badTrack'))
  }
  // Panel settings live in chrome.storage.local under "settings". Only the user's own change
  // events save; values set from the library (pinned) are set programmatically and never saved.
  const defaults = {provider:'openrouter',model:'gemini-4-neon-medium',mode:'sub',subsize:'1',subpos:'bottom',voice:'edge-premwadee',original:'duck',originalVolume:20,dubSubs:true,dubVolume:100,direct:'listen',uiLang:'auto',localVoice:''}
  function pick(select,value) {
    if ([...select.options].some(o=>o.value===String(value) && !o.disabled)) select.value=String(value)
  }
  async function loadSettings() {
    let stored = null
    try { stored = (await chrome.storage.local.get('settings')).settings } catch {}
    // without a stored mode nobody chose subtitles, so they do not show by themselves
    settings = {...defaults,mode:undefined,...(stored && typeof stored==='object' ? stored : {})}
    globalThis.redubSetLang(settings.uiLang)
    globalThis.redubApplyI18n(root)
    pick(provider,settings.provider)
    pick(modelSelect,settings.model)
    pick(el('#voice'),settings.voice)
    pick(el('#original'),settings.original)
    pick(el('#direct'),settings.direct)
    pick(el('#subsize'),settings.subsize)
    pick(el('#subpos'),settings.subpos)
    const within = (value,max,step,fallback) => Number.isFinite(value) ? Math.max(0,Math.min(max,Math.round(value/step)*step)) : fallback
    settings.dubVolume = within(Number(settings.dubVolume),200,10,100)
    settings.originalVolume = within(Number(settings.originalVolume),100,5,20)
    applyGain()
    showOriginal()
    return settings
  }
  // Each control saves only its own field, merged into what storage holds at save time, so a
  // pinned library provider or a failed load never overwrites other stored values.
  let saving = Promise.resolve()
  function saveSettings(patch) {
    settings = {...settings,...patch}
    saving = saving.then(async () => {
      let stored = {}
      try { stored = (await chrome.storage.local.get('settings')).settings || {} } catch {}
      try { await chrome.storage.local.set({settings:{...stored,...patch}}) } catch {}
    })
  }
  el('#voice').addEventListener('change',e=>saveSettings(activeSource()==='local' ? {localVoice:e.target.value} : {voice:e.target.value}))
  provider.addEventListener('change',()=>{ if (activeSource()!=='local') saveSettings({provider:provider.value}) })
  modelSelect.addEventListener('change',()=>{ if (activeSource()!=='local') saveSettings({model:modelSelect.value}) })
  el('#original').addEventListener('change',e=>saveSettings({original:e.target.value}))
  el('#direct').addEventListener('change',e=>saveSettings({direct:e.target.value}))
  el('#subsize').addEventListener('change',e=>saveSettings({subsize:e.target.value}))
  el('#subpos').addEventListener('change',e=>saveSettings({subpos:e.target.value}))
  root.addEventListener('change',()=>syncRows())
  el('#back').onclick = back
  // Escape goes one step back, then hides the panel. Another control that has the focus keeps its own Escape.
  window.addEventListener('keydown',e => {
    if (e.key!=='Escape' || host.hidden || e.defaultPrevented) return
    if (![host,player,document.body,document.documentElement].includes(e.target) && e.target.id!=='redub-player-button') return
    e.preventDefault()
    e.stopImmediatePropagation()
    if (menuStack.length) back()
    else if (pickerOpen || redoing) closeAsking()
    else hide()
  },{capture:true,signal:events.signal})
  // Takes over a library item or a job, unless the user picked something else or started a job while
  // it was looked up. Everything the panel shows changes in one step, after the wait for the local engine.
  // A voice or translator is a choice of the service: an item of this device would undo it.
  const libraryLate = source => !host.isConnected || !itemSource && (userChose || Boolean(jobSource) ||
    source==='local' && !!(chosen.voice || chosen.provider || chosen.model))
  // voice: the item's own, on this device; without one the item has subtitles only.
  async function pinSelection({lang:code,track,provider:made,model,source},voice) {
    if (libraryLate(source)) return
    if (source==='local') await openLocal(source)
    if (libraryLate(source)) return
    const madeWith = {provider:made,model}
    if ((chosen.provider || chosen.model) && source!=='local' && made!==provider.value) { made = provider.value; model = undefined }
    const selection = pinned = {lang:code,track,provider:made,model,source,made:madeWith}
    if (source==='local') { own = {...madeWith,voice}; pairHeld = false; chooseLocal() }
    else own = null
    libraryLoaded = true
    lang = code
    if (source!=='local' && [...provider.options].some(o=>o.value===made)) provider.value = made
    if (made==='gemini' && !chosen.model && [...modelSelect.options].some(o=>o.value===model)) modelSelect.value = model
    if (source==='local') provider.disabled = modelSelect.disabled = true
    if (source!==engine) await loadVoices()
    return pinned===selection && host.isConnected
  }
  // The newest library item wins, so a video with stored subtitles opens ready.
  async function loadLibrary() {
    const result = await ask({id:videoId,action:'library',engine}).catch(()=>null)
    if (!Array.isArray(result?.items)) return
    libraryLoaded = !result.serviceFailure || engine==='local'
    for (const i of result.items) if (i.source==='local') remember(i.provider,!!(i.voices?.length || i.rangeVoices?.length))
    if (result.background && engine==='service') take(result.background,result.backgroundPct,result.backgroundError,result.backgroundPhase,result.backgroundFailure)
    clearTimeout(findTimer)
    finding = ''
    // A paid job that runs is what is shown, with its stop button: until its first sentence is stored, an
    // older dub of the clip would hide it.
    const paidJob = (Array.isArray(result.jobs) ? result.jobs : []).find(j=>j.source==='local' && j.provider==='openrouter' && j.lang &&
      !['ready','error'].includes(j.stage))
    if (paidJob && (!itemSource || itemSource==='local')) return follow([paidJob])
    // Skip a Gemini item whose model is no longer offered: the panel could not ask for it.
    const offered = m => [...modelSelect.options].some(o=>o.value===m)
    const items = itemSource ? result.items.filter(item=>item.source===itemSource) : result.items
    let item = items.find(i=>i.provider!=='gemini' || offered(i.model))
    const localVoices = i => i.source==='local' ? [...(i.voices || []),...(i.rangeVoices || []).map(r=>r.voice)] : []
    // subtitles made later with the other translator do not hide a dub, unless subtitles were last asked for
    if (item?.source==='local' && !localVoices(item).length && (itemDub || settings.mode!=='sub')) item = items.find(i=>localVoices(i).length) || item
    if (!item) return follow(itemSource ? result.jobs.filter(j=>j.source===itemSource) : result.jobs)
    const spoken = localVoices(item)
    if (!await pinSelection(item,spoken.includes(settings.localVoice) ? settings.localVoice : spoken[0])) return
    // A clip with a ready voice other than the remembered one uses that voice for this clip only.
    const voice = el('#voice')
    if (item.source!=='local' && !chosen.voice && item.voices?.length && !item.voices.includes(voice.value) && [...voice.options].some(o=>o.value===item.voices[0])) voice.value = item.voices[0]
    // Stored subtitles show by themselves for a user who last asked for subtitles only.
    if (settings.mode==='sub' && chosen.mode!=='dub' && !itemDub && !['voices','partialVoices','rangeVoices'].some(k=>item[k]?.length)) { kind = 'sub'; autoShow = 'library' }
  }
  // A clip queued from the library page with nothing stored yet: follow its job. Failed jobs
  // are not followed. Settings come from the job, for this clip only, and are never saved.
  async function follow(jobs) {
    const live = (Array.isArray(jobs) ? jobs : []).filter(j=>j.stage!=='error')
    const job = live.find(j=>j.lang) || (itemSource && jobs.find(j=>j.lang))
    if (job) {
      if (!await pinSelection(job,job.mode==='dub' ? job.voice : undefined)) return
      if (!chosen.mode) kind = job.mode==='dub' ? 'dub' : 'sub'
      if (job.source!=='local' && !chosen.voice) pick(el('#voice'),job.voice)
    } else if (live.length) {
      // the link is still waiting or being probed: look again in 3 s. finding holds the label.
      const wait = live.find(j=>j.stage==='queued')
      finding = T('job.fromLibrary')+' • '+(live.some(j=>j.stage==='resolve') || !wait ? T('stage.resolve') : wait.position ? T('job.queuedAt',{n:wait.position}) : T('stage.queued'))
      findTimer = setTimeout(async () => {
        if (!host.isConnected || key() !== videoId) return
        finding = ''
        await loadLibrary()
        if (!host.isConnected) return
        if (finding) return label()
        if (pinned) { selectPinned(); lang = pinned.lang }
        refresh()
      },3000)
    } else if (settings.mode==='sub' && chosen.mode!=='dub' && !itemDub && jobs?.some?.(j=>j.mode==='sub')) kind = 'sub'   // so its failure is told
  }
  let ytThai = false
  // Shared by loadTracks() and the user's own change of track.
  function trackChanged() {
    const track = tracks[select.selectedIndex]
    lang = pinned ? pinned.lang : track.code
    if (dubActive) reset()
    if (subsOn) showSubs(false)
    ytThai = !!track.translate && track.code!=='th'
    checkLanguagePack()
    return refresh()
  }
  function selectPinned() {
    if (!tracks.length) return
    const match = pinned && tracks.find(t=>t.code===pinned.lang && (!pinned.track || t.id===pinned.track))
    // YouTube's own caption track first, but only in a language Redub translates: a clip shown with
    // Arabic captions that also has English opens on English, not on a locked panel.
    const current = tracks.find(t=>t.current)
    select.value = (match || (current && LANG.has(current.code) ? current : null) || tracks.find(t=>t.code==='th') ||
      tracks.find(t=>LANG.has(t.code)) || current || tracks[0]).id
  }
  async function loadTracks() {
    pending = true
    label()
    select.replaceChildren()
    const [list,length] = await Promise.all(['list','length'].map(action=>chrome.runtime.sendMessage({action}).catch(()=>null)))
    tracks = list || []
    statedLength = Number(length) || 0
    // a regional track (en-US, zh-Hant) is its base language; the track id keeps the region
    if (Array.isArray(tracks)) tracks = tracks.map(t=>({...t,code:baseCode(t.code)}))
    captionsAvailable = tracks.length>0
    if (!tracks?.length) {
      if (pinned) { checkLanguagePack(); return refresh() }
      forgetJob()
      pending = false
      return syncPicker()
    }
    for (const t of tracks) select.add(new Option(trackName(t),t.id))
    selectPinned()
    select.onchange = async () => {
      ++generation
      userChose = true
      spokenWith.clear()   // it was about another language
      const previous = activeSource()
      pinned = own = null
      pairHeld = false
      jobSource = null
      itemSource = null
      libraryLoaded = true
      if (previous!==activeSource()) await loadVoices()
      else if (previous==='local') chooseLocal()
      return trackChanged()
    }
    return trackChanged()
  }
  function tick() {
    frame = requestAnimationFrame(tick)
    sync()
  }
  // Place and size the subtitle like YouTube captions: above the controls when they show.
  function renderSubs(text) {
    if (text !== shown) {
      shown = text
      subsLine.replaceChildren(...(text ? [Object.assign(document.createElement('span'),{textContent:text})] : []))
    }
    if (!text) return
    const h = player.clientHeight || 360
    const scale = Number(el('#subsize').value) || 1
    subsLine.style.fontSize = Math.round(Math.min(56,Math.max(14,h*.048*scale)))+'px'
    const controls = !player.classList.contains('ytp-autohide')
    if (el('#subpos').value === 'top') { subsHost.style.top = '7%'; subsHost.style.bottom = '' }
    else { subsHost.style.top = ''; subsHost.style.bottom = controls ? (h*.04+56)+'px' : '5%' }
  }
  function lineAt(list,time) {
    return list?.find(([a,b]) => time >= a && time < b)?.[2] || ''
  }
  let adWait = false, knownLength
  function sync() {
    if (!chrome.runtime?.id || !host.isConnected || !video.isConnected || key() !== videoId) return close()
    if (pricesOld()) label()   // no frames run in a hidden tab: this is also its first one back
    if (heldStart) askLength()
    const length = clipLength()
    if (!Object.is(length,knownLength)) {
      knownLength = length
      // a part picked before the length was known starts from what is known now
      if (pickerBlank && pickerOpen && length>0) { pickerBlank = false; initPickerAt(clipTime()) }
      syncPicker()
    }
    if (inAd()) {
      stopAudio()
      bgAudio.pause()
      releaseOriginal()
      renderSubs('')
      say(T(heldStart ? 'pv.afterAd' : 'say.ad'))
      adSeen = Date.now()
      if (!adWait) { adWait = true; label() }
      return
    }
    if (adWait) { adWait = false; reloaded = true; say(''); syncPicker() }
    clipTime()
    if (wantPlay && jobStage==='ready') autoplay()
    if (heldStart && !clockMissing()) {
      const {action,preparation} = heldStart
      heldStart = null
      // it was free when it was pressed: another voice or a key came since
      if (costs(action)) { say(''); show() }
      else act(action,preparation)
    }
    if (player.querySelector('.ytp-error')?.innerText?.trim()) {
      if (dubActive) reset()
      until = 0
      renderSubs('')
      say(T('say.ytError'))
      return
    }
    if (heldStart && isLive()) { heldStart = null; say(T('pv.live')); label() }
    if (heldStart) say(T('pv.readingClip'))
    if (until) {
      const line = player.querySelector('.ytp-caption-window-container')?.textContent?.trim() || ''
      const found = wantThai ? /[\u0E00-\u0E7F]/.test(line) : !!line
      if (found || Date.now() > until) {
        say(found ? T('say.ccFound') : T('say.ccNone'))
        until = 0
      }
    }
    showBackground()
    layoutStrip()
    // the dub was turned off during an ad: the clip still gets the user's speed back
    if (!dubActive && rate && video.readyState && !adLoaded()) { restoreRate(); rate = null }
    if (!dubActive) return renderSubs(subsOn ? lineAt(subCues,video.currentTime) : '')
    if (video.seeking) return
    holdOriginal()
    const time = video.currentTime
    const index = cues.findIndex(([a,b]) => time >= a && time < b)
    const previous = cues[current]
    const remaining = audio.duration - audio.currentTime
    // Only a clip that has started can finish in the gap after its cue.
    const tail = index < 0 && previous && time >= previous[1] &&
      time < previous[1] + 2 && !starting && !video.paused && !audio.paused && !audio.error && remaining > 0 && remaining < 1
    {
      if (mode()==='dub') {
        if (spanAt(time) || !inJobRange(time)) skipGap = false
        if (waiting) {
          if (!jobBusy || jobStage==='stopping' || skipWait || !inJobRange(time) || readyToResume(time)) {
            resumeWait()
          }
        } else if (jobBusy && jobStage!=='stopping' && !skipWait && !skipGap && !video.paused && !userPaused && inJobRange(time) && !spanAt(time)) {
          enterWait()
          return
        }
      }
    }
    if (tail) {
      slowVideo(speeds[currentRow] || 1)
      audio.playbackRate = video.playbackRate * clipSpeed
      audibleAt = performance.now()
      applyOriginal(true)
      renderSubs(settings.dubSubs===false ? '' : lineAt(generatedSubs,time) || '')
      syncBackground(time)
      return
    }
    const row = index >= 0 ? rowOf(cues[index], index) : -1
    // Before the clip loads. Between two sentences the next one counts when it starts within 0.3 s.
    const paced = index >= 0 ? index : cues.findIndex(([a]) => a > time && a-time <= .3)
    slowVideo(paced >= 0 && speeds[rowOf(cues[paced],paced)] || 1)
    if (row !== currentRow) {
      stopAudio()
      current = index
      currentRow = row
      failed = false
      loadAudio(index)
    } else {
      current = index
    }
    const line = lineAt(generatedSubs,time) || ''
    renderSubs(settings.dubSubs===false ? '' : line)
    if (failed) {
      reset()
      renderSubs('')
      jobStage = 'error'
      technicalText = T('say.audioFailed')
      label()
      return
    }
    if (!audio.paused) audibleAt = performance.now()
    // Stay ducked across the short gap while the next clip loads, so consecutive lines do not pump.
    applyOriginal(index >= 0 && performance.now()-audibleAt < HOLD)
    syncBackground(time)
    if (index < 0 || loading || failed || waiting || pendingRow >= 0 || video.paused || video.readyState < 3) return
    if (starting && audio.error) { failed = true; return }
    const offset = (time - cues[index][0]) * clipSpeed
    const late = Math.abs(audio.currentTime-offset) > .15
    if (offset >= audio.duration) {
      // The words are over. A clip that is this late would only go on from its old position.
      if (starting || late) stopAudio()
      return
    }
    audio.playbackRate = video.playbackRate * clipSpeed
    if (starting) return
    if (!audio.paused) {
      // One catch-up after a slow start; if the seek itself was slow, the next one waits a second.
      if (late && !audio.seeking && audio.readyState >= 3 && performance.now() >= nextSeek) {
        nextSeek = performance.now()+1000
        audio.currentTime = offset
      }
      return
    }
    // The clip ended a moment before its time: play() would start it again from zero.
    if (audio.ended && !late) return
    if (late) audio.currentTime = offset
    nextSeek = 0
    const start = starting = audio.play()
    start.then(() => {
      if (starting!==start) return
      starting = null
      if (!playedAudio) {
        playedAudio = true
        scheduleHide()
        chrome.runtime.sendMessage({service:'redub',action:'played',id:videoId}).catch(()=>{})
      }
      // align now: in a hidden tab the next call is a quarter of a second away
      sync()
    },e => {
      if (starting!==start) return
      starting = null
      if (e.name==='NotAllowedError') { reset(); autoplayBlocked = true; show() }
      else if (e.name!=='AbortError') failed = true
    })
  }
  // A newer Redub deployed on the service (asked once per open; no answer, no line).
  let newer = null
  function renderUpdate() {
    const text = {newer:'update.newer','extension-old':'update.extensionOld','service-old':'update.serviceOld'}[newer]
    if (!text || !host.isConnected) return
    const line = el('#update')
    line.replaceChildren(T(text)+(newer==='service-old' ? '' : ' • '))
    if (newer!=='service-old') {
      const reload = Object.assign(document.createElement('button'),{textContent:T('update.reload')})
      reload.onclick = () => { reload.disabled = true; chrome.runtime.sendMessage({service:'redub',action:'reload'}).catch(()=>{}) }
      line.append(reload,' ('+T('update.panelCloses')+')')
    }
    line.hidden = false
  }

  // The settings page changed the interface language: every text in the panel follows, now.
  // Voice names and the readiness words come from the service, so those are asked again.
  function relabel() {
    globalThis.redubApplyI18n(root)
    tracks.forEach((t,i)=>{ if (select.options[i]) select.options[i].text = trackName(t) })
    disarmRedo()
    disarmRemove()
    waitOriginal.textContent = T('pv.waitOriginal')
    if (waiting) waitMsg.textContent = T('dub.waiting')
    showBackground()
    renderUpdate()
    if (menuStack.length) rerender()
    if (finding) { finding = ''; clearTimeout(findTimer); loadLibrary().then(()=>{ if (!finding) refresh() }) }
    else if (updated && !dubActive) refresh('status',undefined,{poll:true})
    syncPicker()
    loadVoices()
  }
  chrome.storage.onChanged.addListener((changes,area)=>{
    if (area!=='local' || !changes.settings || !host.isConnected) return
    const wanted = changes.settings.newValue?.localVoice ?? defaults.localVoice
    if (wanted!==settings.localVoice) {
      settings = {...settings,localVoice:wanted}
      const before = localVoice
      chooseLocal()
      if (activeSource()==='local' && localVoice!==before) {
        el('#voice').value = localVoice
        if (updated && !pending && mode()==='dub') refresh()
        else label()
      }
    }
    const now = changes.settings.newValue?.uiLang ?? defaults.uiLang
    if (now===settings.uiLang) return
    settings = {...settings,uiLang:now}
    globalThis.redubSetLang(now)
    relabel()
  })
  tick()
  const initialized=loadSettings().then(selectEngine).then(async () => {
    if (engine==='service') {
      ask({id:videoId,action:'version',source:'service'}).then(r=>{ newer = r?.update; renderUpdate() },()=>{})
    }
    if (activeSource()!=='ask' && !localUnavailable()) await loadVoices()
    await loadLibrary()
    return loadTracks()
  })
  initialized.then(() => { if (listenNow && host.isConnected) listen() }, () => {})
})()
