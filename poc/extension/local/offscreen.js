;(function () {
  'use strict'

  const idleMs = 5 * 60_000
  const voiceIdleMs = 60_000   // the voice worker holds a few hundred MB; the next line starts another
  const workerUrl = chrome.runtime.getURL('worker.js')
  const rate = 22050
  const fake = globalThis.REDUB_LOCAL_FAKE === true
  const coded = code => Object.assign(new Error(), {code})
  const fail = code => ({stage:'error', pct:0, failure:{code}})
  let worker, timer, voiceTimer, cancelSpeech
  let messages = 0
  let panels = 0
  let speech = Promise.resolve()

  const translator = fake ? {
    ready:async () => true,
    open:async () => ({translate:async text => REDUB_I18N.th['voice.localSample'] + ' ' + text, close() {}}),
  } : {
    async ready(lang) {
      try {
        return await globalThis.Translator.availability({sourceLanguage:lang, targetLanguage:'th'}) === 'available'
      } catch { return false }
    },
    async open(lang) {
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), 120_000)
      try {
        const instance = await globalThis.Translator.create({
          sourceLanguage:lang, targetLanguage:'th', signal:controller.signal,
        })
        return {
          async translate(text) {
            try { return await instance.translate(text) } catch { throw coded('translate-unavailable') }
          },
          close:() => instance.destroy(),
        }
      } catch (error) {
        throw coded(error?.name === 'NotAllowedError' ? 'need-click' : 'translate-unavailable')
      } finally { clearTimeout(timeout) }
    },
  }

  function resetVoice() {
    clearTimeout(voiceTimer)
    worker?.terminate()
    worker = null
  }

  function scheduleVoiceClose() {
    voiceTimer = setTimeout(() => {
      if (engine?.idle()) resetVoice()
      else scheduleVoiceClose()
    }, voiceIdleMs)
  }

  function speak(text) {
    const next = speech.then(() => new Promise((resolve, reject) => {
      const broken = code => {
        cancelSpeech = null
        clearTimeout(timeout)
        resetVoice()
        reject(coded(code))
      }
      clearTimeout(voiceTimer)
      const timeout = setTimeout(() => broken('local-error'), 90_000)
      cancelSpeech = () => broken('voice-missing')
      try {
        worker ??= new Worker('local/voice-worker.js', {type:'module'})
        worker.onerror = event => { event.preventDefault(); broken('local-error') }
        worker.onmessageerror = () => broken('local-error')
        worker.onmessage = ({data}) => {
          cancelSpeech = null
          clearTimeout(timeout)
          if (data.failure) return broken(data.failure.code)
          scheduleVoiceClose()
          resolve(data)
        }
        worker.postMessage({action:'speak', text})
      } catch { broken('runtime-missing') }
    }))
    speech = next.catch(() => {})
    return next
  }

  // The runtime folder is built and packed into the releases; a source checkout may lack it.
  async function installed() {
    try {
      const response = await fetch(chrome.runtime.getURL('runtime/cmudict.txt'))
      await response.body?.cancel()
      return response.ok
    } catch { return false }
  }

  const model = fake ? {
    ready:async () => true, size:async () => 0, download:async () => {}, remove:async () => {},
  } : redubVoiceModel()
  const voice = fake ? {
    async speak() {
      return {rate, pcm:Float32Array.from({length:rate / 2}, (_, i) => 0.15 * Math.sin(i * 440 * 2 * Math.PI / rate))}
    },
  } : {speak, installed}
  // One line in this page's console for each paid request that failed: which kind, and a status or a word for
  // what came back. No text of the provider or the captions, and never the key.
  const report = (path, what) => console.warn('Redub', path, what)
  const gemini = {...globalThis.redubPaid,
    async translateWindow(input) {
      try { return await redubPaid.translateWindow(input) } catch (error) {
        if (error?.unusable) report('chat', error.unusable)
        throw error
      }
    },
    readWav(buffer) {
      try { return redubPaid.readWav(buffer) } catch (error) {
        report('speech', 'wav')
        throw error
      }
    },
  }
  // Behind functions: reading localStorage itself can throw, and the prices do without it.
  const storage = {getItem:name => localStorage.getItem(name), setItem:(name, text) => localStorage.setItem(name, text)}
  let engine
  const ready = redubStore.open().then(store => {
    engine = redubEngine({store, core:redubCore, translator, model, voice,
      paid:globalThis.REDUB_PAID, prices:redubPrices({storage}), keyReady:() => redubKey.ready(),
      openrouter:redubOpenRouter({report}), gemini})
  }).catch(() => {})

  function scheduleClose() {
    clearTimeout(timer)
    if (panels || messages) return
    timer = setTimeout(async () => {
      if (!panels && !messages && (!engine || engine.idle())) {
        try { await chrome.runtime.sendMessage({target:'redub-local-worker', action:'idle'}) } catch {}
      }
      scheduleClose()
    }, idleMs)
  }

  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== 'redub-local-keepalive' || port.sender?.id !== chrome.runtime.id ||
        port.sender.url !== workerUrl) return
    panels++
    scheduleClose()
    port.onDisconnect.addListener(() => {
      panels--
      scheduleClose()
    })
  })

  chrome.runtime.onMessage.addListener((request, sender, respond) => {
    if (request?.target !== 'redub-local' || sender.id !== chrome.runtime.id || sender.url !== workerUrl) return
    messages++
    scheduleClose()
    ;(async () => {
      await ready
      if (!engine) return fail('local-error')
      if (request.message?.action === 'ping') return {ready:true}
      const answer = await engine.dispatch(request.message)
      if (request.message?.action === 'delete-model' && answer.removed) {
        // A cancelled job may still have synthesis in flight.
        if (cancelSpeech) cancelSpeech()
        else resetVoice()
      }
      return answer
    })().then(respond, () => respond(fail('local-error'))).finally(() => {
      messages--
      scheduleClose()
    })
    return true
  })
  scheduleClose()
})()
