// Library page: queue clips from pasted links, follow the queue, open ready clips with the panel.
// Titles come from YouTube, so everything from the service goes in through textContent.
const $ = s => document.querySelector(s)
const T = (key,params) => redubT(key,params)
const STAGES = ['model','queued','resolve','probe','transcript','captions','translate','voice','stopping']
const stageName = s => STAGES.includes(s) ? T('stage.'+s) : null
const providers = {openrouter:()=>'OpenRouter',gemini:()=>'Gemini',claude:()=>'Claude Code',local:()=>T('provider.local')}
// short names for the built-in voices; any other voice shows the service's catalog label
const voices = {'edge-premwadee':()=>T('voice.premwadee'),'edge-niwat':()=>T('voice.niwat'),piper:()=>T('pages.localVoiceName')}
const voiceName = v => voices[v]?.() || catalog[v] || v
// link jobs that found no track store a code; anything else (older jobs) is shown as stored
const ERRORS = {'no-track':'err.noTrack','track-failed':'err.trackFailed'}
let catalog = {}
const shortModel = m => String(m).replace(/^gemini-4-/,'')
let chosen = {}, engine = 'local', pending = {}, localRows = {}, serviceRows = {}, localRead = 'loading'

async function post(body) {
  const result = await redubAsk(body)
  if (result?.kind || ['unsupported','rejected'].includes(result?.stage) ||
      body.source==='local' && result?.stage==='error' && ['queue','videos'].includes(body.action)) {
    throw Object.assign(Error(), {kind:result.kind,status:result.status,source:result.source})
  }
  return result
}

function make(tag,cls,text) {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text!=null) e.textContent = text
  return e
}

// --- settings line -------------------------------------------------------------------------
async function loadSettings() {
  let stored
  try { stored = (await chrome.storage.local.get('settings')).settings } catch {}
  chosen = redubJobSettings(stored)
  const what = chosen.mode==='dub' ? T('lib.modeDub',{voice:voiceName(chosen.voice)}) : T('lib.modeSub')
  const who = providers[chosen.provider]()+(chosen.provider==='gemini' ? ' '+shortModel(chosen.model) :
    chosen.provider==='openrouter' && chosen.orModel ? ' '+chosen.orModel.split('/').pop() : '')
  $('#using').textContent = T('lib.using',{what,who})
}
chrome.storage.onChanged.addListener((changes,area)=>{
  if (area!=='local') return
  if (changes.noService || changes.connection || changes.serviceKnown) {
    refresh()
    loadCatalog().then(() => { last.videos = null; renderLists() })
  }
  if (!changes.settings) return
  const lang = changes.settings.newValue?.uiLang ?? REDUB_DEFAULTS.uiLang
  if (lang!==(changes.settings.oldValue?.uiLang ?? REDUB_DEFAULTS.uiLang)) {
    // the interface language changed: redraw everything, and ask for the voice names again
    redubSetLang(lang)
    document.documentElement.lang = redubLang()
    redubApplyI18n(document)
    last = {}
    renderDeletes()
    renderLists()
    loadSettings(); refresh(); renderUpdate()
    return
  }
  loadSettings()
})

// --- adding links --------------------------------------------------------------------------
$('#add').onclick = async () => {
  const button = $('#add'), note = $('#note')
  const {ids,bad} = parseLinks($('#links').value)
  if (!ids.length && !bad.length) return
  button.disabled = true
  engine = (await redubAsk({action:'engine'}).catch(() => null))?.engine || engine
  if (engine==='local') {
    if (ids.length===1 && !bad.length) {
      await chrome.runtime.sendMessage({action:'open-video',id:ids[0],source:'local'})
      $('#links').value = ''
      note.textContent = ''
    } else {
      note.textContent = T('pages.oneLink')
      note.classList.add('bad')
    }
    button.disabled = false
    return
  }
  const keep = [...bad]
  let added = 0, had = 0, failed = 0
  for (const id of ids) {
    try {
      const r = await post({action:'enqueue',id,...chosen})
      if (r.duplicate) had++
      else added++
    } catch {
      failed++
      keep.push('https://youtu.be/'+id)
    }
  }
  $('#links').value = keep.join('\n')
  const parts = []
  if (added) parts.push(T('lib.added',{n:added}))
  if (had) parts.push(T('lib.had',{n:had}))
  if (failed) parts.push(T('lib.failed',{n:failed}))
  if (bad.length) parts.push(T('lib.bad',{n:bad.length}))
  note.textContent = parts.join(' • ')
  note.classList.toggle('bad',!!(bad.length || failed))
  button.disabled = false
  refresh()
}

