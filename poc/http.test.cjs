// Tailnet host allow-list, status page at GET /, and the hello / version actions.
const http = require('node:http')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {spawn,execFileSync} = require('node:child_process')
const assert = require('node:assert/strict')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'redub-http-'))
const lib = path.join(tmp,'library'), data = path.join(tmp,'data'), ext = path.join(tmp,'ext')
fs.mkdirSync(data); fs.mkdirSync(ext)
fs.writeFileSync(path.join(ext,'manifest.json'),JSON.stringify({version:'0.9.0'}))
const port = 18370
const secret = 'ชื่อคลิปลับ-ห้ามโผล่'
const clip = 'httpaaaaaaa'
process.env.REDUB_LIBRARY = lib
const library = require('./library.cjs')
library.writeJsonAtomic(library.paths({id:clip}).meta,{format:1,id:clip,title:secret,channel:'ช่องทดสอบ',duration:60})
const {PROTOCOL,allowedHosts,origin,headCommit} = require('./service.cjs')
assert.equal(PROTOCOL,2)
assert.equal(origin,require('./origin.cjs'))
// hello and version say which process this is
const identity = o=>{
  assert.equal(o.root,fs.realpathSync(__dirname))
  assert(Number.isInteger(o.pid) && o.pid!==process.pid)
  assert(Number.isInteger(o.started) && o.started<=Date.now() && o.started>Date.now()-60000)
  assert(o.commit===null || /^[0-9a-f]{40}$/.test(o.commit),o.commit)
}
// the commit is read from the files of .git: ref, packed ref, detached, worktree
{
  const sha = c=>c.repeat(40)
  const put = (rel,text)=>{const f=path.join(tmp,'git',rel); fs.mkdirSync(path.dirname(f),{recursive:true}); fs.writeFileSync(f,text)}
  const at = name=>headCommit(path.join(tmp,'git',name))
  put('loose/.git/HEAD','ref: refs/heads/main\n'); put('loose/.git/refs/heads/main',sha('a')+'\n')
  put('packed/.git/HEAD','ref: refs/heads/main\n')
  put('packed/.git/packed-refs','# pack-refs with: peeled\n'+sha('c')+' refs/heads/main-old\n'+sha('b')+' refs/heads/main\n')
  put('detached/.git/HEAD',sha('d')+'\n')
  put('main/.git/packed-refs',sha('e')+' refs/heads/topic\n')
  put('main/.git/worktrees/wt/HEAD','ref: refs/heads/topic\n'); put('main/.git/worktrees/wt/commondir','../..\n')
  put('wt/.git','gitdir: '+path.join(tmp,'git/main/.git/worktrees/wt')+'\n')
  put('rel/.git','gitdir: ../main/.git/worktrees/wt\n')
  put('broken/.git/HEAD','ref: refs/heads/gone\n')
  assert.deepEqual(['loose','packed','detached','wt','rel','broken','none'].map(at),
    [sha('a'),sha('b'),sha('d'),sha('e'),sha('e'),null,null])
  put('main/.git/refs/heads/topic',sha('f')+'\n')
  assert.equal(at('wt'),sha('f'),'a loose ref in the common dir wins over packed-refs')
  const head = execFileSync('git',['rev-parse','HEAD'],{cwd:__dirname,encoding:'utf8'}).trim()
  assert.equal(headCommit(path.join(__dirname,'..')),head,'this checkout')
}
assert.deepEqual(allowedHosts({REDUB_PORT:'5'}),['127.0.0.1:5'])
assert.deepEqual(allowedHosts({REDUB_HOSTS:' a.b , ,c:1 '}),['127.0.0.1:17342','a.b','c:1'])
assert.deepEqual(allowedHosts({SABAI_HOSTS:'old.host',SABAI_PORT:'5'}),['127.0.0.1:5','old.host'],'legacy SABAI_HOSTS/PORT still read')

const child = spawn(process.execPath,['service.cjs'],{cwd:__dirname,
  env:{...process.env,REDUB_PORT:String(port),REDUB_DRY:'1',REDUB_LIBRARY:lib,REDUB_DATA:data,REDUB_EXTENSION_DIR:ext,REDUB_KEYS:path.join(tmp,'keys.env'),
    REDUB_HOSTS:'host.example.net, localhost:'+port}})
