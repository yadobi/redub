const fs = require('node:fs')
const path = require('node:path')
const origin = require('./origin.cjs')

function storeIds() {
  try {
    const ids = JSON.parse(fs.readFileSync(path.join(__dirname,'store-ids.json'),'utf8'))
    if (Array.isArray(ids) && ids.every(id => typeof id==='string' && id.length===32 && /^[a-p]{32}$/.test(id))) return ids
  } catch {
    // Missing or malformed configuration leaves only the unpacked extension enabled.
  }
  return []
}

const origins = new Set([origin,...storeIds().map(id => 'chrome-extension://'+id)])
exports.allowed = value => origins.has(value)
