// The ./redub CLI's parts, against a fake service and the fake commands in fixtures/cli-bin.
const http = require('node:http')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'redub-cli-'))
const fake = path.join(tmp,'fake'); fs.mkdirSync(fake)
Object.assign(process.env,{HOME:path.join(tmp,'home'),REDUB_CACHE:path.join(tmp,'cache'),REDUB_DATA:path.join(tmp,'data'),
  REDUB_FAKE_DIR:fake,REDUB_FAKE_LOG:path.join(tmp,'fake.log'),PATH:path.join(__dirname,'fixtures/cli-bin')+path.delimiter+process.env.PATH})
const origin = require('./origin.cjs')
const {hello,queue} = require('./cli/http.cjs')
const busy = require('./cli/busy.cjs')
const {execFileSync} = require('node:child_process')
const {PassThrough} = require('node:stream')
const repo = fs.realpathSync(path.join(__dirname,'..'))

const seen = []
let reply
const server = http.createServer((req,res)=>{
  let body=''; req.on('data',c=>body+=c); req.on('end',()=>{
    seen.push({method:req.method,url:req.url,headers:req.headers,body:JSON.parse(body)})
    reply(res)
  })
})
const json = value=>res=>res.end(JSON.stringify(value))
const pgrep = (out,code)=>{
  fs.writeFileSync(path.join(fake,'pgrep.-P.out'),out)
  fs.writeFileSync(path.join(fake,'pgrep.-P.code'),String(code))
}

const sink = ()=>({text:'',write(s){this.text+=s; return true}})
const git = (...args)=>execFileSync('git',['-C',repo,...args],{encoding:'utf8'}).trim()

async function cliTests() {
  const {confirm} = require('./cli/ask.cjs')
  const {main,parseFlags} = require('./cli.cjs')

  // confirm
  const unread = ()=>Object.assign(new PassThrough(),{isTTY:true,on(){throw Error('input read')}})
  const ask = async(flags,input,extra)=>{
    const output = sink()
    const ok = await confirm({question:'Sure?',flag:'piper',flags,input,output,lang:'en',...extra})
    return {ok,text:output.text}
  }
  assert.equal((await ask({piper:'yes'},unread())).ok,true)
  assert.equal((await ask({piper:true},unread())).ok,true)
  assert.equal((await ask({piper:'no'},unread(),{defaultYes:true})).ok,false)
  const piped = await ask({yes:true},new PassThrough(),{defaultYes:true})
  assert.equal(piped.ok,false,'not a terminal: no')
  assert(piped.text.includes('--piper'),piped.text)
  const typed = async(data,extra)=>{
    const input = Object.assign(new PassThrough(),{isTTY:true})
    const answer = ask({},input,extra)
    input.end(data)
    return answer
  }
  assert.equal((await typed('',{defaultYes:true})).ok,false,'EOF is no, even with defaultYes')
  assert.equal((await typed('\n',{defaultYes:true})).ok,true)
  assert.equal((await typed('\n')).ok,false)
  assert.equal((await typed('y\n')).ok,true)
  assert.equal((await typed('YES\n')).ok,true)
  assert.equal((await typed('n\n',{defaultYes:true})).ok,false)
  assert((await typed('\n')).text.includes('Sure? [y/N]'))
  assert((await typed('\n',{defaultYes:true})).text.includes('Sure? [Y/n]'))

  assert.deepEqual(parseFlags(['install','--piper=no','--replace-unit']),{cmd:'install',args:[],flags:{piper:'no','replace-unit':true}})
  assert.deepEqual(parseFlags(['add','piper','--yes']),{cmd:'add',args:['piper'],flags:{yes:true}})
  // a value flag without its value is never a yes
  for (const argv of [['--piper'],['--piper','no'],['--piper='],['--piper=nope']])
    assert.equal(parseFlags(['install',...argv]).bad,'--piper',argv.join(' '))
  assert.equal(parseFlags(['install','--piper=yes']).bad,undefined)

  // status, against a fake service, a fake plist and the fake launchctl
  let answer = null
  const service = http.createServer((req,res)=>{
    req.resume()
    req.on('end',()=>answer ? res.end(JSON.stringify(answer)) : res.writeHead(403).end())
  })
  await new Promise(r=>service.listen(0,'127.0.0.1',r))
  const port = String(service.address().port)
  const home = path.join(tmp,'home'), agents = path.join(home,'Library/LaunchAgents')
  fs.mkdirSync(agents,{recursive:true})
  const put = (name,text)=>fs.writeFileSync(path.join(fake,name),text)
  const unit = workdir=>{
    fs.writeFileSync(path.join(agents,'dev.redub.service.plist'),'plist')
    put('plutil.-convert.out',JSON.stringify({Label:'dev.redub.service',ProgramArguments:['node','service.cjs'],
      WorkingDirectory:workdir,EnvironmentVariables:{REDUB_PORT:port,REDUB_DATA:path.join(tmp,'data'),REDUB_CACHE:path.join(tmp,'cache')}}))
    put('launchctl.print.out','\tpid = 4242\n')
  }
  const env = {PATH:process.env.PATH,HOME:home,REDUB_CACHE:path.join(tmp,'cache'),REDUB_DATA:path.join(tmp,'data'),
    REDUB_FAKE_DIR:fake,REDUB_FAKE_LOG:process.env.REDUB_FAKE_LOG,REDUB_PLATFORM:'darwin',REDUB_PORT:'1',LANG:'en_US.UTF-8'}
  const run = async(argv,extra)=>{
    const stdout = sink(), stderr = sink()
    const code = await main(argv,{env:{...env,...extra},home,stdin:new PassThrough(),stdout,stderr})
    return {code,out:stdout.text,err:stderr.text}
  }
  try {
    for (const argv of [[],['bogus'],['constructor']]) {
      const r = await run(argv)
      assert.equal(r.code,2,argv.join(' '))
      for (const word of ['status','install','add','remove','restart','update','uninstall','--piper=yes|no','--replace-unit','--yes','--force'])
        assert(r.err.includes(word),word)
      assert.match(r.err,/^\s*install .*\[--force\]/m)
    }

    // nothing installed, nothing answering
    let r = await run(['status'])
    assert.equal(r.code,0,r.err)
    assert.match(r.out,/not running/i)
    assert.match(r.out,/no Redub service unit/i)
    assert.match(r.out,/keys file.*none/i)
    assert.match(r.out,/piper: not installed/)

    // our unit: its REDUB_PORT is where the service is asked
    unit(path.join(repo,'poc'))
    const keys = path.join(home,'.config/redub/keys.env')
    fs.mkdirSync(path.dirname(keys),{recursive:true})
    fs.writeFileSync(keys,'OPENROUTER_API_KEY=sk-or-TEST\n'); fs.chmodSync(keys,0o644)
    for (const f of ['th_TH-tsync2-medium.onnx','th_TH-tsync2-medium.onnx.json']) {
      fs.mkdirSync(path.join(tmp,'cache'),{recursive:true})
      fs.writeFileSync(path.join(tmp,'cache',f),Buffer.alloc(1024*1024))
    }
    const head = git('rev-parse','--short','HEAD')
    answer = {protocol:1,service:'9.9.9',root:path.join(repo,'poc'),pid:4242,commit:head}
    r = await run(['status'])
    assert.equal(r.code,0,r.err)
    for (const s of ['9.9.9',path.join(repo,'poc'),'4242',head,'dev.redub.service','launchd','loaded',
      path.join(tmp,'data'),path.join(tmp,'cache'),keys,'piper: ready (2 MB)','whisper: not installed']) assert(r.out.includes(s),s+'\n'+r.out)
    assert.match(r.out,/chmod 600/)
    // an adopted unit says where things are, not the shell
    assert(!(await run(['status'],{REDUB_CACHE:path.join(tmp,'shell-cache')})).out.includes('shell-cache'))
    assert(!(r.out+r.err).includes('sk-or-TEST'))
    assert(!r.out.includes('restart'),r.out)
    // a folder is only marked when it is not the default one
    assert(!/new name/.test(r.out),r.out)
    fs.chmodSync(keys,0o600)
    assert(!(await run(['status'])).out.includes('chmod 600'))

    // code changed since the service started
    // git's empty tree: it differs from HEAD also in a repository with one commit
    answer.commit = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
    assert.match((await run(['status'])).out,/\.\/redub restart/)
    assert.match((await run(['status'],{LANG:'th_TH.UTF-8'})).out,/\.\/redub restart/)
    assert.match((await run(['status'],{REDUB_LANG:'th'})).out,/[\u0E00-\u0E7F]/)
    assert(!/[\u0E00-\u0E7F]/.test((await run(['status'],{REDUB_LANG:'en',LANG:'th_TH.UTF-8'})).out))
    answer.commit = '--output=x'
    assert.equal((await run(['status'])).code,0)

    // a unit of another checkout: reported, and the unit's env is not used
    answer = null
    unit(path.join(tmp,'other/poc'))
    r = await run(['status'])
    assert.equal(r.code,0,r.err)
    assert.match(r.out,/isn't this checkout's/)

    // the legacy sabai folder is marked as old
    fs.rmSync(path.join(agents,'dev.redub.service.plist'))
    const old = path.join(tmp,'oldhome')
    fs.mkdirSync(path.join(old,'.local/share/sabai'),{recursive:true})
    const legacy = sink()
    await main(['status'],{env:{...env,REDUB_DATA:''},home:old,stdin:new PassThrough(),stdout:legacy,stderr:sink()})
    assert.match(legacy.text,/data.*\.local\/share\/sabai.*old/i)

    // systemd without a user bus
    const bus = path.join(tmp,'bus'); fs.mkdirSync(bus)
    fs.writeFileSync(path.join(bus,'systemctl'),'#!/bin/bash\necho "Failed to connect to user scope bus" >&2\nexit 1\n',{mode:0o755})
    r = await run(['status'],{REDUB_PLATFORM:'linux',PATH:bus+path.delimiter+env.PATH})
    assert.equal(r.code,1)
    assert.match(r.err,/systemctl --user/)

    // a fresh clone, under a path with a space, without node_modules
    for (const f of fs.readdirSync(fake)) fs.rmSync(path.join(fake,f))
    const clone = path.join(tmp,'My Repo')
    execFileSync('git',['clone','-q','--no-hardlinks',repo,clone])
    for (const f of git('ls-files','-mo','--exclude-standard','--','redub','poc/*.cjs','poc/cli').split('\n').filter(Boolean)) {
      fs.mkdirSync(path.dirname(path.join(clone,f)),{recursive:true})
      fs.copyFileSync(path.join(repo,f),path.join(clone,f))
    }
    assert(!fs.existsSync(path.join(clone,'poc/node_modules')))
    assert(fs.statSync(path.join(repo,'redub')).mode & 0o100,'./redub is executable')
    const cloned = execFileSync('bash',[path.join(clone,'redub'),'status'],{env,encoding:'utf8',cwd:tmp})
    assert.match(cloned,/not running/i)

    // closed stdout pipe: EPIPE is dropped, other stream errors still throw
    const {spawn} = require('node:child_process')
    const closed = await new Promise((resolve,reject)=>{
      const child = spawn(path.join(repo,'redub'),['status'],{env,stdio:['ignore','pipe','pipe']})
      let err = ''
      child.stdout.destroy()
      child.stderr.on('data',c=>err+=c)
      child.on('error',reject)
      child.on('close',(code,sig)=>resolve({code,sig,err}))
    })
    assert.equal(closed.code,0,closed.err)
    assert.equal(closed.sig,null)
    assert.equal(closed.err,'')
    // work after the failed write still runs, and its exit code survives
    const marker = path.join(tmp,'after-pipe')
    const script = `
      const {quietPipe} = require(${JSON.stringify(path.join(__dirname,'cli.cjs'))})
      quietPipe(process.stdout); quietPipe(process.stderr)
      process.stdin.once('data',async()=>{
        console.log('one'); console.error('two')
        await new Promise(r=>setTimeout(r,100))
        console.log('three')
        require('node:fs').writeFileSync(${JSON.stringify(marker)},'done')
        process.exitCode = 3
        process.stdin.destroy()
      })`
    const after = await new Promise((resolve,reject)=>{
      const child = spawn(process.execPath,['-e',script],{env,stdio:['pipe','pipe','pipe']})
      child.stdout.destroy(); child.stderr.destroy()
      child.on('error',reject)
      child.on('close',resolve)
      setTimeout(()=>child.stdin.write('go'),100)
    })
    assert.equal(after,3)
    assert.equal(fs.readFileSync(marker,'utf8'),'done')
    const {quietPipe} = require('./cli.cjs')
    const pipe = new PassThrough()
    quietPipe(pipe)
    assert.throws(()=>pipe.emit('error',Object.assign(Error('disk full'),{code:'ENOSPC'})),{code:'ENOSPC'})
  } finally {
    service.closeAllConnections(); service.close()
  }
}

