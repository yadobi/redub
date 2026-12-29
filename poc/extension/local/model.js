;(function (root) {
  'use strict'

  root.redubVoiceModel = function () {
    const {url, onnx, json} = root.REDUB_VOICE_MODEL
    const name = 'redub-voice-1'
    // The name of the entry in the cache, not an address to load: it stays the same when the address
    // above changes, so a voice that is already here still counts.
    const key = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/th/th_TH/tsync2/medium/th_TH-tsync2-medium.onnx'
    const total = onnx.size + json.size
    let writes = Promise.resolve()
    let controller = null

    function write(action) {
      const pending = writes.then(action)
      writes = pending.catch(() => {})
      return pending
    }

    async function entry() {
      await writes
      return (await caches.match(key, {cacheName:name})) || null
    }

    async function download(progress, signal) {
      controller?.abort()
      const current = new AbortController()
      controller = current
      const downloadSignal = signal ? AbortSignal.any([signal, current.signal]) : current.signal
      let received = 0
      async function fetchFile(address, spec) {
        const response = await fetch(address, {signal:downloadSignal})
        if (!response.ok || !response.body) throw Error()
        const reader = response.body.getReader()
        const bytes = new Uint8Array(spec.size)
        let offset = 0
        try {
          for (;;) {
            const {done, value} = await reader.read()
            downloadSignal.throwIfAborted()
            if (done) break
            bytes.set(value, offset)
            offset += value.byteLength
            received += value.byteLength
            progress(100 * received / total)
          }
        } finally { await reader.cancel().catch(() => {}) }
        if (offset !== spec.size) throw Error()
        const hash = await crypto.subtle.digest('SHA-256', bytes)
        if (Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('') !== spec.sha256) throw Error()
        return bytes
      }

      try {
        const weights = await fetchFile(url, onnx)
        const config = await fetchFile(url + '.json', json)
        // Publish both verified files in one cache write. Serialize publication, rollback and removal.
        await write(async () => {
          downloadSignal.throwIfAborted()
          const cache = await caches.open(name)
          downloadSignal.throwIfAborted()
          const reader = new Blob([weights, config]).stream().getReader()
          await cache.put(key, new Response(new ReadableStream({
            async pull(stream) {
              downloadSignal.throwIfAborted()
              const chunk = await reader.read()
              downloadSignal.throwIfAborted()
              if (chunk.done) stream.close()
              else stream.enqueue(chunk.value)
            },
            cancel:reason => reader.cancel(reason),
          })))
          if (downloadSignal.aborted) {
            await cache.delete(key)
            downloadSignal.throwIfAborted()
          }
        })
      } catch (error) {
        if (error?.name === 'QuotaExceededError') throw error
        throw Object.assign(new Error(), {code:'voice-download'})
      } finally {
        if (controller === current) controller = null
      }
    }

    return {
      ready:async () => Boolean(await entry()),
      size:async () => await entry() ? total : 0,
      download,
      remove() {
        controller?.abort()
        return write(() => caches.delete(name))
      },
      async load() {
        const response = await entry()
        if (!response) throw Object.assign(new Error(), {code:'voice-missing'})
        const blob = await response.blob()
        return {
          weights:await blob.slice(0, onnx.size).arrayBuffer(),
          config:JSON.parse(await blob.slice(onnx.size).text()),
        }
      },
    }
  }
})(globalThis)