// --- queue ---------------------------------------------------------------------------------
function jobState(j) {
  if (j.stage==='error') {
    const why = redubFailureText(j.failure) ?? (j.error ? (ERRORS[j.error] ? T(ERRORS[j.error]) : j.error)
      : stageName(j.failedAt) ? T('lib.failedAt',{stage:stageName(j.failedAt)}) : T('lib.failedPlain'))
    return T('lib.failedPrefix',{why})
  }
  if (j.stage==='queued') return j.position ? T('job.queuedAt',{n:j.position}) : T('stage.queued')
  return stageName(j.stage) || T('lib.working')
}

function action(label,run) {
  const b = make('button',null,label)
  b.type = 'button'
  b.onclick = async () => {
    b.disabled = true
    try { await run() } catch (error) { await showProblem(error); b.disabled = false; return }
    refresh()
  }
  return b
}

function retry(j) {
  // a job that already has a track goes back through create; a link job is queued again
  if (j.source==='local') return chrome.runtime.sendMessage({action:'open-video',id:j.id,source:j.source, dub:j.mode==='dub'})
  const base = {source:j.source,id:j.id,provider:j.provider,model:j.model,mode:j.mode,voice:j.voice,...(j.direct ? {direct:j.direct} : {})}
  return post(j.lang ? {action:'create',...base,lang:j.lang,track:j.track||''} : {action:'enqueue',...base})
}

function renderJobs(list,both) {
  const rows = list.map(j=>{
    const li = make('li','job'+(j.stage==='error' ? ' error' : ''))
    li.dataset.id = j.id
    const img = make('img','thumb')
    img.alt = ''
    img.loading = 'lazy'
    img.src = 'https://i.ytimg.com/vi/'+encodeURIComponent(j.id)+'/default.jpg'
    li.append(img,make('div','title',(j.title || j.id)+(both && j.source==='local' ? ' · '+T('route.localItem') : '')))
    const state = make('div','state')
    const said = make('span',null,jobState(j))
    if (j.stage==='error' && typeof j.detail==='string') said.title = j.detail
    state.append(said)
    if (j.stage!=='queued' && j.stage!=='error') {
      const bar = make('span','bar'), fill = make('i')
      fill.style.width = Math.max(0,Math.min(100,Number(j.pct)||0))+'%'
      bar.append(fill)
      state.append(bar,make('span',null,(Number(j.pct)||0)+'%'))
    }
    li.append(state)
    const actions = make('div','actions')
    if (j.stage==='error') actions.append(action(T('go.retry'),()=>retry(j)))
    if (j.stage==='queued' || j.stage==='error') actions.append(action(T('lib.remove'),()=>post({action:'remove',key:j.key,source:j.source})))
    li.append(actions)
    return li
  })
  $('#jobs').replaceChildren(...rows)
  $('#jobs-empty').hidden = rows.length>0
}

// --- ready clips ---------------------------------------------------------------------------
function duration(s) {
  s = Math.round(Number(s))
  if (!Number.isFinite(s) || s<=0) return null
  const h = Math.floor(s/3600), m = Math.floor(s%3600/60), sec = String(s%60).padStart(2,'0')
  return h ? h+':'+String(m).padStart(2,'0')+':'+sec : m+':'+sec
}

function chips(items) {
  const out = []
  for (const item of items) {
    const by = item.provider==='chrome' ? T('provider.chrome') : item.provider==='gemini' ? shortModel(item.model) : item.provider==='claude' ? 'Claude' :
      item.provider==='openrouter' ? String(item.model || '').split('/').pop() : T('lib.byLocal')
    out.push(make('span','chip',T('lib.chipSub',{by})))
    for (const v of item.voices || []) {
      const partial = (item.partialVoices || []).includes(v)
      out.push(make('span','chip voice',T(partial ? 'lib.chipDubPartial' : 'lib.chipDub',{voice:voiceName(v)})))
    }
  }
  return out
}

function fmtSpan(s) {
  s = Math.max(0, Math.floor(Number(s) || 0))
  const h = Math.floor(s/3600), m = Math.floor(s%3600/60), sec = String(s%60).padStart(2,'0')
  return h ? h+':'+String(m).padStart(2,'0')+':'+sec : m+':'+sec
}

function openSample() {
  return chrome.runtime.sendMessage({action:'open-video',id:REDUB_SAMPLE})
}
$('#try-sample').onclick = openSample

// The voices that are dubbed in part. One that a redo emptied only lists stretches without speech.
const partial = item => (item.rangeVoices || []).filter(({voice}) => item.parts?.find(part => part.voice===voice)?.bytes!==0)
function clipStatus(items) {
  const end = Math.max(0,...items.flatMap(item => partial(item)
    .flatMap(voice => (voice.covered || []).map(span => Number(span[1]) || 0))))
  if (items.some(item => item.voices?.length)) return T('pages.ready')
  if (end) return T('pages.partial',{time:Math.floor(end/60)+':'+String(Math.floor(end%60)).padStart(2,'0')})
  return T(items.length ? 'pages.subsOnly' : 'pages.notStarted')
}

