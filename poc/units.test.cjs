// Unit templates, discovery of installed services, adopt/stop decision and merge. Fakes only.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'redub-units-')))
const home = path.join(tmp,'home'), fake = path.join(tmp,'fake')
fs.mkdirSync(home); fs.mkdirSync(fake)
Object.assign(process.env,{HOME:home,REDUB_CACHE:path.join(tmp,'cache'),REDUB_DATA:path.join(tmp,'data'),
  REDUB_FAKE_DIR:fake,REDUB_FAKE_LOG:path.join(tmp,'fake.log'),PATH:path.join(__dirname,'fixtures/cli-bin')+':/usr/bin:/bin'})
const units = require('./cli/units.cjs')
const {render,unitPath,buildPath,find,serviceEnv,decide,merge,toPlist} = units

const write = (file,text,mode)=>{fs.mkdirSync(path.dirname(file),{recursive:true}); fs.writeFileSync(file,text); if (mode) fs.chmodSync(file,mode); return file}
const exe = name=>write(path.join(tmp,'bin',name),'#!/bin/sh\n',0o755)
const ownerXml = fs.readFileSync(path.join(__dirname,'fixtures/owner.plist'),'utf8')
const ownerJson = fs.readFileSync(path.join(__dirname,'fixtures/owner.plist.json'),'utf8')
const owner = ()=>JSON.parse(ownerJson)
const squash = xml=>xml.replace(/>\s+</g,'><').trim()

function renderTests() {
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  const mac = render('darwin',{root:'/tmp/My Repo',node:'/u/node',path:'/u:/bin',chrome,home:'/Users/u'})
  assert(mac.includes('<string>/tmp/My Repo/poc</string>'),mac)
  assert(mac.includes('<integer>5</integer>'))
  assert(mac.includes('<string>'+chrome+'</string>'))
  assert(mac.includes('<string>/Users/u/Library/Logs/redub/service.log</string>'))
  assert(mac.includes('<key>SuccessfulExit</key><false/>'))
  const odd = render('darwin',{root:'/tmp/a&b',node:'/n<1>',path:`/"q"/'s'`,chrome:'/$&{{root}}',home:'/h'})
  assert(odd.includes('/tmp/a&amp;b/poc') && odd.includes('/n&lt;1&gt;') && odd.includes('/&quot;q&quot;/&apos;s&apos;'),odd)
  assert(odd.includes('<string>/$&amp;{{root}}</string>'),'values are not expanded again')
  assert(!render('darwin',{root:'/r',node:'/n',path:'/p',home:'/h'}).includes('CHROME'),'no chrome found: no CHROME')

  const linux = render('linux',{root:'/tmp/My Repo',node:'/u/my node/node',path:'/u:/bin',chrome:'/opt/Google Chrome/chrome',home:'/home/u'}).split('\n')
  for (const line of ['Description=Redub local service','WorkingDirectory=/tmp/My Repo/poc','ExecStart="/u/my node/node" service.cjs',
    'Environment="PATH=/u:/bin"','Environment="CHROME=/opt/Google Chrome/chrome"','Restart=on-failure','RestartSec=5','WantedBy=default.target'])
    assert(linux.includes(line),line+'\n'+linux.join('\n'))
  // extraEnv: after PATH/CHROME, escaped like them
  const extra = render('linux',{root:'/r',node:'/n',path:'/p',home:'/h',extraEnv:{REDUB_PORT:'18000',REDUB_CACHE:'/a b/"%'}}).split('\n')
  assert.deepEqual(extra.slice(extra.indexOf('Environment="PATH=/p"')+1,extra.indexOf('Environment="PATH=/p"')+3),
    ['Environment="REDUB_PORT=18000"','Environment="REDUB_CACHE=/a b/\\"%%"'])
  assert(render('darwin',{root:'/r',node:'/n',path:'/p',home:'/h',extraEnv:{REDUB_DATA:'/d&'}})
    .includes('<key>PATH</key><string>/p</string>\n    <key>REDUB_DATA</key><string>/d&amp;</string>\n  </dict>'))
  const esc = render('linux',{root:'/tmp/100%',node:'/n%',path:'/a"b\\c%',home:'/h'})
  assert(esc.includes('WorkingDirectory=/tmp/100%%/poc\n') && esc.includes('ExecStart="/n%%" service.cjs') &&
    esc.includes('Environment="PATH=/a\\"b\\\\c%%"') && !esc.includes('CHROME'),esc)

  assert.equal(unitPath('darwin','/Users/u'),'/Users/u/Library/LaunchAgents/dev.redub.service.plist')
  assert.equal(unitPath('linux','/home/u'),'/home/u/.config/systemd/user/redub.service')

  const tools = {node:'/u/.local/bin/node',uv:'/u/.local/bin/uv',ffmpeg:'/usr/bin/ffmpeg'}
  for (const platform of ['darwin','linux']) {
    const built = buildPath({...tools,platform})
    assert(built.startsWith('/u/.local/bin:/usr/bin:'),built)
    const dirs = built.split(':')
    assert.equal(new Set(dirs).size,dirs.length,built)
    assert.equal(dirs.includes('/opt/homebrew/bin'),platform==='darwin')
  }
  assert(buildPath({node:'/x/node',platform:'linux'}).startsWith('/x:/usr/local/bin:'),'a missing tool adds nothing')
}

