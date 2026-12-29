// Local implementation of the extension's job protocol.
;(function (root) {
  'use strict'

  const LANGS = ['ja', 'en', 'zh', 'ko', 'th']
  const CODES = new Set(['voice-missing', 'voice-download', 'translate-unavailable', 'storage-full',
    'no-captions', 'runtime-missing', 'need-click', 'clip-busy', 'voice-busy', 'local-error',
    'key-bad', 'key-removed', 'credit', 'model-missing', 'key-permission', 'provider', 'price'])
  const MIME = 'audio/wav'
  const RATE = 22050
  const RANGE_MARGIN = 120   // seconds on each side of a range whose windows are not known yet
  const CANCELLED = Symbol('cancelled')
  const PENDING_AUDIO = {audio:null, pending:true}
  const iso = ms => new Date(ms).toISOString()
  const emptyVoice = voice => ({format:2, voice, clips:{}, done:[], complete:false})
  const validId = id => typeof id === 'string' && /^[\w-]{11}$/.test(id)
  const validTrack = track => typeof track === 'string' && /^[\w.:-]{0,80}$/.test(track)
  const coded = code => Object.assign(new Error(code), {code})
  const sameRange = (a, b) => a?.from === b?.from && a?.to === b?.to
  const spokenAs = (clip, [, , text, first, last = first]) =>
    clip?.text === text && clip.rows?.[0] === first && clip.rows[1] === last

  function failure(error, fallback = 'local-error') {
    return {code:error?.name === 'QuotaExceededError' ? 'storage-full' :
      CODES.has(error?.code) ? error.code : fallback}
  }

  function logLocalError(error, stage) {
    const name = error?.name
    const allowed = ['AbortError', 'DataCloneError', 'DataError', 'InvalidStateError', 'NotFoundError',
      'ReadOnlyError', 'TransactionInactiveError', 'UnknownError', 'OperationError', 'TypeError', 'RangeError']
    console.error(allowed.includes(name) ? name : 'Error', stage)
  }

  // openrouter.valid_model and openrouter.encode
  const validPaidModel = model => typeof model === 'string' && model.length <= 100 &&
    /^[a-z0-9-]+\/[\w.:-]+$/.test(model) && !model.includes('__') && !model.includes('_-')
  const encodeModel = model => model.replace(/\//g, '__').replace(/:/g, '_-')
  const subsName = ({lang, track, provider, model}) =>
    `${lang}~${track || '_'}~${provider}~${provider === 'openrouter' ? encodeModel(model) : model}`

  const endOf = (rows, least = 0) => rows.reduce((end, row) => Math.max(end, row[1]), least)
  const secondsIn = (rows, first, last) => endOf(rows.slice(first, last + 1)) - rows[first][0]

  // Two pairs: Chrome's translator with Piper, OpenRouter with a Gemini voice. Subtitles have no voice,
  // so there the voice asked for does not matter.
  function identify({id, lang, track = '', provider = 'chrome', model, mode = 'dub', voice, direct, range = null}, paid) {
    const openrouter = provider === 'openrouter' && Boolean(paid)
    model = openrouter ? model || paid.defaultModel : model === undefined ? 'chrome' : model
    const known = openrouter ? paid.voices.some(v => v.id === voice) : voice === undefined || voice === 'piper'
    if (!validId(id) || !LANGS.includes(lang) || !validTrack(track) || !(openrouter || provider === 'chrome') ||
        !(openrouter ? validPaidModel(model) : typeof model === 'string' && /^[\w.-]{1,80}$/.test(model)) ||
        !['sub', 'dub'].includes(mode) || (mode === 'dub' && !known)) throw coded('local-error')
    if (range != null) {
      const {from, to} = range
      if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || from >= to) throw coded('local-error')
      range = {from, to}
    }
    if (!openrouter) voice = 'piper'
    else if (!known) voice = paid.voices[0].id
    const name = subsName({lang, track, provider, model})
    const suffix = mode === 'dub' ? voice : 'sub'
    return {id, lang, track, provider, model, mode, voice, paid:openrouter || voice !== 'piper',
      direct:direct === 'fast' ? 'fast' : 'listen', range,
      key:`${id}:${name}~${suffix}`, subKey:`${id}/${name}`, voiceKey:`${id}/${name}~${voice}`}
  }

  function wav(pcm, rate = RATE) {
    const bytes = new Uint8Array(44 + pcm.length * 2)
    const view = new DataView(bytes.buffer)
    const tag = (offset, text) => bytes.set(Array.from(text, c => c.charCodeAt(0)), offset)
    tag(0, 'RIFF')
    view.setUint32(4, bytes.length - 8, true)
    tag(8, 'WAVEfmt ')
    view.setUint32(16, 16, true)
    view.setUint16(20, 1, true)
    view.setUint16(22, 1, true)
    view.setUint32(24, rate, true)
    view.setUint32(28, rate * 2, true)
    view.setUint16(32, 2, true)
    view.setUint16(34, 16, true)
    tag(36, 'data')
    view.setUint32(40, pcm.length * 2, true)
    for (let i = 0; i < pcm.length; i++) {
      const sample = Math.max(-1, Math.min(1, pcm[i]))
      view.setInt16(44 + i * 2, sample * (sample < 0 ? 32768 : 32767), true)
    }
    return new Blob([bytes], {type:MIME})
  }

  async function encode(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let binary = ''
    for (let i = 0; i < bytes.length; i += 8192) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
    }
    return btoa(binary)
  }

  function latch() {
    let resolve
    const promise = new Promise(done => { resolve = done })
    return {promise, resolve}
  }

  // paid: REDUB_PAID. keyReady: whether a key is saved; the engine never sees the key itself.
  // prices: redubPrices, needed with paid. openrouter: the client. gemini: redubPaid. graceMs: how long a failed job waits for its other request.
  function redubEngine({store, core, translator, voice, model, paid, prices, keyReady, openrouter, gemini, graceMs = 15_000, now = Date.now}) {
    const jobs = new Map()
    const queue = []
    let active = null
    const requests = new Map()   // paid work on its way, until what it answers is stored
    const checking = new Set()   // creates that are still being checked
    const sizes = new Map()   // clip id: the bytes of its voices, until something is written for the clip
    let writes = Promise.resolve()
    let writing = 0
    let preparing = 0
    let sampling = 0
    let deletingModel = null
    let download = null
    let downloadFailure = null

    // Order writes that have already started before a replacement or a removal touches the same records.
    function write(action, job, id = job?.id) {
      writing++
      const result = writes.then(() => {
        if (job) checkWrite(job)
        return action()
      }).finally(() => {
        writing--
        sizes.delete(id)
      })
      writes = result.catch(() => {})
      return result
    }

    // broken: a paid request failed for good. No other sentence or window is begun; the request on its way
    // may still finish (and retry) for graceMs, and the job ends after that.
    function check(job) {
      if (job.controller.signal.aborted || job.broken) throw CANCELLED
    }

    // An answer that was paid for is stored even after a stop. The next job reads its records only when
    // no request is left (see settled), so this never writes over newer ones.
    // removed: true, or 'voice' when only the job's voice was deleted: what it still stores of its subtitles stays.
    function checkWrite(job, speech = false) {
      if (job.removed === true || speech && job.removed) throw CANCELLED
      if (!job.paid) check(job)
    }

    function request(job, action, speech = false) {
      if (!job.paid) return action()
      const promise = action().catch(error => {
        if (job.controller.signal.aborted) throw CANCELLED
        job.broken ??= error
        throw error
      }).finally(() => { requests.delete(promise) })
      requests.set(promise, {job, speech})
      return promise
    }

    // Adds what an answer cost, in the write queue the moment it arrives: a stop, or a sentence that cannot be
    // stored, does not undo it. One that cannot be written does not end the job.
    function spend(job, name, usd) {
      write(async () => {
        checkWrite(job, name !== subsName(job))
        await seedSpent(job)
        await store.addSpent(job.id, name, usd)
      }, job).catch(spendingFailed)
    }

    function spendingFailed(error) {
      if (error !== CANCELLED) logLocalError(error, 'spent')
    }

    // What a clip from before spending was kept has cost by estimate. It has to be stored before a job replaces the
    // records it follows from; a write that failed is tried again with the next cost.
    async function seedSpent(job) {
      if (!job.estimates) return
      await store.seedSpent(job.id, job.estimates)
      job.estimates = null
    }

    async function estimateSpent(job) {
      const {subs, voices} = await store.records(job.id)
      check(job)   // after a stop these records can be deleted before the write below
      const name = subsName(job)
      const estimates = {}
      for (const {key, value} of subs) if (key === job.subKey) estimates[name] = subsEstimate(job, value)
      for (const {key, value} of voices) {
        const voice = voiceUnder(job.subKey, key)
        if (voice) estimates[`${name}~${voice}`] = voiceEstimate(voice, value)
      }
      job.estimates = estimates
      await write(() => seedSpent(job), job).catch(spendingFailed)
    }

    const voiceUnder = (subKey, key) => key.startsWith(subKey + '~') ? key.slice(subKey.length + 1) : null

    function subsEstimate({lang, provider, model}, subs) {
      if (provider !== 'openrouter' || !paid || lang === 'th' || subs.format !== 2) return 0   // Thai is copied
      return subs.bounds.filter(([first]) => subs.windows.includes(first))
        .reduce((usd, [first, last]) => usd + prices.translateUsd(model, secondsIn(subs.rows, first, last)), 0)
    }

    function voiceEstimate(voice, saved) {
      const model = paid?.voices.find(v => v.id === voice)?.model
      if (!model) return 0
      return Object.values(saved?.clips ?? {}).filter(clip => clip && !clip.silent).reduce((usd, {start, end, speed, text}) =>
        usd + prices.speechUsd(model, (end - start) * (speed ?? 1), text.length), 0)
    }

    // Whether a refusal (400, or 403 for a flagged text) is about the sentence or about everything. One that comes before any sentence of
    // this job was spoken is held. Three of them first stop the job; they are saved as skipped only when the
    // record had a spoken sentence before, so that the next press gets past them.
    // skip saves one sentence as skipped; waiting: its window keeps its old dub for now.
    function refusalRule(job, spokeBefore, {skip, waiting}) {
      let held = []
      let count = 0
      let spoke = false
      async function flush(all) {
        const list = held.filter(sentence => all || !waiting(sentence))
        held = held.filter(sentence => !list.includes(sentence))
        for (const sentence of list) await skip(sentence)
      }
      return {
        spoken() { spoke = true },
        holds:(first, last) => held.some(sentence => sentence[3] >= first && sentence[3] <= last),
        flush:() => spoke ? flush() : undefined,
        async refused(sentence) {
          if (job.retrySkipped || job.broken) return   // saved as skipped already, or ending
          held.push(sentence)
          if (spoke) return flush()
          if (++count < 3) return
          job.broken = coded('provider')
          if (spokeBefore) await flush(true)
          held = []
          throw job.broken
        },
        async end() {
          if (held.length && !spoke && !spokeBefore) throw coded('provider')
          await flush(true)
        },
      }
    }

    async function settled() {
      await Promise.allSettled(requests.keys())
      await writes
    }

    function wait(job, promise) {
      const signal = job.controller.signal
      return new Promise((resolve, reject) => {
        const abort = () => reject(CANCELLED)
        if (signal.aborted) abort()
        else signal.addEventListener('abort', abort, {once:true})
        Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
      })
    }

    function closeSession(job) {
      const session = job.session
      job.session = null
      if (session) {
        try { Promise.resolve(session.close()).catch(() => {}) } catch {}
      }
    }

    function captureSession(job, lang) {
      return Promise.resolve(translator.open(lang)).then(session => {
        job.session = session
        if (job.controller.signal.aborted) closeSession(job)
        check(job)
        return session
      })
    }

    async function modelDownload(signal, onProgress) {
      if (deletingModel) await deletingModel
      if (signal?.aborted) throw CANCELLED
      if (!download) {
        const flight = {pct:0, owners:new Set(), controller:new AbortController()}
        download = flight
        downloadFailure = null
        flight.promise = Promise.resolve().then(() => {
          if (flight.controller.signal.aborted) throw CANCELLED
          return model.download(pct => {
            if (!Number.isFinite(pct) || download !== flight) return
            flight.pct = Math.max(flight.pct, Math.min(100, pct))
            for (const owner of flight.owners) owner.onProgress?.(flight.pct)
          }, flight.controller.signal)
        }).catch(error => {
          if (download === flight) downloadFailure = failure(error, 'voice-download').code
          throw error
        }).finally(() => {
          if (download === flight) download = null
          flight.owners.clear()
        })
      }
      const flight = download
      const owner = {onProgress}
      const release = () => {
        if (flight.owners.delete(owner) && !flight.owners.size && download === flight) {
          download = null
          flight.controller.abort()
        }
      }
      flight.owners.add(owner)
      signal?.addEventListener('abort', release, {once:true})
      try {
        onProgress?.(flight.pct)
        await flight.promise
      } finally {
        signal?.removeEventListener('abort', release)
        release()
      }
    }

    // False in a copy without the runtime folder (a source checkout): it can translate, not speak.
    const canSpeak = async () => await voice.installed?.() !== false

    const wanted = (subs, range) => range
      ? core.overlapping(subs.bounds, subs.rows, range.from, range.to)
      : subs.bounds.map((_, i) => i)

    async function records(spec) {
      const [subs, savedVoice] = await Promise.all([store.getSubs(spec.subKey),
        spec.mode === 'dub' ? store.getVoice(spec.voiceKey) : null])
      return {subs, savedVoice:spec.mode === 'dub' ? savedVoice || emptyVoice(spec.voice) : null}
    }

    // The lines a job works on. A new record has lines that end where sentences end (Thai captions stay as they
    // are) and says so with "lines". One made before that keeps its own lines and cuts, and so its paid clips,
    // until the whole clip is made again. raw: the captions, or null when they are not stored. same: whether subs
    // were made from these lines. moves: whether this job (again) takes an older record to the new ones.
    function linesFor(lang, raw, subs, again = false) {
      const stored = subs?.format === 2
      if (!raw) return {rows:subs?.rows ?? [], same:stored, moves:false}
      const equal = rows => stored && JSON.stringify(subs.rows) === JSON.stringify(rows)
      const older = !(subs?.lines >= core.LINES) && equal(raw)
      if (older && !again) return {rows:raw, same:true, moves:false}
      const rows = lang === 'th' ? raw : core.relines(raw)
      return {rows, same:!older && subs?.lines >= core.LINES && equal(rows), moves:older}
    }

    // Whether this job makes the whole clip again and may move an older record to the new lines. That drops the
    // record and all its voices at the first new sentence, so new subtitles alone never do it: they could fail
    // part-way. Thai is copied, so there another voice still fits after a redo and must not be dropped.
    async function makesAgain(job) {
      if (!job.force || job.range || job.mode === 'sub') return false
      if (job.lang !== 'th') return true
      const {voices} = await store.records(job.id)
      return !voices.some(({key, value}) => key.startsWith(job.subKey + '~') &&
        key !== job.voiceKey && Object.values(value?.clips ?? {}).some(c => c && !c.silent))
    }

    // What is spoken in one window, as [start, end, text, first row, last row]. Chrome's cues are whole
    // sentences already; Gemini's stay one per row and are joined here.
    function sentences(spec, subs, wi) {
      const [first, last] = subs.bounds[wi]
      const cues = subs.cues.filter(c => c[3] >= first && (c[4] ?? c[3]) <= last)
      if (!spec.paid) return cues
      return core.sentenceGroups(cues, subs.rows, subs.lines).map(([a, b]) => [cues[a][0], cues[b][1],
        a === b ? cues[a][2] : cues.slice(a, b + 1).map(c => c[2].trim()).join(' '), cues[a][3], cues[b][3]])
    }

    // Sentences Gemini refused to speak, among the present subtitles.
    function skippedIn(spec, subs, savedVoice, range = null) {
      if (subs?.format !== 2 || !Object.values(savedVoice?.clips ?? {}).some(c => c?.skipped)) return []
      return wanted(subs, range).flatMap(wi => sentences(spec, subs, wi)).filter(sentence => {
        const clip = savedVoice.clips[sentence[3]]
        return clip?.skipped && spokenAs(clip, sentence)
      })
    }

    // The two pairs. translateWindow gives the cues of one window, speak the sound of one sentence.
    function chromePiper(job) {
      let session = null
      return {
        via:'piper', parallel:1,
        speed:(duration, slot) => Math.max(1, duration / Math.max(0.25, slot)),
        async translateWindow(rows, first, last, lines) {
          if (job.lang !== 'th' && !session) session = await wait(job, captureSession(job, job.lang))
          const source = rows.slice(first, last + 1).map(([start, end, text], offset) => [start, end, text, first + offset])
          const separator = ['ja', 'zh'].includes(job.lang) ? '' : ' '
          const cues = []
          for (const [a, b] of core.sentenceGroups(source, rows, lines)) {
            check(job)
            const text = source.slice(a, b + 1).map(c => c[2].replace(/\s+/g, ' ').trim()).join(separator)
            const translatedText = session ? await wait(job, session.translate(text)) : text
            const cue = core.spanCue(rows, source[a][3], source[b][3], translatedText)
            if (cue) cues.push(cue)
          }
          check(job)
          return cues
        },
        async speak(text) {
          const {pcm, rate} = await wait(job, voice.speak(text))
          if (rate !== RATE) throw coded('local-error')
          return {pcm, rate, silent:!pcm.length}
        },
      }
    }

    function openrouterGemini(job) {
      const {signal} = job.controller
      const {model:speaker, voice:name} = paid.voices.find(v => v.id === job.voice)
      let video
      return {
        via:'main', parallel:2, speed:gemini.fitSpeed,
        async translateWindow(rows, first, last) {
          if (job.lang === 'th') {
            return core.windowCues(rows, first, rows.slice(first, last + 1)
              .map(([start, end, text]) => [start, end, text.replace(/\s+/g, ' ').trim()]))
          }
          if (video === undefined) {
            const {title, channel} = await store.getMeta(job.id) ?? {}
            video = title || channel ? {title, channel} : null
            check(job)
          }
          let counted = false   // the estimate is for the whole window, however many requests it takes
          return core.windowCues(rows, first, await gemini.translateWindow({
            rows, first, last, video, model:job.model, chat:openrouter.chat, signal,
            onCost(usd) {
              if (usd !== null || !counted) spend(job, subsName(job), usd ?? prices.translateUsd(job.model, secondsIn(rows, first, last)))
              counted = true
            }}))
        },
        async speak(text) {
          const answer = await openrouter.speech({model:speaker, voice:name, text, signal})
          let sound
          try { sound = gemini.readWav(answer) } finally {
            // billed by the sound as it came, before polish; one that cannot be read by its estimate
            const seconds = sound ? sound.pcm.length / sound.rate : prices.secondsOf(text.length)
            spend(job, `${subsName(job)}~${job.voice}`, prices.speechUsd(speaker, seconds, text.length))
          }
          const pcm = gemini.polish(sound)
          return {pcm, rate:sound.rate, silent:pcm === sound.pcm}   // polish leaves only silence as it was
        },
      }
    }

    async function run(job) {
      const dub = job.mode === 'dub'
      const signal = job.controller.signal
      await wait(job, settled())
      if (job.paid) await wait(job, refreshPrices(job))   // it can have waited in the queue for hours
      let modelPending = false
      let modelReady = Promise.resolve()
      if (dub && !job.paid) {
        if (deletingModel) await wait(job, deletingModel)
        if (!await wait(job, model.ready())) {
          check(job)
          if (!job.download) throw coded('voice-missing')
          if (!download && downloadFailure && !job.retryDownload) throw coded(downloadFailure)
          job.stage = 'model'
          modelPending = true
          modelReady = modelDownload(signal, pct => {
            if (!signal.aborted) job.pct = pct
          }).then(() => {
            check(job)
            modelPending = false
            job.stage = 'translate'
            job.pct = 0
          }).catch(error => {
            if (error !== CANCELLED) void failJob(job, error, 'voice-download')
            throw error
          })
          // The download can fail before the caption read finishes.
          modelReady.catch(() => {})
        }
      }
      const [input, saved] = await wait(job, Promise.all([
        store.getSource(job.id, job.lang, job.track), records(job),
      ]))
      const raw = core.readSource(input)
      if (!raw.length) throw coded('no-captions')
      if (job.paid) checkPrice(job, raw, saved.subs, saved.savedVoice)   // captions can arrive or change after create
      if (job.paid) await wait(job, estimateSpent(job))
      job.source = Array.isArray(input) ? 'transcript' : 'cc'
      const {rows, same:sameRows, moves} = linesFor(job.lang, raw, saved.subs, await wait(job, makesAgain(job)))
      const subs = sameRows ? saved.subs : {format:2, lines:core.LINES, rows, bounds:core.split(rows), cues:[],
        windows:[], complete:false, created:iso(now()), provider:job.provider, model:job.model}
      const speech = sameRows ? saved.savedVoice : emptyVoice(job.voice)
      const provider = job.paid ? openrouterGemini(job) : chromePiper(job)
      const windows = wanted(subs, job.range)
        .filter(wi => !job.retrySkipped || skippedIn(job, {...subs, bounds:[subs.bounds[wi]]}, speech).length)
      job.reuse = Boolean(!job.force && sameRows && core.ready(subs, null, windows) && dub)
      if (!modelPending) job.stage = 'translate'
      let resetVoice = !sameRows && Boolean(saved.subs)
      // A paid dub that replaces another, or any that moves an older one to the new lines: the new subtitles of a
      // window wait here until its first new sentence is stored with them. Until then the old ones and their
      // sound stay in the store.
      const waiting = new Set()
      const oldCues = sameRows ? subs.cues : []
      const oldWindows = sameRows ? [...subs.windows] : []
      const windowOf = row => subs.bounds.find(([first, last]) => row >= first && row <= last)?.[0]
      const replaces = first => (job.paid || moves) && dub && (resetVoice || job.force && oldWindows.includes(first))

      function subsToStore() {
        if (!waiting.size) return subs
        const waits = c => waiting.has(windowOf(c[3]))
        const out = {...subs, windows:subs.windows.filter(w => !waiting.has(w) || oldWindows.includes(w)),
          cues:subs.cues.filter(c => !waits(c)).concat(oldCues.filter(waits)).sort((a, b) => a[3] - b[3])}
        return {...out, complete:core.ready(out)}
      }

      // New captions or lines reset every voice that spoke the old ones, in the write that stores the subtitles:
      // the old dub stays playable until then, and a full disk loses neither.
      async function voicesToReset() {
        if (!resetVoice) return undefined
        const old = (await store.records(job.id)).voices.filter(v => v.key.startsWith(job.subKey + '~'))
        checkWrite(job)
        return old.length ? old.map(({key}) => ({key,
          voice:dub && key === job.voiceKey ? speech : emptyVoice(key.slice(job.subKey.length + 1))})) : undefined
      }

      function saveSubs() {
        return write(async () => {
          await store.putSubs(job.subKey, subsToStore(), await voicesToReset())
          resetVoice = false
        }, job)
      }
      if (!sameRows && !windows.length) await request(job, saveSubs)
      const translated = windows.map(latch)
      const spoken = windows.map(latch)

      function doing(first, last) {
        job.doing = {from:rows[first][0], to:rows[last][1]}
      }

      async function translateWindows() {
        for (const [i, wi] of windows.entries()) {
          // With a usable model, keep just enough translated windows for the next spoken slot.
          if (dub && !modelPending && i >= 2) await wait(job, spoken[i - 2].promise)
          check(job)
          const [first, last] = subs.bounds[wi]
          if (job.force || !subs.windows.includes(first)) {
            if (!dub || job.stage === 'translate' || modelPending) doing(first, last)
            await request(job, async () => {
              const cues = await provider.translateWindow(rows, first, last, subs.lines)
              subs.cues = subs.cues.filter(c => (c[4] ?? c[3]) < first || c[3] > last)
                .concat(cues).sort((a, b) => a[3] - b[3])
              if (!subs.windows.includes(first)) subs.windows.push(first)
              subs.complete = core.ready(subs)
              if (replaces(first)) waiting.add(first)
              else await saveSubs()
            })
          }
          if (!dub) job.pct = Math.round(99 * (i + 1) / windows.length)
          translated[i].resolve()
        }
      }

      // Inside write(). The first write for a window that waits stores its new subtitles too. While new
      // captions or lines have yet to replace the old dub, only a sentence with sound or the end of the job does it;
      // what comes before stays in speech and is stored then.
      async function putVoice(row, blob, first, last = false, whole = false) {
        checkWrite(job, true)
        if (resetVoice && !blob && !whole) return
        const held = [...waiting]
        const replaced = resetVoice || whole && waiting.size > 0 || waiting.has(first)
        if (resetVoice || whole) waiting.clear()
        else waiting.delete(first)
        try {
          const stored = replaced || last ? subsToStore() : null
          if (last) speech.complete = stored.complete && core.ready(stored, speech)
          await store.putClip(job.voiceKey, row, blob, speech,
            replaced ? {key:job.subKey, subs:stored, reset:await voicesToReset()} : undefined)
          if (replaced) resetVoice = false
        } catch (error) {
          for (const window of held) waiting.add(window)
          throw error
        }
      }

      function saveClip([start, end, text, row, lastRow = row], blob, more) {
        return write(async () => {
          const before = speech.clips[row]
          speech.clips[row] = {start, end, text, rows:[row, lastRow], via:provider.via, speed:1, silent:!blob, ...more}
          try {
            await putVoice(row, blob, windowOf(row))
          } catch (error) {
            // the other request may still store its sentence with this record
            if (before) speech.clips[row] = before
            else delete speech.clips[row]
            throw error
          }
        }, job)
      }

      const saveVoice = (first, whole) => write(() => putVoice(-1, null, first, true, whole), job)

      const spokeBefore = dub && !job.force && Object.values(speech.clips).some(c => c && !c.skipped)
      const refusals = refusalRule(job, spokeBefore, {
        waiting:sentence => waiting.has(windowOf(sentence[3])),
        async skip(sentence) {
          const clip = speech.clips[sentence[3]]
          // a redo never replaces a sentence that has sound with a skipped one
          if (!spokenAs(clip, sentence) || clip.skipped) await saveClip(sentence, null, {skipped:true})
        },
      })

      async function speak({sentence, slot, nextStart}) {
        const [start, , text] = sentence
        let sound
        try { sound = await provider.speak(text) } catch (error) {
          if (error?.code !== 'refused') throw error
          return refusals.refused(sentence)
        }
        refusals.spoken()
        const {pcm, rate, silent} = sound
        const duration = pcm.length / rate
        const speed = provider.speed(duration, slot)
        const end = Math.round(1000 * Math.min(start + duration / speed, nextStart)) / 1000
        await saveClip([start, end, ...sentence.slice(2)], silent ? null : wav(pcm, rate), {speed})
        await refusals.flush()
      }

      async function speakWindows() {
        await wait(job, modelReady)
        for (const [i, wi] of windows.entries()) {
          await wait(job, translated[Math.min(i + 1, windows.length - 1)].promise)
          check(job)
          const [first, last] = subs.bounds[wi]
          const list = sentences(job, subs, wi)
          const next = nextStartAfter(subs, wi)
          const slots = core.slots(list, next)
          job.stage = 'voice'
          doing(first, last)
          const todo = list.map((sentence, j) => ({sentence, slot:slots[j], nextStart:list[j + 1]?.[0] ?? next ?? Infinity}))
            .filter(({sentence}) => {
              const clip = speech.clips[sentence[3]]
              const same = spokenAs(clip, sentence)
              return job.retrySkipped ? same && clip.skipped : job.force || !same
            })
          let finished = list.length - todo.length
          await Promise.all(Array.from({length:provider.parallel}, async () => {
            while (todo.length) {
              check(job)
              const item = todo.shift()
              await request(job, () => speak(item), true)
              job.pct = Math.round(99 * (i + ++finished / list.length) / windows.length)
            }
          }))
          check(job)
          if (!speech.done.includes(first)) speech.done.push(first)
          // a window whose sentences are all refused so far keeps its old dub until the end of the job
          await request(job, () => saveVoice(refusals.holds(first, last) ? undefined : first))
          job.pct = Math.round(99 * (i + 1) / windows.length)
          spoken[i].resolve()
        }
        if (refusals.holds(0, rows.length) || resetVoice) await request(job, async () => {
          await refusals.end()
          await saveVoice(undefined, true)
        })
      }

      try {
        await Promise.all([translateWindows(), dub ? speakWindows() : null])
      } catch (error) {
        if (job.paid && !signal.aborted) {
          job.broken ??= error
          const others = [...requests].filter(([, r]) => r.job === job && r.speech).map(([p]) => p)
          let timer
          try {
            await wait(job, Promise.race([Promise.allSettled(others),
              new Promise(resolve => { timer = setTimeout(resolve, graceMs) })]))
          } finally { clearTimeout(timer) }
        }
        throw job.broken ?? error
      }
    }

    function nextStartAfter(subs, wi) {
      for (const [first, last] of subs.bounds.slice(wi + 1)) {
        if (!subs.windows.includes(first)) return subs.rows[first][0]
        const cue = subs.cues.find(c => c[3] >= first && (c[4] ?? c[3]) <= last)
        if (cue) return cue[0]
      }
      return null
    }

    function cancel(job) {
      jobs.delete(job.key)
      const index = queue.indexOf(job)
      if (index >= 0) queue.splice(index, 1)
      if (active === job) {
        active = null
        job.controller.abort()
        closeSession(job)
      }
    }

    async function failJob(job, error, fallback) {
      if (active !== job || job.failing || error === CANCELLED) return
      job.failing = true
      const failed = failure(error, fallback)
      if (failed.code === 'local-error') logLocalError(error, job.stage)
      job.controller.abort()
      closeSession(job)
      if (job.force || job.retrySkipped) {
        try {
          await writes
          const {subs, savedVoice} = await records(job)
          if (isReady(job, subs, savedVoice)) {
            job.lastError = job.stage
            job.failure = failed
            finish(job)
            return
          }
        } catch {
          // Keep the original error if the stored result cannot be read.
        }
      }
      finish(job, failed)
    }

    function finish(job, failed) {
      if (active !== job) return
      active = null
      job.controller.abort()
      closeSession(job)
      if (failed) {
        job.failedAt = job.stage
        job.stage = 'error'
        job.failure = failed
      } else {
        job.stage = 'ready'
        job.pct = 100
      }
      next()
    }

    function next() {
      if (active || !queue.length) return
      const job = queue.shift()
      active = job
      Object.assign(job, {stage:'captions', started:now(), replacing:false,
        controller:new AbortController()})
      run(job).then(() => { if (!job.failing) finish(job) }, err => failJob(job, err))
    }

    function isReady(spec, subs, savedVoice) {
      return Boolean(subs?.format === 2 && (spec.range || subs.complete) &&
        (spec.mode === 'sub' || spec.range || savedVoice.complete) &&
        core.ready(subs, savedVoice, wanted(subs, spec.range)))
    }

    async function status(spec) {
      const {subs, savedVoice} = await records(spec)
      const complete = isReady({...spec, range:null}, subs, savedVoice)
      const job = jobs.get(spec.key)
      const ready = job?.stage === 'ready' ? isReady(job, subs, savedVoice) :
        !job && isReady(spec, subs, savedVoice)
      const stage = ready ? 'ready' : job?.stage === 'ready' ? 'idle' : job?.stage || 'idle'
      const subCues = subs?.cues || []
      const clips = spec.mode === 'dub' ? core.validClips(subs, savedVoice) : []
      const out = {stage, pct:ready ? 100 : stage === 'idle' ? 0 : job.pct,
        range:job?.range ?? (ready ? spec.range : null),
        doing:job && !['ready', 'idle', 'error'].includes(stage) ? job.doing ?? null : null,
        covered:core.covered(subs, savedVoice), subs:subCues, complete,
        cues:spec.mode === 'sub' ? subCues.map(c => c.slice(0, 4)) : clips.map(c => [c.start,c.end,c.text,c.row])}
      out.skipped = skippedIn(spec, subs, savedVoice).length
      // what failed was making it again, or the skipped sentences: a panel opened later offers the same
      if (job?.failure && job.force) out.force = true
      if (job?.failure && job.retrySkipped) out.retrySkipped = true
      if (spec.mode === 'dub') out.speeds = Object.fromEntries(clips.map(c => [c.row, c.speed]))
      if (ready) {
        const input = job?.source ? null : await store.getSource(spec.id, spec.lang, spec.track)
        const source = job?.source ?? (Array.isArray(input) ? 'transcript' : input ? 'cc' : undefined)
        Object.assign(out, {created:subs.created, provider:spec.provider, model:spec.model, source})
        if (savedVoice) Object.assign(out, {voice:spec.voice, fallback:0, alternate:0})
        if (job?.lastError) Object.assign(out, {lastError:job.lastError, failure:job.failure})
      } else if (stage === 'idle') {
        out.hasSubs = spec.mode === 'dub' && Boolean(subs?.format === 2 && core.ready(subs, null, wanted(subs, spec.range)))
      } else {
        Object.assign(out, {failedAt:job.failedAt, failure:job.failure, reuse:job.reuse === true,
          source:job.source, seconds:job.started == null ? 0 : Math.floor((now() - job.started) / 1000)})
        if (job.replacing) out.replacing = true
      }
      return out
    }

    // Thai characters a paid dub would speak: made is the whole of it now, redo what a new one may send, and left()
    // what going on with a voice still sends. For the whole clip made is charsFor in voices.cjs. A range is made in whole windows, so it costs what
    // those windows hold; before captions are stored it is priced with RANGE_MARGIN more on each side, so that
    // the price holds when they arrive. null: not known, so there is no price. translate is
    // the dollars for the windows that are not translated yet, translateAgain for all of them. raw: as in linesFor. The lines are those a job that is not
    // forced works on; a redo that moves to new lines covers the same seconds, so it costs the same.
    function paidChars({lang, range, duration, model}, raw, subs) {
      const usable = chars => Number.isFinite(chars) && chars >= 0 ? chars : null
      const {rows, same} = linesFor(lang, raw, subs)
      const source = same ? subs : {rows, bounds:core.split(rows)}
      const windows = wanted(source, range)
      const [first, last] = [source.bounds[windows[0]]?.[0], source.bounds[windows.at(-1)]?.[1]]
      let seconds
      if (!range) seconds = endOf(rows, Number.isFinite(duration) ? duration : 0)
      else if (!rows.length) {
        const clip = Number.isFinite(duration) ? duration : 0
        seconds = range.from < clip ? Math.min(clip, range.to + RANGE_MARGIN) - Math.max(0, range.from - RANGE_MARGIN) : 0
      }
      else seconds = windows.length ? secondsIn(rows, first, last) : 0
      const charsIn = seconds => seconds > 0 ? usable(Math.max(1, Math.round(seconds * paid.clipChars / 900))) : null
      const length = charsIn(seconds)
      const translateAgain = lang === 'th' ? 0 : length === null ? null : dollars(prices.translateUsd(model, seconds))
      const all = {made:length, redo:length, left:() => length, translate:translateAgain, translateAgain}
      const done = same ? windows.filter(wi => subs.windows.includes(source.bounds[wi][0])) : []
      // Thai made from other captions would be made again.
      if (!done.length) return all
      const open = windows.filter(wi => !done.includes(wi))
      const openSeconds = Math.min(seconds, open.reduce((sum, wi) => sum + secondsIn(rows, ...source.bounds[wi]), 0))
      // The sentences run() would speak in the translated windows, and the length of the others.
      const left = saved => {
        try {
          const unspoken = done.flatMap(wi => sentences({paid:true}, subs, wi))
            .filter(sentence => !spokenAs(saved?.clips?.[sentence[3]], sentence))
          const openChars = open.length ? charsIn(openSeconds) : 0
          return openChars === null ? null : usable(unspoken.reduce((n, [, , text]) => n + Math.max(1, text.length), openChars))
        } catch { return null }
      }
      if (open.length) return {...all, left, translate:lang === 'th' ? 0 : dollars(prices.translateUsd(model, openSeconds))}
      const thai = usable(subs.cues.filter(c => c[3] >= first && (c[4] ?? c[3]) <= last)
        .reduce((n, c) => n + c[2]?.length, 0))
      // made is never 0: that says there is no price, and lines that are all noise cost nothing
      return {made:thai === null ? null : Math.max(1, thai), redo:length === null || thai === null ? null : Math.max(length, thai),
        left, translate:0, translateAgain}
    }

    // A cost never shows as nothing.
    function dollars(usd) {
      if (!Number.isFinite(usd)) return null
      return usd > 0 ? Math.max(0.01, Math.round(usd * 100) / 100) : 0
    }

    const speaker = id => paid.voices.find(v => v.id === id).model
    // The length of the speech follows from its characters, also where those were worked out from a length.
    const paidUsd = (id, chars) =>
      chars === null ? null : dollars(prices.speechUsd(speaker(id), prices.secondsOf(chars), chars))

    // Thai characters of the skipped sentences; null when there are none, or when the captions changed.
    function skippedChars(spec, raw, subs, savedVoice) {
      const list = skippedIn(spec, subs, savedVoice, spec.range)
      if (!list.length || !linesFor(spec.lang, raw, subs).same) return null
      return list.reduce((n, [, , text]) => n + text.length, 0)
    }

    // Asks for prices over an hour old. mayFetchPrices: the worker says that openrouter.ai is allowed.
    async function refreshPrices({mayFetchPrices}) {
      if (mayFetchPrices === true && await savedKey()) await prices.load()
    }

    // Throws unless the viewer accepted what this job costs on these captions. job: a spec with acceptedUsd (voice
    // and translation, each rounded), duration, force and retrySkipped. Each part that costs something may be a cent
    // more. create asks it, and run asks again with the captions it read, before the first request.
    function checkPrice(job, raw, subs, savedVoice) {
      const {made, redo, left, translate, translateAgain} = paidChars(job, raw, subs)
      const [chars, translation] = job.retrySkipped ? [skippedChars(job, raw, subs, savedVoice), 0]
        : job.force ? [redo, translateAgain] : [job.mode === 'sub' ? made : left(savedVoice), translate]
      const parts = [job.mode === 'sub' && chars !== null ? 0 : paidUsd(job.voice, chars), translation]
      const usd = parts[0] + parts[1]
      const {acceptedUsd} = job
      const accepted = parts.every(Number.isFinite) && Number.isFinite(acceptedUsd) && acceptedUsd >= 0 &&
        (usd === 0 || acceptedUsd > 0) && usd - acceptedUsd <= 0.01 * parts.filter(Boolean).length + 1e-9
      if (!accepted) throw coded('price')
    }

    async function paidInput({id, lang, track, subKey}) {
      const [subs, input] = await Promise.all([store.getSubs(subKey), store.getSource(id, lang, track)])
      return [input ? core.readSource(input) : null, subs]
    }

    const savedKey = () => Promise.resolve().then(keyReady).then(Boolean, () => false)

    async function checkKey() {
      let ready
      try { ready = await keyReady() } catch { throw coded('provider') }
      if (!ready) throw coded('key-removed')
    }

    async function paidVoices(data, uiLang) {
      const ready = await savedKey()
      // Without a length there is no price to wait for: the popup and the settings page ask like that.
      if (ready && Number.isFinite(data.duration)) await refreshPrices(data)
      const price = async () => {
        const spec = identify({...data, provider:'openrouter', mode:'sub',
          model:data.provider === 'openrouter' ? data.model : undefined,
          range:data.range ?? (data.from == null && data.to == null ? null : {from:data.from, to:data.to})}, paid)
        const [[raw, subs], saved] = await Promise.all([paidInput(spec), store.records(spec.id)])
        const work = paidChars({...spec, duration:data.duration}, raw, subs)
        const voiceOf = id => saved.voices.find(v => v.key === `${spec.subKey}~${id}`)?.value
        return {model:spec.model, ...work, left:id => work.left(voiceOf(id)),
          skipped:id => skippedChars({...spec, mode:'dub'}, raw, subs, voiceOf(id))}
      }
      const {model:translatorModel, made, redo, left, translate, translateAgain, skipped} = await price()
        .catch(() => ({made:null, redo:null, left:() => null, translate:null, translateAgain:null, skipped:() => null}))
      // Whether every price in this answer was read within the hour, from a list that may still be asked.
      const models = [...paid.voices.map(v => v.model), ...(translateAgain ? [translatorModel] : [])]
      const priceChecked = data.mayFetchPrices === true && models.every(prices.checked)
      const times = models.map(prices.readAt)
      const pricedAt = times.includes(null) ? null : Math.min(...times)   // the oldest reading, null with a built-in price
      return {chars:made, ready, priceChecked, pricedAt, translateUsd:translate, redoTranslateUsd:translateAgain, voices:paid.voices.map(({id, label, gender}) => ({id, provider:'openrouter',
        label:label[uiLang] ?? label.th, gender, free:false, ready, usd:paidUsd(id, left(id)), redoUsd:paidUsd(id, redo),
        skippedUsd:paidUsd(id, skipped(id))}))}
    }

    // A stop while a create is still being checked keeps its job from starting.
    async function create(spec, data) {
      const press = {...spec, stopped:false}
      checking.add(press)
      try { return await checkAndStart(spec, data, press) } finally { checking.delete(press) }
    }

    async function checkAndStart(spec, data, press) {
      const retrySkipped = data.retrySkipped === true && spec.paid && spec.mode === 'dub'
      const force = data.force === true && !retrySkipped
      const {acceptedUsd, duration} = data
      const piper = spec.mode === 'dub' && !spec.paid
      const retryDownload = data.download === true
      const useDownload = retryDownload || Boolean(download)
      const [{subs, savedVoice}, modelReady, speaks] = await Promise.all([records(spec),
        piper && !useDownload ? model.ready() : true, piper ? canSpeak() : true])
      const missing = !speaks ? 'runtime-missing' : !modelReady ? 'voice-missing' : null
      const old = jobs.get(spec.key)
      const pending = old && !['ready', 'error'].includes(old.stage)
      if (pending && sameRange(old.range, spec.range)) return status(spec)
      if (!pending && retrySkipped && !skippedIn(spec, subs, savedVoice, spec.range).length) return status(spec)
      if (!pending && !force && !retrySkipped && isReady(spec, subs, savedVoice)) {
        jobs.set(spec.key, {...spec, stage:'ready', pct:100})
        return status(spec)
      }
      if (spec.paid) {
        // Without an accepted price it is refused at any price.
        if (Number.isFinite(acceptedUsd)) await refreshPrices(data)
        // read now: a job can have ended while the prices were read
        const [[raw, stored], {savedVoice:spoken}] = await Promise.all([paidInput(spec), records(spec)])
        checkPrice({...spec, force, retrySkipped, acceptedUsd, duration}, raw, stored, spoken)
        await checkKey()
        // The same press again, or another tab, can have started it while this one was checked.
        const other = jobs.get(spec.key)
        if (other && other !== old && sameRange(other.range, spec.range)) return status(spec)
      }
      if (press.stopped) return status(spec)
      if (missing) {
        if (pending) throw coded(missing)
        const failed = {code:missing}
        const result = force && isReady(spec, subs, savedVoice)
          ? {stage:'ready', pct:100, lastError:'model', failure:failed}
          : {stage:'error', pct:0, failedAt:'model', failure:failed}
        jobs.set(spec.key, {...spec, ...result, force})
        return status(spec)
      }
      const replacing = active?.id === spec.id
      for (const job of jobs.values()) {
        if (job.id === spec.id && !['ready', 'error'].includes(job.stage)) cancel(job)
      }
      const reuse = !force && spec.mode === 'dub' && isReady({...spec, mode:'sub'}, subs, null)
      const job = {...spec, stage:'queued', pct:0, force, retrySkipped, acceptedUsd, duration, mayFetchPrices:data.mayFetchPrices, replacing, reuse,
        retryDownload, download:useDownload}
      jobs.set(spec.key, job)
      if (replacing) queue.unshift(job)
      else queue.push(job)
      next()
      return status(spec)
    }

    async function captions({id, lang, track = '', json, meta, replace}) {
      if (!validId(id) || !LANGS.includes(lang) || !validTrack(track) ||
          (track && track.replace(/^a?\./, '').split(/[.-]/)[0] !== lang)) throw coded('local-error')
      if (!Array.isArray(json?.events) || !core.readSource(json).length) throw coded('no-captions')
      return write(async () => {
        const info = {}
        for (const name of ['title','channel']) {
          if (typeof meta?.[name] === 'string' && meta[name].length <= 300) info[name] = meta[name]
        }
        if (Number.isFinite(meta?.duration) && meta.duration >= 1 && meta.duration <= 86400) info.duration = meta.duration
        const previous = await store.getMeta(id)
        if (!previous || Object.keys(info).some(key => previous[key] == null)) {
          await store.putMeta(id, {...info, ...previous, at:now()})
        }
        if (replace !== true && await store.getSource(id, lang, track)) return {stored:false, kept:true}
        await store.putSource(id, lang, track, json)
        return {stored:true, events:json.events.length}
      })
    }

    function jobRows(id) {
      return [...(active ? [active] : []), ...queue, ...[...jobs.values()].filter(j => j.stage === 'error')]
        .filter(j => id == null || j.id === id)
        .map(({key, id, stage, pct, mode, provider, model, voice, direct, lang, track, range, failedAt, failure, replacing}) =>
          ({key, id, stage, pct, mode, provider, model, voice, direct, lang, track, range, failedAt, failure, replacing:replacing || undefined,
            position:stage === 'queued' ? queue.findIndex(j => j.key === key) + 1 : null}))
    }

    function sizesOf(id) {
      if (!sizes.has(id)) {
        const reading = store.sizes(id)
        sizes.set(id, reading)
        reading.catch(() => { if (sizes.get(id) === reading) sizes.delete(id) })
      }
      return sizes.get(id)
    }

    // The stored subtitles of a clip, each with what it cost and what its voices cost and take. bytes: null when
    // the sizes cannot be read or are not asked for. usd: all that was spent on the clip, also on what is not stored (any more); of a
    // voice null when it was paid for and nobody knows how much.
    async function itemsOf(id, saved, uiLang, sized) {
      // reads every sound of the clip the first time
      const bytes = sized && await sizesOf(id).catch(error => {
        logLocalError(error, 'sizes')
        return null
      })
      const spent = saved.meta?.spent
      const items = core.listItems(saved).map(item => {
        const name = subsName(item)
        const subKey = `${id}/${name}`
        const subs = saved.subs.find(({key}) => key === subKey).value
        const parts = saved.voices.flatMap(({key, value}) => {
          const voice = voiceUnder(subKey, key)
          if (!voice) return []
          const part = `${name}~${voice}`
          const complete = item.voices.includes(voice)
          return [{voice, label:voiceLabel(voice, uiLang), usd:(spent?.[part] ?? voiceEstimate(voice, value)) || (voice === 'piper' ? 0 : null), bytes:bytes ? bytes[part] ?? 0 : null,
            // a complete voice covers what its subtitles do
            covered:complete ? core.covered(subs) : item.rangeVoices.find(v => v.voice === voice)?.covered ?? [], complete}]
        })
        // spent on voices that left nothing: it goes with these subtitles too
        const lostUsd = Object.entries(spent ?? {}).reduce((sum, [key, cost]) =>
          key.startsWith(`${name}~`) && !parts.some(({voice}) => key === `${name}~${voice}`) ? sum + cost : sum, 0)
        return {...item, name, usd:spent?.[name] ?? subsEstimate(item, subs), lostUsd, parts}
      })
      const costs = {...spent}
      for (const {name, usd, parts} of items) {
        costs[name] = usd
        for (const part of parts) costs[`${name}~${part.voice}`] = part.usd
      }
      return {items, usd:Object.values(costs).reduce((a, b) => a + b, 0)}
    }

    const interfaceLang = data => root.redubResolveLang?.(data.uiLang) || data.uiLang || 'th'

    function voiceLabel(id, uiLang) {
      if (id === 'piper') return root.REDUB_I18N?.[uiLang]?.['voice.piperLabel'] ?? root.REDUB_I18N?.th['voice.piperLabel'] ?? 'Piper'
      const label = paid?.voices.find(v => v.id === id)?.label
      return label?.[uiLang] ?? label?.th ?? id
    }

    async function library({id, uiLang, sized}) {
      if (!validId(id)) throw coded('local-error')
      const saved = await store.records(id)
      return {title:saved.meta?.title ?? null, ...await itemsOf(id, saved, uiLang, sized), background:'none', backgroundPct:0, jobs:jobRows(id)}
    }

    async function videos(uiLang, sized) {
      const list = await Promise.all((await store.videos()).map(async ({id, title, channel, duration, at}) => {
        const {items, usd} = await itemsOf(id, await store.records(id), uiLang, sized)
        return {id, title:title ?? null, channel:channel ?? null, duration:duration ?? null,
          updated:items[0]?.created ?? at ?? null, items, usd, background:false}
      }))
      return {videos:list.sort((a,b) => String(b.updated).localeCompare(String(a.updated)))}
    }

    // text: the words the panel shows for this row. A redo can put another sentence there before the panel knows.
    async function audio(spec, row, text) {
      if (spec.mode !== 'dub' || !Number.isInteger(row) || row < 0) throw coded('local-error')
      // the sound first: a sentence stored between the two reads then shows as other words
      const blob = await store.getClip(spec.voiceKey, row)
      const {subs, savedVoice} = await records(spec)
      const clip = core.validClips(subs, savedVoice).find(c => c.row === row && (text === undefined || c.text === text))
      return blob && clip ? {audio:await encode(blob), mime:MIME, speed:clip.speed} : {...PENDING_AUDIO}
    }

    async function remove({id, key, ifIdle}) {
      if (key !== undefined) {
        const job = jobs.get(key)
        if (!job || !['queued', 'error'].includes(job.stage)) throw coded('local-error')
        cancel(job)
      } else {
        if (!validId(id)) throw coded('local-error')
        if (ifIdle && jobRows(id).some(job => job.stage !== 'error')) throw coded('clip-busy')
        for (const press of checking) if (press.id === id) press.stopped = true
        for (const job of [...jobs.values(), ...[...requests.values()].map(r => r.job)]) {
          if (job.id !== id) continue
          job.removed = true
          if (jobs.get(job.key) === job) cancel(job)
        }
        const removed = write(() => store.removeVideo(id), null, id)
        next()
        await removed
      }
      return {removed:true}
    }

    // Deletes one voice, or without voice a set of subtitles and every voice under it. Only an exact name of
    // something stored counts, and nothing is deleted while a job works on these subtitles or waits for them.
    async function removePart({id, name, voice}) {
      if (!validId(id) || typeof name !== 'string' || name.split('~').length !== 4 ||
          voice !== undefined && typeof voice !== 'string') throw coded('local-error')
      const subKey = `${id}/${name}`, voiceKey = `${subKey}~${voice}`
      if (!await (voice === undefined ? store.getSubs(subKey) : store.getVoice(voiceKey))) throw coded('local-error')
      // no await from here until the deletion is in the write queue
      if ([active, ...queue].some(job => job?.subKey === subKey)) throw coded('clip-busy')
      const gone = job => voice === undefined ? job.subKey === subKey : job.mode === 'dub' && job.voiceKey === voiceKey
      for (const press of checking) if (gone(press)) press.stopped = true
      for (const job of [...jobs.values()]) if (gone(job)) jobs.delete(job.key)
      const late = [...requests.values()].map(r => r.job).filter(job => job.subKey === subKey)
      await write(async () => {
        await store.removePart(id, name, voice)
        // only now: what comes in after a deletion that failed is still stored
        for (const job of late) if (gone(job)) job.removed = voice === undefined || job.removed || 'voice'
        // an estimate that could not be stored yet must not bring the spending back
        for (const {estimates} of late) if (estimates) delete estimates[`${name}~${voice}`]
      }, null, id)
      return {removed:true}
    }

    // The key was changed or removed. What is finished stays. A removed key is why its jobs stopped, so
    // they say so, until there is a key again.
    async function keyChanged() {
      for (const press of checking) if (press.paid) press.stopped = true
      const running = [...jobs.values()].filter(job => job.paid && !['ready', 'error'].includes(job.stage))
      const removed = !await Promise.resolve().then(keyReady).catch(() => true)
      const stopped = running.filter(job => jobs.get(job.key) === job && !['ready', 'error'].includes(job.stage))
      const failure = {code:'key-removed'}
      const told = []
      for (const job of stopped) {
        cancel(job)
        if (!removed) continue
        const entry = {...job, stage:'error', failedAt:job.stage, failure}
        jobs.set(job.key, entry)
        told.push(entry)
      }
      if (!removed) {
        for (const job of [...jobs.values()]) if (job.failure?.code === 'key-removed') jobs.delete(job.key)
      }
      next()
      if (stopped.length) await settled()
      for (const entry of told) {
        // a finished dub that was being made again is still a finished dub
        const {subs, savedVoice} = await records(entry)
        if (isReady(entry, subs, savedVoice)) Object.assign(entry, {stage:'ready', pct:100, lastError:entry.failedAt})
      }
      return {stopped:stopped.length}
    }

    const usesPiper = job => job?.mode === 'dub' && !job.paid

    async function langReady(lang) {
      return lang === 'th' || LANGS.includes(lang) && Boolean(await translator.ready(lang))
    }

    let settingsDownload
    async function prepare({lang, provider, download:wantedDownload, sampleDownload}) {
      if (!LANGS.includes(lang)) throw coded('translate-unavailable')
      // OpenRouter needs neither Chrome's language pack nor the voice on this device.
      if (provider === 'openrouter') return {langReady:true, modelReady:true, pct:100}
      preparing++
      try {
        if (lang !== 'th') {
          const session = await translator.open(lang)
          await session.close()
        }
        const ready = await langReady(lang)
        if (!await canSpeak()) return {langReady:ready, modelReady:false, pct:0, failure:{code:'runtime-missing'}}
        if (deletingModel) await deletingModel
        const modelReady = await model.ready()
        if (!modelReady && wantedDownload === true) {
          if (sampleDownload && (!settingsDownload || settingsDownload.signal.aborted)) {
            const controller = new AbortController()
            settingsDownload = controller
            void modelDownload(controller.signal).catch(() => {}).finally(() => {
              if (settingsDownload === controller) settingsDownload = undefined
            })
          } else if (!sampleDownload) void modelDownload().catch(() => {})
        }
        const result = {langReady:ready, modelReady, pct:modelReady ? 100 : download?.pct ?? 0}
        if (sampleDownload) result.downloading = Boolean(download)
        if (!modelReady && downloadFailure) result.failure = {code:downloadFailure}
        return result
      } finally {
        preparing--
      }
    }

    async function answer(data) {
      switch (data.action) {
        case 'hello':
        case 'version':
          return {protocol:2, engine:'local', extension:root.chrome?.runtime?.getManifest?.().version || '0.21.0'}
        case 'voices': {
          const uiLang = interfaceLang(data)
          const [stored, available, speaks, keyed] = await Promise.all([model.ready(), langReady(data.lang), canSpeak(),
            paid && paidVoices(data, uiLang)])
          return {chars:keyed?.chars ?? 0, translatorModel:paid?.defaultModel ?? null, translateUsd:keyed?.translateUsd ?? null, redoTranslateUsd:keyed?.redoTranslateUsd ?? null,
            priceChecked:keyed?.priceChecked ?? false, pricedAt:keyed?.pricedAt ?? null, voices:[{id:'piper', provider:'piper', label:voiceLabel('piper', uiLang), free:true, ready:stored && speaks,
              downloadable:speaks, usd:0, ...(speaks ? {} : {runtimeMissing:true})}, ...(keyed?.voices ?? [])],
            translators:{chrome:{ready:available}, ...(keyed ? {openrouter:{ready:keyed.ready}} : {})}, langReady:available}
        }
        case 'captions': return captions(data)
        case 'library': return library({id:data.id, uiLang:interfaceLang(data), sized:data.sizes !== false})
        case 'videos': return videos(interfaceLang(data), data.sizes !== false)
        case 'queue': {
          const jobs = await Promise.all(jobRows().map(async job => ({
            ...job, title:(await store.getMeta(job.id))?.title ?? null,
          })))
          return {jobs, background:[]}
        }
        case 'remove': return remove(data)
        case 'remove-part': return removePart(data)
        case 'prepare': return prepare(data)
        case 'cancel-sample-download':
          // A dub that will need the voice but does not wait for it yet keeps the download going.
          if (download?.owners.size > 1 || !usesPiper(active) && !queue.some(usesPiper)) settingsDownload?.abort()
          return {cancelled:true}
        case 'storage': {
          const [modelBytes, clips, speaks] = await Promise.all([model.size(), store.usage(), canSpeak()])
          return {model:modelBytes, clips, ...(speaks ? {} : {runtimeMissing:true})}
        }
        case 'delete-model': {
          if (preparing || sampling || download || usesPiper(active) || queue.some(usesPiper)) throw coded('voice-busy')
          if (!deletingModel) {
            deletingModel = Promise.resolve().then(() => model.remove()).finally(() => { deletingModel = null })
          }
          await deletingModel
          downloadFailure = null
          return {removed:true}
        }
        case 'sample': {
          sampling++
          try {
            if (!await canSpeak()) throw coded('runtime-missing')
            if (deletingModel) await deletingModel
            if (!await model.ready()) throw coded('voice-missing')
            // Piper speaks Thai regardless of the language used for interface labels.
            const text = root.REDUB_I18N?.th['voice.localSample']
            if (!text) throw coded('runtime-missing')
            const {pcm, rate} = await voice.speak(text)
            if (rate !== RATE) throw coded('local-error')
            return {audio:await encode(wav(pcm)), mime:MIME}
          } finally {
            sampling--
          }
        }
        case 'key-changed': return keyChanged()
        case 'create': return create(identify(data, paid), data)
        case 'status': return status(identify(data, paid))
        case 'audio': return audio(identify(data, paid), data.row ?? data.index, data.text)
        case 'stop': {
          const spec = identify(data, paid)
          for (const press of checking) if (press.key === spec.key) press.stopped = true
          const job = jobs.get(spec.key)
          if (job && !['ready', 'error'].includes(job.stage)) {
            cancel(job)
            next()
            await settled()
          }
          return status(spec)
        }
        default: return {stage:'unsupported'}
      }
    }

    return {
      async dispatch(message) {
        try { return await answer(message) } catch (err) {
          const failed = failure(err)
          if (failed.code === 'local-error') logLocalError(err, typeof message?.action === 'string' &&
            ['captions', 'library', 'videos', 'queue', 'remove', 'remove-part', 'prepare', 'storage', 'delete-model',
              'sample', 'cancel-sample-download', 'key-changed', 'create', 'status', 'audio', 'stop', 'voices'].includes(message.action) ? message.action : 'dispatch')
          return {stage:'error', pct:0, failure:failed}
        }
      },
      checkPrice,
      idle:() => !active && !queue.length && !requests.size && !writing && !preparing && !sampling && !download && !deletingModel,
    }
  }

  if (typeof module === 'object' && module.exports) {
    require('../i18n.js')
    module.exports = redubEngine
  } else root.redubEngine = redubEngine
})(globalThis)
