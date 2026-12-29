// ./redub <command>. Every command starts from context(): the installed unit, and the env that unit gives the service.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const paths = require('./env.cjs')
const features = require('./features.cjs')
const units = require('./cli/units.cjs')
const models = require('./cli/models.cjs')
const busy = require('./cli/busy.cjs')
const {hello} = require('./cli/http.cjs')
const {confirm} = require('./cli/ask.cjs')
const {isDeepStrictEqual} = require('node:util')
const {msg} = require('./messages.cjs')

const ROOT = fs.realpathSync(path.join(__dirname,'..'))

// flags that mean nothing without one of these values: `--piper no` must not read as a yes
const VALUE_FLAGS = {piper:['yes','no']}

function parseFlags(argv) {
  const words = [], flags = {}
  let bad
  for (const arg of argv) {
    if (!arg.startsWith('--')) {words.push(arg); continue}
    const [name,...value] = arg.slice(2).split('=')
    flags[name] = value.length ? value.join('=') : true
    if (Object.hasOwn(VALUE_FLAGS,name) && !VALUE_FLAGS[name].includes(flags[name])) bad = '--'+name
  }
  const [cmd,...args] = words
  return bad ? {cmd,args,flags,bad} : {cmd,args,flags}
}

const langOf = env=>String(env.REDUB_LANG || env.LC_ALL || env.LC_MESSAGES || env.LANG || '').startsWith('th') ? 'th' : 'en'

const FOLDER_KEY = /^(REDUB|SABAI)_(CACHE|DATA|KEYS|LIBRARY)$/
const absolute = env=>Object.fromEntries(Object.entries(env).map(([k,v])=>[k,v && FOLDER_KEY.test(k) ? path.resolve(v) : v]))

// find → decide → serviceEnv. The service is asked on the port its (single) unit sets, since deciding
// needs its answer; unless the unit is adopted, everything else comes from the shell env.
async function context({env,home,platform,root=ROOT}) {
  const run = (cmd,args)=>units.exec(cmd,args,{env})
  const found = await units.find({platform,home,run})
  const portOf = e=>Number(paths.get('PORT',e)) || 17342
  const answer = await hello(portOf(units.serviceEnv(found.length===1 ? found[0] : null,env)))
  const decision = units.decide(found,{root,hello:answer})
  // a new unit's service does not run in this shell's folder: relative folders are made absolute
  const serviceEnv = decision.action==='create' ? absolute(env) : units.serviceEnv(decision.action==='adopt' ? decision.unit : null,env)
  return {root,platform,home,run,found,decision,hello:answer,env:serviceEnv,port:portOf(serviceEnv)}
}

// Does the code the service would run differ from the commit it started on? The extension is not its code.
async function changedSince({hello:answer,root,run}) {
  if (!/^[0-9a-f]{4,40}$/.test(answer?.commit) || (answer.root && answer.root!==path.join(root,'poc'))) return false
  const {code,stdout} = await run('git',['-C',root,'diff','--name-only',answer.commit,'HEAD','--','poc',':!poc/extension'])
  return code===0 && stdout.trim()!==''
}

// where things are kept: [name, the REDUB_* that moves it, path]
const folders = (env,home)=>[['data','DATA',paths.dataDir(env,home)],['library','LIBRARY',paths.libraryDir(env,home)],
  ['keys','KEYS',paths.keysFile(env,home)],['cache','CACHE',paths.cacheDir(env,home)]]

const unitLine = (lang,u)=>msg(lang,'cli.unit',{name:u.name,kind:u.kind,state:msg(lang,u.loaded ? 'cli.loaded' : 'cli.notLoaded'),
  pid:u.pid ?? '-',file:u.file ?? '-'})

