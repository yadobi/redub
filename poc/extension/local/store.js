// IndexedDB and in-memory storage for local subtitles, voices, and audio clips.
// Loads as a classic browser script (sets globalThis.redubStore) and via require() in Node.
;(function (root) {
  'use strict'

  const DB_VERSION = 2
  const STORES = ['videos', 'sources', 'subs', 'voices', 'clips']

  const sourceKey = (id, lang, track) => `${id}/${lang}~${track ? String(track) : '_'}`
  const clipKey = (key, row) => `${key}/${row}`
  const atOf = v => (typeof v.at === 'number' && Number.isFinite(v.at) ? v.at : 0)
  const sortVideos = list => list.sort((a, b) => atOf(b) - atOf(a))
  const toVideoEntry = (id, meta) => Object.assign({id}, meta && typeof meta === 'object' ? meta : null, {id})
  // Money spent on a clip is kept in its videos record as spent: {name: dollars}, where name is the key of the
  // subtitles or the voice without the id. A redo replaces those records, not this one. null: nothing to write.
  function seeded(meta, values) {
    const fresh = Object.entries(values).filter(([name]) => meta?.spent?.[name] === undefined)
    return meta && fresh.length ? {...meta, spent: {...meta.spent, ...Object.fromEntries(fresh)}} : null
  }
  const added = (meta, name, usd) =>
    meta ? {...meta, spent: {...meta.spent, [name]: (meta.spent?.[name] ?? 0) + usd}} : null
  // One stored part: a voice, or without voice a set of subtitles and every voice under it. '~' ends a name,
  // so names that start alike stay apart.
  const partName = (name, voice) => voice === undefined ? name : `${name}~${voice}`
  const inPart = (part, voice) => name => name === part || voice === undefined && name.startsWith(part + '~')
  const forgotten = (meta, gone) => meta?.spent
    ? {...meta, spent: Object.fromEntries(Object.entries(meta.spent).filter(([name]) => !gone(name)))} : null
  // The voice a clip belongs to, from the clip's key: id/voice/row.
  const voiceOf = key => key.slice(key.indexOf('/') + 1, key.lastIndexOf('/'))
  const clone = v => (v === undefined ? undefined : structuredClone(v))

  function prefixRange(id) {
    // '/' is 0x2f and '0' is 0x30, so [id + '/', id + '0') matches exactly keys starting with id + '/'.
    return IDBKeyRange.bound(id + '/', id + '0', false, true)
  }

  // The voices of one set of subtitles, and their clips: '~' is 0x7e.
  const underSubs = key => IDBKeyRange.bound(key + '~', key + '\x7f', false, true)

  function transact(db, storeNames, mode, fn) {
    return new Promise((resolve, reject) => {
      let tx
      try {
        tx = db.transaction(storeNames, mode)
      } catch (err) {
        reject(err)
        return
      }
      let result
      let firstErr = null
      let settled = false
      const fail = err => {
        if (!firstErr && err) firstErr = err
      }
      tx.oncomplete = () => {
        if (settled) return
        settled = true
        resolve(result)
      }
      tx.onerror = () => {
        fail(tx.error)
      }
      tx.onabort = () => {
        if (settled) return
        settled = true
        const err = firstErr && firstErr.name !== 'AbortError'
          ? firstErr
          : (tx.error || firstErr || new DOMException('Transaction aborted', 'AbortError'))
        reject(err)
      }
      try {
        fn(tx, v => { result = v }, fail)
      } catch (err) {
        fail(err)
        try {
          tx.abort()
        } catch {
          if (!settled) {
            settled = true
            reject(firstErr)
          }
        }
      }
    })
  }

  function resetVoices(tx, list, fail) {
    for (const {key, voice} of list) {
      for (const req of [tx.objectStore('voices').put(voice, key), tx.objectStore('clips').delete(prefixRange(key))]) {
        req.onerror = () => fail(req.error)
      }
    }
  }

  function editMeta(tx, id, change, fail) {
    const videos = tx.objectStore('videos')
    const req = videos.get(id)
    req.onerror = () => fail(req.error)
    req.onsuccess = () => {
      const next = change(req.result)
      if (!next) return
      const put = videos.put(next, id)
      put.onerror = () => fail(put.error)
    }
  }

  function collectRange(store, range, onDone, fail) {
    const out = []
    const req = store.openCursor(range)
    req.onerror = () => fail(req.error)
    req.onsuccess = () => {
      const cur = req.result
      if (cur) {
        out.push({key: cur.key, value: cur.value})
        cur.continue()
      } else {
        onDone(out)
      }
    }
  }

  // A database can close by itself (deleted or upgraded elsewhere, a disk error). The next call then
  // opens it again, once for all calls that wait for it.
  function makeIdbStore(open, first) {
    let db = null, opening = null, closed = false
    function adopt(next) {
      db = next
      const lost = () => { if (db === next) db = null }
      next.onclose = lost
      next.onversionchange = () => { lost(); next.close() }
    }
    adopt(first)
    async function connected() {
      if (!db && !closed) {
        await (opening ??= open().then(next => {
          if (closed) next.close()
          else adopt(next)
        }).finally(() => { opening = null }))
      }
      if (!db) throw new DOMException('The store is closed', 'InvalidStateError')
      return db
    }
    async function runTx(names, mode, fn) {
      const used = await connected()
      try {
        return await transact(used, names, mode, fn)
      } catch (err) {
        // closed without an event: nothing was written, so the same work can run again
        if (err?.name !== 'InvalidStateError' || closed) throw err
        if (db === used) db = null
        return transact(await connected(), names, mode, fn)
      }
    }
    function changeMeta(id, change) {
      return runTx('videos', 'readwrite', (tx, _set, fail) => editMeta(tx, id, change, fail))
    }
    return {
      seedSpent: (id, values) => changeMeta(id, meta => seeded(meta, values)),
      addSpent: (id, name, usd) => changeMeta(id, meta => added(meta, name, usd)),
      getMeta(id) {
        return runTx('videos', 'readonly', (tx, set, fail) => {
          const req = tx.objectStore('videos').get(id)
          req.onerror = () => fail(req.error)
          req.onsuccess = () => set(req.result === undefined ? null : req.result)
        })
      },
      putMeta(id, meta) {
        return runTx('videos', 'readwrite', (tx, _set, fail) => {
          const req = tx.objectStore('videos').put(meta, id)
          req.onerror = () => fail(req.error)
        })
      },
      getSource(id, lang, track) {
        return runTx('sources', 'readonly', (tx, set, fail) => {
          const req = tx.objectStore('sources').get(sourceKey(id, lang, track))
          req.onerror = () => fail(req.error)
          req.onsuccess = () => set(req.result === undefined ? null : req.result)
        })
      },
      putSource(id, lang, track, json) {
        return runTx('sources', 'readwrite', (tx, _set, fail) => {
          const req = tx.objectStore('sources').put(json, sourceKey(id, lang, track))
          req.onerror = () => fail(req.error)
        })
      },
      getSubs(key) {
        return runTx('subs', 'readonly', (tx, set, fail) => {
          const req = tx.objectStore('subs').get(key)
          req.onerror = () => fail(req.error)
          req.onsuccess = () => set(req.result === undefined ? null : req.result)
        })
      },
      // reset: {key, voice}, or a list of them, replaces voice records in the same write and deletes their clips,
      // for captions that changed.
      putSubs(key, subs, reset) {
        return runTx(reset ? ['subs', 'voices', 'clips'] : 'subs', 'readwrite', (tx, _set, fail) => {
          const req = tx.objectStore('subs').put(subs, key)
          req.onerror = () => fail(req.error)
          if (reset) resetVoices(tx, [reset].flat(), fail)
        })
      },
      getVoice(key) {
        return runTx('voices', 'readonly', (tx, set, fail) => {
          const req = tx.objectStore('voices').get(key)
          req.onerror = () => fail(req.error)
          req.onsuccess = () => set(req.result === undefined ? null : req.result)
        })
      },
      getClip(key, row) {
        return runTx('clips', 'readonly', (tx, set, fail) => {
          const req = tx.objectStore('clips').get(clipKey(key, row))
          req.onerror = () => fail(req.error)
          req.onsuccess = () => {
            const rec = req.result
            set(rec && rec.blob ? rec.blob : null)
          }
        })
      },
      // replaced: {key, subs, reset} stores new subtitles in the same write, as putSubs does.
      putClip(key, row, blob, voice, replaced) {
        return runTx(['clips', 'voices', ...(replaced ? ['subs'] : [])], 'readwrite', (tx, _set, fail) => {
          if (replaced) {
            const r0 = tx.objectStore('subs').put(replaced.subs, replaced.key)
            r0.onerror = () => fail(r0.error)
            resetVoices(tx, replaced.reset ?? [], fail)
          }
          const size = blob && typeof blob.size === 'number' ? blob.size : 0
          const r1 = tx.objectStore('clips').put({blob, size}, clipKey(key, row))
          if (r1) r1.onerror = () => fail(r1.error)
          const r2 = tx.objectStore('voices').put(voice, key)
          if (r2) r2.onerror = () => fail(r2.error)
        })
      },
      videos() {
        return runTx('videos', 'readonly', (tx, set, fail) => {
          const out = []
          const req = tx.objectStore('videos').openCursor()
          req.onerror = () => fail(req.error)
          req.onsuccess = () => {
            const cur = req.result
            if (cur) {
              out.push(toVideoEntry(cur.key, cur.value))
              cur.continue()
            } else {
              set(sortVideos(out))
            }
          }
        })
      },
      records(id) {
        return runTx(['videos', 'subs', 'voices'], 'readonly', (tx, set, fail) => {
          const out = {meta: null, subs: [], voices: []}
          const range = prefixRange(id)
          const metaReq = tx.objectStore('videos').get(id)
          metaReq.onerror = () => fail(metaReq.error)
          metaReq.onsuccess = () => {
            out.meta = metaReq.result === undefined ? null : metaReq.result
          }
          collectRange(tx.objectStore('subs'), range, list => { out.subs = list }, fail)
          collectRange(tx.objectStore('voices'), range, list => { out.voices = list }, fail)
          set(out)
        })
      },
      removeVideo(id) {
        return runTx(STORES, 'readwrite', (tx, _set, fail) => {
          const range = prefixRange(id)
          const r0 = tx.objectStore('videos').delete(id)
          r0.onerror = () => fail(r0.error)
          for (const name of ['sources', 'subs', 'voices', 'clips']) {
            const r = tx.objectStore(name).delete(range)
            r.onerror = () => fail(r.error)
          }
        })
      },
      removePart(id, name, voice) {
        return runTx(['videos', 'subs', 'voices', 'clips'], 'readwrite', (tx, _set, fail) => {
          const part = partName(name, voice), key = `${id}/${part}`
          const requests = voice === undefined
            ? [tx.objectStore('subs').delete(key), ...['voices', 'clips'].map(s => tx.objectStore(s).delete(underSubs(key)))]
            : [tx.objectStore('voices').delete(key), tx.objectStore('clips').delete(prefixRange(key))]
          for (const req of requests) req.onerror = () => fail(req.error)
          editMeta(tx, id, meta => forgotten(meta, inPart(part, voice)), fail)
        })
      },
      sizes(id) {
        return runTx('clips', 'readonly', (tx, set, fail) => {
          const out = {}
          const req = tx.objectStore('clips').openCursor(prefixRange(id))
          req.onerror = () => fail(req.error)
          req.onsuccess = () => {
            const cur = req.result
            if (!cur) return set(out)
            const name = voiceOf(cur.key)
            out[name] = (out[name] ?? 0) + cur.value.size
            cur.continue()
          }
        })
      },
      usage() {
        return runTx('clips', 'readonly', (tx, set, fail) => {
          let total = 0
          const req = tx.objectStore('clips').openCursor()
          req.onerror = () => fail(req.error)
          req.onsuccess = () => {
            const cur = req.result
            if (cur) {
              const rec = cur.value
              if (rec && typeof rec.size === 'number') total += rec.size
              cur.continue()
            } else {
              set(total)
            }
          }
        })
      },
      close() {
        closed = true
        db?.close()
        db = null
      },
    }
  }

  async function open(name = 'redub') {
    return makeIdbStore(() => openDb(name), await openDb(name))
  }

  function openDb(name) {
    if (typeof indexedDB === 'undefined' || !indexedDB) {
      return Promise.reject(new Error('IndexedDB is not available'))
    }
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(name, DB_VERSION)
      req.onupgradeneeded = event => {
        const db = req.result
        for (const s of STORES) {
          if (!db.objectStoreNames.contains(s)) db.createObjectStore(s)
        }
        if (event.oldVersion === 1) {
          for (const s of ['subs', 'voices', 'clips']) req.transaction.objectStore(s).clear()
        }
      }
      // No onblocked: an old connection may still be closing, and the upgrade goes on when it does.
      req.onerror = () => reject(req.error || new Error('IndexedDB open failed'))
      req.onsuccess = () => resolve(req.result)
    })
  }

  function memory() {
    const videos = new Map()
    const sources = new Map()
    const subs = new Map()
    const voices = new Map()
    const clips = new Map()
    function resetVoices(list) {
      for (const {key, voice} of list) {
        voices.set(key, voice)
        for (const k of [...clips.keys()]) if (k.startsWith(key + '/')) clips.delete(k)
      }
    }

    function changeMeta(id, change) {
      const next = change(videos.get(id))
      if (next) videos.set(id, next)
    }

    const store = {
      async seedSpent(id, values) {
        changeMeta(id, meta => seeded(meta, values))
      },
      async addSpent(id, name, usd) {
        changeMeta(id, meta => added(meta, name, usd))
      },
      async getMeta(id) {
        return videos.has(id) ? clone(videos.get(id)) : null
      },
      async putMeta(id, meta) {
        videos.set(id, clone(meta))
      },
      async getSource(id, lang, track) {
        const k = sourceKey(id, lang, track)
        return sources.has(k) ? clone(sources.get(k)) : null
      },
      async putSource(id, lang, track, json) {
        sources.set(sourceKey(id, lang, track), clone(json))
      },
      async getSubs(key) {
        return subs.has(key) ? clone(subs.get(key)) : null
      },
      async putSubs(key, value, reset) {
        // Clone all before mutating either map, as in putClip.
        const copy = clone(value)
        const list = clone(reset ? [reset].flat() : [])
        subs.set(key, copy)
        resetVoices(list)
      },
      async getVoice(key) {
        return voices.has(key) ? clone(voices.get(key)) : null
      },
      async getClip(key, row) {
        const rec = clips.get(clipKey(key, row))
        return rec ? clone(rec.blob) : null
      },
      async putClip(key, row, blob, voice, replaced) {
        // Clone all before mutating any map so a DataCloneError leaves all unchanged.
        const blobCopy = clone(blob)
        const voiceCopy = clone(voice)
        const newSubs = clone(replaced)
        if (newSubs) {
          subs.set(newSubs.key, newSubs.subs)
          resetVoices(newSubs.reset ?? [])
        }
        const size = blobCopy && typeof blobCopy.size === 'number' ? blobCopy.size : 0
        clips.set(clipKey(key, row), {blob: blobCopy, size})
        voices.set(key, voiceCopy)
      },
      async videos() {
        const out = []
        for (const id of [...videos.keys()].sort()) {
          out.push(toVideoEntry(id, clone(videos.get(id))))
        }
        return sortVideos(out)
      },
      async records(id) {
        const prefix = id + '/'
        const subList = []
        for (const k of [...subs.keys()].sort()) {
          if (k.startsWith(prefix)) subList.push({key: k, value: clone(subs.get(k))})
        }
        const voiceList = []
        for (const k of [...voices.keys()].sort()) {
          if (k.startsWith(prefix)) voiceList.push({key: k, value: clone(voices.get(k))})
        }
        return {
          meta: videos.has(id) ? clone(videos.get(id)) : null,
          subs: subList,
          voices: voiceList,
        }
      },
      async removeVideo(id) {
        const prefix = id + '/'
        videos.delete(id)
        for (const map of [sources, subs, voices, clips]) {
          for (const k of [...map.keys()]) {
            if (k.startsWith(prefix)) map.delete(k)
          }
        }
      },
      async removePart(id, name, voice) {
        const part = partName(name, voice), key = `${id}/${part}`
        const gone = inPart(key, voice)
        if (voice === undefined) subs.delete(key)
        for (const k of [...voices.keys()]) if (gone(k)) voices.delete(k)
        for (const k of [...clips.keys()]) if (gone(k.slice(0, k.lastIndexOf('/')))) clips.delete(k)
        changeMeta(id, meta => forgotten(meta, inPart(part, voice)))
      },
      async sizes(id) {
        const out = {}
        for (const [key, {size}] of clips) {
          if (key.startsWith(id + '/')) out[voiceOf(key)] = (out[voiceOf(key)] ?? 0) + size
        }
        return out
      },
      async usage() {
        let total = 0
        for (const rec of clips.values()) total += rec.size
        return total
      },
      close() {},
    }

    return Promise.resolve(store)
  }

  const api = {open, memory}
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.redubStore = api
})(globalThis)
