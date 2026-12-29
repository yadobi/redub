const {execFile}=require('node:child_process')
const fs=require('node:fs')
const library=require('./library.cjs')
const {LANGS}=library
const OTHER=['en','ja','zh','ko']

// human-made subs beat auto captions; auto only counts for the original language (<lang>-orig or bare <lang>), never other languages' auto captions
function pickTrack(info){
  const subs=info&&info.subtitles||{}, auto=info&&info.automatic_captions||{}
  const orig=info&&info.language
  const has=l=>LANGS.includes(l)&&Array.isArray(subs[l])&&subs[l].length>0
  if(has('th'))return {lang:'th',track:'.th'}
  if(has(orig))return {lang:orig,track:`.${orig}`}
  const l=OTHER.find(has)
  if(l)return {lang:l,track:`.${l}`}
  const a=auto[`${orig}-orig`]||auto[orig]
  if(LANGS.includes(orig)&&Array.isArray(a)&&a.length)return {lang:orig,track:`a.${orig}`}
  return null
}

const sleep=ms=>new Promise(r=>setTimeout(r,ms))

async function probe(id,{timeout=120000}={}){
  let info
  if(process.env.REDUB_TRACKS_FAKE){
    info=JSON.parse(fs.readFileSync(process.env.REDUB_TRACKS_FAKE,'utf8'))
    const d=Number(process.env.REDUB_TRACKS_FAKE_DELAY)
    if(d>0)await sleep(d)
  }else{
    info=await new Promise((resolve,reject)=>execFile('uvx',['yt-dlp','--force-ipv4','--js-runtimes','node','--skip-download','--dump-single-json','--no-warnings',`https://www.youtube.com/watch?v=${id}`],
      {timeout,maxBuffer:64*1024*1024},(err,stdout)=>{
        if(err)return reject(Error('probe'))
        try{resolve(JSON.parse(stdout))}catch{reject(Error('probe'))}
      }))
  }
  if(!info||info.error)throw Error('probe')
  const {meta}=library.paths({id})
  if(!fs.existsSync(meta))library.writeJsonAtomic(meta,library.metaFromInfo(id,info))
  return info
}

module.exports={pickTrack,probe}