async function status(ctx) {
  const {env,home,hello:answer,found,decision} = ctx
  const t = (key,params)=>msg(ctx.lang,key,params)
  const say = line=>ctx.stdout.write(line+'\n')

  say(answer ? t('cli.running',{version:answer.service ?? '?',root:answer.root ?? '?',pid:answer.pid ?? '?',commit:answer.commit || '?'})
    : t('cli.notRunning'))
  for (const u of found) say(unitLine(ctx.lang,u))
  if (!found.length) say(t('cli.noUnit'))
  if (decision.action==='stop') say(t(`cli.why.${decision.why}`))

  const keys = paths.keysFile(env,home)
  for (const [name,override,dir] of folders(env,home)) {
    // only a folder that is not the default one is marked
    const note = paths.get(override,env) ? t('cli.fromEnv') : dir.split(path.sep).includes('sabai') ? t('cli.oldFolder') : ''
    say(note ? `${name}: ${dir} (${note})` : `${name}: ${dir}`)
  }

  // stat only: what is inside is never read
  let mode
  try {mode = fs.statSync(keys).mode & 0o777} catch {}
  say(mode===undefined ? t('cli.keysNone') : t('cli.keysFound'))
  if (mode!==undefined && mode!==0o600) say(t('cli.keysMode',{mode:mode.toString(8),file:keys}))

  for (const {id} of features.list()) say(features.ready(id,env,home)
    ? t('cli.featureReady',{id,mb:Math.round(features.sizeOf(id,env,home)/1048576)})
    : t('cli.featureMissing',{id}))

  if (await changedSince(ctx)) say(t('cli.needRestart'))
  return 0
}

// ---- install

const executable = file=>{
  try {fs.accessSync(file,fs.constants.X_OK); return path.isAbsolute(file) && fs.statSync(file).isFile()} catch {return false}
}
const which = (name,PATH='')=>PATH.split(path.delimiter).filter(Boolean).map(dir=>path.resolve(dir,name)).find(executable) ?? null
const sleep = ms=>new Promise(r=>setTimeout(r,ms))

const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PLAYWRIGHT_NAMES = ['chrome','Chromium','Google Chrome for Testing']

// Every Chrome/Chromium found, best first. Snap's chromium last: it works badly with Playwright.
function chromes({env,home,platform}) {
  const dir = path.join(home,platform==='darwin' ? 'Library/Caches/ms-playwright' : '.cache/ms-playwright')
  let builds = []
  try {builds = fs.readdirSync(dir).filter(n=>/^chromium-\d+$/.test(n)).sort((a,b)=>b.split('-')[1]-a.split('-')[1])} catch {}
  const playwright = builds.flatMap(build=>{
    let files = []
    try {files = fs.readdirSync(path.join(dir,build),{recursive:true}).map(String).sort()} catch {}
    return files.filter(f=>PLAYWRIGHT_NAMES.includes(path.basename(f))).map(f=>path.join(dir,build,f))
  })
  const list = [env.CHROME || null,platform==='darwin' ? MAC_CHROME : null,
    ...['google-chrome','google-chrome-stable'].map(n=>which(n,env.PATH)),...playwright,
    ...['chromium','chromium-browser'].map(n=>which(n,env.PATH))]
  return [...new Set(list.filter(f=>f && executable(f)))]
}

function installHint(platform,PATH) {
  if (platform==='darwin') return ['brew install node uv ffmpeg']
  const uv = 'curl -LsSf https://astral.sh/uv/install.sh | sh'
  const manager = ['apt-get','dnf'].find(m=>which(m,PATH))
  return manager ? [`sudo ${manager} install nodejs npm ffmpeg`,uv] : [`nodejs npm ffmpeg`,uv]
}

// Preserve the runtime build dependencies when the checkout already has them.
function npmMode(poc) {
  const file = name=>JSON.parse(fs.readFileSync(path.join(poc,name),'utf8')).packages
  try {
    const {['']:project,...locked} = file('package-lock.json')
    const installed = file('node_modules/.package-lock.json')
    const includeDev = Object.keys(project.devDependencies || {}).some(id=>installed['node_modules/'+id])
    const expected = Object.fromEntries(Object.entries(locked).filter(([,entry])=>includeDev || !entry.dev))
    return {includeDev,needed:!isDeepStrictEqual(expected,installed)}
  } catch {return {includeDev:false,needed:true}}
}

