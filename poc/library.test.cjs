const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'redub-lib-'))
try {
process.env.REDUB_LIBRARY=tmp
const lib=require('./library.cjs'), id='abcdefghijk'
const p=lib.paths({id,lang:'ja',track:'',provider:'gemini',voice:'edge-premwadee'})
assert.equal(p.source,`${tmp}/${id}/source/ja~_.json`)
assert.equal(p.subs,`${tmp}/${id}/subs/ja~_~gemini~gemini-4-neon-medium.json`)
assert.equal(p.voiceDir,`${tmp}/${id}/voice/ja~_~gemini~gemini-4-neon-medium~edge-premwadee`)
assert.equal(lib.paths({id,lang:'ja',track:'',provider:'gemini',model:'gemini-4-carbon-low'}).subs,
  `${tmp}/${id}/subs/ja~_~gemini~gemini-4-carbon-low.json`)
assert.equal(lib.paths({id,lang:'ja',track:'',provider:'local'}).subs,`${tmp}/${id}/subs/ja~_~local~nllb.json`)
assert.equal(lib.modelFor('gemini'),'gemini-4-neon-medium')
assert.equal(lib.modelFor('gemini','gemini-4-carbon-low'),'gemini-4-carbon-low')
assert.throws(()=>lib.modelFor('gemini','gpt-5'),/Invalid model/)
assert.throws(()=>lib.modelFor('local','gemini-4-neon-low'),/Invalid model/)
assert.throws(()=>lib.modelFor('nope'),/Invalid model/)
assert.equal(lib.modelFor('claude','default'),'default')
assert.equal(lib.modelFor('local',''),'nllb')
assert.deepEqual(lib.GEMINI_MODELS,['gemini-4-carbon-low','gemini-4-neon-low','gemini-4-neon-medium','gemini-4-neon-high'])
assert.equal(p.background,`${tmp}/${id}/background.webm`)
assert.equal(lib.paths({id,lang:'ja',track:'a.ja',provider:'local'}).voiceDir,null)
assert.deepEqual([lib.paths({id}).subs,lib.paths({id}).background],[null,`${tmp}/${id}/background.webm`])
assert.deepEqual(lib.list(id),{title:null,items:[]})
lib.writeJsonAtomic(p.subs,{format:1,created:'2026-12-15T01:00:00Z',provider:'gemini',hash:'h1',rows:[],cues:[[1,2,'ก'],[3,4,'ข']]})
lib.writeJsonAtomic(lib.paths({id,lang:'ja',track:'a.ja',provider:'local'}).subs,{format:1,created:'2026-12-14T00:00:00Z',provider:'local',hash:'h9',rows:[],cues:[[1,2,'ค']]})
// เสียงปัจจุบันที่มี fallback, เสียงเก่า, โฟลเดอร์ tmp ค้าง, JSON เสีย
const v=n=>lib.paths({id,lang:'ja',track:'',provider:'gemini',voice:n}).voiceDir
lib.writeJsonAtomic(v('edge-premwadee')+'/voice.json',{format:1,voice:'edge-premwadee',subsHash:'h1',fallbackLines:[1],cues:[]})
lib.writeJsonAtomic(v('edge-niwat')+'/voice.json',{format:1,voice:'edge-niwat',subsHash:'old',fallbackLines:[],cues:[]})
lib.writeJsonAtomic(v('piper')+'.tmp-123/voice.json',{format:1,voice:'piper',subsHash:'h1',fallbackLines:[],cues:[]})
fs.writeFileSync(`${tmp}/${id}/subs/ja~_~claude~default.json`,'{broken')
const l=lib.list(id)
assert.equal(l.items.length,2)
assert.deepEqual([l.items[0].provider,l.items[0].model,l.items[0].track,l.items[0].lines],['gemini','gemini-4-neon-medium','',2])
assert.deepEqual(l.items[0].voices,['edge-premwadee'])
assert(!l.items[0].voices.includes('piper'))
assert.deepEqual(l.items[0].staleVoices,['edge-niwat'])
assert.deepEqual(l.items[0].partialVoices,['edge-premwadee'])
assert.deepEqual(fs.readdirSync(path.dirname(p.subs)).filter(f=>f.includes('.tmp')),[])
// recover: .old ที่ไม่มีตัวจริงถูกคืน, .tmp ถูกลบ
fs.renameSync(v('edge-niwat'),v('edge-niwat')+'.old-999')
lib.recover()
assert(fs.existsSync(v('edge-niwat')+'/voice.json'))
assert(!fs.existsSync(v('piper')+'.tmp-123'))
// both X and X.old-1 exist: swap finished, old is dropped
fs.cpSync(v('edge-niwat'),v('edge-niwat')+'.old-1',{recursive:true})
// a real track named like a tmp suffix is neither hidden nor deleted
const odd=lib.paths({id,lang:'ja',track:'a.tmp-1',provider:'local'}).subs
lib.writeJsonAtomic(odd,{format:1,created:'2026-12-13T00:00:00Z',provider:'local',hash:'h5',rows:[],cues:[]})
lib.recover()
assert(fs.existsSync(v('edge-niwat')+'/voice.json'))
assert(!fs.existsSync(v('edge-niwat')+'.old-1'))
assert(fs.existsSync(odd))
assert(lib.list(id).items.some(i=>i.track==='a.tmp-1'))

// สองโมเดลของคลิปเดียว: คนละรายการ เสียงไม่ปนกัน
{
  const id2='twomodelsxx'
  const P=(model,voice)=>lib.paths({id:id2,lang:'ja',track:'',provider:'gemini',model,voice})
  lib.writeJsonAtomic(P('gemini-4-carbon-low').subs,{format:1,created:'2026-12-16T02:00:00Z',provider:'gemini',model:'gemini-4-carbon-low',hash:'c1',rows:[],cues:[]})
  lib.writeJsonAtomic(P('gemini-4-neon-medium').subs,{format:1,created:'2026-12-16T01:00:00Z',provider:'gemini',model:'gemini-4-neon-medium',hash:'m1',rows:[],cues:[]})
  lib.writeJsonAtomic(P('gemini-4-carbon-low','piper').voiceDir+'/voice.json',{format:1,voice:'piper',subsHash:'c1',fallbackLines:[],cues:[]})
  const items=lib.list(id2).items
  assert.deepEqual(items.map(i=>[i.model,i.voices]),[['gemini-4-carbon-low',['piper']],['gemini-4-neon-medium',[]]])
}
// migrate ชื่อ 3 ส่วนแบบเก่า
{
  const id3='migratexxxx', dir=`${tmp}/${id3}`
  const old=(n,d)=>lib.writeJsonAtomic(`${dir}/subs/${n}.json`,d)
  const oldVoice=(n,h)=>lib.writeJsonAtomic(`${dir}/voice/${n}/voice.json`,{format:1,voice:'x',subsHash:h,fallbackLines:[],cues:[]})
  old('ja~_~gemini',{format:1,created:'2026-12-10T00:00:00Z',provider:'gemini',model:'gemini-4-neon-low',hash:'g1',rows:[],cues:[]})  // (a)
  old('ja~a.ja~local',{format:1,created:'2026-12-09T00:00:00Z',provider:'local',model:null,hash:'l1',rows:[],cues:[]})          // (b)
  oldVoice('ja~_~gemini~edge-premwadee','g1')                                                                                    // (c)
  // (d) ซับย้ายแล้ว แต่เสียงยังเป็นชื่อเก่า
  lib.writeJsonAtomic(`${dir}/subs/ko~_~gemini~gemini-4-carbon-low.json`,{format:1,created:'2026-12-08T00:00:00Z',provider:'gemini',model:'gemini-4-carbon-low',hash:'k1',rows:[],cues:[]})
  oldVoice('ko~_~gemini~piper','k1')
  // (e) ปลายทางมีอยู่แล้ว
  old('zh~_~gemini',{format:1,created:'2026-12-07T00:00:00Z',provider:'gemini',model:'gemini-4-neon-medium',hash:'z-old',rows:[],cues:[]})
  const zNew=`${dir}/subs/zh~_~gemini~gemini-4-neon-medium.json`
  lib.writeJsonAtomic(zNew,{format:1,created:'2026-12-11T00:00:00Z',provider:'gemini',model:'gemini-4-neon-medium',hash:'z-new',rows:[],cues:[]})
  const zBefore=fs.readFileSync(zNew,'utf8')
  const errs=[], orig=console.error
  console.error=(...a)=>errs.push(a.join(' '))
  let snap
  try {
    lib.recover()
    const tree=()=>['subs','voice'].map(d=>fs.readdirSync(`${dir}/${d}`).sort())
    snap=tree()
    lib.migrate(dir)                                                                                                             // (f)
    assert.deepEqual(tree(),snap)
  } finally { console.error=orig }
  const subs=fs.readdirSync(`${dir}/subs`)
  assert(subs.includes('ja~_~gemini~gemini-4-neon-low.json') && !subs.includes('ja~_~gemini.json'))                            // (a)
  assert(subs.includes('ja~a.ja~local~nllb.json') && !subs.includes('ja~a.ja~local.json'))                                     // (b)
  const voice=fs.readdirSync(`${dir}/voice`)
  assert.deepEqual(voice.sort(),['ja~_~gemini~gemini-4-neon-low~edge-premwadee','ko~_~gemini~gemini-4-carbon-low~piper'])    // (c)(d)
  assert(subs.includes('zh~_~gemini.json'))                                                                                     // (e)
  assert.equal(fs.readFileSync(zNew,'utf8'),zBefore)
  assert(errs.some(e=>e.includes('zh~_~gemini.json')))
  const items=lib.list(id3).items
  assert.deepEqual(items.map(i=>[i.lang,i.model,i.voices]),[
    ['zh','gemini-4-neon-medium',[]],['ja','gemini-4-neon-low',['edge-premwadee']],
    ['ja','nllb',[]],['ko','gemini-4-carbon-low',['piper']]])
  assert.equal(items.find(i=>i.lang==='zh').created,'2026-12-11T00:00:00Z')
}

// stale voice of non-default-model subs stays with its subs; a non-Gemini model in an old file is ignored
{
  const id4='migratestal', dir=`${tmp}/${id4}`
  lib.writeJsonAtomic(`${dir}/subs/ja~_~gemini.json`,{format:1,created:'2026-12-10T00:00:00Z',provider:'gemini',model:'gemini-4-neon-high',hash:'NEW',rows:[],cues:[]})
  lib.writeJsonAtomic(`${dir}/voice/ja~_~gemini~edge-niwat/voice.json`,{format:1,voice:'edge-niwat',subsHash:'OLD',fallbackLines:[],cues:[]})
  lib.writeJsonAtomic(`${dir}/subs/ko~_~claude.json`,{format:1,created:'2026-12-09T00:00:00Z',provider:'claude',model:'claude-x',hash:'c',rows:[],cues:[]})
  lib.migrate(dir)
  assert.deepEqual(fs.readdirSync(`${dir}/voice`),['ja~_~gemini~gemini-4-neon-high~edge-niwat'])
  assert(fs.readdirSync(`${dir}/subs`).includes('ko~_~claude~default.json'))
  assert.deepEqual(lib.list(id4).items.find(i=>i.lang==='ja').staleVoices,['edge-niwat'])
}
const m=lib.metaFromInfo('abcdefghijk',{title:'ドラえもん',uploader:'ch',description:'x'.repeat(900),duration:300})
assert.deepEqual([m.title,m.channel,m.description.length,m.duration],['ドラえもん','ch',600,300])
assert.equal(lib.metaFromInfo(id,{title:'t'}).channel,null)
// openrouter: the model id is encoded in the file name and decoded by list()
assert.equal(lib.modelFor('openrouter','x/y:free'),'x/y:free')
assert.throws(()=>lib.modelFor('openrouter','x/y z'))
assert.throws(()=>lib.modelFor('openrouter','a__b/c'))
assert.equal(lib.modelFor('openrouter'),'google/gemini-3.8-flash')
assert.equal(lib.encode('x/y:free'),'x__y_-free'); assert.equal(lib.decode('x__y_-free'),'x/y:free')
const orp=lib.paths({id:'orrrrrrrrrr',lang:'en',track:'',provider:'openrouter',model:'x/y:free',voice:'gemini-lite-kore'})
assert.equal(path.basename(orp.subs),'en~_~openrouter~x__y_-free.json')
assert.equal(path.basename(orp.voiceDir),'en~_~openrouter~x__y_-free~gemini-lite-kore')
lib.writeJsonAtomic(orp.subs,{created:'2026-12-22T00:00:00Z',hash:'h',cues:[[0,1,'สวัสดี']]})
assert.deepEqual(lib.list('orrrrrrrrrr').items.map(i=>[i.provider,i.model]),[['openrouter','x/y:free']])
{
const {stripJson3,cleanMeta}=lib
assert.deepEqual(stripJson3({wireMagic:'pb3',events:[
  {tStartMs:0,dDurationMs:900,id:7,wpWinPosId:1,segs:[{utf8:'hi',tOffsetMs:0,acAsrConf:200}]},
  {tStartMs:900,aAppend:1,segs:[{utf8:'\n'}]},
  {tStartMs:1000,dDurationMs:5}]}),
  {events:[{tStartMs:0,dDurationMs:900,wpWinPosId:1,segs:[{utf8:'hi',tOffsetMs:0}]},
    {tStartMs:900,aAppend:1,segs:[{utf8:'\n'}]},{tStartMs:1000,dDurationMs:5}]})
assert.equal(stripJson3({events:[{tStartMs:0,segs:[{utf8:'  '}]}]}),null)
assert.equal(stripJson3({}),null)
assert.equal(stripJson3('x'),null)
assert.equal(stripJson3(null),null)
assert.equal(stripJson3({events:[{tStartMs:'0',segs:[{utf8:'a'}]}]}).events[0].tStartMs,undefined)
assert.deepEqual(cleanMeta({title:'T',channel:'C',duration:61.2,extra:1}),{title:'T',channel:'C',duration:61.2})
assert.deepEqual(cleanMeta({title:'x'.repeat(301),channel:5,duration:-5}),{})
assert.deepEqual(cleanMeta({duration:86401}),{})
assert.deepEqual(cleanMeta(null),{})
console.log('PASS stripJson3, cleanMeta')
}
{
  // format 2: covered, list rangeVoices vs voices, recover keeps partial format 2 & cleans *.tmp* and <data>/stop/*
  const crypto=require('node:crypto')
  const sha=t=>crypto.createHash('sha256').update(t,'utf8').digest('hex')
  const prevData=process.env.REDUB_DATA
  process.env.REDUB_DATA=path.join(tmp,'data')
  try {
    const id5='format2xxxx'
    const P=voice=>lib.paths({id:id5,lang:'th',track:'',provider:'local',model:'nllb',voice})
    const rows=[[0,2,'สวัสดี'],[2,4,'ครับ'],[4,6,'[music]'],[10,12,'ตอนสอง'],[12,14,'จบ']]
    const subs2={
      format:2, created:'2026-12-26T00:00:00Z', provider:'local', model:'nllb',
      rows,
      cues:[[0,2,'สวัสดี',0],[2,4,'ครับ',1],[10,12,'ตอนสอง',3],[12,14,'จบ',4]],
      bounds:[[0,2],[3,4]],
      windows:[0],
      complete:false,
    }
    lib.writeJsonAtomic(P().subs, subs2)
    // sub mode covered: rows 0, 1, 2 (row 2 has no Thai cue, still in window 0) -> [0, 10]
    assert.deepEqual(lib.covered(subs2, null, null), [[0, 10]])

    // dub mode: partial format 2 voice with clip 0 valid, clip 1 stale textHash
    const vd=P('edge-premwadee').voiceDir
    fs.mkdirSync(vd,{recursive:true})
    fs.writeFileSync(path.join(vd,'r0.mp3'),'audio0')
    fs.writeFileSync(path.join(vd,'r1.mp3'),'audio1')
    fs.writeFileSync(path.join(vd,'r0.tmp.wav'),'temp')
    fs.writeFileSync(path.join(vd,'voice.json.tmp-999'),'temp')
    const vjPartial={
      format:2, voice:'edge-premwadee', tone:null,
      clips:{
        '0':{start:0,end:2,text:'สวัสดี',textHash:sha('สวัสดี'),rows:[0,0],via:'main'},
        '1':{start:2,end:4,text:'เก่า',textHash:sha('เก่า'),rows:[1,1],via:'main'},
      },
      done:[], altVoice:null, altReason:null, overrun:0, direction:{}, complete:false,
    }
    lib.writeJsonAtomic(path.join(vd,'voice.json'), vjPartial)
    // row 0 valid -> [0,2]; row 1 stale hash -> skipped; row 2 has no Thai cue in window 0 -> [4,10]
    assert.deepEqual(lib.covered(subs2, vjPartial, vd), [[0,2],[4,10]])

    // fix clip 1 textHash -> rows 0,1,2 all count -> merged [[0,10]]
    vjPartial.clips['1']={start:2,end:4,text:'ครับ',textHash:sha('ครับ'),rows:[1,1],via:'main'}
    lib.writeJsonAtomic(path.join(vd,'voice.json'), vjPartial)
    assert.deepEqual(lib.covered(subs2, vjPartial, vd), [[0,10]])

    // list: partial format 2 voice goes under rangeVoices, NOT voices and NOT partialVoices
    const item1=lib.list(id5).items[0]
    assert.deepEqual(item1.voices, [])
    assert.deepEqual(item1.partialVoices, [])
    assert.deepEqual(item1.rangeVoices, [{voice:'edge-premwadee', covered:[[0,10]]}])

    // complete format 2 voice goes under voices, not rangeVoices
    const subsComplete={...subs2, windows:[0,3], complete:true}
    lib.writeJsonAtomic(P().subs, subsComplete)
    const vd2=P('edge-niwat').voiceDir
    fs.mkdirSync(vd2,{recursive:true})
    for (const r of [0,1,3,4]) fs.writeFileSync(path.join(vd2,`r${r}.mp3`),'a')
    const vjComplete={
      format:2, voice:'edge-niwat', tone:null,
      clips:{
        '0':{start:0,end:2,text:'สวัสดี',textHash:sha('สวัสดี'),rows:[0,0],via:'main'},
        '1':{start:2,end:4,text:'ครับ',textHash:sha('ครับ'),rows:[1,1],via:'piper'},
        '3':{start:10,end:12,text:'ตอนสอง',textHash:sha('ตอนสอง'),rows:[3,3],via:'main'},
        '4':{start:12,end:14,text:'จบ',textHash:sha('จบ'),rows:[4,4],via:'main'},
      },
      done:[0,3], altVoice:null, altReason:null, overrun:0, direction:{}, complete:true,
    }
    lib.writeJsonAtomic(path.join(vd2,'voice.json'), vjComplete)
    const item2=lib.list(id5).items[0]
    assert.deepEqual(item2.voices, ['edge-niwat'])
    assert.deepEqual(item2.partialVoices, ['edge-niwat'])
    assert.deepEqual(item2.rangeVoices, [{voice:'edge-premwadee', covered:[[0,10]]}])

    // stale format 2 voice: subs window 1 text changed while voice.json still has done:[0,3], complete:true
    const subsChanged={...subsComplete, cues:subsComplete.cues.map(c=>c[3]===3?[c[0],c[1],'ตอนสองใหม่',c[3]]:c)}
    lib.writeJsonAtomic(P().subs, subsChanged)
    const itemStale=lib.list(id5).items[0]
    assert.deepEqual(itemStale.voices, [], 'stale format 2 voice must not be listed as complete')
    assert.deepEqual(itemStale.partialVoices, [], 'stale format 2 voice must not be in partialVoices')
    assert(itemStale.rangeVoices.some(r=>r.voice==='edge-niwat'), 'stale format 2 voice with valid clips goes in rangeVoices')
    // restore subsComplete for subsequent assertions
    lib.writeJsonAtomic(P().subs, subsComplete)

    // recover: keeps partial format 2 dir, deletes *.tmp* files inside it, leftover .listen/.listen-* dirs, and stale <data>/stop/*
    const stopDir=path.join(process.env.REDUB_DATA,'stop')
    fs.mkdirSync(stopDir,{recursive:true})
    fs.writeFileSync(path.join(stopDir,'stale-stop'),'')
    const listenDir=vd+'.listen'
    const listenTmpDir=vd+'.listen-xyz123'
    fs.mkdirSync(listenDir,{recursive:true})
    fs.writeFileSync(path.join(listenDir,'orig.webm'),'audio')
    fs.mkdirSync(listenTmpDir,{recursive:true})
    fs.writeFileSync(path.join(listenTmpDir,'chunk.mp3'),'chunk')
    lib.recover()
    assert(fs.existsSync(path.join(vd,'voice.json')),'partial format 2 kept')
    assert(fs.existsSync(path.join(vd,'r0.mp3')),'clip kept')
    assert(!fs.existsSync(path.join(vd,'r0.tmp.wav')),'tmp wav deleted')
    assert(!fs.existsSync(path.join(vd,'voice.json.tmp-999')),'tmp voice.json deleted')
    assert(!fs.existsSync(listenDir),'leftover .listen folder deleted')
    assert(!fs.existsSync(listenTmpDir),'leftover .listen-* folder deleted')
    assert.deepEqual(fs.readdirSync(stopDir),[],'stale stop files deleted')
    console.log('PASS format 2 covered, rangeVoices, recover')
  } finally {
    if (prevData===undefined) delete process.env.REDUB_DATA; else process.env.REDUB_DATA=prevData
  }
}
console.log('PASS library paths, list, recover')
} finally { fs.rmSync(tmp,{recursive:true,force:true}) }