function mergeTests() {
  assert.equal(squash(toPlist(owner())),squash(ownerXml),'owner.plist round-trips')
  assert(toPlist({a:1.5,b:['<']}).includes('<real>1.5</real>'))
  const node = exe('node'), other = exe('other-node')
  const wanted = {root:'/Users/u/redub',node:other,path:'/new',chrome:'/new/chrome',home:'/Users/u'}
  const unit = data=>({kind:'launchd',name:'dev.redub.service',file:'x',data})
  const existing = owner(); existing.ProgramArguments[0] = node
  let out = merge('darwin',unit(existing),wanted)
  assert.deepEqual([out.changed,out.diff],[false,''])
  assert(out.content.includes('<string>'+node+'</string>'))

  const noKeep = structuredClone(existing); delete noKeep.KeepAlive
  out = merge('darwin',unit(noKeep),wanted)
  assert.equal(out.changed,true)
  assert(/^\+ KeepAlive/m.test(out.diff),out.diff)
  assert(out.content.includes('<key>ThrottleInterval</key><integer>5</integer>'),out.content)
  assert(out.content.includes('Google Chrome.app') && !out.content.includes('/new/chrome'))

  out = merge('darwin',unit(owner()),wanted) // /Users/u/.local/bin/node is not there
  assert.equal(out.changed,true)
  assert(out.content.includes('<string>'+other+'</string>') && out.diff.includes('- ProgramArguments') && out.diff.includes(other),out.diff)

  const noEnv = structuredClone(existing); delete noEnv.EnvironmentVariables.CHROME
  out = merge('darwin',unit(noEnv),wanted)
  assert(out.changed && out.diff.includes('+ EnvironmentVariables CHROME=/new/chrome'),out.diff)

  // linux
  const lw = {root:'/home/u/redub',node:other,path:'/new',chrome:'/new/chrome',home:'/home/u'}
  const text = ['# mine','[Unit]','Description=Mine','','[Service]','WorkingDirectory=/home/u/redub/poc',
    `ExecStart=${node} service.cjs`,'Environment="REDUB_PORT=18000" PATH=/old','Environment="CHROME=/opt/Google Chrome/chrome"',
    'Restart=on-failure','RestartSec=5','Nice=5','','[Install]','WantedBy=default.target',''].join('\n')
  const lu = data=>({kind:'systemd-user',name:'redub.service',file:'x',data})
  out = merge('linux',lu(text),lw)
  assert.deepEqual([out.changed,out.content],[false,text])
  const drifted = text.replace('Restart=on-failure\n','').replace('/home/u/redub/poc','/elsewhere/poc').replace(node,'/gone/node')
    .replace('Environment="CHROME=/opt/Google Chrome/chrome"\n','')
  out = merge('linux',lu(drifted),lw)
  assert.equal(out.changed,true)
  const lines = out.content.split('\n')
  for (const line of ['# mine','Description=Mine','Nice=5','Environment="REDUB_PORT=18000" PATH=/old','Environment="CHROME=/new/chrome"',
    'WorkingDirectory=/home/u/redub/poc',`ExecStart="${other}" service.cjs`,'Restart=on-failure'])
    assert(lines.includes(line),line+'\n'+out.content)
  assert(!out.content.includes('/new"'),'PATH already set')
  assert(lines.indexOf('Restart=on-failure')<lines.indexOf('[Install]'))
  for (const line of ['- WorkingDirectory=/elsewhere/poc','+ WorkingDirectory=/home/u/redub/poc','- ExecStart=/gone/node service.cjs','+ Restart=on-failure'])
    assert(out.diff.split('\n').includes(line),line+'\n'+out.diff)
  assert.equal(merge('linux',lu(out.content),lw).changed,false,'merge is stable')
  out = merge('linux',lu('[Service]\nExecStart='+node+' old.cjs\n'),lw)
  assert(out.content.includes(`ExecStart=${node} service.cjs\n`) && out.content.includes('[Install]\nWantedBy=default.target'),out.content)
}