const npmNeeded = poc=>npmMode(poc).needed

// hello, once it passes `ok`; null when the time is up
async function answers({port,wait,ok}) {
  const end = Date.now()+wait
  for (;;) {
    const answer = await hello(port)
    if (answer && ok(answer)) return answer
    if (Date.now()+500>end) return null
    await sleep(500)
  }
}

const waitMs = env=>Number(env.REDUB_RESTART_WAIT_MS) || 20000
const logOf = (platform,home)=>platform==='darwin' ? path.join(home,'Library/Logs/redub/service.log') : 'journalctl --user -u redub.service'

// what the running service is doing; --force says go ahead anyway
const work = async({flags,port,hello:answer,decision,run})=>flags.force===true ? []
  : busy.check({port,pid:answer?.pid ?? decision.unit?.pid ?? null,run})

async function npmCi({root,shellEnv,lang,stdout}) {
  const dir = path.join(root,'poc')
  stdout.write(msg(lang,'cli.npmCi',{dir})+'\n')
  const dev = npmMode(dir).includeDev ? '--include=dev' : '--omit=dev'
  const r = await units.exec('npm',['ci','--ignore-scripts',dev],{env:shellEnv,cwd:dir})
  if (r.code===0) return true
  stdout.write(msg(lang,'cli.npmFailed',{error:(r.stderr || r.stdout).trim()})+'\n')
  return false
}

// why the unit is not one to act on, and that nothing was done
function refuse({decision,lang,stdout}) {
  const say = line=>stdout.write(line+'\n')
  if (decision.action==='create') say(msg(lang,'cli.noUnit'))
  else {
    say(msg(lang,`cli.why.${decision.why}`))
    for (const u of decision.units) say(unitLine(lang,u))
  }
  say(msg(lang,'cli.nothingChanged'))
  return 1
}

