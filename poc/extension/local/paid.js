;(function (root) {
  'use strict'

  const thai = /[\u0e01-\u0e59]/u
  // Python's str.strip and re \s also recognize the information separators and NEL.
  const whitespace = '[\\u0009-\\u000d\\u001c-\\u0020\\u0085\\p{Z}]'
  const trim = text => text.replace(new RegExp('^' + whitespace + '+|' + whitespace + '+$', 'gu'), '')
  const spaces = new RegExp(whitespace, 'gu')
  const length = text => [...text].length
  const provider = () => Object.assign(new Error('provider'), {code: 'provider'})
  // An answer that arrived but cannot be used: 'reply' or 'wav'.
  const unusable = what => Object.assign(provider(), {unusable: what})

  function checkAbort(signal) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
  }

  // Payload numbers are Python floats with at most two decimal places.
  function pythonJson(value, floats = false) {
    if (Array.isArray(value)) return '[' + value.map(item => pythonJson(item, floats)).join(', ') + ']'
    if (floats && typeof value === 'number') {
      if (value < 1e16) return Number.isInteger(value) ? value.toFixed(1) : String(value)
      return value.toExponential()
    }
    if (value && typeof value === 'object') {
      return '{' + Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) =>
        JSON.stringify(key) + ': ' + pythonJson(item, floats)).join(', ') + '}'
    }
    return JSON.stringify(value)
  }

  function payload(data) {
    return '{' + Object.entries(data).map(([key, value]) =>
      JSON.stringify(key) + ': ' + pythonJson(value, key === 'lines')).join(', ') + '}'
  }

  function seconds(rows, i, tail) {
    const [start, end] = rows[i]
    const next = rows[i + 1]?.[0]
    const value = Math.max(.25, next > start ? next - start : end - start + tail)
    // toFixed rounds binary floats correctly except exact ties, which Python rounds to even.
    if (Number.isInteger(value * 8) && value * 100 % 1 === .5) {
      const lower = Math.floor(value * 100)
      return (lower + lower % 2) / 100
    }
    return Number(value.toFixed(2))
  }

  function parse(text) {
    if (typeof text !== 'string') throw provider()
    text = trim(text).replace(/^`{3}(?:json)?\s*|\s*`{3}$/g, '')
    return JSON.parse(text.match(/\{.*\}/s)?.[0] ?? text)
  }

  const object = value => value && typeof value === 'object' && !Array.isArray(value)

  function validate(reply, ids) {
    if (!object(reply) || Object.keys(reply).length !== ids.length || !ids.every(id => Object.hasOwn(reply, id))) {
      throw provider()
    }
    const values = ids.map(id => reply[id])
    if (values.some(value => typeof value !== 'string' || length(value) > 1000)) throw provider()
    const spoken = values.filter(trim)
    if (spoken.filter(value => !thai.test(value)).length > Math.max(2, Math.floor(spoken.length / 5))) {
      throw provider()
    }
  }

  async function translateWindow({rows, first, last, video, model, chat, signal, onCost}) {
    const {prompt, shorten, context, tail, ceiling} = root.REDUB_PAID
    const lines = {}
    for (let i = first; i <= last; i++) lines[i] = [seconds(rows, i, tail), rows[i][2]]
    const data = {
      ...(video == null ? {} : {video}),
      context_before: rows.slice(Math.max(0, first - context), first).map(row => row[2]),
      lines,
    }
    const ask = async text => {
      checkAbort(signal)
      try {
        const answer = await chat({model, text, signal, onCost})
        checkAbort(signal)
        return answer
      } catch (error) {
        checkAbort(signal)
        if (error?.code || error?.name === 'AbortError') throw error
        throw provider()
      }
    }
    const ids = Object.keys(lines)
    const text = prompt + payload(data)
    let translated
    for (let attempt = 0; attempt < 2; attempt++) {
      const answer = await ask(text)
      try {
        translated = parse(answer)
        validate(translated, ids)
        break
      } catch {
        if (attempt === 1) throw unusable('reply')
      }
    }
    const long = {}
    for (const id of ids) {
      const value = translated[id] = trim(translated[id])
      const [slot, original] = lines[id]
      if (length(value.replace(spaces, '')) / slot > ceiling) long[id] = [slot, original, value]
    }
    const longIds = Object.keys(long)
    if (longIds.length) {
      let answer
      try {
        checkAbort(signal)
        answer = await chat({model, text: shorten + '\n\nINPUT:\n' + payload({lines: long}), signal, onCost})
        checkAbort(signal)
      } catch (error) {
        checkAbort(signal)
        if (error?.name === 'AbortError') throw error
      }
      let reply
      try {
        reply = parse(answer)
      } catch {
        // Keep the initial translation if the shortening reply cannot be parsed.
      }
      for (const id of longIds) {
        const value = object(reply) ? reply[id] : undefined
        if (typeof value === 'string' && thai.test(value) && length(trim(value)) < length(translated[id])) {
          translated[id] = trim(value)
        }
      }
    }
    return ids.map(id => [rows[id][0], rows[id][1], translated[id]])
  }

  function readWav(buffer) {
    let view
    try {
      view = new DataView(buffer)
    } catch {
      throw unusable('wav')
    }
    const tag = offset => view.getUint32(offset)
    const u16 = offset => view.getUint16(offset, true)
    const u32 = offset => view.getUint32(offset, true)
    if (view.byteLength < 12 || tag(0) !== 0x52494646 || tag(8) !== 0x57415645) throw unusable('wav')
    // As ffmpeg reads it: the size in the RIFF header does not matter, and a data size that is zero or too
    // large means that the samples go on to the end.
    const end = view.byteLength
    let rate
    let data
    for (let offset = 12;;) {
      if (offset + 8 > end) throw unusable('wav')
      const kind = tag(offset)
      const start = offset + 8
      const size = u32(offset + 4)
      if (kind === 0x64617461) {
        const bytes = size ? Math.min(size, end - start) : end - start
        data = {start, size: bytes - bytes % 2}
        break
      }
      if (start + size > end) throw unusable('wav')
      if (kind === 0x666d7420) {
        // 0xfffe: the format is named further on, when the header is long enough to hold it
        const isPcm = size >= 16 && (u16(start) === 1 || u16(start) === 0xfffe && (size < 40 || u16(start + 24) === 1))
        if (!isPcm || u16(start + 2) !== 1 || u16(start + 12) !== 2 || u16(start + 14) !== 16) throw unusable('wav')
        rate = u32(start + 4)
      }
      offset = start + size + size % 2
    }
    if (!rate || !data.size) throw unusable('wav')
    const pcm = new Float32Array(data.size / 2)
    for (let i = 0; i < pcm.length; i++) pcm[i] = view.getInt16(data.start + i * 2, true) / 32768
    return {pcm, rate}
  }

  function polish({pcm, rate}) {
    const threshold = 10 ** (-45 / 20)
    const first = pcm.findIndex(sample => Math.abs(sample) > threshold)
    if (first === -1) return pcm
    const last = pcm.findLastIndex(sample => Math.abs(sample) > threshold)
    const trimStart = Math.max(0, first - Math.round(.03 * rate))
    const trimmed = pcm.slice(trimStart, last + 1 + Math.round(.08 * rate))
    const block = Math.max(1, Math.round(.05 * rate))
    let energy = 0
    let count = 0
    let peak = 0
    const speechEnd = last + 1 - trimStart
    for (let start = first - trimStart; start < speechEnd; start += block) {
      const end = Math.min(start + block, speechEnd)
      let sum = 0
      for (let i = start; i < end; i++) {
        const sample = trimmed[i]
        sum += sample * sample
        peak = Math.max(peak, Math.abs(sample))
      }
      if (sum / (end - start) > threshold ** 2) {
        energy += sum
        count += end - start
      }
    }
    if (!count) return trimmed
    // Leave enough headroom for Float32 rounding at the peak limit.
    const peakLimit = 10 ** (-1.5 / 20) * (1 - 2 ** -24)
    const gain = Math.min(10 ** (-19.5 / 20) / Math.sqrt(energy / count), peakLimit / peak)
    return trimmed.map(sample => sample * gain)
  }

  // openrouter.fit_speed. The player slows the video for a clip faster than it may play, so there is no cap here.
  const MIN_SPEED = .85   // slow a short line by at most 15%
  const FILL = .85        // ...towards this share of its slot,
  const REST = .3         // or towards all of it but a breath, when the slot is long

  function fitSpeed(duration, slot) {
    slot = Math.max(.25, slot)
    if (duration > slot) return duration / slot
    const full = Math.max(FILL * slot, slot - REST)
    return duration < full ? Math.max(MIN_SPEED, duration / full) : 1
  }

  root.redubPaid = {translateWindow, readWav, polish, fitSpeed}
})(globalThis)
