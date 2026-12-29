;(function (root) {
  'use strict'

  function coded(code) {
    return Object.assign(new Error(code), {code})
  }

  function open() {
    return new Promise((resolve, reject) => {
      let request
      try {
        request = root.indexedDB.open('redub-secrets', 1)
      } catch {
        reject(coded('key-store-unavailable'))
        return
      }
      let blocked = false
      request.onblocked = () => {
        blocked = true
        reject(coded('key-store-blocked'))
      }
      request.onerror = () => reject(coded('key-store-unavailable'))
      request.onupgradeneeded = () => request.result.createObjectStore('keys')
      request.onsuccess = () => {
        if (blocked) request.result.close()
        else resolve(request.result)
      }
    })
  }

  async function access(mode, operation) {
    const db = await open()
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('keys', mode)
        tx.onabort = () => reject(coded('key-store-unavailable'))
        const request = operation(tx.objectStore('keys'))
        tx.oncomplete = () => resolve(request.result)
      })
    } catch {
      throw coded('key-store-unavailable')
    } finally {
      db.close()
    }
  }

  async function get() {
    return (await access('readonly', store => store.get('openrouter'))) ?? null
  }

  async function set(key) {
    if (typeof key !== 'string' || !/^sk-or-[\w-]{10,200}$/.test(key)) throw coded('invalid-key')
    await access('readwrite', store => store.put(key, 'openrouter'))
  }

  async function remove() {
    await access('readwrite', store => store.delete('openrouter'))
  }

  async function ready() {
    return (await get()) !== null
  }

  root.redubKey = {get, set, remove, ready}
})(globalThis)