async function install(ctx) {
  const {platform,home,root,flags,shellEnv,decision,lang} = ctx
  const t = (key,params)=>msg(lang,key,params)
  const say = line=>ctx.stdout.write(line+'\n')
  const poc = path.join(root,'poc')

  // 1. what has to be there
  const tools = {npm:which('npm',shellEnv.PATH),uv:which('uv',shellEnv.PATH),ffmpeg:which('ffmpeg',shellEnv.PATH)}
  const missing = [...(Number(process.versions.node.split('.')[0])<20 ? ['node >= 20'] : []),
    ...Object.keys(tools).filter(k=>!tools[k])]
  if (missing.length) {
    say(t('cli.missing',{tools:missing.join(', ')}))
    for (const line of installHint(platform,shellEnv.PATH)) say('  '+line)
    return 1
  }

  // 2. Chrome: only subtitles from the browser need it
  const found = chromes({env:shellEnv,home,platform})
  const chrome = found[0] ?? null
  if (!chrome) say(t('cli.noChrome'))
  else {
    say(t('cli.chrome',{file:chrome}))
    if (found.length>1) say(t('cli.chromeMany',{others:found.slice(1).join(', ')}))
  }

  // 3. the one unit
  if (decision.action==='stop') return refuse(ctx)
  const node = process.execPath
  const wanted = {root,node,path:units.buildPath({node,uv:tools.uv,ffmpeg:tools.ffmpeg,platform}),chrome,home}
  const wait = waitMs(shellEnv)
  const log = logOf(platform,home)
  const running = async()=>{
    const real = fs.realpathSync(poc)
    if (await answers({port:ctx.port,wait,ok:a=>a.root===real})) return true
    say(t('cli.noAnswer',{sec:Math.round(wait/1000),log}))
    return false
  }
  if (decision.action==='create') {
    if (npmNeeded(poc) && !await npmCi(ctx)) return 1
    if (platform==='darwin') fs.mkdirSync(path.dirname(log),{recursive:true})
    const file = units.unitPath(platform,home)
    // what the shell set for the service now is the unit's, so that ctx.env/ctx.port are what the service uses
    const extraEnv = Object.fromEntries(units.SERVICE_ENV.filter(k=>ctx.env[k]).map(k=>[k,ctx.env[k]]))
    units.write(file,units.render(platform,{...wanted,extraEnv}))
    const fail = await units.load({platform,file,run:ctx.run})
    if (fail) {
      say(t('cli.loadFailed',fail))
      say(t('cli.loadRetry',{file}))
      return 1
    }
    if (!await running()) return 1
    say(t('cli.installed',{file}))
  } else {
    const {unit} = decision
    const merged = units.merge(platform,unit,wanted)
    let replaced = false
    if (!merged.changed) say(t('cli.adopted',{file:unit.file}))
    else {
      say(t('cli.unitDiff',{file:unit.file}))
      say(merged.diff)
      if (await confirm({question:t('cli.replaceAsk'),flag:'replace-unit',flags,input:ctx.stdin,output:ctx.stdout,lang})) {
        const busyWith = await work(ctx)
        if (busyWith.length) say(t('cli.busySkip',{work:busyWith.join(', ')}))
        else {
          units.write(unit.file,merged.content)
          const fail = await units.reload({platform,name:unit.name,file:unit.file,run:ctx.run})
          if (fail) {
            say(t('cli.loadFailed',fail))
            return 1
          }
          if (!await running()) return 1
          say(t('cli.replaced',{file:unit.file}))
          replaced = true
        }
      }
    }
    // 4. Node packages, under a service that may be using them
    if (npmNeeded(poc)) {
      const busyWith = await work(ctx)
      if (busyWith.length) say(t('cli.busyNpm',{work:busyWith.join(', ')}))
      else if (!await npmCi(ctx)) return 1
    }
    // a unit that is there is not yet a service that runs: stopped, booted out, or its first load failed
    if (!replaced && (!unit.loaded || !ctx.hello)) {
      // a loaded one is only waited for: launchd refuses to load it twice
      if (!unit.loaded) {
        const fail = await units.load({platform,file:unit.file,run:ctx.run})
        if (fail) {
          say(t('cli.loadFailed',fail))
          say(t('cli.loadRetry',{file:unit.file}))
          return 1
        }
      }
      if (!await running()) return 1
      say(t('cli.started',{file:unit.file}))
    }
  }

  // 5. Piper, the one feature offered here
  let code = 0
  const {env} = ctx
  if (!features.ready('piper',env,home)) {
    const piper = features.get('piper'), text = field=>piper[field][lang] ?? piper[field].en
    // said before asking: without a terminal there is no question to read
    say(t('cli.piperAbout',{label:text('label'),for:text('for'),mb:piper.mb}))
    if (!await confirm({question:t('cli.addAsk',{id:'piper'}),flag:'piper',yesFlag:'--piper=yes',flags,defaultYes:true,input:ctx.stdin,output:ctx.stdout,lang})) say(t('cli.piperLater'))
    else if (await models.add('piper',{env,home,flags:{yes:true},input:ctx.stdin,out:ctx.stdout,stderr:ctx.stderr,lang})!==0) code = 1
  }

  // 6. an empty keys file, never one that is there
  const keys = paths.keysFile(env,home)
  let there = true
  try {fs.lstatSync(keys)} catch {there = false}
  if (!there) {
    fs.mkdirSync(path.dirname(keys),{recursive:true})
    try {fs.closeSync(fs.openSync(keys,'wx',0o600))} catch (e) {if (e.code!=='EEXIST') throw e}
    say(t('cli.keysCreated',{file:keys}))
  }

  // 7. what is left to do by hand
  // a unit that was there: the extension is most likely loaded already
  // an empty keys file still needs the key (stat only: what is inside is never read)
  let empty = true
  try {empty = fs.statSync(keys).size===0} catch {}
  say(t('cli.next'))
  say('  '+t(decision.action==='create' ? 'cli.nextExtension' : 'cli.nextReload',{dir:path.join(poc,'extension')}))
  if (empty) say('  '+t('cli.nextKey',{file:keys}))
  say('  '+t('cli.nextAdd'))
  if (platform!=='darwin') say('  '+t('cli.nextLinger'))
  return code
}

