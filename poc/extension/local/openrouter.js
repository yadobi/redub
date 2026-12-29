;(function (root) {
  'use strict'

  const base = 'https://openrouter.ai/api/v1/'
  const retryDelays = [1000, 2000, 4000]
  const busyDelays = [2000, 4000, 8000, 15000, 15000, 15000, 15000, 15000]
  const coded = code => Object.assign(new Error(code), {code})
  const aborted = () => new DOMException('Aborted', 'AbortError')

  function checkAbort(signal) {
    if (signal?.aborted) throw aborted()
  }

  async function abortable(signal, run) {
    checkAbort(signal)
    if (!signal) return run()
    let cancel
    const stopped = new Promise((resolve, reject) => {
      cancel = () => reject(aborted())
      signal.addEventListener('abort', cancel, {once: true})
    })
    try {
      return await Promise.race([stopped, (async () => run())()])
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }

  async function pause(ms, signal) {
    let timer
    try {
      await abortable(signal, () => new Promise(resolve => { timer = setTimeout(resolve, ms) }))
    } finally {
      clearTimeout(timer)
    }
  }

  function redubOpenRouter({
    fetch = root.fetch.bind(root), getKey = () => root.redubKey.get(), sleep = pause, report = () => {},
  } = {}) {
    // report(path, what): one line for a request that failed for good. what is an HTTP status, 'network' or
    // 'reply' (an answer that cannot be used), never a text of the provider.
    let active = 0
    let parallel = 2
    const waiting = new Set()

    async function acquire(signal) {
      while (active >= parallel) {
        let wake
        try {
          await abortable(signal, () => new Promise(resolve => {
            wake = resolve
            waiting.add(wake)
          }))
        } finally {
          waiting.delete(wake)
        }
      }
      checkAbort(signal)
      active++
    }

    async function attempt(path, body, key, signal, timeout, read) {
      const controller = new AbortController()
      const cancel = () => controller.abort()
      signal?.addEventListener('abort', cancel, {once: true})
      const timer = setTimeout(cancel, timeout)
      let completed
      try {
        return await abortable(controller.signal, async () => {
          const headers = {Authorization: 'Bearer ' + key}
          if (body) headers['Content-Type'] = 'application/json'
          const response = await fetch(base + path, {
            method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body),
            redirect: 'error', credentials: 'omit', signal: controller.signal,
          })
          const status = response.status
          if (status >= 200 && status < 300) {
            try {
              completed = {value: await read(response)}
            } catch (error) {
              // JSON parsing can fail after the entire response was received.
              if (error?.name !== 'SyntaxError' || path === 'audio/speech') throw error
              completed = {invalid: true}
            }
            return completed
          }
          // Only these statuses need body inspection to choose a public error code.
          const detail = [400, 402, 403].includes(status) ? await response.text() : ''
          return {status, detail}
        })
      } catch {
        if (completed) return completed
        checkAbort(signal)
        return {status: 0}
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
      }
    }

    async function request(path, {body, signal, timeout, read, explicitKey}) {
      const speech = path === 'audio/speech'
      const failed = (code, what) => {
        if (body) report(speech ? 'speech' : 'chat', what)
        return coded(code)
      }
      let retries = 0
      let busy = 0
      for (;;) {
        if (speech) await acquire(signal)
        let delay
        try {
          let key
          try {
            key = body ? await abortable(signal, getKey) : explicitKey
          } catch {
            checkAbort(signal)
            throw coded('provider')
          }
          checkAbort(signal)
          if (!key) throw coded('key-removed')
          const {value, status, detail, invalid} = await attempt(path, body, key, signal, timeout, read)
          if (invalid) throw failed('provider', 'reply')
          if (status === undefined) return value
          checkAbort(signal)
          if (status === 401) throw failed('key-bad', status)
          if (status === 402) {
            if (!detail.includes('in_flight_budget_exhausted')) throw failed('credit', status)
            if (speech) parallel = 1
            delay = busyDelays[busy++]
          } else if (status === 403) {
            // The key's own limit is used up, or this text was flagged. Anything else would fail on every
            // line, so it stops the job instead of skipping them all.
            const limit = /limit/i.test(detail) && /key|exceeded/i.test(detail)
            const flagged = speech && /flagged|moderation/i.test(detail)
            throw failed(limit ? 'credit' : flagged ? 'refused' : 'provider', status)
          } else if (status === 404 || (status === 400 &&
              ((body?.model && detail.includes(body.model)) || (speech
                ? /not a valid model|model not found/i.test(detail)
                : /model/i.test(detail))))) {
            throw failed('model-missing', status)
          } else if (status === 400 && speech) {
            throw failed('refused', status)
          } else if (status === 0 || status === 408 || status === 429 || status >= 500) {
            delay = retryDelays[retries++]
          }
          if (delay === undefined) throw failed('provider', status || 'network')
        } finally {
          if (speech) {
            active--
            for (const wake of waiting) wake()
          }
        }
        try {
          await abortable(signal, () => sleep(delay, signal))
        } catch {
          checkAbort(signal)
          throw coded('provider')
        }
      }
    }

    return {
      // onCost(usd): once for each answer that arrived, also one that cannot be used. null: it named no cost.
      async chat({model, text, signal, onCost = () => {}}) {
        const body = {model, temperature: 0.2, reasoning: {effort: 'low'},
          messages: [{role: 'user', content: [{type: 'text', text}]}]}
        const answer = await request('chat/completions', {body, signal, timeout: 300000,
          async read(response) {
            let answer
            try {
              answer = await response.json()
            } catch (error) {
              if (error?.name === 'SyntaxError') onCost(null)   // all of it is here, but it is not JSON
              throw error
            }
            const cost = answer?.usage?.cost
            onCost(Number.isFinite(cost) && cost >= 0 ? cost : null)
            return answer
          }})
        const content = answer?.choices?.[0]?.message?.content
        if (typeof content !== 'string') {
          report('chat', 'reply')
          throw coded('provider')
        }
        return content
      },
      speech({model, voice, text, signal}) {
        const body = {model, input: text, voice, response_format: 'wav'}
        return request('audio/speech', {body, signal, timeout: 60000,
          read: response => response.arrayBuffer()})
      },
      async limits(key, {signal} = {}) {
        const answer = await request('key', {explicitKey: key, signal, timeout: 60000,
          read: response => response.json()})
        const {limit, limit_remaining: remaining} = answer?.data ?? {}
        if (![limit, remaining].every(value => value === null || Number.isFinite(value))) {
          throw coded('provider')
        }
        return {limit, remaining}
      },
    }
  }

  root.redubOpenRouter = redubOpenRouter
})(globalThis)