// add / remove: a fake model server, the fake uv, and a home of their own
async function modelTests() {
  const {main} = require('./cli.cjs')
  const features = require('./features.cjs')
  const home = path.join(tmp,'mhome'), cache = path.join(tmp,'mcache')
  const hit = []
  let mode = 'ok'
  const models = http.createServer((req,res)=>{
    hit.push(req.url)
    if (mode==='404') return res.writeHead(404).end('no')
    if (mode==='cut' && req.url.endsWith('.onnx')) {
      res.writeHead(200,{'content-length':'1000'})
      return res.write('half',()=>setTimeout(()=>res.socket.destroy(),20))
    }
    res.end('model '+req.url)
  })
  await new Promise(r=>models.listen(0,'127.0.0.1',r))
  const env = {PATH:process.env.PATH,HOME:home,REDUB_CACHE:cache,REDUB_DATA:path.join(tmp,'data'),REDUB_FAKE_DIR:fake,
    REDUB_FAKE_LOG:process.env.REDUB_FAKE_LOG,REDUB_PLATFORM:'darwin',REDUB_PORT:'1',LANG:'en_US.UTF-8',
    REDUB_MODELS_URL:'http://127.0.0.1:'+models.address().port,TORCH_HOME:path.join(tmp,'inherited-torch')}
  const run = async(argv,extra,input=new PassThrough())=>{
    const stdout = sink(), stderr = sink()
    const code = await main(argv,{env:{...env,...extra},home,stdin:input,stdout,stderr})
    return {code,out:stdout.text,err:stderr.text}
  }
  const ready = (id,dir=cache)=>features.ready(id,{REDUB_CACHE:dir},home)
  const all = ()=>fs.existsSync(cache) ? fs.readdirSync(cache,{recursive:true}).map(String) : []
  const log = ()=>fs.existsSync(env.REDUB_FAKE_LOG) ? fs.readFileSync(env.REDUB_FAKE_LOG,'utf8') : ''
  try {
    fs.mkdirSync(home,{recursive:true})
    for (const argv of [['add'],['add','piper','nllb','--yes'],['remove'],['remove','piper','x','--yes'],
      ['status','--piper'],['add','piper','--piper','no','--yes']]) {
      const r = await run(argv)
      assert.equal(r.code,2,argv.join(' '))
      assert(r.err.includes('./redub <command>'),r.err)
    }
    for (const cmd of ['add','remove']) {
      const r = await run([cmd,'bogus','--yes'])
      assert.equal(r.code,2)
      assert(r.err.includes('piper, nllb, demucs, whisper'),r.err)
    }

    // not a terminal and no --yes
    let r = await run(['add','piper'])
    assert.equal(r.code,1)
    assert(r.out.includes('--yes'),r.out)
    for (const s of ['Piper (backup voice)','Backup voice','61 MB',cache]) assert(r.out.includes(s),s+'\n'+r.out)
    assert.deepEqual(all(),[])
    assert.deepEqual(hit,[])

    // the connection drops in the middle of a file, then a good run
    mode = 'cut'
    r = await run(['add','piper','--yes'])
    assert.equal(r.code,1,r.out)
    assert(r.err.includes('th_TH-tsync2-medium.onnx'),r.err)
    assert(!ready('piper'))
    assert(!all().some(f=>f.endsWith('.part')||f.endsWith('.onnx')),all().join())
    mode = '404'
    r = await run(['add','piper','--yes'])
    assert.equal(r.code,1)
    assert.match(r.err,/HTTP 404/)
    assert.deepEqual(all(),[])
    mode = 'ok'
    r = await run(['add','piper','--yes'])
    assert.equal(r.code,0,r.err)
    assert(ready('piper'))
    assert.equal(fs.readFileSync(path.join(cache,'th_TH-tsync2-medium.onnx'),'utf8'),'model /piper/th_TH-tsync2-medium.onnx')

    // already there: no question, no request
    hit.length = 0
    r = await run(['add','piper'])
    assert.equal(r.code,0,r.err)
    assert.match(r.out,/already/i)
    assert(!r.out.includes('--yes'))
    assert.deepEqual(hit,[])

    // only the missing or empty file is fetched
    fs.writeFileSync(path.join(cache,'th_TH-tsync2-medium.onnx.json'),'')
    assert.equal((await run(['add','piper','--yes'])).code,0)
    assert.deepEqual(hit,['/piper/th_TH-tsync2-medium.onnx.json'])

    hit.length = 0
    assert.equal((await run(['add','nllb','--yes'])).code,0)
    assert(hit.includes('/nllb/config.json'),hit.join())
    assert(ready('nllb') && !ready('whisper'))

    // demucs: warmed by uv, into <cache>/torch whatever TORCH_HOME was
    fs.writeFileSync(path.join(fake,'uv.sh'),'pwd > "$REDUB_FAKE_DIR/uv.cwd"\n')
    r = await run(['add','demucs','--yes'])
    assert.equal(r.code,1,'warm that leaves no weights')
    assert(r.err.includes('demucs'),r.err)
    assert(r.out.includes('1000 MB') && r.out.includes('uv cache'),r.out)
    fs.writeFileSync(path.join(fake,'uv.sh'),'pwd > "$REDUB_FAKE_DIR/uv.cwd"\nmkdir -p "$TORCH_HOME/hub/checkpoints"\necho w > "$TORCH_HOME/hub/checkpoints/955717e8-x.th"\n')
    r = await run(['add','demucs','--yes'])
    assert.equal(r.code,0,r.err)
    assert(ready('demucs'))
    assert(!fs.existsSync(env.TORCH_HOME))
    assert(log().includes('uv run separate.py --warm\n'),log())
    assert.equal(fs.realpathSync(fs.readFileSync(path.join(fake,'uv.cwd'),'utf8').trim()),path.join(repo,'poc'))
    assert.equal((await run(['remove','demucs','--yes'])).code,0)
    assert(!fs.existsSync(path.join(cache,'torch')),'empty folders go too')
    assert(fs.existsSync(cache))

    // remove: its files and .part files only
    fs.writeFileSync(path.join(cache,'other.bin'),'keep')
    fs.writeFileSync(path.join(cache,'th_TH-tsync2-medium.onnx.part'),'x')
    r = await run(['remove','piper'])
    assert.equal(r.code,1)
    assert(r.out.includes('--yes') && ready('piper'))
    r = await run(['remove','piper','--yes'])
    assert.equal(r.code,0,r.err)
    assert(!ready('piper'))
    assert(!all().some(f=>f.startsWith('th_TH')),all().join())
    assert(fs.existsSync(path.join(cache,'other.bin')) && ready('nllb'))
    assert(r.out.includes('uv cache prune'),r.out)
    assert(!/^uv .*cache/m.test(log()),log())
    r = await run(['remove','piper'])
    assert.equal(r.code,0)
    assert.match(r.out,/not installed/i)
    assert.equal((await run(['remove','nllb','--yes'])).code,0)
    assert(!fs.existsSync(path.join(cache,'nllb')) && fs.existsSync(cache))

    // an adopted unit without REDUB_CACHE: the service's default folder, not the shell's
    const agents = path.join(home,'Library/LaunchAgents')
    fs.mkdirSync(agents,{recursive:true})
    fs.writeFileSync(path.join(agents,'dev.redub.service.plist'),'plist')
    fs.writeFileSync(path.join(fake,'plutil.-convert.out'),JSON.stringify({Label:'dev.redub.service',
      ProgramArguments:['node','service.cjs'],WorkingDirectory:path.join(repo,'poc'),EnvironmentVariables:{REDUB_PORT:'1'}}))
    const shell = path.join(tmp,'shell-cache')
    r = await run(['add','piper','--yes'],{REDUB_CACHE:shell})
    assert.equal(r.code,0,r.err)
    assert(ready('piper',path.join(home,'.cache/redub')))
    assert(!fs.existsSync(shell))
  } finally {
    models.closeAllConnections(); models.close()
  }
}