// ---- restart, update, uninstall: only on the unit that is this checkout's

// 3 = busy, so nothing was done
async function refuseBusy(ctx) {
  const busyWith = await work(ctx)
  if (busyWith.length) ctx.stdout.write(msg(ctx.lang,'cli.busy',{work:busyWith.join(', ')})+'\n')
  return busyWith.length>0
}

// Restart the unit and wait for a process other than the one that answered before. null when it failed (said why).
async function restartService(ctx) {
  const {platform,home,run,decision,hello:before,lang,stdout,shellEnv,root} = ctx
  const say = (key,params)=>stdout.write(msg(lang,key,params)+'\n')
  const fail = await units.restart({platform,name:decision.unit.name,run})
  if (fail) {
    say('cli.loadFailed',fail)
    return null
  }
  const poc = fs.realpathSync(path.join(root,'poc')), wait = waitMs(shellEnv)
  const answer = await answers({port:ctx.port,wait,
    ok:a=>a.root===poc && (!before || a.pid!==before.pid || a.started!==before.started)})
  if (!answer) say('cli.noAnswer',{sec:Math.round(wait/1000),log:logOf(platform,home)})
  return answer
}

async function restart(ctx) {
  if (ctx.decision.action!=='adopt') return refuse(ctx)
  if (await refuseBusy(ctx)) return 3
  if (!await restartService(ctx)) return 1
  ctx.stdout.write(msg(ctx.lang,'cli.restarted')+'\n')
  return 0
}

async function update(ctx) {
  const {root,home,env,run,decision,hello:before,lang,stdout} = ctx
  const say = (key,params)=>stdout.write(msg(lang,key,params)+'\n')
  if (decision.action!=='adopt') return refuse(ctx)
  const git = (...args)=>run('git',['-C',root,...args])
  const must = async(...args)=>{
    const r = await git(...args)
    if (r.code!==0) throw Error(`git ${args.join(' ')}: ${(r.stderr || r.stdout).trim()}`)
    return r.stdout.trim()
  }
  const changed = async(from,...spec)=>(await must('diff','--name-only',from,'HEAD','--',...spec))!==''

  const branch = await must('rev-parse','--abbrev-ref','HEAD')
  if (branch!=='master') {
    say('cli.notMaster',{branch})
    return 1
  }
  const dirty = await must('status','--porcelain','--untracked-files=no')
  if (dirty) {
    say('cli.dirty',{files:'\n'+dirty})
    return 1
  }
  if (await refuseBusy(ctx)) return 3

  const old = await must('rev-parse','HEAD')
  const pull = await git('pull','--ff-only')
  if (pull.code!==0) {
    say('cli.pullFailed',{error:(pull.stderr || pull.stdout).trim()})
    return 1
  }
  const head = await must('rev-parse','HEAD')
  // npmNeeded too: an npm ci that failed last time, or a pull by hand, leaves no diff from `old`
  if ((await changed(old,'poc/package-lock.json') || npmNeeded(path.join(root,'poc'))) && !await npmCi(ctx)) return 1

  // against what the service started on, not `old`: a pull by hand counts too. Unknown to git = restart.
  let stale = true
  if (/^[0-9a-f]{4,40}$/.test(before?.commit)) {
    const diff = await git('diff','--name-only',before.commit,'HEAD','--','poc',':!poc/extension')
    stale = diff.code!==0 || diff.stdout.trim()!==''
  }
  let ok = true
  if (!stale) say('cli.noRestart')
  else {
    const answer = await restartService(ctx)
    ok = answer?.commit===head
    if (ok) say('cli.restarted')
    else if (answer) say('cli.wrongCommit',{commit:answer.commit || '?',head})
  }
  // said even after a failed restart: the next run starts from the new HEAD and would not see the change
  // since the last recorded update (else what the service runs), so that a pull by hand is seen too
  const data = paths.dataDir(env,home), file = path.join(data,'deployed')
  let since = before?.commit
  try {since = JSON.parse(fs.readFileSync(file,'utf8')).commit} catch {}
  let extension = await changed(old,'poc/extension')
  if (!extension && /^[0-9a-f]{4,40}$/.test(since)) {
    const diff = await git('diff','--name-only',since,'HEAD','--','poc/extension')
    extension = diff.code===0 && diff.stdout.trim()!==''
  }
  if (extension) say('cli.reloadExtension',{dir:path.join(root,'poc/extension')})
  if (!ok) return 1

  // no "extension" field: the service then reads the version from the checkout's manifest
  const {version} = JSON.parse(fs.readFileSync(path.join(root,'poc/package.json'),'utf8'))
  fs.mkdirSync(data,{recursive:true})
  fs.writeFileSync(file+'.tmp',JSON.stringify({commit:head,version,at:new Date().toISOString()})+'\n')
  fs.renameSync(file+'.tmp',file)
  say('cli.updated',{version,commit:head.slice(0,7)})
  return 0
}