function decideTests() {
  const root = path.join(tmp,'checkout'); fs.mkdirSync(path.join(root,'poc'),{recursive:true})
  fs.symlinkSync(root,path.join(tmp,'link'))
  const poc = fs.realpathSync(path.join(root,'poc'))
  const unit = (extra={})=>({kind:'launchd',name:'dev.redub.service',file:'/f',loaded:true,pid:1,workdir:poc,env:{},data:{},...extra})
  assert.deepEqual(decide([],{root,hello:null}),{action:'create'})
  for (const u of [unit(),unit({kind:'systemd-user',name:'redub.service'})]) {
    assert.deepEqual(decide([u],{root,hello:null}),{action:'adopt',unit:u})
    assert.equal(decide([u],{root:path.join(tmp,'link'),hello:{}}).action,'adopt','symlinked checkout')
  }
  assert.equal(decide([unit({workdir:null})],{root,hello:{root:poc}}).action,'adopt')
  assert.equal(decide([unit()],{root,hello:{root:poc}}).action,'adopt')
  const stops = [
    ['legacy',[unit({kind:'systemd-user',name:'sabai.service'})]],
    ['legacy',[unit({name:'dev.sabai.service'})]],
    ['legacy',[unit(),unit({name:'sabai.service'})]],
    ['system',[unit({kind:'systemd-system',name:'redub.service'})]],
    ['no-file',[unit({file:null,workdir:null,data:null})]],
    ['other-checkout',[unit({workdir:'/elsewhere/poc'})]],
    ['other-checkout',[unit({workdir:'/elsewhere/poc'})],{root:poc}], // ours was started by hand; the unit is not ours
    ['other-checkout',[unit()],{root:'/elsewhere/poc'}],              // the unit points here; another checkout answers
    ['other-checkout',[unit({workdir:null})],{}],
    ['other-checkout',[unit({name:'com.me.redub'})]],
    ['other-checkout',[unit({data:null})]],
    ['many',[unit(),unit({name:'com.me.redub'})]],
    ['unknown-listener',[],{protocol:1}]
  ]
  for (const [why,found,hello=null] of stops) assert.deepEqual(decide(found,{root,hello}),{action:'stop',why,units:found},why)
}

