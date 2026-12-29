// What the panel shows for a state: title, detail and buttons in plain words. Pure: no page, chrome
// or timers. Injected before youtube.js, and required by the Node tests.
;(() => {
  const LANGS = new Set(['ja','en','zh','ko','th'])
  const RESTING = new Set([undefined,'idle','ready','error','offline','rejected','unsupported','stopping'])
  const LONG = 600, PART = 540
  // why a paid job can fail; the texts have the same names
  const PAID_FAILURES = new Set(['credit','key-bad','key-removed','key-permission','provider','model-missing'])

  const clock = sec => {
    const s = Math.max(0,Math.floor(sec || 0)), h = Math.floor(s/3600), m = Math.floor(s%3600/60)
    return (h ? h+':'+String(m).padStart(2,'0') : m)+':'+String(s%60).padStart(2,'0')
  }
  const money = usd => '$'+usd.toFixed(2)
  // Nine minutes from `time`, and near the end at least the last minute.
  const range = (time, duration) => {
    const end = Math.floor(duration)
    const from = Math.max(0,Math.min(Math.floor(time || 0),end-60))
    return {from,to:Math.min(end,from+PART)}
  }

  function redubPanelView(s) {
    const T = (key, params) => globalThis.redubT('pv.'+key,params)
    const local = s.engine==='local'
    // a copy without the runtime folder: subtitles and finished dubs work, a new dub cannot
    const noVoice = local && !!s.noVoice
    const pct = Math.max(0,Math.min(100,Math.round(Number(s.pct) || 0)))
    const busy = !RESTING.has(s.stage) || !!s.replacing
    const until = Math.max(0,...(s.covered || []).map(span=>span[1]))
    const usable = (s.tracks || []).filter(t=>LANGS.has(t.code)).length
    const long = Number.isFinite(s.duration) && s.duration>=LONG
    const asking = !busy && !!(s.redo || s.picking)
    // Why a price is not known, beyond "not yet".
    const unread = s.live ? T('live') : s.noLength ? T('readingClip') : ''
    // The service says its price in the detail; its buttons carry none.
    const price = local || !s.paid ? '' : s.price ? T('price',{price:s.price}) : unread || T('paid')
    // On this device every button that starts work carries its own price: 0 is free, and while it is null the button waits.
    const known = usd => Number.isFinite(usd) ? usd : null
    const {voice,fee,skipped:skippedUsd,subs:subsUsd} = Object.fromEntries(['voice','fee','skipped','subs'].map(k=>[k,known(s.prices?.[k])]))
    const dubUsd = voice===null || fee===null ? null : Math.round((voice+fee)*100)/100
    const usdOf = {start:dubUsd,continue:dubUsd,retry:s.subOnly ? subsUsd : dubUsd,retrySkipped:skippedUsd,subs:subsUsd,resub:subsUsd,
      basic:0,downloadStart:0,retryDownload:0}
    const action = item => {
      const [id,label] = Array.isArray(item) ? item : [item,item]
      if (!local || s.pending || !(id in usdOf) || label==='hideSubs') return {id,label:T(label)}
      const usd = usdOf[id]
      return {id,label:T(label),usd,price:usd===null ? T('pricing') : usd ? '≈ '+money(usd) : T('noCost'),...(usd===null && {disabled:true})}
    }
    // What the price of a button is made of. Its rounded parts add up to the number on the button.
    const partsOf = ({id,usd}) => {
      if (usd===null) return unread
      const [spoken,translated] = id==='retrySkipped' ? [usd,0] : ['subs','resub'].includes(id) || id==='retry' && s.subOnly ? [0,usd] : [voice,fee]
      return [spoken && T('voicePart',{price:money(spoken)}),translated && T('subsPart',{price:money(translated)})].filter(Boolean).join(' + ')
    }
    // making it again is chosen while the old dub may go on playing
    const again = local && !!s.redo && !busy
    // the sound that can be turned off, or on, beside any other message
    const sound = s.playing ? ['mute'] : s.saved && !s.subOnly ? ['play'] : []

    // Making a finished dub again, or its skipped sentences, failed: why, and what the same failure offers
    // on its own. canRetry: the last request can be sent again as it was.
    const code = s.failure?.code
    const tried = local && s.stage==='ready' && PAID_FAILURES.has(code) ? T('tried')+' · '+T(code) : ''
    const retried = !!tried && code==='provider' && !!s.canRetry && !noVoice
    const help = !tried ? [] : code==='credit' ? ['credits'] : code!=='provider' ? [['settings','openSettings']] : retried ? ['retry'] : []

    function make(name,{title=T(name),detail='',primary=null,secondary=[],progress=null,tune=false,button='attention'}) {
      const here = long ? range(s.currentTime,s.duration) : null
      const main = primary && action(primary), others = secondary.map(action), all = [main,...others].filter(Boolean)
      const priced = [main,others.find(a=>a.id==='continue')].find(a=>a && 'usd' in a && a.usd!==0)
      return {
        name,title,detail:[detail,priced && partsOf(priced)].filter(Boolean).join(' · '),progress,primary:main,secondary:others,
        note:s.priceChecked===false && all.some(a=>a.usd>0) ? T('priceUnchecked') : '',
        showRange:long && ['idle','novoice'].includes(name) && !s.pending && !s.picking,
        // what is stored can be made again or deleted from "ปรับแต่ง", whatever went wrong
        showTune:tune || !!s.stored && !busy && !asking && name!=='first',
        range:here && {...here,label:T('here',{min:Math.max(1,Math.round((here.to-here.from)/60))}),
          whole:T('whole',{time:clock(s.duration)})},
        button:{state:s.playing && again ? 'playing' : button,pct:button==='busy' ? pct : 0},
      }
    }

    if (s.pending) return make('idle',{detail:T('checking'),primary:'start',button:'idle'})
    if (s.finding) return make('queued',{detail:s.finding,button:'busy'})
    if (['offline','rejected'].includes(s.stage)) {
      return local ? make('error',{title:T('localDown'),primary:'reconnect',secondary:s.playing ? ['mute'] : []})
        : make('service',{detail:T(s.stage==='rejected' ? 'serviceRefused' : s.pinned ? 'serviceWait' : 'serviceHelp'),
          primary:'reconnect',secondary:s.playing ? ['mute'] : s.pinned ? [] : ['local']})
    }
    if (s.stage==='error' && !asking) return problem()
    // refused only once its turn came: what was finished before still is
    if (local && s.stage==='ready' && code==='price' && s.refused && !asking) return repriced()
    if (s.waiting) return make('playing',{title:T('waiting'),detail:T('waitingHelp'),progress:pct,
      primary:['original','waitOriginal'],secondary:['stop'],button:'playing'})
    if (s.playing && tried && !again) return make('playing',{detail:tried,
      primary:'mute',secondary:help,tune:true,button:'playing'})
    if (s.playing && !again) return make('playing',{detail:until ? T('partial',{time:clock(until)})+(busy ? T('goingOn') : '') : '',
      primary:'mute',secondary:busy ? ['stop'] : [],tune:true,button:'playing'})
    if (busy) return working()
    if (again && s.subOnly && s.saved) return make('idle',{title:T('resubTitle'),
      detail:s.stage==='stopping' ? T('stopping') : [subsUsd===0 && T('free'),s.losesDub && T('losesDub')].filter(Boolean).join(' · '),
      primary:'resub',secondary:['back'],button:'idle'})
    if (s.confirm && !s.subOnly && !noVoice) return make('first',{detail:T(s.langReady===false ? 'firstLang' : 'firstHelp'),
      primary:'downloadStart',secondary:['later'],button:'idle'})
    if (s.saved && !s.subOnly && !asking) {
      const stopping = s.stage==='stopping'
      if (stopping || s.stage!=='ready' || s.complete===false) return make('partial',{
        title:T('partial',{time:clock(until)}),detail:[!stopping && tried || T(stopping ? 'stopping' : s.autoplayBlocked ? 'blockedDone' : 'kept'),price].filter(Boolean).join(' · '),
        primary:'play',secondary:stopping ? [] : [...help.filter(item=>item!=='retry'),...(noVoice ? [] : ['continue',...(local ? ['again'] : [])])],tune:true,button:'ready'})
      // trying again makes the skipped sentences too
      const skipped = s.skipped>0 && !s.autoplayBlocked && !retried && (tried || T('skipped',{n:s.skipped}))
      return make('done',{...(s.autoplayBlocked ? {title:T('blockedTitle'),detail:tried || T('blockedDone')} :
        {detail:skipped || tried || T('instant')}),
        primary:'play',secondary:noVoice ? help : [...help,...(skipped ? ['retrySkipped'] : []),'redo'],tune:true,button:'ready'})
    }
    if (s.hasSubs===false && !s.saved) return make('nocaptions',{detail:T('noCc'),primary:'check'})
    if (s.stage==='unsupported') return make('language',{detail:T('languages'),primary:usable ? 'track' : null})
    if (s.keyMissing) return make('key',{detail:T('keyHelp'),primary:'local',tune:true})
    if (noVoice) return novoice()
    const hide = s.subOnly && s.saved && s.subsOn
    if (local && !s.basicChosen && (!s.paid || s.noKey)) return make('idle',{
      detail:T(s.stage==='stopping' ? 'stopping' : 'free'),primary:['subs',hide ? 'hideSubs' : 'watchSubs'],
      secondary:asking ? ['basic','back'] : ['basic'],tune:!asking,button:'idle'})
    return make('idle',{
      detail:s.stage==='stopping' ? T('stopping') : !local ? price || T('early') : !s.paid ? T('basicFree') : dubUsd===0 ? T('free') : '',primary:'start',
      secondary:asking ? (s.subOnly ? ['back'] : ['subs','back']) : hide ? [['subs','hideSubs']] : ['subs'],
      tune:!asking,button:'idle'})

    function novoice() {
      return make('novoice',{detail:T('novoiceHelp'),primary:s.subOnly && s.saved && s.subsOn ? ['subs','hideSubs'] : 'subs',
        secondary:asking ? ['back'] : sound,tune:!asking})
    }

    // The request that was refused, at its new price. refused: the button that stands for it.
    function repriced() {
      const primary = s.refused || 'start', title = {start:'idle',resub:'resubTitle'}[primary]
      return make('repriced',{title:T(title || 'repriced'),detail:title ? T('repriced') : '',primary,
        secondary:[primary==='start' ? 'subs' : 'later',...(s.playing ? ['mute'] : [])],tune:true})
    }

    function problem() {
      // a job that costs money can be made with another voice or translator, and may cost again
      const more = detail => ({detail:[detail,price].filter(Boolean).join(' · '),tune:s.engine==='service' || !!s.paid})
      if (['key-bad','key-removed','model-missing','key-permission'].includes(code))
        return make('error',{detail:T(code),primary:['settings','openSettings'],secondary:sound,tune:true})
      if (code==='credit') return make('error',{...more(T('credit')),primary:'credits',secondary:['retry']})
      if (code==='provider') return make('error',{...more(T('provider')),primary:'retry',secondary:sound})
      if (code==='price') return repriced()
      if (code==='runtime-missing' || noVoice && !s.subOnly && code!=='no-captions') return novoice()
      if (code==='voice-missing') return make('first',{detail:T(s.langReady===false ? 'firstLang' : 'firstHelp'),
        primary:'downloadStart',secondary:['later'],button:'idle'})
      if (code==='voice-download') return make('download',{detail:T('downloadHelp'),primary:'retryDownload',secondary:['later',...sound]})
      if (code==='storage-full') return make('storage',{detail:T('storageHelp'),primary:'library',secondary:['retry',...sound]})
      if (code==='translate-unavailable' && s.canTranslate===false) return make('unsupported',{detail:T('chrome'),secondary:['retry',...sound]})
      if (code==='need-click') return make('error',{title:T('needClick'),primary:'retry',secondary:sound})
      if (code==='no-captions' || ['probe','transcript'].includes(s.failedAt)) {
        if (!s.tracks?.length) return make('nocaptions',{detail:T('noCc'),primary:'check',secondary:sound})
        return make('error',{title:T('cantRead'),...more(T('cantReadHelp')),primary:'retry',secondary:[...(usable>1 ? ['track'] : []),...sound]})
      }
      if (s.keyMissing) return make('key',{detail:T('keyHelp'),primary:'local',secondary:sound,tune:true})
      if (code==='translate-unavailable' || s.failedAt==='translate') return make('translate',{...more(T('translateHelp')),primary:'retry',secondary:sound,tune:true})
      return make('error',{...more(T('kept')),primary:'retry',secondary:sound})
    }

    function working() {
      const subs = s.subOnly && s.saved ? [s.subsOn ? ['subs','hideSubs'] : 'subs'] : []
      if (s.stage==='model') return make('loading',{detail:T('mb',{n:Math.round(pct*.6)}),progress:pct,primary:'cancel',button:'busy'})
      if (s.replacing) return make('preparing',{detail:T('stopping'),progress:pct,primary:'stop',button:'busy'})
      if (s.stage==='queued') return make('queued',{detail:T('queuedHelp'),primary:'cancel',secondary:subs.length ? subs : sound,button:'busy'})
      if (s.subOnly) return make('preparing',{title:T('preparingSubs'),detail:T('subsSoon'),progress:pct,primary:'cancel',secondary:subs,button:'busy'})
      if (s.autoplayBlocked && s.saved) return make('preparing',{title:T('blockedTitle'),detail:T('blockedHelp'),progress:pct,primary:'play',secondary:['stop'],button:'ready'})
      return make('preparing',{detail:T('autoplay'),progress:pct,primary:'stop',secondary:sound,button:'busy'})
    }
  }
  // The voice on this device: the clip's own, else the chosen one, else the first better voice, else the basic one.
  // A better voice without a key counts as no choice. voices: the answer of this device's engine.
  redubPanelView.localVoice = (voices, wanted, own) => {
    const usable = id => id==='piper' || voices.some(v=>v.id===id && v.ready)
    return own || (wanted && usable(wanted) ? wanted : voices.find(v=>v.free===false && v.ready)?.id || 'piper')
  }
  // What decides the offer on this device, for the panel and the popup alike. A voice that is not in the
  // list costs money, unless it is the basic one.
  redubPanelView.localFacts = ({voices, voice, keyed, wanted, own}) => ({
    paid:!(voices.find(v=>v.id===voice)?.free ?? voice==='piper'),noKey:!keyed,
    basicChosen:voice==='piper' && (wanted==='piper' || own==='piper'),
    noVoice:voices.find(v=>v.id==='piper')?.runtimeMissing===true && (voice==='piper' || !keyed),
  })
  redubPanelView.paidFailures = PAID_FAILURES
  redubPanelView.range = range
  redubPanelView.clock = clock
  globalThis.redubPanelView = redubPanelView
  if (typeof module!=='undefined') module.exports = redubPanelView
})()