async function uninstall(ctx) {
  const {platform,home,env,run,decision,flags,lang,stdin,stdout} = ctx
  const say = (key,params)=>stdout.write(msg(lang,key,params)+'\n')
  if (decision.action!=='adopt') return refuse(ctx)
  const {name,file,loaded} = decision.unit
  if (!await confirm({question:msg(lang,'cli.uninstallAsk',{file}),flag:'yes',flags,input:stdin,output:stdout,lang})) {
    say('cli.nothingChanged')
    return 1
  }
  const fail = await units.uninstall({platform,name,file,loaded,run})
  if (fail) {
    say('cli.loadFailed',fail)
    return 1
  }
  say('cli.uninstalled',{file})
  say('cli.kept')
  for (const [what,,dir] of folders(env,home)) stdout.write(`  ${what}: ${dir}\n`)
  return 0
}

const feature = run=>ctx=>run(ctx.args[0],{...ctx,input:ctx.stdin,out:ctx.stdout})

// name → (ctx) => exit code
const COMMANDS = {status,install,restart,update,uninstall,add:feature(models.add),remove:feature(models.remove)}
// these take exactly one <id>
const ONE_ID = ['add','remove']

async function main(argv,{env=process.env,home=os.homedir(),root=ROOT,stdin=process.stdin,stdout=process.stdout,stderr=process.stderr}={}) {
  const {cmd,args,flags,bad} = parseFlags(argv)
  const lang = langOf(env)
  if (bad || !Object.hasOwn(COMMANDS,cmd ?? '') || (ONE_ID.includes(cmd) && args.length!==1)) {
    stderr.write(msg(lang,'cli.usage')+'\n')
    return 2
  }
  try {
    const ctx = await context({env,home,root,platform:env.REDUB_PLATFORM || process.platform})
    return await COMMANDS[cmd]({...ctx,args,flags,lang,stdin,stdout,stderr,shellEnv:env})
  } catch (e) {
    stderr.write((e.code==='no-user-bus' ? msg(lang,'cli.noUserBus') : msg(lang,'cli.failed',{error:e.message}))+'\n')
    return 1
  }
}

// The reader left (`| head -1`): drop the rest of the output, but finish the work and keep the exit code.
function quietPipe(stream) {
  stream.on('error',e=>{if (e.code!=='EPIPE') throw e})
}

module.exports = {main,parseFlags,quietPipe}

if (require.main===module) {
  quietPipe(process.stdout)
  quietPipe(process.stderr)
  main(process.argv.slice(2)).then(code=>process.exitCode=code)
}
