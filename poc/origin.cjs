// The legacy origin string, derived from the manifest key. See origin-allowlist.cjs for the service policy.
const {createHash} = require('node:crypto')

const publicKey = Buffer.from(require('./extension/manifest.json').key,'base64')
const extensionId = createHash('sha256').update(publicKey).digest('hex').slice(0,32)
  .replace(/./g,digit=>String.fromCharCode(97+parseInt(digit,16)))

module.exports = 'chrome-extension://'+extensionId
