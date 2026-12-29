// The voice catalog (voices.json) and the keys file, without any network.
const assert=require('node:assert/strict')
const fs=require('node:fs'), path=require('node:path'), os=require('node:os')
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'redub-voices-'))
process.env.REDUB_LIBRARY=path.join(tmp,'library')
const voices=require('./voices.cjs')

const keys=path.join(tmp,'keys.env')
fs.writeFileSync(keys,'# c\nexport OPENROUTER_API_KEY="sk-or-v1-abc"\r\nEMPTY=\n\nnot a line\n')
assert.deepEqual(voices.readKeys(keys),{OPENROUTER_API_KEY:'sk-or-v1-abc',EMPTY:''})
assert.deepEqual(voices.readKeys(path.join(tmp,'missing.env')),{})

const cat=voices.load()
const ids=cat.voices.map(v=>v.id)
assert.equal(new Set(ids).size,ids.length,'ids are unique')
for (const id of ids) assert.match(id,/^[a-z0-9][a-z0-9.-]{0,40}$/)
assert.deepEqual(ids.slice(0,3),['edge-premwadee','edge-niwat','piper'])
assert.equal(ids.length,11)
assert.equal(voices.byId('gemini-lite-kore').model,'google/gemini-3.8-flash-lite-tts')

const none=voices.list({},35000)
const kore=none.find(v=>v.id==='gemini-lite-kore')
assert.deepEqual([kore.ready,kore.why,kore.free],[false,'ยังไม่มี OPENROUTER_API_KEY บนเครื่อง service',false])
assert.equal(none.find(v=>v.id==='edge-niwat').ready,true)
assert.equal(voices.list({OPENROUTER_API_KEY:''},1).find(v=>v.id==='gemini-lite-kore').ready,false,'an empty key is no key')
const some=voices.list({OPENROUTER_API_KEY:'x'},5625)
assert.deepEqual([some.find(v=>v.id==='gemini-lite-kore').ready,some.find(v=>v.id==='gemini-lite-kore').usd],[true,0.07])
assert.equal(some.find(v=>v.id==='edge-niwat').usd,0)
assert(!JSON.stringify(voices.list({OPENROUTER_API_KEY:'sk-or-v1-secret'},1)).includes('secret'),'no key in the list')

// characters to estimate from: the subs if made, else the clip length, else 0
const lib=require('./library.cjs')
const spec={id:'abcdefghijk',lang:'ja',track:'a.ja',provider:'gemini',model:'gemini-4-neon-medium'}
assert.equal(voices.charsFor(spec),0)
lib.writeJsonAtomic(lib.paths({id:spec.id}).meta,{format:1,id:spec.id,title:'t',duration:900})
assert.equal(voices.charsFor(spec),11250)
lib.writeJsonAtomic(lib.paths(spec).subs,{format:1,cues:[[0,1,'สวัสดี'],[1,2,'ครับ']]})
assert.equal(voices.charsFor(spec),10)
// charsFor with range: only cues overlapping (from, to)
lib.writeJsonAtomic(lib.paths(spec).subs,{format:2,complete:true,rows:[[0,2,'a'],[10,12,'b'],[20,22,'c']],bounds:[[0,2]],windows:[0],
  cues:[[0,2,'สวัสดี',0],[10,12,'ครับ',1],[20,22,'ขอบคุณ',2]]})
assert.equal(voices.charsFor({...spec,from:0,to:5}),6)
assert.equal(voices.charsFor({...spec,from:9,to:15}),4)
assert.equal(voices.charsFor({...spec,from:0,to:25}),16)
// without subs: span duration at catalog rate
const noSubs={id:'nosubsrangx',lang:'ja',track:'a.ja',provider:'gemini',model:'gemini-4-neon-medium'}
lib.writeJsonAtomic(lib.paths({id:noSubs.id}).meta,{format:1,id:noSubs.id,title:'t',duration:900})
assert.equal(voices.charsFor({...noSubs,from:0,to:450}),5625)
// 900 s costs the same before translation and after it, with the Thai characters such a clip really holds
const whole={...noSubs,id:'wholeclipab'}
lib.writeJsonAtomic(lib.paths({id:whole.id}).meta,{format:1,id:whole.id,title:'t',duration:900})
const prices=()=>voices.list({},voices.charsFor(whole)).map(v=>v.usd)
const before=prices()
lib.writeJsonAtomic(lib.paths(whole).subs,{format:1,cues:[[0,900,'ก'.repeat(11250)]]})
assert.equal(voices.charsFor(whole),11250)
assert.deepEqual(prices(),before)
console.log('PASS voices catalog, keys file, estimate')
