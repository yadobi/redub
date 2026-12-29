// The launchd agent / systemd unit: what a new one looks like, which ones are installed, whether to take
// one over, how to merge ours into it, and (at the end) writing and loading it.
const fs = require('node:fs')
const path = require('node:path')
const {execFile} = require('node:child_process')
const {isDeepStrictEqual} = require('node:util')
const {LEGACY} = require('../env.cjs')

const LABEL = 'dev.redub.service', UNIT = 'redub.service'
const OURS = /redub|sabai/i

const exec = (cmd,args,options)=>new Promise(resolve=>execFile(cmd,args,{maxBuffer:4*1024*1024,...options},(e,stdout,stderr)=>
  // a string code means the command never ran: keep the reason
  resolve({code:e ? e.code ?? 1 : 0,stdout:stdout||'',stderr:stderr || (typeof e?.code==='string' ? e.message : '')})))

const real = dir=>{try {return fs.realpathSync(dir)} catch {return dir}}
const runnable = file=>{
  try {fs.accessSync(file,fs.constants.X_OK); return path.isAbsolute(file) && fs.statSync(file).isFile()} catch {return false}
}

const xml = s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]))
const percent = s=>String(s).replace(/%/g,'%%')                                   // systemd specifiers
const quoted = s=>percent(String(s).replace(/\\/g,'\\\\').replace(/"/g,'\\"'))   // inside "..."

// ---- new unit

const unitPath = (platform,home)=>platform==='darwin'
  ? path.join(home,'Library/LaunchAgents',LABEL+'.plist') : path.join(home,'.config/systemd/user',UNIT)

// extraEnv: more environment for the service (the REDUB_* the shell had when installing), after PATH/CHROME
function render(platform,{root,node,path:PATH,chrome,home,extraEnv={}}) {
  const darwin = platform==='darwin'
  let lines = fs.readFileSync(path.join(__dirname,'../units',darwin ? LABEL+'.plist' : UNIT),'utf8').split('\n')
  if (!chrome) lines = lines.filter(line=>!line.includes('{{chrome}}'))
  const values = {root,node,path:PATH,chrome,home}
  const env = lines.findLastIndex(line=>/\{\{(path|chrome)\}\}/.test(line))
  // WorkingDirectory is the one value systemd reads as is, quotes and all
  lines = lines.map(line=>line.replace(/(WorkingDirectory=)?\{\{(\w+)\}\}/g,(all,bare,key)=>
    darwin ? xml(values[key]) : bare ? bare+percent(values[key]) : quoted(values[key])))
  const indent = /^\s*/.exec(lines[env])[0]
  lines.splice(env+1,0,...Object.entries(extraEnv).map(([key,value])=>darwin
    ? `${indent}<key>${xml(key)}</key><string>${xml(value)}</string>` : `Environment="${quoted(key+'='+value)}"`))
  return lines.join('\n')
}

function buildPath({node,uv,ffmpeg,platform=process.platform}) {
  const dirs = [node,uv,ffmpeg].filter(Boolean).map(file=>path.dirname(file))
  if (platform==='darwin') dirs.push('/opt/homebrew/bin')
  dirs.push('/usr/local/bin','/usr/bin','/bin','/usr/sbin','/sbin')
  return [...new Set(dirs)].join(':')
}

function toPlist(obj) {
  const value = v=>{
    if (typeof v==='string') return `<string>${xml(v)}</string>`
    if (typeof v==='boolean') return `<${v}/>`
    if (typeof v==='number') return Number.isInteger(v) ? `<integer>${v}</integer>` : `<real>${v}</real>`
    if (Array.isArray(v)) return `<array>${v.map(value).join('')}</array>`
    return `<dict>${Object.entries(v).map(([k,x])=>`<key>${xml(k)}</key>${value(x)}`).join('')}</dict>`
  }
  const body = Object.entries(obj).map(([k,v])=>`  <key>${xml(k)}</key>${value(v)}\n`).join('')
  return '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'+
    `<plist version="1.0">\n<dict>\n${body}</dict>\n</plist>\n`
}

// ---- systemd syntax

// Words of a systemd value or of `systemctl show` output: "..", '..', $'..' and backslash escapes.
function words(text) {
  const out = []
  for (const [raw] of text.matchAll(/(?:\$'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\\.|[^\s"'\\])+/g))
    out.push({raw,word:raw.replace(/\$?'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|\\(.)/g,
      (all,single,double,bare)=>bare ?? (single ?? double).replace(/\\(.)/g,(m,c)=>({n:'\n',t:'\t',s:' '}[c] ?? c)))})
  return out
}
const pairs = list=>Object.fromEntries(list.filter(w=>w.includes('=')).map(w=>[w.slice(0,w.indexOf('=')),w.slice(w.indexOf('=')+1)]))

// ---- discovery

async function findLaunchd({home,uid,run}) {
  const dir = path.join(home,'Library/LaunchAgents')
  let files = []
  try {files = fs.readdirSync(dir).filter(f=>f.endsWith('.plist')).sort()} catch (e) {if (e.code!=='ENOENT') throw e}
  const found = []
  for (const name of files) {
    const file = path.join(dir,name)
    const {code,stdout} = await run('plutil',['-convert','json','-o','-',file])
    let data = null
    if (code===0) try {data = JSON.parse(stdout)} catch {}
    const label = data?.Label || name.slice(0,-'.plist'.length)
    // unreadable but named like ours: report it, so that it is never taken for "nothing installed"
    if (!OURS.test(data ? [label,...(data.ProgramArguments||[])].join('\n') : name)) continue
    const state = await run('launchctl',['print',`gui/${uid}/${label}`])
    const pid = state.code===0 && /^\s*pid = (\d+)/m.exec(state.stdout)
    found.push({kind:'launchd',name:label,file,loaded:state.code===0,pid:pid ? Number(pid[1]) : null,
      workdir:data?.WorkingDirectory ? real(data.WorkingDirectory) : null,env:data?.EnvironmentVariables||{},data})
  }
  // loaded with its file gone (or somewhere else)
  for (const line of (await run('launchctl',['list'])).stdout.split('\n')) {
    const [pid,,label] = line.split('\t')
    if (!label || !OURS.test(label) || found.some(f=>f.name===label)) continue
    found.push({kind:'launchd',name:label,file:null,loaded:true,pid:Number(pid)||null,workdir:null,env:{},data:null})
  }
  return found
}

async function findSystemd({home,run}) {
  const found = []
  for (const [kind,scope] of [['systemd-user',['--user']],['systemd-system',[]]]) {
    const ctl = async args=>{
      const r = await run('systemctl',[...scope,...args])
      if (/Failed to connect to .*bus/.test(r.stderr) && kind==='systemd-user') throw Object.assign(Error('no-user-bus'),{code:'no-user-bus'})
      // exit 1 with nothing to say is "no match"; an error must not read as "nothing installed"
      if (r.code!==0 && r.stderr.trim() && kind==='systemd-user') throw Error('systemctl: '+r.stderr.trim())
      return r.stdout
    }
    const names = new Set()
    // list-units adds a unit that still runs although its file is gone
    for (const list of [['list-unit-files'],['list-units','--all']])
      for (const line of (await ctl([...list,'--no-legend','--plain','redub*','sabai*'])).split('\n')) {
        const name = line.trim().split(/\s+/)[0]
        if (name.endsWith('.service')) names.add(name)
      }
    for (const name of names) {
      const show = pairs((await ctl(['show',name,'-p','FragmentPath,WorkingDirectory,Environment,MainPID,ActiveState'])).split('\n'))
      const file = show.FragmentPath || null
      const loaded = ['active','activating','reloading'].includes(show.ActiveState)
      if (!file && !loaded) continue // only referred to by another unit
      let data = null
      if (file) try {data = fs.readFileSync(file,'utf8')} catch {}
      const dir = (show.WorkingDirectory||'').replace(/^[-!]+/,'').replace(/^~/,()=>home)
      found.push({kind,name,file,loaded,pid:Number(show.MainPID)||null,workdir:dir ? real(dir) : null,
        env:pairs(words(show.Environment||'').map(w=>w.word)),data})
    }
  }
  return found
}

const find = ({platform,home,uid=process.getuid(),run=exec})=>(platform==='darwin' ? findLaunchd : findSystemd)({home,uid,run})

// ---- decision

const PASSED = ['PORT','DATA','LIBRARY','KEYS','CACHE','HOSTS']
const SERVICE_ENV = [...PASSED.map(k=>'REDUB_'+k),...LEGACY.map(k=>'SABAI_'+k)]

// The shell env, except that where the service keeps things comes from its unit alone.
function serviceEnv(unit,shellEnv) {
  if (!unit) return shellEnv
  const env = {...shellEnv}
  for (const key of SERVICE_ENV) {
    delete env[key]
    if (unit.env[key]!==undefined) env[key] = unit.env[key]
  }
  return env
}

function decide(found,{root,hello}) {
  const stop = why=>({action:'stop',why,units:found})
  if (!found.length) return hello ? stop('unknown-listener') : {action:'create'}
  if (found.some(u=>/(^|\.)sabai/i.test(u.name))) return stop('legacy')
  if (found.some(u=>u.kind==='systemd-system')) return stop('system')
  if (found.length>1) return stop('many')
  const [unit] = found
  if (!unit.file) return stop('no-file')
  const poc = real(path.join(root,'poc'))
  // the unit must not point elsewhere; what answers says which checkout runs (an old service has no root: ask the unit)
  const here = (unit.workdir===null || unit.workdir===poc) && (hello?.root ? hello.root===poc : unit.workdir===poc)
  if ([LABEL,UNIT].includes(unit.name) && unit.data!==null && here)
    return {action:'adopt',unit}
  return stop('other-checkout')
}

// ---- merge: our fields are set, everything else in the unit stays

const samePath = (a,b)=>typeof a==='string' && real(a)===real(b)

function mergeLaunchd(data,{root,node,path:PATH,chrome,home}) {
  const out = {...data}, diff = []
  const set = (key,value)=>{
    if (isDeepStrictEqual(data[key],value)) return
    if (data[key]!==undefined) diff.push(`- ${key} ${JSON.stringify(data[key])}`)
    diff.push(`+ ${key} ${JSON.stringify(value)}`)
    out[key] = value
  }
  const current = data.ProgramArguments?.[0]
  const log = path.join(home,'Library/Logs/redub/service.log'), poc = path.join(root,'poc')
  set('Label',LABEL)
  set('ProgramArguments',[current && runnable(current) ? current : node,'service.cjs'])
  set('WorkingDirectory',samePath(data.WorkingDirectory,poc) ? data.WorkingDirectory : poc)
  set('RunAtLoad',true)
  set('KeepAlive',{SuccessfulExit:false})
  set('StandardOutPath',log)
  set('StandardErrorPath',log)
  const env = {...data.EnvironmentVariables}
  for (const [key,value] of Object.entries({PATH,CHROME:chrome})) if (value && env[key]===undefined) {
    env[key] = value
    diff.push(`+ EnvironmentVariables ${key}=${value}`)
  }
  if (!isDeepStrictEqual(env,data.EnvironmentVariables||{})) out.EnvironmentVariables = env
  return {content:toPlist(out),changed:diff.length>0,diff:diff.join('\n')}
}

function mergeSystemd(text,{root,node,path:PATH,chrome}) {
  // one entry per logical line: a trailing backslash continues it
  const lines = text.match(/(?:[^\n]*\\\n)*[^\n]*(?:\n|$)/g).filter(Boolean).map(l=>l.replace(/\n$/,''))
  if (lines.at(-1)!=='') lines.push('') // the newline at the end of the file
  const diff = []
  const parse = ()=>{
    let section = ''
    return lines.map((line,at)=>{
      const head = /^\s*\[(.+)\]\s*$/.exec(line)
      if (head) section = head[1]
      const kv = !/^\s*[#;]/.test(line) && /^\s*([\w-]+)\s*=\s*([\s\S]*?)\s*$/.exec(line)
      return {at,section,key:kv ? kv[1] : null,value:kv ? kv[2].replace(/\\\n/g,' ') : null}
    })
  }
  const insert = (section,line)=>{
    let at = -1
    for (const l of parse()) if (l.section===section && lines[l.at].trim()) at = l.at
    if (at>=0) return lines.splice(at+1,0,line)
    while (lines.length && !lines.at(-1).trim()) lines.pop()
    lines.push(...(lines.length ? [''] : []),`[${section}]`,line,'')
  }
  // `keep` says whether the value already there (the last one wins) is as good as ours
  const set = (section,key,keep,make)=>{
    const have = parse().filter(l=>l.section===section && l.key===key)
    const last = have.at(-1)
    if (last && keep(last.value)) return
    const line = `${key}=${make(last?.value)}`
    for (const l of have) diff.push('- '+lines[l.at])
    diff.push('+ '+line)
    if (!last) return insert(section,line)
    lines[last.at] = line
    for (const l of have.slice(0,-1).reverse()) lines.splice(l.at,1)
  }
  const command = value=>{
    const [first,...args] = words(value||'')
    const prefix = first ? /^[-@:+!]*/.exec(first.word)[0] : ''
    return {prefix,node:first?.word.slice(prefix.length).replace(/%%/g,'%'),raw:first?.raw,args:args.map(a=>a.word)}
  }
  const poc = path.join(root,'poc')
  set('Service','WorkingDirectory',v=>samePath(v.replace(/%%/g,'%'),poc),()=>percent(poc))
  set('Service','ExecStart',v=>{const c=command(v); return runnable(c.node) && isDeepStrictEqual(c.args,['service.cjs'])},v=>{
    const c = command(v)
    return `${runnable(c.node) ? c.raw : `"${quoted(node)}"`} service.cjs`
  })
  set('Service','Restart',v=>v==='on-failure',()=>'on-failure')
  set('Service','RestartSec',v=>v==='5' || v==='5s',()=>'5')
  set('Install','WantedBy',v=>v.split(/\s+/).includes('default.target'),()=>'default.target')
  const env = {}
  for (const l of parse()) if (l.section==='Service' && l.key==='Environment') {
    if (!l.value) for (const key of Object.keys(env)) delete env[key] // an empty line resets the list
    else Object.assign(env,pairs(words(l.value).map(w=>w.word)))
  }
  for (const [key,value] of Object.entries({PATH,CHROME:chrome})) if (value && env[key]===undefined) {
    const line = `Environment="${key}=${quoted(value)}"`
    insert('Service',line)
    diff.push('+ '+line)
  }
  return {content:diff.length ? lines.join('\n') : text,changed:diff.length>0,diff:diff.join('\n')}
}

// `wanted` is what render() takes; `found` is the unit decide() said to adopt.
const merge = (platform,found,wanted)=>(platform==='darwin' ? mergeLaunchd : mergeSystemd)(found.data,wanted)

// ---- write and load

function write(file,content) {
  fs.mkdirSync(path.dirname(file),{recursive:true})
  fs.writeFileSync(file,content,{mode:0o644})
  fs.chmodSync(file,0o644)
}

const sleep = ms=>new Promise(r=>setTimeout(r,ms))
// null when it worked, else what failed
const failed = (cmd,args,r)=>r.code===0 ? null : {command:[cmd,...args].join(' '),code:r.code,error:(r.stderr||r.stdout||'').trim()}

async function steps(run,list) {
  for (const [cmd,...args] of list) {
    const fail = failed(cmd,args,await run(cmd,args))
    if (fail) return fail
  }
  return null
}

// bootstrap answers 5 (I/O error) while an agent just booted out is still going away
async function bootstrap({uid,file,run,wait}) {
  const args = ['bootstrap',`gui/${uid}`,file]
  let r
  for (let retry = 0; retry<=5; retry++) {
    if (retry) await sleep(wait)
    r = await run('launchctl',args)
    if (r.code!==5) break
  }
  return failed('launchctl',args,r)
}

// A unit just written for the first time: load (and enable) it.
const load = ({platform,file,uid=process.getuid(),run=exec,wait=500})=>platform==='darwin' ? bootstrap({uid,file,run,wait})
  : steps(run,[['systemctl','--user','daemon-reload'],['systemctl','--user','enable','--now',UNIT]])

// A unit rewritten in place: the running service picks the new file up.
async function reload({platform,name,file,uid=process.getuid(),run=exec,wait=500}) {
  if (platform!=='darwin') return steps(run,[['systemctl','--user','daemon-reload'],['systemctl','--user','restart',name]])
  await run('launchctl',['bootout',`gui/${uid}/${name}`]) // fails when it is not loaded: that is fine
  return bootstrap({uid,file,run,wait})
}

// null when it worked, else what failed (as above)
const restart = ({platform,name,uid=process.getuid(),run=exec})=>steps(run,[platform==='darwin'
  ? ['launchctl','kickstart','-k',`gui/${uid}/${name}`] : ['systemctl','--user','restart',name]])

// Stop the unit and delete its file. The file stays when a running one could not be stopped.
async function uninstall({platform,name,file,loaded,uid=process.getuid(),run=exec}) {
  if (platform!=='darwin') {
    const fail = await steps(run,[['systemctl','--user','disable','--now',name]])
    if (fail) return fail
    fs.rmSync(file,{force:true})
    return steps(run,[['systemctl','--user','daemon-reload']])
  }
  const fail = await steps(run,[['launchctl','bootout',`gui/${uid}/${name}`]])
  if (fail && loaded) return fail // bootout of an agent that is not loaded fails: that is fine
  fs.rmSync(file,{force:true})
  return null
}

module.exports = {restart,uninstall,SERVICE_ENV,exec,render,unitPath,buildPath,find,serviceEnv,decide,merge,toPlist,write,load,reload}
