// Pure core logic ported from dub.py, windows.py, sentences.py, tts.py, and library.cjs.
// Loads as a classic browser script (sets globalThis.redubCore) and via require() in Node.
;(function (root) {
  'use strict'

  const CUT_GAP = 0.6       // window cuts (sentences.GAP)
  const SLOT_GAP = 0.06     // gap before next spoken line (tts.GAP)
  const TAIL_SLOT = 1.0     // extra slot for the last line (tts.TAIL_SLOT)
  const ENDS = ['.', '?', '!', '。', '？', '！']
  // Lines that end where sentences end (sentences.py, same names). Stored clips fit only the lines and cuts they
  // were made with: any later change of these rules needs a new LINES number and keeps the old rules for old records.
  const LINES = 2           // recorded as "lines" in new subs; without it a record keeps the cuts its voices were made with
  const SPAN = 10           // seconds from a sentence's first line start to its last line start
  const SHORT = 1.5         // seconds: a shorter piece of a line joins the line its sentence is on
  const LEAST = 3           // seconds a clip should have before a sentence is cut
  const CLOSERS = '"\'”’)]」』）'
  const PAUSES = [',', ';', ':', '、', '，', '；', '：', '—', '–']
  const TITLES = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'st', 'vs', 'etc', 'inc', 'ltd', 'jr', 'sr', 'approx',
    'e.g', 'i.e', 'u.s', 'u.k', 'a.m', 'p.m'])
  // English words a line should not stop after: what they belong to comes next
  const WEAK = new Set(('a an the my your his her its our their this that these those of in on at to for with from by into ' +
    'about as and or but so if when while because than is are was were be been am i you he she it we they ' +
    'not very more most').split(' '))
  const THAI_RE = /[\u0e01-\u0e59]/

  // Python 3.11 str.strip() / str.rstrip() whitespace set (differs from JS String.prototype.trim():
  // Python strips U+001C..001F and U+0085, and does NOT strip U+FEFF).
  const PY_WS = '\t\n\x0b\x0c\r\x1c\x1d\x1e\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000'
  const PY_STRIP_RE = new RegExp(`^[${PY_WS}]+|[${PY_WS}]+$`, 'g')
  const PY_RSTRIP_RE = new RegExp(`[${PY_WS}]+$`)
  const pyStrip = s => s.replace(PY_STRIP_RE, '')
  const pyRstrip = s => s.replace(PY_RSTRIP_RE, '')
  const pySplit = s => s.split(new RegExp(`[${PY_WS}]+`)).filter(Boolean)
  const INNER = new RegExp(`(?<=[.?!])["'”’)\\]]*([${PY_WS}]+)|(?<=[。？！])(?=[^。？！」』）${PY_WS}])`, 'gu')
  const cpLen = s => { let n = 0; for (const _ of s) n++; return n }

  // Exact IEEE-754 binary half-to-even rounding to 3 decimal places, matching Python round(x, 3).
  const f64Buf = new ArrayBuffer(8)
  const f64View = new DataView(f64Buf)
  function round3(x) {
    if (!Number.isFinite(x) || x === 0) return x
    f64View.setFloat64(0, x, false)
    const hi = f64View.getUint32(0, false)
    const lo = f64View.getUint32(4, false)
    const neg = (hi >>> 31) !== 0
    const expBits = (hi >>> 20) & 0x7ff
    const fracHi = hi & 0xfffff
    let mant, exp
    if (expBits === 0) {
      mant = (BigInt(fracHi) << 32n) | BigInt(lo)
      exp = -1074
    } else {
      mant = (1n << 52n) | (BigInt(fracHi) << 32n) | BigInt(lo)
      exp = expBits - 1075
    }
    // |x| * 1000 = (mant * 125) * 2^(exp + 3). If shift >= 0, |x| already has <= 3 decimal places.
    const shift = exp + 3
    if (shift >= 0) return x
    const k = BigInt(-shift)
    const num = mant * 125n
    const half = 1n << (k - 1n)
    const mask = (1n << k) - 1n
    let q = num >> k
    const rem = num & mask
    if (rem > half || (rem === half && (q & 1n) === 1n)) q += 1n
    if (q === 0n) return neg ? -0 : 0
    const s = q.toString()
    const dec = s.length <= 3 ? '0.' + s.padStart(3, '0') : s.slice(0, -3) + '.' + s.slice(-3)
    const res = Number(dec)
    return neg ? -res : res
  }

  function asrLines(events, gap = 0.7, longest = 8.0, chars = 36) {
    const words = []
    for (const e of events) {
      if (!e || e.aAppend || !Object.hasOwn(e, 'tStartMs') || e.tStartMs === undefined) continue
      for (const s of e.segs || []) {
        const text = (s && s.utf8) || ''
        if (pyStrip(text)) {
          words.push([(e.tStartMs + (s.tOffsetMs ?? 0)) / 1000, text])
        }
      }
    }
    words.sort((a, b) => a[0] - b[0])
    const rows = []
    let line = []
    for (const [t, w] of words) {
      if (line.length && (
        t - line[line.length - 1][0] > gap ||
        t - line[0][0] > longest ||
        cpLen(line.map(x => x[1]).join('')) >= chars
      )) {
        rows.push(line)
        line = []
      }
      line.push([t, w])
    }
    if (line.length) rows.push(line)

    const merged = []
    for (const cur of rows) {
      if (
        merged.length &&
        cpLen(pyStrip(cur.map(x => x[1]).join(''))) === 1 &&
        cur[0][0] - merged[merged.length - 1][merged[merged.length - 1].length - 1][0] < 1.5
      ) {
        merged[merged.length - 1].push(...cur)
      } else {
        merged.push(cur)
      }
    }

    const out = []
    for (let i = 0; i < merged.length; i++) {
      const cur = merged[i]
      const start = cur[0][0]
      const text = pyStrip(cur.map(x => x[1]).join(''))
      const nxt = i + 1 < merged.length ? merged[i + 1][0][0] : cur[cur.length - 1][0] + 1.5
      const end = Math.min(nxt, cur[cur.length - 1][0] + 0.8)
      out.push([round3(start), round3(Math.max(end, start + 0.6)), text])
    }
    return out
  }

  function readSource(input) {
    if (!input) return []
    let events
    if (Array.isArray(input)) {
      if (!input.length) return []
      if (Array.isArray(input[0])) return input
      events = input
    } else if (Array.isArray(input.events)) {
      events = input.events
    } else {
      return []
    }
    const isAsr = events.some(e =>
      e && (e.aAppend || (Array.isArray(e.segs) && e.segs.some(s => s && Object.hasOwn(s, 'tOffsetMs'))))
    )
    if (isAsr) return asrLines(events)
    const rows = []
    for (const e of events) {
      if (!e) continue
      const line = pyStrip((e.segs || []).map(s => (s && s.utf8) || '').join(''))
      if (line && Object.hasOwn(e, 'tStartMs') && e.tStartMs !== undefined) {
        const start = e.tStartMs / 1000
        rows.push([start, start + (e.dDurationMs ?? 3000) / 1000, line])
      }
    }
    return rows
  }

  function ended(text) {
    let end = pyRstrip(text)
    while (end && CLOSERS.includes(end.at(-1))) end = end.slice(0, -1)
    return ENDS.some(e => end.endsWith(e))
  }

  // The text cut after each sentence that ends inside it.
  function pieces(text) {
    const out = []
    let a = 0
    for (const m of text.matchAll(INNER)) {
      const end = m.index + m[0].length
      const head = pyRstrip(text.slice(a, end - (m[1]?.length ?? 0)))
      const rest = text.slice(end)
      if (!head || !pyStrip(rest)) continue
      if (head.endsWith('.')) {
        const word = pySplit(head).at(-1).toLowerCase().replace(/\.+$/, '').replace(/^[("']+/, '')
        if (TITLES.has(word) || head.endsWith('..') || /^\p{Lowercase}/u.test(rest) ||
            (word === 'no' && /^\p{Nd}/u.test(rest)) || (/^\p{L}$/u.test(word) && word !== 'i')) continue
      }
      out.push(head)
      a = end
    }
    return [...out, text.slice(a)]
  }

  // The same words in lines that end where sentences end. A cut inside a line gets its time from its place in
  // the text; every other line keeps its own times.
  function relines(rows) {
    const out = []
    let carry = null       // [start, end shown, text, end spoken]
    for (let i = 0; i < rows.length; i++) {
      const [start, end, text] = rows[i]
      const next = rows[i + 1]?.[0]
      const stop = next > start ? Math.min(end, next) : end
      const parts = pieces(text)
      const size = parts.reduce((n, part) => n + cpLen(part), 0) || 1
      const lines = []
      let at = 0
      for (const part of parts) {
        const a = at ? start + (stop - start) * at / size : start
        at += cpLen(part)
        const b = start + (stop - start) * at / size
        lines.push([a, b, part, b])
      }
      lines.at(-1)[1] = end
      lines.at(-1)[3] = stop
      for (let k = 0; k < lines.length; k++) {
        const last = k === lines.length - 1
        let piece = lines[k]
        if (carry) {
          piece = [carry[0], piece[1], carry[2] + '\n' + piece[2], piece[3]]
          carry = null
        }
        if (lines.length > 1 && piece[3] - piece[0] < SHORT) {
          const before = out.at(-1)
          if (before && (!last || ended(piece[2])) && piece[0] - before[3] <= CUT_GAP && (k || !ended(before[2]))) {
            before[1] = piece[1]
            before[2] += ' ' + piece[2]
            before[3] = piece[3]
            continue
          }
          if (last && !ended(piece[2]) && next - piece[3] <= CUT_GAP) {
            carry = piece
            continue
          }
        }
        out.push(piece)
      }
    }
    return out.map(([a, b, text]) => [round3(a), round3(b), text])
  }

  function canCut(rows, i) {
    const [prevStart, prevEnd, prevText] = rows[i - 1]
    const gap = Math.max(0, rows[i][0] - Math.max(prevEnd, prevStart + 1.3))
    if (gap > CUT_GAP) return true
    const trimmed = pyRstrip(String(prevText))
    return ENDS.some(e => trimmed.endsWith(e))
  }

  function split(rows, size = 40, least = 20) {
    const n = rows.length
    const out = []
    let a = 0
    while (a < n) {
      if (n - a <= size) {
        out.push([a, n - 1])
        break
      }
      let cut = a + size
      for (let i = a + size; i >= a + least; i--) {
        if (canCut(rows, i)) {
          cut = i
          break
        }
      }
      out.push([a, cut - 1])
      a = cut
    }
    return out
  }

  function overlapping(bounds, rows, from, to) {
    const hits = []
    for (let wi = 0; wi < bounds.length; wi++) {
      const [a, b] = bounds[wi]
      for (let i = a; i <= b && i < rows.length; i++) {
        if ((to == null || rows[i][0] < to) && (from == null || rows[i][1] > from)) {
          hits.push(wi)
          break
        }
      }
    }
    if (hits.length) return hits
    for (let wi = 0; wi < bounds.length; wi++) {
      const [a, b] = bounds[wi]
      for (let i = a; i <= b && i < rows.length; i++) {
        if (from == null || rows[i][0] >= from) return [wi]
      }
    }
    return []
  }

  function windowCues(rows, first, translated) {
    const cues = []
    for (let offset = 0; offset < translated.length; offset++) {
      let [start, end, text] = translated[offset]
      const i = first + offset
      if (i + 1 < rows.length) {
        end = Math.min(rows[i + 1][0], Math.max(end, start + 1.3))
      }
      if (end - start >= 0.25 && THAI_RE.test(text)) {
        cues.push([round3(start), round3(end), text, i])
      }
    }
    return cues
  }

  function cutCost(text) {
    text = pyRstrip(text)
    if (PAUSES.some(p => text.endsWith(p))) return 0
    const word = pySplit(text).at(-1)
    return word && WEAK.has(word.toLowerCase().replace(/[^\p{L}\p{N}_]/gu, '')) ? 2 : 1
  }

  // sentences._group2: a sentence over SPAN is cut at a comma, or at least not after a word like "my".
  function groups2(cues, rows) {
    const text = cues.map(c => rows[c[4] ?? c[3]][2])
    const out = []
    let a = 0
    for (let z = 0; z < cues.length; z++) {
      if (z + 1 < cues.length && !ended(text[z]) && cues[z + 1][0] - cues[z][1] <= CUT_GAP) continue
      while (cues[z][0] - cues[a][0] > SPAN) {
        const fits = []
        for (let k = a; k < z; k++) if (cues[k][0] - cues[a][0] <= SPAN) fits.push(k)
        const long = fits.filter(k => cues[k + 1][0] - cues[a][0] >= LEAST)
        let cut = null, least = Infinity
        for (const k of long.length ? long : fits) {
          const cost = cutCost(text[k])
          if (cost <= least) [cut, least] = [k, cost]
        }
        out.push([a, cut])
        a = cut + 1
      }
      out.push([a, z])
      a = z + 1
    }
    return out
  }

  // Call with the cues from one window. lines: the record's "lines"; an older record must keep its cuts,
  // or its paid clips no longer match.
  function sentenceGroups(cues, rows, lines = 1) {
    if (lines >= 2) return groups2(cues, rows)
    const groups = []
    for (let i = 0; i < cues.length; i++) {
      if (groups.length) {
        const group = groups[groups.length - 1]
        const [first, last] = group
        const prev = cues[last]
        const original = pyRstrip(rows[prev[4] ?? prev[3]][2])
        const start = cues[i][0]
        if (!ENDS.some(end => original.endsWith(end)) &&
            start - prev[1] <= CUT_GAP && start - cues[first][0] <= SPAN) {
          group[1] = i
          continue
        }
      }
      groups.push([i, i])
    }
    return groups
  }

  function spanCue(rows, first, last, text) {
    text = pyStrip(text)
    const start = rows[first][0]
    const end = Math.min(rows[last + 1]?.[0] ?? Infinity, Math.max(rows[last][1], start + 1.3))
    if (end - start < 0.25 || !THAI_RE.test(text)) return null
    return [round3(start), round3(end), text, first, last]
  }

  function slots(cues, nextStart = null) {
    const out = []
    for (let i = 0; i < cues.length; i++) {
      const [start, end] = cues[i]
      if (i + 1 < cues.length) {
        out.push(cues[i + 1][0] - SLOT_GAP - start)
      } else if (nextStart != null) {
        out.push(nextStart - SLOT_GAP - start)
      } else {
        out.push((end - start) + TAIL_SLOT)
      }
    }
    return out
  }

  function matchedClips(subs, voice) {
    if (!subs || subs.format !== 2 || !voice || voice.format !== 2) return []
    const cues = Array.isArray(subs.cues) ? subs.cues : []
    // sorted by row, so a clip finds its cues without reading all of them
    const byRow = cues.filter(c => c[3] >= 0).sort((a, b) => a[3] - b[3])
    const rowsOf = byRow.map(c => c[3])
    const from = row => {
      let low = 0, high = rowsOf.length
      while (low < high) {
        const mid = (low + high) >> 1
        if (rowsOf[mid] < row) low = mid + 1
        else high = mid
      }
      return low
    }
    const out = []
    for (const [key, clip] of Object.entries(voice.clips || {})) {
      if (!clip || typeof clip !== 'object') continue
      const row = Number(key)
      if (!Number.isInteger(row) || row < 0) continue
      const [first, last] = Array.isArray(clip.rows) && clip.rows.length === 2 ? clip.rows : [row, row]
      const clipCues = byRow
        .slice(from(first), from(last + 1))
        .filter(c => (c[4] ?? c[3]) <= last)
        .sort((a, b) => (a[0] - b[0]) || (a[3] - b[3]))
      if (!clipCues.length) continue
      const currentText = first === last
        ? String(clipCues[0][2])
        : clipCues.map(c => String(c[2]).trim()).join(' ')
      if (clip.text !== currentText) continue
      out.push({
        row,
        first,
        last,
        start: clip.start,
        end: clip.end,
        text: clip.text,
        speed: typeof clip.speed === 'number' ? clip.speed : 1,
        silent: clip.silent === true,
      })
    }
    return out.sort((a, b) => (a.start - b.start) || (a.row - b.row))
  }

  function validClips(subs, voice) {
    return matchedClips(subs, voice)
      .filter(c => !c.silent)
      .map(({row, start, end, text, speed}) => ({row, start, end, text, speed}))
  }

  function covered(subs, voice = null) {
    if (!subs || subs.format !== 2) return []
    const rows = Array.isArray(subs.rows) ? subs.rows : []
    const bounds = Array.isArray(subs.bounds) ? subs.bounds : []
    const winSet = new Set(Array.isArray(subs.windows) ? subs.windows : [])
    const cues = Array.isArray(subs.cues) ? subs.cues : []
    if (!rows.length) return []
    const inWin = new Uint8Array(rows.length)
    for (const [a, b] of bounds) {
      if (!winSet.has(a)) continue
      for (let r = a; r <= b && r < rows.length; r++) inWin[r] = 1
    }
    const hasCue = new Uint8Array(rows.length)
    for (const c of cues) {
      if (!Number.isInteger(c[3]) || c[3] < 0) continue
      for (let r = c[3]; r <= (c[4] ?? c[3]) && r < rows.length; r++) hasCue[r] = 1
    }
    let clipCov = null
    if (voice != null) {
      clipCov = new Uint8Array(rows.length)
      for (const c of matchedClips(subs, voice)) {
        for (let r = c.first; r <= c.last && r < rows.length; r++) clipCov[r] = 1
      }
    }
    const spans = []
    for (let r = 0; r < rows.length; r++) {
      if (!inWin[r]) continue
      if (voice != null && hasCue[r] && !clipCov[r]) continue
      const from = rows[r][0]
      const to = r + 1 < rows.length ? Math.max(from, rows[r + 1][0]) : rows[r][1]
      if (spans.length && from <= spans[spans.length - 1][1]) {
        if (to > spans[spans.length - 1][1]) spans[spans.length - 1][1] = to
      } else {
        spans.push([from, to])
      }
    }
    return spans
  }

  function ready(subs, voice = null, want = null) {
    if (!subs || subs.format !== 2) return false
    const bounds = Array.isArray(subs.bounds) ? subs.bounds : []
    const indices = want != null ? want : bounds.map((_, i) => i)
    const winSet = new Set(Array.isArray(subs.windows) ? subs.windows : [])
    if (voice == null) {
      for (const wi of indices) {
        const b = bounds[wi]
        if (!b || !winSet.has(b[0])) return false
      }
      return true
    }
    if (voice.format !== 2) return false
    const doneSet = new Set(Array.isArray(voice.done) ? voice.done : [])
    for (const wi of indices) {
      const b = bounds[wi]
      if (!b || !winSet.has(b[0]) || !doneSet.has(b[0])) return false
    }
    if (!indices.length) return true
    const cues = Array.isArray(subs.cues) ? subs.cues : []
    const clipRows = new Set()
    for (const c of matchedClips(subs, voice)) {
      for (let r = c.first; r <= c.last; r++) clipRows.add(r)
    }
    const wanted = new Set()
    for (const wi of indices) {
      const [a, b] = bounds[wi]
      for (let r = a; r <= b; r++) wanted.add(r)
    }
    for (const c of cues) {
      for (let r = c[3]; r <= (c[4] ?? c[3]); r++) {
        if (wanted.has(r) && !clipRows.has(r)) return false
      }
    }
    return true
  }

  const decodeModel = n => n.replace(/_-/g, ':').replace(/__/g, '/')
  const stripVideoId = key => {
    const slash = key.indexOf('/')
    return slash >= 0 ? key.slice(slash + 1) : key
  }
  const entriesOf = x => !x ? [] : Array.isArray(x) ? x.map(r => [r.key, r.value]) : Object.entries(x)

  function listItems(records) {
    const subsEntries = entriesOf(records && records.subs)
    const voiceEntries = entriesOf(records && records.voices)
    const items = []
    for (const [rawKey, subs] of subsEntries) {
      if (!rawKey || !subs) continue
      const name = stripVideoId(String(rawKey))
      const parts = name.split('~')
      const [lang, t, provider, model] = parts
      if (parts.length !== 4 || !lang || !t || !provider || !model) continue
      const prefix = name + '~'
      const item = {
        lang,
        track: t === '_' ? '' : t,
        provider,
        model: provider === 'openrouter' ? decodeModel(model) : model,
        created: subs.created,
        lines: (subs.cues || []).length,
        voices: [],
        staleVoices: [],
        partialVoices: [],
        rangeVoices: [],
      }
      for (const [vRawKey, vj] of voiceEntries) {
        if (!vRawKey || !vj) continue
        const vName = stripVideoId(String(vRawKey))
        if (!vName.startsWith(prefix)) continue
        const voiceName = vName.slice(prefix.length)
        if (vj.format === 2) {
          if (subs.format !== 2) {
            item.staleVoices.push(voiceName)
            continue
          }
          if (vj.complete === true && subs.complete === true && ready(subs, vj)) {
            item.voices.push(voiceName)
            if (Object.values(vj.clips || {}).some(c => c && c.via === 'piper')) {
              item.partialVoices.push(voiceName)
            }
          } else {
            const cov = covered(subs, vj)
            if (cov.length) item.rangeVoices.push({voice: voiceName, covered: cov})
          }
        } else {
          item.staleVoices.push(voiceName)
        }
      }
      items.push(item)
    }
    items.sort((a, b) => String(b.created).localeCompare(String(a.created)))
    return items
  }

  const api = {
    LINES,
    readSource,
    relines,
    split,
    overlapping,
    windowCues,
    sentenceGroups,
    spanCue,
    slots,
    validClips,
    covered,
    ready,
    listItems,
  }

  if (typeof module === 'object' && module.exports) module.exports = api
  else root.redubCore = api
})(globalThis)