function renderVideos(list, both) {
  const grid = $('#videos')
  const existing = new Map([...grid.children].map(card => [card.dataset.source+':'+card.dataset.id,card]))
  const cards = list.map(v=>{
    const key = v.source+':'+v.id
    const prior = existing.get(key)
    const content = JSON.stringify([v,redubLang(),v.source==='service' ? catalog : null])
    if (prior?.dataset.content===content) {
      const badge = prior.querySelector('.source-badge')
      if (badge) badge.hidden = !both
      return prior
    }
    const card = make('div','card')
    card.dataset.source = v.source
    card.dataset.content = content
    card.dataset.id = v.id
    const open = make('button','card-open')
    open.type = 'button'
    const img = make('img')
    img.alt = ''
    img.loading = 'lazy'
    img.src = 'https://i.ytimg.com/vi/'+encodeURIComponent(v.id)+'/mqdefault.jpg'
    const body = make('div','body')
    body.append(make('div','title',v.title || v.id))
    const meta = [v.channel,duration(v.duration)].filter(Boolean).join(' · ')
    if (meta) body.append(make('div','meta',meta))
    const row = make('div','chips')
    row.append(make('span','chip clip-status',clipStatus(v.items || [])))
    if (v.source==='local') {
      const badge = make('span','chip source-badge',T('route.localItem'))
      badge.hidden = !both
      row.append(badge)
    }
    if (v.source==='service') row.append(...chips(v.items || []))
    body.append(row)
    open.append(img,body)
    open.title = T('lib.openCard')
    open.onclick = () => chrome.runtime.sendMessage({action:'open-video',id:v.id,source:v.source,pause:true})
    card.append(open)
    if (v.source==='local') {
      const foot = make('div','card-foot')
      foot.append(make('span','spent',spentLine(v)))
      const manage = make('button','clip-manage',T('manage.open'))
      manage.type = 'button'
      manage.setAttribute('aria-label',T('manage.openClip',{title:v.title || v.id}))
      manage.onclick = () => openManage(v.id)
      foot.append(manage)
      card.append(foot)
      const remove = make('button','clip-delete')
      remove.type = 'button'
      remove.setAttribute('aria-label',T('pages.deleteClip',{title:v.title || v.id}))
      const icon = document.createElementNS('http://www.w3.org/2000/svg','svg')
      const path = document.createElementNS(icon.namespaceURI,'path')
      icon.setAttribute('viewBox','0 0 24 24')
      icon.setAttribute('aria-hidden','true')
      path.setAttribute('d','M4 7h16m-13 0 1 13h8l1-13M9 7V4h6v3m-5 3v7m4-7v7')
      icon.append(path)
      remove.append(icon)
      remove.onclick = async () => {
        $('#delete-feedback').hidden = true
        remove.disabled = true
        const result = await deleteClip(v)
        if (result?.ok) return
        remove.disabled = false
        deleteProblem(result?.reason,v.title || v.id)
      }
      card.append(remove)
    }
    const partials = []
    for (const item of v.items || []) {
      for (const rv of partial(item)) {
        if (!Array.isArray(rv.covered) || !rv.covered.length) continue
        const spans = rv.covered.map(([a,b]) => fmtSpan(a)+'–'+fmtSpan(b)).join(', ')
        const prow = make('div','partial')
        prow.append(make('span','partial-text',(item.source==='local' ? localVoiceName(item.parts?.find(part => part.voice===rv.voice) || rv) : voiceName(rv.voice))+' · '+T('library.partial',{spans})))
        const btn = action(T('library.continue'), () => item.source==='local'
          ? chrome.runtime.sendMessage({action:'open-video',id:v.id,source:item.source,dub:true})
          : post({action:'enqueue',id:v.id,source:item.source,provider:item.provider,model:item.model,mode:'dub',voice:rv.voice}))
        btn.classList.add('continue-btn')
        prow.append(btn)
        partials.push(prow)
      }
    }
    if (partials.length) {
      const box = make('div','partials')
      box.append(...partials)
      card.append(box)
    }
    return card
  })
  const focused = document.activeElement.closest('.card')
  const focusIndex = focused ? [...focused.querySelectorAll('button')].indexOf(document.activeElement) : -1
  const keep = new Set(cards)
  for (const card of [...grid.children]) if (!keep.has(card)) card.remove()
  cards.forEach((card,index) => {
    if (grid.children[index]!==card) grid.insertBefore(card,grid.children[index] || null)
  })
  if (focused && !grid.contains(document.activeElement)) {
    const replacement = cards.find(card => card.dataset.id===focused.dataset.id && card.dataset.source===focused.dataset.source)
    replacement?.querySelectorAll('button')[Math.max(0,focusIndex)]?.focus({preventScroll:true})
  }
}