const slowBin = path.join(tmp,'slowbin'); fs.mkdirSync(slowBin)
fs.writeFileSync(path.join(slowBin,'uv'),'#!/bin/bash\nsleep 3\n'); fs.chmodSync(path.join(slowBin,'uv'),0o755)
const port2 = 18371
const child2 = spawn(process.execPath,['service.cjs'],{cwd:__dirname,
  env:{...process.env,REDUB_PORT:String(port2),REDUB_DRY:'1',REDUB_LIBRARY:lib,REDUB_DATA:data,REDUB_EXTENSION_DIR:ext,REDUB_KEYS:path.join(tmp,'keys.env'),
    PATH:slowBin+':/usr/bin:/bin',HOME:path.join(tmp,'home2')}})
const sleep = ms=>new Promise(r=>setTimeout(r,ms))
const call = (method,url,headers={},body)=>new Promise((resolve,reject)=>{
  const req = http.request({host:'127.0.0.1',port,method,path:url,headers,setHost:false},res=>{
    let text=''; res.on('data',c=>text+=c); res.on('end',()=>resolve({status:res.statusCode,type:res.headers['content-type'],text}))
  })
  req.on('error',reject); req.end(body)
})
const post2 = action=>new Promise((resolve,reject)=>{
  const req = http.request({host:'127.0.0.1',port:port2,method:'POST',path:'/jobs',headers:{Origin:origin,'X-Redub':'1','Content-Type':'application/json'}},res=>{
    let text=''; res.on('data',c=>text+=c); res.on('end',()=>resolve({status:res.statusCode,text}))
  })
  req.on('error',reject); req.end(JSON.stringify({action}))
})
child2.ready = (async()=>{for (let i=0;i<50;i++) { try { await post2('hello'); return } catch { await sleep(100) } }})()
const post = (hostName,action)=>call('POST','/jobs',{...(hostName?{Host:hostName}:{}),Origin:origin,'X-Redub':'1','Content-Type':'application/json'},JSON.stringify({action}))
;(async()=>{
  try {
    for (let i=0;i<50;i++) { try { await call('GET','/',{Host:'127.0.0.1:'+port}); break } catch { await sleep(100) } }
    let r = await post('127.0.0.1:'+port,'hello')
    assert.equal(r.status,200)
    const me = JSON.parse(r.text)
    assert.deepEqual([me.protocol,me.service],[2,require('./package.json').version])
    identity(me)
    assert.equal(me.pid,child.pid)
    assert.equal((await post('host.example.net','hello')).status,200)
    // anti-CSRF header: new X-Redub, old X-Sabai (an older extension on another machine), none = 403
    const hdr = h=>call('POST','/jobs',{Host:'127.0.0.1:'+port,Origin:origin,...h,'Content-Type':'application/json'},JSON.stringify({action:'hello'}))
    assert.equal((await hdr({'X-Redub':'1'})).status,200,'X-Redub')
    assert.equal((await hdr({'X-Sabai':'1'})).status,200,'X-Sabai')
    assert.equal((await hdr({})).status,403,'no header')
    assert.equal((await post('localhost:'+port,'hello')).status,200)
    for (const bad of ['host.example.net.evil.com','127.0.0.1:1']) assert.equal((await post(bad,'hello')).status,403,bad)
    // no Host header: Node itself rejects HTTP/1.1 requests without one (400) before our handler runs
    assert.equal((await post(null,'hello')).status,400)
    r = await post('127.0.0.1:'+port,'health')
    assert.equal(r.status,200)
    assert.deepEqual(JSON.parse(r.text).items.map(i=>i.id),['node','uv','ytdlp','ffmpeg','chromium','agy','claude','nllb','piper','demucs','openrouter','paths'])
    assert(/[\u0E00-\u0E7F]/.test(r.text),'no uiLang: Thai')
    // the 60 s cache is per language: Thai first, English right after must not get the Thai copy
    const healthIn = async uiLang=>JSON.parse((await call('POST','/jobs',{Host:'127.0.0.1:'+port,Origin:origin,'X-Redub':'1','Content-Type':'application/json'},JSON.stringify({action:'health',uiLang}))).text)
    assert(/[\u0E00-\u0E7F]/.test(JSON.stringify(await healthIn('th'))))
    assert(!/[\u0E00-\u0E7F]/.test(JSON.stringify(await healthIn('en'))),'en after th')

    r = await call('GET','/',{Host:'host.example.net'})
    assert.equal(r.status,200); assert(/text\/html/.test(r.type))
    assert(r.text.includes('Redub service ทำงานอยู่'))
    {
      const en = await call('GET','/',{Host:'host.example.net','Accept-Language':'en-US,en;q=0.9'})
      assert(en.text.includes('Redub service is running') && !/[\u0E00-\u0E7F]/.test(en.text),en.text)
      assert(/<html lang="en"/.test(en.text))
      const th = await call('GET','/',{Host:'host.example.net','Accept-Language':'th-TH,th;q=0.9,en;q=0.8'})
      assert(th.text.includes('Redub service ทำงานอยู่'))
    }
    assert(r.text.includes(require('./package.json').version) && r.text.includes('protocol'))
    assert(!r.text.includes(secret) && !r.text.includes(clip))
    assert.equal((await call('GET','/',{Host:'evil.com'})).status,403)
    assert.equal((await call('GET','/jobs',{Host:'host.example.net'})).status,403)

    const version = async()=>{
      const {root,pid,started,commit,...rest} = JSON.parse((await post('host.example.net','version')).text)
      identity({root,pid,started,commit})
      assert.deepEqual([root,pid,started,commit],[me.root,me.pid,me.started,me.commit],'same as hello')
      return rest
    }
    assert.deepEqual(await version(),{protocol:2,service:require('./package.json').version,extension:'0.9.0',openrouterModel:'google/gemini-3.8-flash'})
    fs.writeFileSync(path.join(data,'deployed'),JSON.stringify({commit:'x',extension:'9.9.9'}))
    assert.equal((await version()).extension,'9.9.9')
    fs.writeFileSync(path.join(data,'deployed'),'{broken')
    assert.equal((await version()).extension,'0.9.0')
    // neither deployed nor the fallback manifest: still answers, extension null
    const mf=path.join(ext,'manifest.json'), keep=fs.readFileSync(mf)
    fs.rmSync(path.join(data,'deployed')); fs.rmSync(mf)
    assert.deepEqual(await version(),{protocol:2,service:require('./package.json').version,extension:null,openrouterModel:'google/gemini-3.8-flash'})
    fs.writeFileSync(mf,keep)
    // a slow health check must not block other actions
    await child2.ready
    const slow = post2('health')
    await sleep(200)
    const t0=Date.now()
    assert.equal((await post2('hello')).status,200)
    assert(Date.now()-t0<1000,'hello blocked by health')
    const items=JSON.parse((await slow).text).items
    assert.equal(items.find(i=>i.id==='uv').state,'ok') // finished after hello answered
    {
      const raw = body=>call('POST','/jobs',{Host:'127.0.0.1:'+port,Origin:origin,'X-Redub':'1','Content-Type':'application/json'},body)
      const big = JSON.stringify({action:'captions',id:'httpcaption',lang:'en',track:'.en',json:{events:[{tStartMs:0,segs:[{utf8:'a'.repeat(1000000)}]}]}})
      r = await raw(big)
      assert.equal(r.status,200); assert.equal(JSON.parse(r.text).stored,true)
      // Thai is 3 bytes a character: a body this size arrives in many chunks, split mid-character
      const thai = 'สวัสดีครับ'.repeat(30000)
      r = await raw(JSON.stringify({action:'captions',id:'httpthaixxx',lang:'th',track:'.th',json:{events:[{tStartMs:0,segs:[{utf8:thai}]}]}}))
      assert.equal(r.status,200)
      assert.equal(library.readJson(library.paths({id:'httpthaixxx',lang:'th',track:'.th'}).source).events[0].segs[0].utf8,thai,'no U+FFFD')
      assert.equal((await raw(JSON.stringify({action:'hello',pad:'ก'.repeat(700)}))).status,413,'limit counts bytes')
      assert.equal((await raw(JSON.stringify({action:'captions',pad:'x'.repeat(4*1024*1024+10)}))).status,413)
      assert.equal((await raw(JSON.stringify({action:'hello',pad:'x'.repeat(3000)}))).status,413)
    }
    console.log('PASS http')
  } catch (error) { console.error(error); process.exitCode=1 }
  child.kill(); child2.kill(); fs.rmSync(tmp,{recursive:true,force:true})
})()