// install, end to end: a checkout of its own in tmp, a fake service on 18000, and only fake commands
async function installTests() {
  const {main} = require('./cli.cjs')
  const features = require('./features.cjs')
  const units = require('./cli/units.cjs')
  const cliBin = path.join(__dirname,'fixtures/cli-bin')
  const script = (dir,name,body='exit 0\n')=>{
    fs.mkdirSync(dir,{recursive:true})
    fs.writeFileSync(path.join(dir,name),'#!/bin/bash\n'+body,{mode:0o755})
    return path.join(dir,name)
  }
  const bin = path.join(tmp,'ibin')
  script(bin,'ffmpeg')
  const chrome = script(bin,'chrome')
  const PATH = [cliBin,bin,'/usr/bin','/bin'].join(':'), noFfmpeg = [cliBin,'/usr/bin','/bin'].join(':')
  const which = (name,dirs)=>dirs.split(':').map(d=>path.join(d,name)).find(f=>fs.existsSync(f))
  // safety: every command install runs is a fake, so nothing real is loaded or restarted
  for (const cmd of ['launchctl','systemctl','plutil','npm','uv','pgrep']) assert.equal(which(cmd,PATH),path.join(cliBin,cmd),cmd)
  assert.equal(which('ffmpeg',noFfmpeg),undefined)
  const log = process.env.REDUB_FAKE_LOG
  const read = f=>fs.existsSync(f) ? fs.readFileSync(f,'utf8') : ''

  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmp,'check out ')))
  const poc = path.join(root,'poc')
  fs.mkdirSync(poc)
  fs.copyFileSync(path.join(__dirname,'package-lock.json'),path.join(poc,'package-lock.json'))

  // answers once launchctl bootstrap / systemctl enable has run ('loaded'), always, or never
  let mode, asked, jobs
  const service = http.createServer((req,res)=>{
    let body=''; req.on('data',c=>body+=c); req.on('end',()=>{
      const {action} = JSON.parse(body||'{}')
      asked.push(action)
      const up = mode==='always' || (mode==='loaded' && /^(launchctl bootstrap|systemctl --user enable --now) /m.test(read(log)))
      if (!up) return res.writeHead(403).end()
      res.end(JSON.stringify(action==='queue' ? {jobs,background:[]} : {protocol:1,root:poc,pid:4343}))
    })
  })
  await new Promise((resolve,reject)=>service.once('error',reject).listen(18000,'127.0.0.1',resolve))
  const hit = []
  const models = http.createServer((req,res)=>{hit.push(req.url); res.end('model '+req.url)})
  await new Promise(r=>models.listen(0,'127.0.0.1',r))

  let n = 0
  const fresh = ()=>{
    const home = path.join(tmp,'ihome'+(++n))
    fs.mkdirSync(home)
    for (const f of fs.readdirSync(fake)) fs.rmSync(path.join(fake,f))
    fs.rmSync(log,{force:true})
    mode = 'loaded'; asked = []; jobs = []; hit.length = 0
    return home
  }
  const install = async(home,flags=[],extra={})=>{
    assert(home.startsWith(tmp+path.sep) && home!==os.userInfo().homedir,'HOME must be tmp: '+home)
    const env = {PATH,HOME:home,REDUB_CACHE:path.join(home,'cache'),REDUB_DATA:path.join(home,'data'),REDUB_FAKE_DIR:fake,
      REDUB_FAKE_LOG:log,REDUB_PLATFORM:'darwin',REDUB_PORT:'18000',REDUB_RESTART_WAIT_MS:'2000',LANG:'en_US.UTF-8',CHROME:chrome,
      REDUB_MODELS_URL:'http://127.0.0.1:'+models.address().port,...extra}
    assert.notEqual(env.REDUB_PORT,'17342')
    const stdout = sink(), stderr = sink()
    const code = await main(['install',...flags],{env,home,root,stdin:new PassThrough(),stdout,stderr})
    return {code,out:stdout.text,err:stderr.text,log:read(log)}
  }
  const uid = process.getuid()
  const keysOf = home=>path.join(home,'.config/redub/keys.env')
  const piperIn = dir=>features.ready('piper',{REDUB_CACHE:dir},'/nonexistent')
  const before = (text,a,b)=>{
    assert(text.includes(a) && text.includes(b),text)
    assert(text.indexOf(a)<text.indexOf(b),`${a} before ${b}\n${text}`)
  }
  // an installed agent of this checkout; launchctl print says it is loaded
  const agent = (home,data={})=>{
    const file = units.unitPath('darwin',home)
    fs.mkdirSync(path.dirname(file),{recursive:true})
    fs.writeFileSync(file,'old plist')
    const logFile = path.join(home,'Library/Logs/redub/service.log')
    const plist = {Label:'dev.redub.service',ProgramArguments:[process.execPath,'service.cjs'],WorkingDirectory:poc,RunAtLoad:true,
      KeepAlive:{SuccessfulExit:false},ThrottleInterval:5,StandardOutPath:logFile,StandardErrorPath:logFile,
      EnvironmentVariables:{PATH:'/usr/bin:/bin',CHROME:chrome,REDUB_PORT:'18000'},...data}
    fs.writeFileSync(path.join(fake,'plutil.-convert.out'),JSON.stringify(plist))
    fs.writeFileSync(path.join(fake,'launchctl.print.out'),'\tpid = 4343\n')
    return file
  }

  try {
    // nothing installed (darwin): npm ci, then the agent; a log folder; an empty keys file
    let home = fresh()
    fs.writeFileSync(path.join(fake,'npm.sh'),'pwd > "$REDUB_FAKE_DIR/npm.cwd"\n')
    let r = await install(home)
    assert.equal(r.code,0,r.out+r.err)
    const plist = units.unitPath('darwin',home)
    assert.equal(fs.statSync(plist).mode & 0o777,0o644)
    assert(read(plist).includes(`<string>${poc}</string>`),read(plist))
    assert(read(plist).includes(chrome))
    before(r.log,'npm ci --ignore-scripts --omit=dev\n',`launchctl bootstrap gui/${uid} ${plist}\n`)
    assert.equal(fs.realpathSync(read(path.join(fake,'npm.cwd')).trim()),poc)
    assert(fs.statSync(path.join(home,'Library/Logs/redub')).isDirectory())
    const keys = fs.statSync(keysOf(home))
    assert.equal(keys.mode & 0o777,0o600)
    assert.equal(keys.size,0)
    for (const s of [path.join(poc,'extension'),'chrome://extensions',keysOf(home),'OPENROUTER_API_KEY','./redub add']) assert(r.out.includes(s),s+'\n'+r.out)
    assert(!r.out.includes('loginctl'))
    // the shell's REDUB_* went into the unit, and status (adopting it) reads them back from there
    const cacheDir = path.join(home,'cache')
    for (const s of ['<key>REDUB_PORT</key><string>18000</string>',`<key>REDUB_CACHE</key><string>${cacheDir}</string>`])
      assert(read(plist).includes(s),s+'\n'+read(plist))
    const plistEnv = Object.fromEntries([...read(plist).matchAll(/<key>(\w+)<\/key><string>([^<]*)<\/string>/g)].map(m=>[m[1],m[2]]))
    fs.writeFileSync(path.join(fake,'plutil.-convert.out'),JSON.stringify({Label:'dev.redub.service',ProgramArguments:[process.execPath,'service.cjs'],
      WorkingDirectory:poc,EnvironmentVariables:{REDUB_PORT:plistEnv.REDUB_PORT,REDUB_CACHE:plistEnv.REDUB_CACHE}}))
    asked = []
    const statusOut = sink()
    assert.equal(await main(['status'],{env:{PATH,HOME:home,REDUB_FAKE_DIR:fake,REDUB_FAKE_LOG:log,REDUB_PLATFORM:'darwin',
      REDUB_PORT:'1',REDUB_CACHE:path.join(tmp,'shell-other'),LANG:'en_US.UTF-8'},home,root,stdin:new PassThrough(),stdout:statusOut,stderr:sink()}),0)
    assert(asked.includes('hello'),'status asks on the unit\'s port')
    assert(statusOut.text.includes(`cache: ${cacheDir}`) && !statusOut.text.includes('shell-other'),statusOut.text)

    // the same on Linux: daemon-reload, then enable --now
    home = fresh()
    r = await install(home,[],{REDUB_PLATFORM:'linux'})
    assert.equal(r.code,0,r.out+r.err)
    const unit = units.unitPath('linux',home)
    assert(read(unit).includes(`WorkingDirectory=${poc}`),read(unit))
    before(r.log,'npm ci --ignore-scripts --omit=dev\n','systemctl --user daemon-reload\n')
    before(r.log,'systemctl --user daemon-reload\n','systemctl --user enable --now redub.service\n')
    assert(!fs.existsSync(path.join(home,'Library')))
    assert.equal(fs.statSync(keysOf(home)).mode & 0o777,0o600)
    assert(r.out.includes('loginctl enable-linger'),r.out)
    for (const s of ['Environment="REDUB_PORT=18000"',`Environment="REDUB_CACHE=${path.join(home,'cache')}"`]) assert(read(unit).includes(s),s+'\n'+read(unit))

    // the service never answers: 1, with where to look, and never "running"
    home = fresh()
    mode = 'never'
    r = await install(home)
    assert.equal(r.code,1)
    assert(r.out.includes(path.join(home,'Library/Logs/redub/service.log')),r.out)
    assert(!/is running|installed and running/i.test(r.out),r.out)

    // bootstrap fails with 5 twice (an earlier bootout still finishing), then works
    home = fresh()
    fs.writeFileSync(path.join(fake,'launchctl.bootstrap.codes'),'5\n5\n')
    r = await install(home)
    assert.equal(r.code,0,r.out+r.err)
    assert.equal(r.log.match(/^launchctl bootstrap /gm).length,3,r.log)

    // keys.env already there: not opened
    home = fresh()
    fs.mkdirSync(path.dirname(keysOf(home)),{recursive:true})
    fs.writeFileSync(keysOf(home),'X=1\n',{mode:0o640}); fs.chmodSync(keysOf(home),0o640)
    r = await install(home)
    assert.equal(r.code,0,r.out+r.err)
    assert.equal(read(keysOf(home)),'X=1\n')
    assert(!r.out.includes('OPENROUTER_API_KEY'),r.out)
    assert.equal(fs.statSync(keysOf(home)).mode & 0o777,0o640)

    // node_modules matches the lockfile (the hidden lockfile has no "" entry): no npm ci
    home = fresh()
    const lock = JSON.parse(read(path.join(poc,'package-lock.json')))
    const {['']:top,...rest} = lock.packages
    assert(top,'the lockfile has a "" entry')
    fs.mkdirSync(path.join(poc,'node_modules'))
    fs.writeFileSync(path.join(poc,'node_modules/.package-lock.json'),JSON.stringify({name:'x',lockfileVersion:3,packages:Object.fromEntries(Object.entries(rest).filter(([,entry]) => !entry.dev))}))
    r = await install(home)
    fs.rmSync(path.join(poc,'node_modules'),{recursive:true})
    assert.equal(r.code,0,r.out+r.err)
    assert(!r.log.includes('npm'),r.log)

    // npm ci fails: no unit
    home = fresh()
    fs.writeFileSync(path.join(fake,'npm.ci.code'),'1')
    r = await install(home)
    assert.equal(r.code,1)
    assert(!fs.existsSync(units.unitPath('darwin',home)))
    assert(!r.log.includes('launchctl bootstrap'))

    // Piper: no answer is no; --piper=no is no; ready is not asked
    home = fresh()
    r = await install(home)
    assert(r.out.includes('Pass --piper=yes') && r.out.includes('Piper (backup voice)') && r.out.includes('61 MB'),r.out)
    assert(r.out.includes('./redub add piper'),r.out)
    assert.deepEqual(hit,[])
    home = fresh()
    r = await install(home,['--piper=no'])
    assert.equal(r.code,0,r.out+r.err)
    assert.deepEqual(hit,[])
    assert(!piperIn(path.join(home,'cache')))
    home = fresh()
    r = await install(home,['--piper=yes'],{REDUB_CACHE:path.join(home,'shell cache')})
    assert.equal(r.code,0,r.out+r.err)
    assert(piperIn(path.join(home,'shell cache')),'Piper goes where the new unit says the cache is')
    assert(read(units.unitPath('darwin',home)).includes(`<key>REDUB_CACHE</key><string>${path.join(home,'shell cache')}</string>`))
    home = fresh()
    for (const f of features.filesOf('piper',{REDUB_CACHE:path.join(home,'cache')},home)) {
      fs.mkdirSync(path.dirname(f),{recursive:true}); fs.writeFileSync(f,'x')
    }
    r = await install(home)
    assert.equal(r.code,0,r.out+r.err)
    assert(!r.out.includes('--piper') && !r.out.includes('Piper (backup voice)'),r.out)

    // ffmpeg missing: what to run, and nothing done
    home = fresh()
    r = await install(home,[],{PATH:noFfmpeg})
    assert.equal(r.code,1)
    assert(r.out.includes('ffmpeg') && r.out.includes('brew install node uv ffmpeg'),r.out)
    assert(!fs.existsSync(units.unitPath('darwin',home)))
    assert(!r.log.includes('npm'),r.log)
    assert(!fs.existsSync(keysOf(home)))
    const apt = path.join(tmp,'apt'); script(apt,'apt-get')
    r = await install(fresh(),[],{PATH:noFfmpeg+':'+apt,REDUB_PLATFORM:'linux'})
    assert.equal(r.code,1)
    assert(r.out.includes('sudo apt-get install nodejs npm ffmpeg') && r.out.includes('curl -LsSf https://astral.sh/uv/install.sh | sh'),r.out)

    // two Chromes, CHROME unset: the first is used, and how to change it is said
    home = fresh()
    const google = script(path.join(tmp,'gc'),'google-chrome')
    const playwright = script(path.join(home,'.cache/ms-playwright/chromium-1200/chrome-linux'),'chrome')
    r = await install(home,[],{REDUB_PLATFORM:'linux',CHROME:'',PATH:PATH+':'+path.dirname(google)})
    assert.equal(r.code,0,r.out+r.err)
    for (const s of [google,playwright,'CHROME=… ./redub install --replace-unit']) assert(r.out.includes(s),s+'\n'+r.out)
    assert(read(units.unitPath('linux',home)).includes(`Environment="CHROME=${google}"`))
    // no Chrome: a warning, no CHROME in the unit, and the rest still installed
    home = fresh()
    r = await install(home,[],{REDUB_PLATFORM:'linux',CHROME:''})
    assert.equal(r.code,0,r.out+r.err)
    assert.match(r.out,/Chrome/)
    assert(!read(units.unitPath('linux',home)).includes('CHROME'))

    // adopt, nothing to change: asked on the unit's port (18000), not the shell's; nothing reloaded
    home = fresh()
    let file = agent(home)
    fs.mkdirSync(path.dirname(keysOf(home)),{recursive:true})
    fs.writeFileSync(keysOf(home),'OPENROUTER_API_KEY=sk-or-TEST\n',{mode:0o600})
    mode = 'always'
    r = await install(home,[],{REDUB_PORT:'1'})
    assert.equal(r.code,0,r.out+r.err)
    assert(asked.includes('hello'),asked.join())
    assert.equal(read(file),'old plist')
    assert(!/bootstrap|bootout|restart/.test(r.log),r.log)
    assert.match(r.out,/already/i)
    // an existing unit: the extension is likely loaded already; a keys file with something in it needs no hint
    assert(r.out.includes('press reload') && !r.out.includes('turn on Developer mode'),r.out)
    assert(!r.out.includes('OPENROUTER_API_KEY'),r.out)

    // adopt, a field differs; no terminal, no --replace-unit: the file stays, the flag is named
    home = fresh()
    file = agent(home,{RunAtLoad:undefined})
    mode = 'always'
    r = await install(home,[],{REDUB_PORT:'1'})
    assert.equal(r.code,0,r.out+r.err)
    assert.equal(read(file),'old plist')
    assert(r.out.includes('+ RunAtLoad true') && r.out.includes('--replace-unit'),r.out)
    assert(!/bootstrap|bootout/.test(r.log),r.log)
    // ... with --piper=yes only: the unit stays, Piper is added
    home = fresh()
    file = agent(home,{RunAtLoad:undefined})
    mode = 'always'
    r = await install(home,['--piper=yes'],{REDUB_PORT:'1'})
    assert.equal(r.code,0,r.out+r.err)
    assert.equal(read(file),'old plist')
    assert(piperIn(path.join(home,'.cache/redub')),'the unit has no REDUB_CACHE: the default cache')
    // ... with --replace-unit while a job runs: the unit stays
    home = fresh()
    file = agent(home,{RunAtLoad:undefined})
    mode = 'always'; jobs = [{id:'v1',stage:'translate'}]
    r = await install(home,['--replace-unit'],{REDUB_PORT:'1'})
    assert.equal(read(file),'old plist')
    assert(r.out.includes('v1 translate'),r.out)
    assert(!/bootstrap|bootout|npm/.test(r.log),r.log)
    // ... with --replace-unit: written, booted out, bootstrapped, asked again; the model server untouched
    home = fresh()
    file = agent(home,{RunAtLoad:undefined})
    r = await install(home,['--replace-unit'],{REDUB_PORT:'1'})
    assert.equal(r.code,0,r.out+r.err)
    assert(read(file).includes('<key>RunAtLoad</key><true/>') && read(file).includes('<key>ThrottleInterval</key><integer>5</integer>'),read(file))
    before(r.log,`launchctl bootout gui/${uid}/dev.redub.service\n`,`launchctl bootstrap gui/${uid} ${file}\n`)
    assert.deepEqual(hit,[])

    // adopt, nothing to change but not loaded: loaded, then asked until it answers
    const unloaded = data=>{
      const file = agent(home,data)
      fs.writeFileSync(path.join(fake,'launchctl.print.code'),'113')
      return file
    }
    home = fresh()
    file = unloaded()
    r = await install(home)
    assert.equal(r.code,0,r.out+r.err)
    assert(r.log.includes(`launchctl bootstrap gui/${uid} ${file}\n`),r.log)
    assert.match(r.out,/it answers/)
    assert.equal(read(file),'old plist')
    // ... it never answers: 1, with the log
    home = fresh()
    file = unloaded()
    mode = 'never'
    r = await install(home)
    assert.equal(r.code,1,r.out)
    assert(r.log.includes('launchctl bootstrap ') && r.out.includes(path.join(home,'Library/Logs/redub/service.log')),r.out)
    // ... a declined diff still leaves the unit that is there running
    home = fresh()
    file = unloaded({RunAtLoad:undefined})
    r = await install(home)
    assert.equal(r.code,0,r.out+r.err)
    assert.equal(read(file),'old plist')
    assert(r.log.includes(`launchctl bootstrap gui/${uid} ${file}\n`),r.log)
    // ... loaded but silent: not loaded again, 1 with the log
    home = fresh()
    file = agent(home)
    mode = 'never'
    r = await install(home)
    assert.equal(r.code,1,r.out)
    assert(!r.log.includes('bootstrap') && r.out.includes(path.join(home,'Library/Logs/redub/service.log')),r.out+r.log)
    // Linux, stopped: enable --now again
    home = fresh()
    const sbin = path.join(home,'sbin'), sunit = units.unitPath('linux',home)
    fs.mkdirSync(path.dirname(sunit),{recursive:true}); fs.writeFileSync(sunit,'[Service]\n')
    script(sbin,'systemctl',`echo "systemctl $*" >> "$REDUB_FAKE_LOG"
case "$2" in
list-unit-files) echo "redub.service disabled" ;;
show) printf 'FragmentPath=%s\\nWorkingDirectory=%s\\nEnvironment="REDUB_PORT=18000"\\nActiveState=inactive\\n' "${sunit}" "${poc}" ;;
esac
`)
    r = await install(home,[],{REDUB_PLATFORM:'linux',PATH:sbin+':'+PATH})
    assert.equal(r.code,0,r.out+r.err)
    assert(r.log.includes('systemctl --user enable --now redub.service\n'),r.log)

    // create, the load fails: the unit file stays and that is said; the next install loads it
    home = fresh()
    fs.writeFileSync(path.join(fake,'launchctl.bootstrap.code'),'1')
    r = await install(home)
    file = units.unitPath('darwin',home)
    assert.equal(r.code,1)
    assert(fs.existsSync(file) && r.out.includes(`left at ${file}`),r.out)
    fs.rmSync(path.join(fake,'launchctl.bootstrap.code')); fs.rmSync(log)
    agent(home)
    fs.writeFileSync(path.join(fake,'launchctl.print.code'),'113')
    r = await install(home)
    assert.equal(r.code,0,r.out+r.err)
    assert(r.log.includes(`launchctl bootstrap gui/${uid} ${file}\n`),r.log)

    // relative folders from the shell are written absolute: the service runs elsewhere
    home = fresh()
    const cwd = process.cwd()
    process.chdir(home)
    try {
      const here = process.cwd()
      r = await install(home,['--piper=no'],{REDUB_CACHE:'rel cache',REDUB_DATA:'rel-data',REDUB_KEYS:'rel/keys.env',SABAI_LIBRARY:'rel-lib'})
      assert.equal(r.code,0,r.out+r.err)
      const text = read(units.unitPath('darwin',home))
      for (const [key,value] of [['REDUB_CACHE','rel cache'],['REDUB_DATA','rel-data'],['REDUB_KEYS','rel/keys.env'],['SABAI_LIBRARY','rel-lib']])
        assert(text.includes(`<key>${key}</key><string>${path.join(here,value)}</string>`),key+'\n'+text)
      assert(r.out.includes(path.join(here,'rel/keys.env')),r.out)
    } finally {process.chdir(cwd)}

    // another checkout's agent: stop, say why, change nothing
    home = fresh()
    file = agent(home,{WorkingDirectory:path.join(tmp,'elsewhere/poc')})
    r = await install(home,[],{REDUB_PORT:'1'})
    assert.equal(r.code,1)
    assert.match(r.out,/isn't this checkout's/)
    assert.equal(read(file),'old plist')
    assert(!/bootstrap|bootout|npm/.test(r.log),r.log)
    assert(!fs.existsSync(keysOf(home)))
  } finally {
    service.closeAllConnections(); service.close()
    models.closeAllConnections(); models.close()
  }
}