// --- what a clip on this device cost and stores, and deleting parts of it -------------------------
// Spending is always about: real for translations, estimated for voices.
const dollars = usd => usd<1e-9 ? T('pv.noCost') : usd<.01 ? '< $0.01' : '≈ $'+usd.toFixed(2)
const under = bytes => bytes<1e6
// '' when the sizes could not be read
const space = bytes => !Number.isFinite(bytes) ? '' : under(bytes) ? T('manage.under') : Math.round(bytes/1e6).toLocaleString('en')+' MB'
// What is known to be spent: a voice from before spending was kept can have no amount.
const spentOn = rows => rows.reduce((sum,row) => sum+(row.usd || 0),0)
const partsOf = items => (items || []).flatMap(item => item.parts || [])
const total = (rows,field) => rows.reduce((sum,row) => sum===null || !Number.isFinite(row[field]) ? null : sum+row[field],0)
// The card, the total in the dialog and the undo row say the same. A clip with nothing made has no price.
function costLine(v,spent) {
  // nothing known was spent, but not for free: a voice without an amount
  const unknown = !(v.usd>0) && partsOf(v.items).some(part => part.usd===null)
  const cost = Number.isFinite(v.usd) && !unknown && (v.items?.length || v.usd>0) ? dollars(v.usd) : ''
  return [cost && spent && v.usd>0 ? T('manage.spent',{cost}) : cost,space(total(partsOf(v.items),'bytes'))].filter(Boolean).join(' · ')
}
const spentLine = v => costLine(v,true)

const localVoiceName = ({voice,label}) => voice==='piper' ? T('pv.basicVoice') : label || voice
// google/gemini-3.8-flash: Gemini 3.8 Flash
const modelTitle = model => String(model || '').split('/').pop().split('-').map(word => word.charAt(0).toUpperCase()+word.slice(1)).join(' ')
// Subtitles from several languages or caption tracks also say which.
function setNames(items) {
  const several = new Set(items.map(item => item.lang+'~'+item.track)).size>1
  const by = ({provider,model}) => provider==='openrouter' ? modelTitle(model) : 'Chrome'
  // nobody translated a clip that is Thai already
  const names = items.map(item => (item.lang==='th' ? T('manage.clipSubs') : T('lib.chipSub',{by:by(item)})+(several ? ' · '+T('lang.'+item.lang) : ''))+
    (several && /^a\./.test(item.track) ? ' ('+T('panel.auto')+')' : ''))
  // two tracks of one language, neither made by YouTube, or a Thai track kept for each kind of voice
  return names.map((name,i) => {
    const same = items.filter((item,k) => names[k]===name)
    if (same.length<2) return name
    return name+' · '+(same.every(item => item.track===items[i].track) ? by(items[i]) : items[i].track.replace(/^a?\./,''))
  })
}

// managing: the clip in the dialog. asked: the row whose delete button was pressed once. said: what was stated then.
let managing = null, asked = null, said = '', deleting = false, wanted = null, manageText = '', manageTargets = []
const manageDialog = $('#manage')
const managedClip = () => pending[managing] ? null : localRows.videos?.find(v => v.id===managing)

