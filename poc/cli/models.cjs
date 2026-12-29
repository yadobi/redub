// ./redub add|remove <id>: the files of one optional feature. env is the service's, so they go where it looks.
const fs = require('node:fs')
const path = require('node:path')
const {spawn} = require('node:child_process')
const {Readable} = require('node:stream')
const {pipeline} = require('node:stream/promises')
const paths = require('../env.cjs')
const features = require('../features.cjs')
const {confirm} = require('./ask.cjs')
const {msg} = require('../messages.cjs')

const POC = path.join(__dirname,'..')
const mb = bytes=>Math.round(bytes/1048576)

// .part, then rename: a file under its own name is always whole
async function download(url,file) {
  const part = file+'.part'
  fs.mkdirSync(path.dirname(file),{recursive:true})
  try {
    const res = await fetch(url)
    if (!res.ok) {
      await res.body?.cancel()
      throw Error('HTTP '+res.status)
    }
    await pipeline(Readable.fromWeb(res.body),fs.createWriteStream(part))
    fs.renameSync(part,file)
  } catch (e) {
    fs.rmSync(part,{force:true})
    throw e
  }
}

// Demucs fetches its own weights; TORCH_HOME is where features.json looks for them.
const warm = (env,cache)=>new Promise((resolve,reject)=>
  spawn('uv',['run','separate.py','--warm'],{cwd:POC,env:{...env,TORCH_HOME:path.resolve(cache,'torch')},stdio:'inherit'})
    .on('error',reject).on('close',resolve))

function setup(id,{env,home,out,stderr,lang}) {
  const t = (key,params)=>msg(lang,key,params)
  const say = line=>out.write(line+'\n')
  const fail = line=>stderr.write(line+'\n')
  const feature = features.get(id)
  if (!feature) fail(t('cli.unknownFeature',{id,ids:features.list().map(f=>f.id).join(', ')}))
  return {t,say,fail,feature,cache:paths.cacheDir(env,home)}
}

async function add(id,{env,home,flags,input,out,stderr,lang}) {
  const {t,say,fail,feature,cache} = setup(id,{env,home,out,stderr,lang})
  if (!feature) return 2
  if (features.ready(id,env,home)) {
    say(t('cli.already',{id}))
    return 0
  }
  const text = field=>feature[field][lang] ?? feature[field].en
  say(`${text('label')} — ${text('for')}`)
  say(t('cli.addSize',{mb:feature.mb,dir:cache}))
  if (feature.packagesMb) say(t('cli.addPackages',{mb:feature.packagesMb}))
  if (!await confirm({question:t('cli.addAsk',{id}),flag:'yes',flags,input,output:out,lang})) return 1

  if (feature.base===null) await warm(env,cache) // demucs
  else {
    const base = env.REDUB_MODELS_URL ? `${env.REDUB_MODELS_URL}/${id}/` : feature.base
    for (const file of features.filesOf(id,env,home)) {
      if (fs.existsSync(file) && fs.statSync(file).size>0) continue
      const name = path.basename(file)
      say(t('cli.downloading',{file:name}))
      try {await download(base+name,file)}
      catch (e) {
        fail(t('cli.downloadFailed',{file:name,error:e.cause?.message || e.message}))
        return 1
      }
    }
  }
  if (!features.ready(id,env,home)) {
    fail(t('cli.notReady',{id}))
    return 1
  }
  say(t('cli.added',{id}))
  return 0
}

async function remove(id,{env,home,flags,input,out,stderr,lang}) {
  const {t,say,feature,cache} = setup(id,{env,home,out,stderr,lang})
  if (!feature) return 2
  const files = features.filesOf(id,env,home)
  const present = files.flatMap(f=>[f,f+'.part']).filter(f=>fs.existsSync(f))
  if (!present.length) {
    say(t('cli.notInstalled',{id}))
    return 0
  }
  const size = present.reduce((sum,f)=>sum+fs.statSync(f).size,0)
  if (!await confirm({question:t('cli.removeAsk',{id,mb:mb(size),dir:cache}),flag:'yes',flags,input,output:out,lang})) return 1
  for (const file of present) fs.rmSync(file,{force:true})
  // the folders those files leave empty, never the cache itself
  const top = path.resolve(cache)
  for (const file of present) {
    let dir = path.resolve(path.dirname(file))
    while (dir.startsWith(top+path.sep)) {
      try {fs.rmdirSync(dir)} catch (e) {if (e.code!=='ENOENT') break}
      dir = path.dirname(dir)
    }
  }
  say(t('cli.removed',{id}))
  say(t('cli.uvCacheNote'))
  return 0
}

module.exports = {add,remove}