// restart, update, uninstall: a clone of this repo on master, a bare origin of its own, a fake service
async function lifecycleTests() {
  const {main} = require('./cli.cjs')
  const units = require('./cli/units.cjs')
  const cliBin = path.join(__dirname,'fixtures/cli-bin')
  const PATH = [cliBin,path.dirname(process.execPath),'/usr/bin','/bin'].join(':')
  for (const cmd of ['launchctl','systemctl','plutil','npm','uv','pgrep'])
    assert.equal(PATH.split(':').map(d=>path.join(d,cmd)).find(f=>fs.existsSync(f)),path.join(cliBin,cmd),cmd)
  const log = process.env.REDUB_FAKE_LOG
  const read = f=>fs.existsSync(f) ? fs.readFileSync(f,'utf8') : ''
  const base = fs.realpathSync(fs.mkdtempSync(path.join(tmp,'life ')))
  const root = path.join(base,'checkout'), origin = path.join(base,'origin.git'), other = path.join(base,'other')
  const gitEnv = {PATH,HOME:base,GIT_AUTHOR_NAME:'t',GIT_AUTHOR_EMAIL:'t@t',GIT_COMMITTER_NAME:'t',GIT_COMMITTER_EMAIL:'t@t'}
  const git = (dir,...args)=>{
    assert(dir.startsWith(base+path.sep),'git only in tmp: '+dir)
    return execFileSync('git',['-C',dir,...args],{encoding:'utf8',env:gitEnv,stdio:['ignore','pipe','pipe']}).trim()
  }
  const clone = (from,to,...args)=>execFileSync('git',['clone','-q','--no-hardlinks',...args,from,to],{env:gitEnv})
  clone(repo,root)
  git(root,'checkout','-q','-B','master')
  clone(root,origin,'--bare')
  git(root,'remote','set-url','origin',origin)
  git(root,'fetch','-q','origin')
  git(root,'branch','-q','-u','origin/master')
  clone(origin,other)
  const poc = path.join(root,'poc')
  const head = ()=>git(root,'rev-parse','HEAD')
  // a commit that reaches origin only: the next pull brings it
  const publish = file=>{
    git(other,'pull','-q','--ff-only')
    fs.mkdirSync(path.dirname(path.join(other,file)),{recursive:true})
    fs.appendFileSync(path.join(other,file),'\n')
    git(other,'add','-A'); git(other,'commit','-qm','change '+file); git(other,'push','-q','origin','master')
    return git(other,'rev-parse','HEAD')
  }

  // the service: `running` is what hello says until a restart command shows up in the log
  let running, restarts, jobs, background
  const service = http.createServer((req,res)=>{
    let body=''; req.on('data',c=>body+=c); req.on('end',()=>{
      const {action} = JSON.parse(body||'{}')
      if (action==='queue') return res.end(JSON.stringify({jobs,background}))
      const restarted = /^(launchctl kickstart|systemctl --user restart) /m.test(read(log))
      res.end(JSON.stringify(restarted && restarts ? {...running,pid:5001,started:2000,commit:head()} : running))
    })
  })
  await new Promise(r=>service.listen(0,'127.0.0.1',r))
  const port = String(service.address().port)
  assert.notEqual(port,'17342')

  const home = path.join(base,'home'), data = path.join(home,'data'), cache = path.join(home,'cache')
  const library = path.join(data,'library'), keys = path.join(home,'.config/redub/keys.env')
  const plist = units.unitPath('darwin',home), uid = process.getuid()
  // node_modules as npm ci would leave it for the lockfile now in the checkout
  const hidden = path.join(poc,'node_modules/.package-lock.json')
  const installed = ()=>{
    const {['']:project,...packages} = JSON.parse(read(path.join(poc,'package-lock.json'))).packages
    fs.mkdirSync(path.dirname(hidden),{recursive:true})
    fs.writeFileSync(hidden,JSON.stringify({packages:Object.fromEntries(Object.entries(packages).filter(([,entry]) => !entry.dev))}))
  }
  // origin gets a lockfile with one more package
  const publishPackage = name=>{
    git(other,'pull','-q','--ff-only')
    const file = path.join(other,'poc/package-lock.json')
    const lock = JSON.parse(read(file))
    lock.packages['node_modules/'+name] = {version:'1.0.0'}
    fs.writeFileSync(file,JSON.stringify(lock,null,2)+'\n')
    git(other,'commit','-qam','add '+name); git(other,'push','-q','origin','master')
  }
  const fresh = (commit=head())=>{
    installed()
    for (const f of fs.readdirSync(fake)) fs.rmSync(path.join(fake,f))
    fs.rmSync(log,{force:true})
    fs.rmSync(home,{recursive:true,force:true})
    fs.mkdirSync(library,{recursive:true}); fs.writeFileSync(path.join(library,'kept'),'x')
    fs.mkdirSync(path.dirname(keys),{recursive:true}); fs.writeFileSync(keys,'',{mode:0o600})
    fs.mkdirSync(path.dirname(plist),{recursive:true}); fs.writeFileSync(plist,'plist')
    fs.writeFileSync(path.join(fake,'plutil.-convert.out'),JSON.stringify({Label:'dev.redub.service',ProgramArguments:['node','service.cjs'],
      WorkingDirectory:poc,EnvironmentVariables:{REDUB_PORT:port,REDUB_DATA:data,REDUB_CACHE:cache}}))
    fs.writeFileSync(path.join(fake,'launchctl.print.out'),'\tpid = 4343\n')
    running = {protocol:1,root:poc,pid:4343,started:1000,commit}
    if (commit===null) delete running.commit
    restarts = true; jobs = []; background = []
  }
  const run = async(argv,extra)=>{
    const env = {PATH,HOME:home,REDUB_FAKE_DIR:fake,REDUB_FAKE_LOG:log,REDUB_PLATFORM:'darwin',REDUB_PORT:'1',
      REDUB_RESTART_WAIT_MS:'1200',LANG:'en_US.UTF-8',...extra}
    assert(env.HOME.startsWith(base+path.sep) && root.startsWith(base+path.sep))
    const stdout = sink(), stderr = sink()
    const code = await main(argv,{env,home,root,stdin:new PassThrough(),stdout,stderr})
    return {code,out:stdout.text,err:stderr.text,log:read(log)}
  }
  const kick = `launchctl kickstart -k gui/${uid}/dev.redub.service\n`
  const deployed = ()=>JSON.parse(read(path.join(data,'deployed')))

  try {
    // ---- restart
    let r
    for (const [queued,bg,what] of [[[{id:'v1',stage:'translate'}],[],'v1 translate'],
      [[],[{id:'v2',state:'running',phase:'separate'}],'v2 separate']]) {
      fresh(); jobs = queued; background = bg
      r = await run(['restart'])
      assert.equal(r.code,3,r.out+r.err)
      assert(r.out.includes(what) && r.out.includes('--force'),r.out)
      assert(!r.log.includes('kickstart'),r.log)
      // --force=no is not --force
      assert.equal((await run(['restart','--force=no'])).code,3)
    }
    fresh(); jobs = [{id:'v1',stage:'translate'}]
    r = await run(['restart','--force'])
    assert.equal(r.code,0,r.out+r.err)
    assert(r.log.includes(kick),r.log)
    // the same process still answers: not restarted
    fresh(); restarts = false
    r = await run(['restart'])
    assert.equal(r.code,1,r.out)
    assert(r.out.includes(path.join(home,'Library/Logs/redub/service.log')),r.out)
    // kickstart itself fails
    fresh(); fs.writeFileSync(path.join(fake,'launchctl.kickstart.code'),'113')
    r = await run(['restart'])
    assert.equal(r.code,1)
    assert(r.out.includes('kickstart') && r.out.includes('113'),r.out)
    // not our unit: why, and nothing done
    for (const argv of [['restart'],['update'],['uninstall','--yes']]) {
      fresh(); running = {protocol:1,root:path.join(tmp,'elsewhere/poc'),pid:1,started:1}
      const before = head()
      r = await run(argv)
      assert.equal(r.code,1,argv[0])
      assert.match(r.out,/isn't this checkout's/)
      assert(!/kickstart|bootout/.test(r.log),r.log)
      assert(fs.existsSync(plist) && head()===before)
      // nothing installed
      fresh(); fs.rmSync(plist); running = {}
      r = await run(argv,{REDUB_PORT:port})
      assert.equal(r.code,1,argv[0])
      assert(!/kickstart|bootout/.test(r.log),r.log)
    }

    // ---- update
    // another branch; a tracked file edited; an untracked file is fine
    fresh()
    git(root,'checkout','-q','-b','side')
    r = await run(['update'])
    assert.equal(r.code,1,r.out)
    assert(r.out.includes('side') && r.out.includes('master'),r.out)
    git(root,'checkout','-q','master')
    const tracked = path.join(poc,'package.json'), was = read(tracked)
    fs.appendFileSync(tracked,'\n')
    r = await run(['update'])
    assert.equal(r.code,1,r.out)
    assert(r.out.includes('poc/package.json'),r.out)
    fs.writeFileSync(tracked,was)
    fs.writeFileSync(path.join(root,'untracked.txt'),'x')
    r = await run(['update'])
    assert.equal(r.code,0,r.out+r.err)

    // nothing new, the service runs HEAD: no restart; deployed records it, without "extension"
    fresh()
    fs.mkdirSync(data,{recursive:true}); fs.writeFileSync(path.join(data,'deployed'),'{"commit":"x","extension":"0.0.1"}')
    r = await run(['update'])
    assert.equal(r.code,0,r.out+r.err)
    assert(!r.log.includes('kickstart') && !r.log.includes('npm'),r.log)
    assert(!r.out.includes('chrome://extensions'),r.out)
    assert.deepEqual(Object.keys(deployed()).sort(),['at','commit','version'])
    assert.equal(deployed().commit,head())
    assert.equal(deployed().version,JSON.parse(was).version)
    assert(!Number.isNaN(Date.parse(deployed().at)))

    // busy: nothing is pulled
    fresh(); jobs = [{id:'v1',stage:'translate'}]
    let before = head()
    publish('poc/new-service-file')
    r = await run(['update'])
    assert.equal(r.code,3,r.out)
    assert.equal(head(),before)
    // ... --force pulls and restarts, and the new process is on HEAD
    r = await run(['update','--force'])
    assert.equal(r.code,0,r.out+r.err)
    assert.notEqual(head(),before)
    assert(r.log.includes(kick),r.log)
    assert.equal(deployed().commit,head())

    // pulled by hand: the service is behind, so it restarts
    before = head()
    publish('poc/another-service-file'); git(root,'pull','-q','--ff-only')
    fresh(before)
    r = await run(['update'])
    assert.equal(r.code,0,r.out+r.err)
    assert(r.log.includes(kick),r.log)

    // only the extension changed: no restart, say to reload it
    fresh()
    publish('poc/extension/note.txt')
    r = await run(['update'])
    assert.equal(r.code,0,r.out+r.err)
    assert(!r.log.includes('kickstart'),r.log)
    assert(r.out.includes('chrome://extensions'),r.out)

    // a service that says no commit, or one git does not know: restart
    for (const commit of [null,'0123456789012345678901234567890123456789','--output=x']) {
      fresh(commit)
      r = await run(['update'])
      assert.equal(r.code,0,commit+r.out+r.err)
      assert(r.log.includes(kick),r.log)
    }
    // the restarted service is on another commit: 1, and nothing recorded
    fresh(null); restarts = false
    r = await run(['update'])
    assert.equal(r.code,1)
    assert(!fs.existsSync(path.join(data,'deployed')))

    // the lockfile changed: npm ci, then restart
    fresh()
    publish('poc/package-lock.json')
    r = await run(['update'])
    assert.equal(r.code,0,r.out+r.err)
    assert(r.log.indexOf('npm ci --ignore-scripts --omit=dev\n')>=0 && r.log.indexOf('npm ci')<r.log.indexOf('kickstart'),r.log)
    // npm ci fails: 1, no restart
    fresh(); fs.writeFileSync(path.join(fake,'npm.ci.code'),'1')
    publish('poc/package-lock.json')
    r = await run(['update'])
    assert.equal(r.code,1)
    assert(!r.log.includes('kickstart'),r.log)

    // npm ci failed last time (HEAD has moved since): run again, it is retried
    fresh(); fs.writeFileSync(path.join(fake,'npm.ci.code'),'1')
    publishPackage('one')
    assert.equal((await run(['update'])).code,1)
    fs.rmSync(path.join(fake,'npm.ci.code')); fs.rmSync(log)
    r = await run(['update'])
    assert.equal(r.code,0,r.out+r.err)
    assert(r.log.includes('npm ci --ignore-scripts --omit=dev\n'),r.log)
    // dependencies came with a pull by hand
    fresh()
    publishPackage('two'); git(root,'pull','-q','--ff-only')
    r = await run(['update'])
    assert.equal(r.code,0,r.out+r.err)
    assert(r.log.includes('npm ci --ignore-scripts --omit=dev\n'),r.log)

    // the extension came with a pull by hand: said once, from what was last recorded
    fresh()
    assert.equal((await run(['update'])).code,0)
    publish('poc/extension/by-hand.txt'); git(root,'pull','-q','--ff-only')
    r = await run(['update'])
    assert(r.code===0 && r.out.includes('chrome://extensions'),r.out+r.err)
    r = await run(['update'])
    assert(r.code===0 && !r.out.includes('chrome://extensions'),r.out+r.err)
    // ... and, with nothing recorded, from the commit the service runs
    const behind = head()
    publish('poc/extension/by-hand.txt'); git(root,'pull','-q','--ff-only')
    fresh(behind)
    r = await run(['update'])
    assert(r.code===0 && r.out.includes('chrome://extensions'),r.out+r.err)

    // history that cannot be fast-forwarded
    publish('poc/theirs')
    fs.writeFileSync(path.join(root,'mine'),'x'); git(root,'add','mine'); git(root,'commit','-qm','mine')
    fresh(); before = head()
    r = await run(['update'])
    assert.equal(r.code,1)
    assert(r.out.includes('git pull --ff-only'),r.out)
    assert.equal(head(),before)

    // ---- uninstall
    fresh()
    r = await run(['uninstall'])
    assert.equal(r.code,1)
    assert(r.out.includes('--yes') && fs.existsSync(plist),r.out)
    assert(!r.log.includes('bootout'),r.log)
    // bootout of a loaded agent fails: the file stays
    fresh(); fs.writeFileSync(path.join(fake,'launchctl.bootout.code'),'5')
    r = await run(['uninstall','--yes'])
    assert.equal(r.code,1)
    assert(fs.existsSync(plist) && r.out.includes('bootout'),r.out)
    fresh()
    r = await run(['uninstall','--yes'])
    assert.equal(r.code,0,r.out+r.err)
    assert(r.log.includes(`launchctl bootout gui/${uid}/dev.redub.service\n`),r.log)
    assert(!fs.existsSync(plist))
    assert(fs.existsSync(keys) && fs.existsSync(path.join(library,'kept')))
    for (const s of [data,library,keys,cache]) assert(r.out.includes(s),s+'\n'+r.out)

    // the same on Linux, with a systemctl that knows the unit
    const unit = units.unitPath('linux',home), bin = path.join(base,'bin')
    fs.mkdirSync(bin)
    fs.writeFileSync(path.join(bin,'systemctl'),`#!/bin/bash
echo "systemctl $*" >> "$REDUB_FAKE_LOG"
case "$2" in
list-unit-files) echo "redub.service enabled" ;;
show) printf 'FragmentPath=%s\\nWorkingDirectory=%s\\nEnvironment="REDUB_PORT=%s" "REDUB_DATA=%s"\\nMainPID=4343\\nActiveState=active\\n' "${unit}" "${poc}" ${port} "${data}" ;;
esac
`,{mode:0o755})
    const linux = {REDUB_PLATFORM:'linux',PATH:bin+':'+PATH}
    const freshUnit = ()=>{
      fresh(); fs.rmSync(plist)
      fs.mkdirSync(path.dirname(unit),{recursive:true}); fs.writeFileSync(unit,'[Service]\n')
    }
    freshUnit()
    r = await run(['restart'],linux)
    assert.equal(r.code,0,r.out+r.err)
    assert(r.log.includes('systemctl --user restart redub.service\n'),r.log)
    freshUnit()
    r = await run(['uninstall','--yes'],linux)
    assert.equal(r.code,0,r.out+r.err)
    assert(r.log.indexOf('systemctl --user disable --now redub.service\n')>=0,r.log)
    assert(r.log.indexOf('disable --now')<r.log.indexOf('systemctl --user daemon-reload\n'),r.log)
    assert(!fs.existsSync(unit) && fs.existsSync(keys))
  } finally {
    service.closeAllConnections(); service.close()
  }
}