// What can be deleted, in the order of the page, and what that costs. A row without a key only tells.
function targetsOf(v) {
  const items = v.items || [], names = setNames(items), rows = []
  items.forEach((item,i) => {
    const parts = item.parts || [], usd = item.usd+spentOn(parts)+(item.lostUsd || 0)
    // the last set goes with the clip, and with all that was spent on it
    const last = items.length===1
    rows.push({key:item.name,name:item.name,label:names[i],set:true,last,usd:last ? v.usd : usd,bytes:total(parts,'bytes'),
      paid:item.provider==='openrouter' && item.lang!=='th' || parts.some(part => part.voice!=='piper'),
      line:[item.lang==='th' ? dollars(item.usd) : T('manage.translation',{cost:dollars(item.usd)}),!parts.length && T('manage.under')].filter(Boolean).join(' · '),
      tail:[parts.length && T('manage.voicesGo',{n:parts.length}),last && T('manage.wholeGoes')].filter(Boolean).join(' · ')})
    for (const part of parts) rows.push({key:item.name+'~'+part.voice,name:item.name,voice:part.voice,
      label:part.voice==='piper' ? T('pv.basicVoice') : T('manage.voice',{voice:localVoiceName(part)}),
      usd:part.usd,bytes:part.bytes,paid:part.voice!=='piper',
      note:part.complete ? T('manage.whole') : part.bytes===0 || !part.covered?.length ? T('manage.needsDub') :
        part.covered.map(([a,b]) => fmtSpan(a)+'–'+fmtSpan(b)).join(', '),
      line:[part.usd!==null && dollars(part.usd),space(part.bytes)].filter(Boolean).join(' · '),tail:T('manage.subsStay')})
  })
  const lost = v.usd-items.reduce((sum,item) => sum+item.usd,0)-spentOn(partsOf(items))
  if (lost>1e-9) rows.push({label:T('manage.lost'),line:dollars(lost),lost:true})
  rows.push({key:'all',label:T('manage.total'),all:true,usd:v.usd,bytes:total(partsOf(items),'bytes'),
    paid:rows.some(row => row.paid),nothing:!items.length,line:costLine(v),tail:T('manage.wholeGoes')})
  return rows
}
// Whether making it again costs money follows from what goes, not from what was spent: that can be work that failed.
function question({usd,bytes,paid,nothing,tail}) {
  const size = space(bytes), cost = usd>1e-9 && dollars(usd)
  const money = nothing ? cost && T('manage.spent',{cost}) :
    cost ? T(paid ? 'manage.paid' : 'manage.paidFree',{cost}) : T(paid ? 'manage.payAgain' : 'manage.free')
  return [size && T('manage.back',{size}),money,tail].filter(Boolean).join(' · ')
}
// All that a question is about: what it says, and which voices go, with their part of the clip.
const stated = (rows,target) => JSON.stringify([question(target),rows
  .filter(row => row.key && (target.all || row.key===target.key || target.set && row.name===target.name)).map(row => [row.key,row.note])])

function openManage(id) {
  managing = id
  asked = null
  manageText = ''
  $('#manage-problem').textContent = $('#manage-said').textContent = ''
  renderManage()
  if (!managing) return
  if (!manageDialog.open) manageDialog.showModal()
  $('#manage-close').focus()
}
// Drawn again only when something changed: the look every 3 s leaves the question and the focus alone.
function renderManage() {
  if (!managing) return
  const v = managedClip()
  if (!v) {
    if (!localRows.videos && !pending[managing]) return
    if (manageDialog.open) manageDialog.close()
    managing = null
    return
  }
  const text = JSON.stringify([v,redubLang()])
  if (text===manageText) return
  manageText = text
  const focused = manageDialog.contains(document.activeElement) ? document.activeElement.dataset.key : undefined
  const at = manageTargets.findIndex(row => row.key===focused)
  manageTargets = targetsOf(v)
  $('#manage-title').textContent = v.title || v.id
  const body = $('#manage-rows')
  body.replaceChildren()
  let group = body
  manageTargets.forEach((target,i) => {
    if (target.set) {
      group = make('div','set')
      group.setAttribute('role','group')
      group.setAttribute('aria-label',target.label)
      body.append(group)
    }
    const row = make('div','row'+(target.voice ? ' voice' : target.all ? ' foot' : target.lost ? ' lost' : ''))
    const name = make('div','name',target.label)
    if (target.note) name.append(' ',make('small',null,target.note))
    row.append(name)
    if (target.key) {
      const button = make('button')
      button.type = 'button'
      button.dataset.key = target.key
      button.onclick = event => pressDelete(target,event)
      row.append(button)
    }
    row.append(make('small','line',target.line))
    if (target.key) {
      const ask = make('p','question')
      ask.id = 'question-'+i
      row.append(ask)
    }
    ;(target.voice || target.set ? group : body).append(row)
  })
  if (!manageTargets.some(target => target.key===asked)) asked = null
  showQuestion()
  if (focused===undefined) return
  const keys = manageTargets.filter(target => target.key).map(target => target.key)
  // a deleted row leaves the focus to the button that took its place
  const next = keys.includes(focused) ? focused : keys[Math.min(Math.max(0,at),keys.length-1)]
  deleteButton(next)?.focus()
}
const deleteButton = key => [...$('#manage-rows').querySelectorAll('button')].find(button => button.dataset.key===key)
function showQuestion() {
  for (const target of manageTargets) {
    const button = target.key && deleteButton(target.key)
    if (!button) continue
    const mine = target.key===asked, ask = button.parentElement.querySelector('.question')
    const label = mine ? T(deleting ? 'manage.deleting' : 'manage.confirm') : T(target.all ? 'manage.deleteAll' : target.set ? 'manage.deleteSet' : 'manage.delete')
    button.textContent = label
    button.setAttribute('aria-label',target.all ? label : label+' '+target.label)
    button.classList.toggle('sure',mine)
    ask.textContent = mine ? question(target) : ''
    if (mine) button.setAttribute('aria-describedby',ask.id)
    else button.removeAttribute('aria-describedby')
  }
  const target = manageTargets.find(target => target.key===asked)
  if (!deleting) $('#manage-said').textContent = target ? question(target) : ''
}
function withdraw() {
  asked = null
  $('#manage-problem').textContent = ''
  showQuestion()
}

