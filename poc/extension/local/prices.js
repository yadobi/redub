// What the paid models cost, from OpenRouter's public price list. The request carries no key, no cookie and
// nothing about a clip. The built-in prices stand in while there is no answer.
;(function (root) {
  'use strict'

  const URL_PREFIX = 'https://openrouter.ai/api/v1/models/'
  const STORE = 'redub-prices'
  const HOUR = 3600000
  const RETRY = 60000
  const TRANSLATE_MODEL = 'google/gemini-3.8-flash'
  // Dollars per token, read 2026-12-29.
  const builtIn = {
    [TRANSLATE_MODEL]:{prompt:7.5e-7, completion:3.75e-6},
    'google/gemini-3.8-flash-lite-tts':{prompt:5e-7, completion:6e-6},
    'google/gemini-3.8-flash-tts':{prompt:5e-7, completion:9e-6},
  }
  const price = value => Number.isFinite(value) && value > 0

  // The highest price among the endpoints a plain request can reach. Throws on an answer that cannot be used.
  function read(answer) {
    const list = answer.data.endpoints.filter(e => !/\/(flex|priority)$/.test(e.tag))
    const highest = kind => Math.max(...list.map(e => {
      const text = e.pricing[kind]
      const value = typeof text === 'string' ? Number(text) : text
      if (!price(value)) throw new Error('price')
      return value
    }))
    if (!list.length) throw new Error('price')
    return {prompt:highest('prompt'), completion:highest('completion')}
  }

  function redubPrices({
    fetch = (...args) => root.fetch(...args), storage, now = Date.now, base = builtIn,
    clipChars = root.REDUB_PAID?.clipChars, limit = 5000,
  } = {}) {
    const models = Object.keys(base)
    const good = new Map()   // model: {prompt, completion, at}
    const failed = new Map()   // model: when its last request failed
    let loading

    try {
      const stored = JSON.parse(storage.getItem(STORE))
      for (const model of models) {
        const {prompt, completion, at} = stored?.[model] ?? {}
        if (price(prompt) && price(completion) && Number.isFinite(at)) good.set(model, {prompt, completion, at})
      }
    } catch {}

    function checked(model) {
      const age = now() - good.get(model)?.at
      return age >= 0 && age < HOUR
    }

    function justFailed(model) {
      const age = now() - failed.get(model)
      return age >= 0 && age < RETRY
    }

    async function ask(model) {
      const controller = new AbortController()
      let timer
      try {
        // The race ends the wait also when the request does not answer to the abort.
        const found = await Promise.race([
          (async () => {
            const response = await fetch(URL_PREFIX + model + '/endpoints',
              {credentials:'omit', redirect:'error', signal:controller.signal})
            if (response.status !== 200) throw new Error('status')
            return read(await response.json())
          })(),
          new Promise((resolve, reject) => {
            timer = setTimeout(() => { controller.abort(); reject(new Error('timeout')) }, limit)
          }),
        ])
        good.set(model, {...found, at:now()})
        failed.delete(model)
      } catch {
        failed.set(model, now())
      } finally {
        clearTimeout(timer)
      }
    }

    async function refresh() {
      try {
        const due = models.filter(model => !checked(model) && !justFailed(model))
        if (!due.length) return
        await Promise.all(due.map(ask))
        if (good.size) storage.setItem(STORE, JSON.stringify(Object.fromEntries(good)))
      } catch {}
    }

    function load() {
      loading ??= refresh().finally(() => { loading = undefined })
      return loading
    }

    const known = model => good.get(model) ?? (Object.hasOwn(base, model) ? base[model] : undefined)
    const of = model => known(model) ?? known(TRANSLATE_MODEL)

    return {
      load,
      checked,
      // When the price in use was read, null for a built-in one.
      readAt:model => of(model).at ?? null,
      secondsOf:chars => chars * 900 / clipChars,
      // 25 tokens of sound a second; 35,000 characters sent are about 15,000 tokens.
      speechUsd(model, seconds, chars) {
        const {prompt, completion} = of(model)
        return seconds * 25 * completion + chars * 15000 / 35000 * prompt
      },
      // From one real job: 15 minutes take about 12,000 tokens in and 9,900 out.
      translateUsd(model, seconds) {
        const {prompt, completion} = of(model)
        return seconds / 900 * (12000 * prompt + 9900 * completion)
      },
    }
  }

  redubPrices.base = builtIn
  root.redubPrices = redubPrices
})(globalThis)
