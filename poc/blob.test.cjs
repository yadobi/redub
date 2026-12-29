// Can a watch-page content script play a blob URL built from base64 chunks?
const {chromium} = require('playwright-core')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const tmp = fs.mkdtempSync('/tmp/redub-blob-')
const dir = path.join(tmp,'extension')
const file = path.join(tmp,'tone.webm')
execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','sine=d=20','-c:a','libopus','-b:a','96k',file])
const CHUNK = 1.5*1024*1024
const bytes = fs.readFileSync(file)
const chunks = []
for (let i=0;i<bytes.length;i+=CHUNK) chunks.push(bytes.subarray(i,i+CHUNK).toString('base64'))
fs.cpSync(path.join(__dirname,'extension'),dir,{recursive:true})
require('./testlib.cjs').patchDefaults(dir,18453)
const manifest = require('./extension/manifest.json')
manifest.host_permissions.push('https://www.youtube.com/*')
fs.writeFileSync(dir+'/manifest.json',JSON.stringify(manifest))
;(async () => {
  const ctx = await chromium.launchPersistentContext('',{
    executablePath:process.env.CHROME, channel:'chromium', headless:true,
    args:['--disable-extensions-except='+dir,'--load-extension='+dir, require('./testlib.cjs').OFFLINE,'--autoplay-policy=no-user-gesture-required']
  })
  try {
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker')
    const p = await ctx.newPage()
    await p.route('https://www.youtube.com/**',route=>route.fulfill({contentType:'text/html',body:'<!doctype html>'}))
    await p.goto('https://www.youtube.com/watch?v=jNQXAC9IVRw',{waitUntil:'domcontentloaded'})
    const t = await worker.evaluate(async(chunks)=>{
      const [tab] = await chrome.tabs.query({url:'https://www.youtube.com/*'})
      const [r] = await chrome.scripting.executeScript({target:{tabId:tab.id},args:[chunks],func:async(chunks)=>{
        const parts = chunks.map(c=>Uint8Array.from(atob(c),ch=>ch.charCodeAt(0)))
        const url = URL.createObjectURL(new Blob(parts,{type:'audio/webm'}))
        const a = new Audio(url)
        const out = {}
        try {
          a.addEventListener('error',()=>{out.error='media error '+(a.error&&a.error.code)+' '+(a.error&&a.error.message)})
          await a.play()
          // a busy computer can start the sound late
          for (let i=0;i<100 && a.currentTime<=1 && !out.error;i++) await new Promise(r=>setTimeout(r,100))
          out.currentTime = a.currentTime
        } catch (e) { out.error = e.name+': '+e.message }
        a.pause(); URL.revokeObjectURL(url)
        return out
      }})
      return r.result
    },chunks)
    console.log(JSON.stringify(t))
    assert(t.currentTime>1 && !t.error, JSON.stringify(t))
    console.log('PASS blob: audio plays in the content script on an intercepted watch page, currentTime='+t.currentTime)
  } finally {await ctx.close()}
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>fs.rmSync(tmp,{recursive:true,force:true}))