// The first press asks, the second deletes. The second click of a double click is no answer.
async function pressDelete(target,event) {
  if (deleting || event.detail>=2) return
  $('#manage-problem').textContent = ''
  if (asked!==target.key) {
    asked = target.key
    said = stated(manageTargets,target)
    return showQuestion()
  }
  const id = managing, title = managedClip()?.title || id
  // Another tab or a job can have changed the clip since the first press, also when the page has drawn that
  // already: what goes is decided on what there is now.
  const now = () => {
    const v = pending[id] ? null : localRows.videos?.find(v => v.id===id), rows = v ? targetsOf(v) : []
    return {v,rows,row:rows.find(row => row.key===target.key)}
  }
  deleting = true
  showQuestion()
  const read = await readVideos()
  const {v,rows,row} = now()
  let result = {ok:read,reason:'unavailable'}
  if (read && row && stated(rows,row)!==said) {
    // not what the viewer agreed to: the question is asked again as it is now
    deleting = false
    if (managing===id && manageDialog.open) {
      asked = target.key
      said = stated(rows,row)
      showQuestion()
      $('#manage-problem').textContent = T('manage.changed')
    }
    return refresh()
  }
  if (read && row) {
    // the last set takes the clip with it, which can be undone
    if (row.all || row.last) result = await deleteClip(v)
    else {
      result = await chrome.runtime.sendMessage({action:'library-remove-part',id,name:row.name,voice:row.voice}).catch(() => null)
      // it can be deleted although the answer was lost
      if (await readVideos() && !now().row) result = {ok:true}
    }
  }
  deleting = false
  if (!result?.ok) {
    if (managing===id && manageDialog.open) {
      withdraw()
      $('#manage-problem').textContent = deleteText(result?.reason,title)
    } else deleteProblem(result?.reason,title)
  } else if (managing===id && manageDialog.open) {
    withdraw()
    $('#manage-said').textContent = T('manage.deleted',{name:target.label})
  }
  refresh()
}
// Everything of the clip, with the time to undo.
async function deleteClip(v) {
  deleteTitles.set(v.id,v.title || v.id)
  const result = await chrome.runtime.sendMessage({action:'library-delete',id:v.id}).catch(() => null)
  if (result?.ok) {
    await readDeletes()   // closes the dialog of this clip
    document.getElementById('undo-'+v.id)?.focus({preventScroll:true})
  }
  return result
}

$('#manage-close').onclick = () => manageDialog.close()
manageDialog.addEventListener('close',() => {
  const id = managing
  managing = asked = null
  if (id && !pending[id]) [...document.querySelectorAll('.card')]
    .find(card => card.dataset.id===id && card.dataset.source==='local')?.querySelector('.clip-manage').focus()
})
// pressing anywhere else takes the question back; so does the first Esc
manageDialog.addEventListener('click',event => {
  if (asked && !deleting && event.detail<2 && event.target.dataset.key!==asked) withdraw()
})
document.addEventListener('keydown',event => {
  if (!manageDialog.open) return
  if (event.key==='Escape' && asked) {
    event.preventDefault()
    if (!deleting) withdraw()
  }
  // a key that is held down presses once
  if (event.key==='Enter' && event.repeat) event.preventDefault()
})

// The panel's "manage what is stored" leaves the clip here, and opens this page or comes to it.
async function takeWanted() {
  const {manageClip} = await chrome.storage.session.get('manageClip')
  if (!manageClip) return
  await chrome.storage.session.remove('manageClip')
  wanted = manageClip
}
function openWanted() {
  if (!wanted) return
  const id = wanted
  wanted = null
  if (!pending[id] && localRows.videos?.some(v => v.id===id)) openManage(id)
}
chrome.storage.onChanged.addListener(async (changes,area) => {
  if (area!=='session' || !changes.manageClip?.newValue) return
  await takeWanted()
  refresh()
})

// --- cannot reach the service: say why and link to the settings page ----------------------
async function showProblem(e) {
  const {url} = await redubConnection()
  let title = T('stage.offline'), detail
  if (e?.source==='local') {
    title = T('pages.deviceUnavailable')
    detail = ''
  } else if (e?.kind==='forbidden') {
    title = T('conn.forbidden')
    detail = T('lib.address',{url})+' •'
  } else if (e?.kind==='http') {
    title = T('lib.httpBad',{status:e.status})
    detail = T('lib.versionMismatch')+' •'
  } else if (url===globalThis.REDUB_CONNECTION.url) {
    detail = T('conn.noLocal')+' •'
  } else detail = T('conn.unreachable',{url})+' •'
  $('#offline-title').textContent = title
  $('#offline-detail').textContent = detail
  $('#offline').hidden = false
}
for (const link of [$('#settings'),$('#offline-settings')]) link.onclick = event => {
  event.preventDefault()
  chrome.runtime.openOptionsPage()
}