async function findTests() {
  const agents = path.join(home,'Library/LaunchAgents')
  assert.deepEqual(await find({platform:'darwin',home,uid:501}),[],'no LaunchAgents folder, fakes on PATH')
  // through the fake commands on PATH
  const file = write(path.join(agents,'dev.redub.service.plist'),ownerXml)
  write(path.join(fake,'plutil.-convert.out'),ownerJson)
  write(path.join(fake,'launchctl.print.out'),'{\n\tstate = running\n\tpid = 4242\n}\n')
  write(path.join(fake,'launchctl.list.out'),'PID\tStatus\tLabel\n4242\t0\tdev.redub.service\n')
  let found = await find({platform:'darwin',home,uid:501})
  assert.deepEqual(found,[{kind:'launchd',name:'dev.redub.service',file,loaded:true,pid:4242,
    workdir:'/Users/u/redub/poc',env:owner().EnvironmentVariables,data:owner()}])
  const log = fs.readFileSync(process.env.REDUB_FAKE_LOG,'utf8')
  assert(log.includes('plutil -convert json -o - '+file) && log.includes('launchctl print gui/501/dev.redub.service'),log)

  // two plists, one is not ours; the working directory is resolved
  const real = path.join(tmp,'real'); fs.mkdirSync(real); fs.symlinkSync(real,path.join(tmp,'alias'))
  const other = write(path.join(agents,'com.other.app.plist'),'x')
  const stub = (byFile,list='',loaded=true)=>async(cmd,args)=>{
    if (cmd==='plutil') {const d=byFile[args.at(-1)]; return {code:d?0:1,stdout:d?JSON.stringify(d):'',stderr:''}}
    if (args[0]==='list') return {code:0,stdout:list,stderr:''}
    return {code:loaded?0:113,stdout:loaded?'\tpid = 7\n':'',stderr:''}
  }
  const plists = {[file]:{Label:'dev.redub.service',WorkingDirectory:path.join(tmp,'alias')},[other]:{Label:'com.other.app',ProgramArguments:['/bin/x']}}
  found = await find({platform:'darwin',home,uid:501,run:stub(plists,'',false)})
  assert.equal(found.length,1)
  assert.deepEqual([found[0].workdir,found[0].loaded,found[0].pid],[real,false,null])
  // ours by command only
  found = await find({platform:'darwin',home,uid:501,run:stub({[other]:{Label:'com.other.app',ProgramArguments:['/x/ReDub/run']}})})
  assert.deepEqual(found.map(f=>f.name).sort(),['com.other.app','dev.redub.service'])
  assert.equal(found.find(f=>f.name==='dev.redub.service').data,null,'a plist plutil cannot read is still reported by its name')
  // loaded without a file
  fs.rmSync(file)
  found = await find({platform:'darwin',home,uid:501,run:stub({},'-\t0\tcom.apple.x\n99\t0\tdev.redub.service\n')})
  assert.deepEqual(found,[{kind:'launchd',name:'dev.redub.service',file:null,loaded:true,pid:99,workdir:null,env:{},data:null}])

  // linux
  const unitFile = write(path.join(home,'.config/systemd/user/redub.service'),'[Service]\n')
  const shows = {
    '--user redub.service':`MainPID=55\nWorkingDirectory=${path.join(tmp,'alias')}\nEnvironment="CHROME=/opt/Google Chrome/chrome" PATH=/a:/b REDUB_PORT=18000\nFragmentPath=${unitFile}\nActiveState=active\n`,
    'system sabai.service':'MainPID=0\nWorkingDirectory=\nEnvironment=\nFragmentPath=/etc/systemd/system/sabai.service\nActiveState=inactive\n',
    '--user redub-gone.service':'MainPID=8\nWorkingDirectory=/g\nEnvironment=\nFragmentPath=\nActiveState=active\n'
  }
  const calls = []
  const systemctl = async(cmd,args)=>{
    assert.equal(cmd,'systemctl'); calls.push(args.join(' '))
    const user = args[0]==='--user', rest = user ? args.slice(1) : args
    if (rest[0]==='list-unit-files') return {code:0,stdout:user?'redub.service enabled enabled\nredub.timer enabled -\n':'sabai.service disabled -\n',stderr:''}
    if (rest[0]==='list-units') return {code:0,stdout:user?'redub.service loaded active running X\nredub-gone.service not-found active running X\n':'',stderr:''}
    return {code:0,stdout:shows[(user?'--user ':'system ')+rest[1]],stderr:''}
  }
  found = await find({platform:'linux',home,uid:1000,run:systemctl})
  assert.deepEqual(found,[
    {kind:'systemd-user',name:'redub.service',file:unitFile,loaded:true,pid:55,workdir:real,
      env:{CHROME:'/opt/Google Chrome/chrome',PATH:'/a:/b',REDUB_PORT:'18000'},data:'[Service]\n'},
    {kind:'systemd-user',name:'redub-gone.service',file:null,loaded:true,pid:8,workdir:'/g',env:{},data:null},
    {kind:'systemd-system',name:'sabai.service',file:'/etc/systemd/system/sabai.service',loaded:false,pid:null,workdir:null,env:{},data:null}])
  assert(calls.includes('--user list-unit-files --no-legend --plain redub* sabai*'),calls.join('\n'))
  assert(calls.includes('--user show redub.service -p FragmentPath,WorkingDirectory,Environment,MainPID,ActiveState'))
  // nothing matches: newer systemd exits 1 and says nothing
  assert.deepEqual(await find({platform:'linux',home,uid:1000,run:async()=>({code:1,stdout:'',stderr:''})}),[])
  // no user session, through the fake systemctl
  write(path.join(fake,'systemctl.--user.code'),'1')
  for (const stderr of ['Failed to connect to bus: No medium found','Failed to connect to user scope bus via local transport: x'])
    await assert.rejects(find({platform:'linux',home,uid:1000,run:async()=>({code:1,stdout:'',stderr})}),{code:'no-user-bus'})
  // a failure that cannot be told apart from "no unit" must not read as "no unit"
  await assert.rejects(find({platform:'linux',home,uid:1000,run:async()=>({code:1,stdout:'',stderr:'Access denied'})}),/Access denied/)
  const PATH = process.env.PATH; process.env.PATH = path.join(tmp,'empty')
  await assert.rejects(find({platform:'linux',home,uid:1000}),/ENOENT/)
  process.env.PATH = PATH
}

function envTests() {
  const shell = {REDUB_CACHE:'/x',SABAI_PORT:'1',REDUB_LANG:'th',PATH:'/p'}
  assert.deepEqual(serviceEnv({env:{}},shell),{REDUB_LANG:'th',PATH:'/p'})
  assert.deepEqual(serviceEnv({env:{REDUB_CACHE:'/y',REDUB_PORT:'18000',PATH:'/unit',CHROME:'/c'}},shell),
    {REDUB_LANG:'th',PATH:'/p',REDUB_CACHE:'/y',REDUB_PORT:'18000'})
  assert.equal(serviceEnv(undefined,shell),shell)
  assert.equal(shell.REDUB_CACHE,'/x','the shell env is not modified')
}

;(async()=>{
  try {
    renderTests(); mergeTests(); decideTests(); await findTests(); envTests()
    console.log('PASS units')
  } catch (error) { console.error(error); process.exitCode=1 }
  fs.rmSync(tmp,{recursive:true,force:true})
})()