;(async()=>{
  try {
    await new Promise(r=>server.listen(0,'127.0.0.1',r))
    const port = server.address().port
    assert.match(origin,/^chrome-extension:\/\/[a-p]{32}$/)

    reply=json({protocol:1,pid:7})
    assert.deepEqual(await hello(port),{protocol:1,pid:7})
    const [sent]=seen
    assert.deepEqual([sent.method,sent.url,sent.body],['POST','/jobs',{action:'hello'}])
    assert.deepEqual([sent.headers.origin,sent.headers['x-redub'],sent.headers.host],[origin,'1','127.0.0.1:'+port])
    await queue(port)
    assert.deepEqual(seen[1].body,{action:'queue'})
    reply=res=>res.writeHead(403).end()
    assert.equal(await hello(port),null,'403')
    reply=res=>res.end('not json')
    assert.equal(await hello(port),null,'bad body')
    reply=()=>{}
    const t0=Date.now()
    assert.equal(await hello(port),null,'no answer')
    assert(Date.now()-t0>=1900 && Date.now()-t0<4000,'2 s timeout')

    const check = ()=>busy.check({port,pid:99})
    pgrep('123\n',0)
    reply=json({jobs:[{id:'a',stage:'translate'},{id:'r',stage:'ready'},{id:'e',stage:'error'},{id:'q',stage:'queued'}],background:[]})
    assert.deepEqual(await check(),['a translate'],'only running jobs; no child entry when a job is listed')
    reply=json({jobs:[{id:'s',stage:'stopping'}],background:[]})
    assert.deepEqual(await check(),['s stopping'],'stopping counts as work')
    reply=json({jobs:[],background:[{id:'b',state:'running',phase:'separate'},{id:'w',state:'queued'}]})
    assert.deepEqual(await check(),['b separate'])
    reply=json({jobs:[],background:[{id:'b',state:'running'}]})
    assert.deepEqual(await check(),['b running'])
    reply=json({jobs:[],background:[]})
    assert.deepEqual(await check(),['child 123'])
    assert(fs.readFileSync(process.env.REDUB_FAKE_LOG,'utf8').includes('pgrep -P 99\n'))
    pgrep('',1)
    assert.deepEqual(await check(),[])
    // an older service: no background list
    reply=json({jobs:[]})
    assert.deepEqual(await check(),[])
    // run and queue can be replaced
    assert.deepEqual(await busy.check({port,pid:5,run:async(cmd,args)=>({code:0,stdout:args.join(' ')==='-P 5'&&cmd==='pgrep'?'8\n9\n':''}),
      queue:async()=>({jobs:[],background:[]})}),['child 8','child 9'])

    server.closeAllConnections(); await new Promise(r=>server.close(r))
    pgrep('123\n',0)
    assert.equal(await queue(port),null)
    assert.deepEqual(await check(),[],'service does not answer')
    console.log('PASS cli http, busy')
    await cliTests()
    console.log('PASS cli confirm, flags, status, ./redub')
    await modelTests()
    console.log('PASS cli add, remove')
    await installTests()
    console.log('PASS cli install')
    await lifecycleTests()
    console.log('PASS cli restart, update, uninstall')
  } finally {
    server.closeAllConnections(); server.close()
    fs.rmSync(tmp,{recursive:true,force:true})
  }
})().catch(e=>{console.error(e);process.exit(1)})