// --- polling the queue: every 3 s while the page is visible ------------------------------------------
const deleteTitles = new Map()
function deleteText(reason,title) {
  const keys = {busy:'pages.clipBusy',expired:'pages.undoExpired'}
  return T(keys[reason] || 'pages.clipUnavailable',{title})
}
function deleteProblem(reason,title) {
  $('#delete-feedback').hidden = false
  $('#delete-message').textContent = deleteText(reason,title)
}
$('#dismiss-delete-message').onclick = () => { $('#delete-feedback').hidden = true }
function renderDeletes() {
  const area = $('#deleted')
  for (const row of [...area.children]) {
    if (row.dataset.id && !pending[row.dataset.id]) row.remove()
  }
  for (const [id, entry] of Object.entries(pending)) {
    if (entry.deadline<=Date.now() || document.getElementById('undo-'+id)) continue
    const row = make('div','undo-row')
    row.dataset.id = id
    const clip = localRows.videos?.find(clip => clip.id===id)
    const title = deleteTitles.get(id) || clip?.title || id
    const status = make('span',null,[T('pages.deleted',{title}),clip && spentLine(clip)].filter(Boolean).join(' · '))
    status.setAttribute('role','status')
    const undo = make('button',null,T('pages.undo'))
    undo.id = 'undo-'+id
    undo.onclick = async () => {
      const result = await chrome.runtime.sendMessage({action:'library-undo',id}).catch(() => null)
      if (!result?.ok) deleteProblem(result?.reason,title)
      await readDeletes()
      if (result?.ok) [...document.querySelectorAll('.card')]
        .find(card => card.dataset.id===id && card.querySelector('.clip-delete'))
        ?.querySelector('.card-open').focus({preventScroll:true})
    }
    row.append(status,undo)
    area.append(row)
  }
}
async function readDeletes() {
  pending = (await chrome.storage.local.get('libraryDeletes')).libraryDeletes || {}
  renderLists()
  renderDeletes()
}
// The clips as they are now. A look that is still on its way is older, and is dropped.
async function readVideos() {
  ++generation
  const result = await post({action:'videos',source:'local',uiLang:redubLang()}).catch(() => null)
  if (result) localRows.videos = result.videos
  renderLists()
  return Boolean(result)
}
chrome.storage.onChanged.addListener(async (changes,area) => {
  const change = changes.libraryDeletes
  if (area!=='local' || !change) return
  if (Object.keys(change.oldValue || {}).some(id => !change.newValue?.[id])) {
    // Keep the rows hidden until the engine confirms what remains after a commit or undo.
    await readVideos()
  }
  await readDeletes()
  refresh()
})
chrome.runtime.onMessage.addListener(message => {
  if (message?.action==='library-delete-refused') {
    const title = deleteTitles.get(message.id) || localRows.videos?.find(clip => clip.id===message.id)?.title || message.id
    deleteProblem(message.reason,title)
    refresh()
  }
})
addEventListener('pagehide', () => {
  chrome.runtime.sendMessage({action:'library-close'}).catch(() => {})
})

let timer, last = {}, generation = 0
function renderLists() {
  const jobs = [...(serviceRows.jobs || []),...(localRows.jobs || [])]
  const local = (localRows.videos || []).filter(v => !pending[v.id])
  const remote = serviceRows.videos || []
  const both = Boolean(localRows.videos?.length && remote.length)
  const videos = [...local,...remote]
  $('#videos-empty').hidden = localRead!=='ok' || videos.length>0
  $('#clips-error').hidden = localRead!=='error'
  const jobsText = JSON.stringify([jobs,both]), videosText = JSON.stringify([videos,both])
  if (jobsText!==last.jobs && !$('#jobs').contains(document.activeElement)) {
    renderJobs(jobs,both)
    last.jobs = jobsText
  }
  if (videosText!==last.videos) {
    renderVideos(videos,both)
    last.videos = videosText
  }
  renderManage()
}
$('#jobs').addEventListener('focusout',() => queueMicrotask(renderLists))

// The clips on this device are read again only when they can have changed: by an action, on return to
// the page (full), and while jobs run or right after one ended. Every other look asks for the queue only.
const LOCAL_LIMIT = 15000   // a slow computer with hundreds of clips
let stale = true, work = '', fullAt = 0
async function readLocal() {
  const {jobs} = await post({action:'queue',source:'local'})
  const now = JSON.stringify((jobs || []).map(j=>[j.key,j.id,j.stage]))
  const running = (jobs || []).some(j=>!['queued','error'].includes(j.stage))
  if (!stale && !running && now===work) return {jobs}
  const {videos} = await post({action:'videos',source:'local',uiLang:redubLang()})
  if (!Array.isArray(videos)) throw Error()
  return {jobs,videos,work:now}
}

async function refresh(full = true) {
  clearTimeout(timer)
  if (full) { stale = true; fullAt = Date.now() }
  const mine = ++generation
  const settings = chrome.storage.local.get(['noService','serviceKnown','connection'])
  const lists = source => Promise.all([post({action:'queue',source}),post({action:'videos',source})])
  let serviceError, localTimer
  const local = Promise.race([
    readLocal(),
    new Promise((_,reject) => {
      localTimer = setTimeout(() => reject({source:'local',slow:true}),LOCAL_LIMIT)
    }),
  ]).then(read => {
    if (mine!==generation) return
    localRead = 'ok'
    localRows = {jobs:read.jobs,videos:read.videos || localRows.videos}
    if (read.videos) { stale = false; work = read.work }
    renderLists()
    openWanted()
  }).catch(error => {
    if (mine!==generation) return
    stale = true
    // too slow is not broken: the clips on screen stay, and the next look tries again
    if (!error?.slow || !localRows.videos) localRead = 'error'
    renderLists()
  }).finally(() => clearTimeout(localTimer))
  const service = settings.then(async ({noService,serviceKnown,connection}) => {
    if (noService) {
      if (mine===generation) {
        serviceRows = {}
        engine = 'local'
        renderLists()
      }
      return
    }
    try {
      const [q,v] = await lists('service')
      if (mine!==generation) return
      serviceRows = {jobs:q.jobs,videos:v.videos}
      const {useLocal} = await chrome.storage.session.get('useLocal')
      if (mine!==generation) return
      engine = useLocal ? 'local' : 'service'
      renderLists()
    } catch (error) {
      if (serviceKnown || connection) serviceError = error
    }
  })
  await Promise.allSettled([local,service])
  if (mine!==generation) return
  if (serviceError) await showProblem(serviceError)
  else $('#offline').hidden = true
  if (mine!==generation) return
  const serviceLinks = engine==='service'
  $('#add').textContent = T(serviceLinks ? 'lib.add' : 'pages.openClip')
  $('#using').hidden = !serviceLinks
  $('#links').rows = serviceLinks ? 3 : 1
  $('#links').placeholder = serviceLinks ? 'https://youtu.be/…\nhttps://www.youtube.com/watch?v=…' : 'https://youtu.be/…'
  document.querySelector('label[for=links]').textContent = T(serviceLinks ? 'lib.paste' : 'pages.pasteOne')
  if (!document.hidden) timer = setTimeout(refresh,3000,false)
}
$('#retry-local').onclick = () => refresh()
document.addEventListener('visibilitychange',()=>{
  if (document.hidden) clearTimeout(timer)
  else refresh()
})
// the window came back in front; becoming visible has often just asked
addEventListener('focus',() => { if (Date.now()-fullAt>1000) refresh() })

// --- a newer Redub is deployed (asked once per load; no answer, no banner) ----------------
let update
async function checkVersion() {
  if ((await chrome.storage.local.get('noService')).noService) return
  try { update = redubUpdate(await post({action:'version',source:'service'})) } catch { return }
  renderUpdate()
}
function renderUpdate() {
  const text = {newer:'update.newer','extension-old':'update.extensionOld','service-old':'update.serviceOld'}[update]
  if (!text) return
  $('#update-text').textContent = T(text)+(update==='service-old' ? '' : ' •')
  $('#reload').hidden = update==='service-old'
  $('#update').hidden = false
}
$('#reload').onclick = () => {
  $('#reload').disabled = true
  chrome.runtime.sendMessage({service:'redub',action:'reload'}).catch(()=>{})
}

// labels first, so the first cards already name paid voices; a service that does not answer leaves ids
async function loadCatalog() {
  if ((await chrome.storage.local.get('noService')).noService) return
  const r = await post({action:'voices',source:'service'}).catch(()=>null)
  for (const v of Array.isArray(r?.voices) ? r.voices : []) if (typeof v.id==='string' && typeof v.label==='string') catalog[v.id] = v.label
}
// the stored interface language first, then labels, so the first cards already name paid voices
redubStoredLang().then(lang=>{
  redubSetLang(lang)
  document.documentElement.lang = redubLang()
  redubApplyI18n(document)
  return readDeletes()
}).then(takeWanted).then(() => {
  loadSettings()
  refresh()
  checkVersion()
  loadCatalog().then(() => {
    loadSettings()
    last.videos = null
    renderLists()
  })
})
