const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const {execFileSync}=require('node:child_process')
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'redub-test-'))
process.env.REDUB_LIBRARY=dir; process.env.REDUB_DRY='1'; process.env.REDUB_KEYS=path.join(dir,'no-keys.env')
process.env.REDUB_SEPARATE_FAKE='2'; process.env.REDUB_CHUNK_BYTES='16384'
const lib=require('./library.cjs')
const fakes=fs.mkdtempSync(path.join(os.tmpdir(),'redub-fakes-'))
const fake=(name,info)=>{const f=path.join(fakes,name+'.json'); fs.writeFileSync(f,JSON.stringify(info)); return f}
const FAKE_JA=fake('ja',{language:'ja',subtitles:{},automatic_captions:{'ja-orig':[{}]},title:'T'})
process.env.REDUB_TRACKS_FAKE=FAKE_JA
const {identify,dispatch,update,origin,jobsFor,finish,errorLine,childKeys,childEnv,bgLine,idle,load,QUEUE_FILE,failureLine}=require('./service.cjs')
const spec={id:'abcdefghijk',track:'a.ja',lang:'ja',provider:'gemini',mode:'sub'}
;(async()=>{
try {
  assert.match(origin,/^chrome-extension:\/\/[a-p]{32}$/)
  assert.throws(()=>identify({...spec,id:'../unsafe'}))
  assert.throws(()=>identify({...spec,provider:'custom'}))
  assert.throws(()=>identify({...spec,track:'../path'}))
  assert.throws(()=>identify({...spec,mode:'karaoke'}))
  assert.equal(identify(spec).subs,`${dir}/abcdefghijk/subs/ja~a.ja~gemini~gemini-4-neon-medium.json`)
  assert.throws(()=>identify({...spec,model:'nope'}),/Invalid job/)
  assert.throws(()=>identify({...spec,lang:'th',provider:'local',model:'gemini-4-neon-low'}),/Invalid job/)
  assert.equal(identify(spec).model,'gemini-4-neon-medium','old extension sends no model')
  assert.equal(identify({...spec,provider:'local'}).model,'nllb')
  assert.notEqual(identify({...spec,model:'gemini-4-carbon-low'}).slot,identify(spec).slot)
  {
    const two={...spec,id:'twomodelsxx'}
    dispatch({...two,action:'create'}); dispatch({...two,model:'gemini-4-carbon-low',action:'create'})
    assert(jobsFor(two) && jobsFor({...two,model:'gemini-4-carbon-low'}) && jobsFor(two)!==jobsFor({...two,model:'gemini-4-carbon-low'}))
    const carbon={...spec,id:'carbonready',model:'gemini-4-carbon-low'}
    lib.writeJsonAtomic(identify(carbon).subs,{format:1,created:'2026-12-16T01:00:00Z',provider:'gemini',model:'gemini-4-carbon-low',hash:'c',rows:[],cues:[[1,2,'สวัสดี']]})
    const r=dispatch({...carbon,action:'status'})
    assert.deepEqual([r.stage,r.model],['ready','gemini-4-carbon-low'])
    assert.equal(dispatch({...carbon,model:undefined,action:'status'}).stage,'idle','other model is a separate item')
  }
  assert.throws(()=>identify({...spec,voice:'robot'}))
  assert.equal(identify(spec).slot,'ja~a.ja~gemini~gemini-4-neon-medium~sub')
  assert.equal(identify({...spec,mode:'dub'}).voice,'edge-premwadee','voice defaults')
  assert.equal(identify({...spec,mode:'dub'}).slot,'ja~a.ja~gemini~gemini-4-neon-medium~edge-premwadee')
  assert.equal(dispatch({...spec,action:'status'}).stage,'idle')
  const job=identify(spec)
  update(job,'Transcript')
  assert.equal(job.pct,20)
  update(job,'Gemini 48 / 96')
  assert.equal(job.pct,75)
  update({...job,mode:'dub'},'Voice 10 / 20')
  lib.writeJsonAtomic(identify(spec).source,{events:[]})
  lib.writeJsonAtomic(identify(spec).subs,{format:1,created:'2026-12-15T01:00:00Z',provider:'gemini',hash:'h1',rows:[[1,2,'x']],cues:[[1,2,'สวัสดี']]})
  const ready=dispatch({...spec,action:'status'})
  assert.deepEqual([ready.stage,ready.created,ready.source,ready.cues.length],['ready','2026-12-15T01:00:00Z','cc',1])
  assert.equal(dispatch({id:spec.id,action:'library'}).items[0].provider,'gemini')
  assert.throws(()=>dispatch({...spec,action:'audio',index:0}))
  assert.equal(dispatch({...spec,action:'create'}).stage,'ready','plain create reuses')
  assert.equal(dispatch({...spec,action:'create',force:true}).stage,'probe','force starts a new job')
  assert.equal(dispatch({...spec,action:'create',force:true}).stage,'probe','running job is not stacked')
  // voice made from other subs is not ready
  const dub={...spec,mode:'dub',voice:'edge-niwat'}
  lib.writeJsonAtomic(identify(dub).voiceDir+'/voice.json',{format:1,voice:'edge-niwat',subsHash:'old',fallbackLines:[],cues:[[1,2,'สวัสดี']]})
  fs.writeFileSync(identify(dub).voiceDir+'/0.mp3','x')
  assert.equal(dispatch({...dub,action:'status'}).stage,'idle')
  assert.deepEqual(dispatch({id:spec.id,action:'library'}).items[0].staleVoices,['edge-niwat'])
  // a job that was ready in the map is re-checked when subs change
  lib.writeJsonAtomic(identify(dub).voiceDir+'/voice.json',{format:1,voice:'edge-niwat',subsHash:'h1',fallbackLines:[],cues:[[1,2,'สวัสดี']]})
  assert.equal(dispatch({...dub,action:'status'}).stage,'ready')
  assert.equal(dispatch({...dub,action:'audio',index:0}).audio,Buffer.from('x').toString('base64'))
  assert.throws(()=>dispatch({...dub,action:'audio',index:-1}))
  lib.writeJsonAtomic(identify(dub).voiceDir+'/voice.json',{format:1,voice:'edge-niwat',subsHash:'h1',fallbackLines:[0],altVoice:'edge-premwadee',altVoiceLines:[3,4],cues:[[1,2.5,'สวัสดี']]})
  const ds=dispatch({...dub,action:'status'})
  assert.deepEqual([ds.stage,ds.fallback,ds.cues[0][1],ds.subs[0][1],ds.voice],['ready',1,2.5,2,'edge-niwat'])
  assert.deepEqual([ds.alternate,ds.altVoice,ds.altLabel,ds.altReason],[2,'edge-premwadee','Edge • เปรมวดี (หญิง)',undefined])
  assert.equal(dispatch({...dub,action:'status',uiLang:'en'}).altLabel,'Edge • Premwadee (female)','altLabel follows uiLang')
  lib.writeJsonAtomic(identify(dub).voiceDir+'/voice.json',{format:1,voice:'edge-niwat',subsHash:'h1',fallbackLines:[],altVoice:'edge-premwadee',altVoiceLines:[3],altReason:'credit',cues:[[1,2.5,'สวัสดี']]})
  assert.equal(dispatch({...dub,action:'status'}).altReason,'credit')
  // a voice said sentence by sentence counts the subtitle lines behind its clips
  lib.writeJsonAtomic(identify(dub).voiceDir+'/voice.json',{format:1,voice:'edge-niwat',subsHash:'h1',fallbackLines:[1],altVoice:'edge-premwadee',altVoiceLines:[0,1],altReason:'error',groups:[[0,2],[3,3]],cues:[[1,2.5,'สวัสดี']]})
  const gs=dispatch({...dub,action:'status'})
  assert.deepEqual([gs.fallback,gs.alternate],[1,4])
  lib.writeJsonAtomic(identify(dub).voiceDir+'/voice.json',{format:1,voice:'edge-niwat',subsHash:'h1',fallbackLines:[],cues:[[1,2,'สวัสดี']]})
  lib.writeJsonAtomic(identify(spec).subs,{...lib.readJson(identify(spec).subs),hash:'h2'})
  assert.equal(dispatch({...dub,action:'status'}).stage,'idle','a voice made from old subs is no longer ready')
  assert.deepEqual(dispatch({id:spec.id,action:'library'}).items[0].staleVoices,['edge-niwat'])
  // failed force keeps the old subtitles usable
  finish(jobsFor(spec),1)
  const back=dispatch({...spec,action:'status'})
  assert.deepEqual([back.stage,back.lastError],['ready','probe'])
  assert.equal(jobsFor(spec).force,false,'flags cleared after finish')
  // failed first run is an error
  const other={...spec,id:'bbbbbbbbbbb'}
  dispatch({...other,action:'create'})
  finish(jobsFor(other),1,'ValueError: Invalid Thai line from Claude')
  assert.deepEqual([dispatch({...other,action:'status'}).stage,dispatch({...other,action:'status'}).failedAt],['error','probe'])
  // why it failed reaches the panel and the library page
  assert.equal(dispatch({...other,action:'status'}).detail,'ValueError: Invalid Thai line from Claude')
  assert.equal(dispatch({action:'queue'}).jobs.find(j=>j.id===other.id).detail,'ValueError: Invalid Thai line from Claude')
  assert.deepEqual([errorLine('Traceback (most recent call last):'),errorLine('  File "dub.py", line 3'),
    errorLine('ValueError: Invalid Thai line from Claude'),errorLine('Error: Usage: node prepare.cjs'),errorLine('x'.repeat(5)+'Error: '+'y'.repeat(300)).length],
    [undefined,undefined,'ValueError: Invalid Thai line from Claude','Error: Usage: node prepare.cjs',200])
  // a key never shows in a failure message
  const leak=errorLine('RuntimeError: HTTP 401 Bearer sk-or-v1-abc123 for sk-or-v1-def')
  assert(leak && !/sk-or|abc123|def$/.test(leak),leak)
  // voices: the catalog, with readiness from the keys file; paid voices need their key to be created
  const keyFile=path.join(fakes,'keys.env')
  fs.writeFileSync(keyFile,'')
  process.env.REDUB_KEYS=keyFile
  const vs=dispatch({action:'voices'})
  assert.deepEqual([vs.voices.length,vs.chars],[11,0])
  assert.equal(vs.voices.find(v=>v.id==='gemini-lite-kore').ready,false)
  assert.deepEqual(vs.translators,{openrouter:{ready:false,why:'ใส่ OPENROUTER_API_KEY ใน '+keyFile}},'no uiLang: Thai, with the real keys path')
  {
    const en=dispatch({action:'voices',uiLang:'en'})
    assert(!/[\u0E00-\u0E7F]/.test(JSON.stringify(en)),JSON.stringify(en))
    assert(en.translators.openrouter.why.includes(keyFile),en.translators.openrouter.why)
    assert.equal(en.voices.find(v=>v.id==='gemini-lite-kore').why,'OPENROUTER_API_KEY is not set on the service machine')
    assert.equal(typeof en.voices[0].label,'string')
    // uiLang is the interface language only: the job keeps the subtitle language it was given
    const ui={...spec,id:'uilangjobxx',lang:'ja'}
    dispatch({...ui,action:'create',uiLang:'en'})
    assert.equal(jobsFor(ui).lang,'ja')
    dispatch({...ui,id:'uilangjobth',action:'create',uiLang:'th'})
    assert.equal(jobsFor({...ui,id:'uilangjobth'}).lang,'ja')
  }
  const paid={...spec,id:'paidvoice01',mode:'dub',voice:'gemini-lite-kore'}
  assert.throws(()=>dispatch({...paid,action:'create'}),/Voice not ready/)
  assert.equal(dispatch({...paid,action:'status'}).stage,'idle','status of a not-ready voice is fine')
  assert.throws(()=>dispatch({action:'enqueue',id:'paidvoice02',provider:'gemini',mode:'dub',voice:'gemini-lite-kore'}),/Voice not ready/)
  assert.equal(dispatch({action:'voices',id:'../etc'}).chars,0,'a bad id reads nothing')
  fs.writeFileSync(keyFile,'OPENROUTER_API_KEY=sk-or-v1-test\n')
  assert.equal(dispatch({action:'voices'}).voices.find(v=>v.id==='gemini-lite-kore').ready,true)
  assert(!JSON.stringify(dispatch({action:'voices'})).includes('sk-or'),'no key in the answer')
  assert.equal(dispatch({...paid,action:'create'}).stage,'probe')
  // a job's environment gets only the keys the catalog names, never PATH or other providers' keys
  fs.writeFileSync(keyFile,'PATH=/nowhere\nANTHROPIC_API_KEY=sk-ant-x\nOPENROUTER_API_KEY=sk-or-v1-test\n')
  assert.deepEqual(childKeys(),{OPENROUTER_API_KEY:'sk-or-v1-test'})
  assert.throws(()=>identify({...spec,mode:'dub',voice:'nope'}))
  // OpenRouter model: the job's orModel (options page) > OPENROUTER_MODEL in keys.env > built-in
  const ors={...spec,id:'orjobxxxxxx',provider:'openrouter'}
  assert.equal(identify(ors).model,'google/gemini-3.8-flash')
  fs.writeFileSync(keyFile,'OPENROUTER_API_KEY=sk-or-v1-test\nOPENROUTER_MODEL=acme/keys-model\n')
  assert.equal(identify(ors).model,'acme/keys-model')
  assert.equal(identify({...ors,orModel:'acme/page-model:free'}).model,'acme/page-model:free')
  assert.equal(identify({...spec,orModel:'acme/page-model'}).orModel,'acme/page-model','a gemini job still knows the director model')
  assert.equal(identify(spec).orModel,'acme/keys-model')
  assert.throws(()=>identify({...ors,orModel:'not a model'}),/Invalid job/)
  fs.writeFileSync(keyFile,'OPENROUTER_API_KEY=sk-or-v1-test\nOPENROUTER_MODEL=bad model\n')
  assert.equal(identify(ors).model,'google/gemini-3.8-flash','a bad keys.env value falls back to the built-in')
  assert.match(identify(ors).subs,/ja~a\.ja~openrouter~google__gemini-3\.8-flash\.json$/)
  const env=childEnv(identify({...ors,orModel:'acme/page-model',mode:'dub',voice:'gemini-lite-kore'}))
  assert.equal(env.REDUB_OPENROUTER_MODEL,'acme/page-model'); assert.equal(env.REDUB_MODEL,'acme/page-model')
  assert.equal(childEnv(identify({...spec,orModel:'acme/dir'})).REDUB_OPENROUTER_MODEL,'acme/dir')
  assert(!('OPENROUTER_MODEL' in env),'keys.env model reaches the child only resolved')
  const orjob={stage:'translate',pct:55,mode:'sub'}; update(orjob,'OpenRouter 20 / 40'); assert.equal(orjob.pct,75)
  // an OpenRouter translation needs the key, even for subtitles only
  fs.writeFileSync(keyFile,'')
  assert.throws(()=>dispatch({...ors,action:'create'}),/Translator not ready/)
  assert.throws(()=>dispatch({action:'enqueue',id:'orjobyyyyyy',provider:'openrouter',mode:'sub'}),/Translator not ready/)
  fs.writeFileSync(keyFile,'OPENROUTER_API_KEY=sk-or-v1-test\n')
  assert.equal(dispatch({...ors,action:'create'}).stage,'probe')
  assert.equal(dispatch({action:'version'}).openrouterModel,'google/gemini-3.8-flash')
  fs.writeFileSync(keyFile,'PATH=/nowhere\nANTHROPIC_API_KEY=sk-ant-x\nOPENROUTER_API_KEY=sk-or-v1-test\n')
  // dry mode never sets active: a second queued create also reaches probe
  assert.equal(dispatch({...other,id:'ccccccccccc',action:'create'}).stage,'probe')
  // repair on a ready dub slot starts a new job
  lib.writeJsonAtomic(identify(dub).voiceDir+'/voice.json',{format:1,voice:'edge-niwat',subsHash:'h2',fallbackLines:[],cues:[[1,2,'สวัสดี']]})
  assert.equal(dispatch({...dub,action:'status'}).stage,'ready')
  assert.equal(dispatch({...dub,action:'create',repair:true}).stage,'probe')
  const {timedRows}=require('./transcript.cjs')
  assert.deepEqual(timedRows([['0:03','こんにちは'],['0:03','みんな'],['0:06','[音楽]'],['1:02:03','Hello']],3730),[[3,6,'こんにちは みんな'],[3723,3730,'Hello']])
  {
    const j={pct:0}
    bgLine(j,'Download'); assert.deepEqual([j.phase,j.pct],['download',2])
    bgLine(j,'Separate 0'); assert.deepEqual([j.phase,j.pct],['load',2],'model loading keeps the download pct')
    bgLine(j,'Separate 3'); assert.deepEqual([j.phase,j.pct],['separate',3])
    bgLine(j,'Encode'); assert.deepEqual([j.phase,j.pct],['encode',96])
  }
  {
    // dub on top of existing subtitles says so, before and while the job runs
    const sub={id:'reusesubsxx',lang:'ja',track:'',provider:'gemini',mode:'sub'}, dub={...sub,mode:'dub'}
    assert.equal(dispatch({...dub,action:'status'}).hasSubs,false)
    lib.writeJsonAtomic(identify(sub).subs,{format:1,created:'2026-12-16T01:00:00Z',provider:'gemini',model:'gemini-4-neon-medium',hash:'r',rows:[],cues:[[1,2,'สวัสดี']]})
    const idle=dispatch({...dub,action:'status'})
    assert.deepEqual([idle.stage,idle.hasSubs],['idle',true])
    const run=dispatch({...dub,action:'create'})
    assert.deepEqual([run.stage,run.reuse],['probe',true])
    assert.equal(dispatch({...dub,action:'status'}).reuse,true)
    const redo={...dub,voice:'edge-niwat'}
    assert.equal(dispatch({...redo,action:'create',force:true}).reuse,false,'a forced job translates again')
  }
  // background separation: own queue, fake worker, chunked delivery
  const bg='bbbbbbbbbbb'
  const other2={id:'ccccccccccc',lang:'ja',track:'',provider:'gemini',mode:'sub'}
  const waitFor=async(ok,ms)=>{for(const end=Date.now()+ms;!ok();){if(Date.now()>end)throw Error('timeout');await new Promise(r=>setTimeout(r,200))}}
  assert.equal(dispatch({id:bg,action:'separate'}).background,'running')
  const bgList=()=>dispatch({action:'queue'}).background.map(j=>[j.id,j.state])
  assert.deepEqual(bgList(),[[bg,'running']],'queue reports background jobs')
  assert.equal(dispatch({...other2,action:'create'}).stage,'probe','sub queue is not blocked by a background job')
  await waitFor(()=>dispatch({id:bg,action:'library'}).background==='ready',10000)
  assert.deepEqual(bgList(),[],'finished background jobs are not listed')
  const file=lib.paths({id:bg}).background
  const c=dispatch({id:bg,action:'background',offset:0})
  assert.equal(c.total,fs.statSync(file).size)
  const parts=[]; for(let o=0;o<c.total;o+=16384) parts.push(Buffer.from(dispatch({id:bg,action:'background',offset:o}).data,'base64'))
  assert(parts.length>1,'the fake file spans several chunks')
  assert(Buffer.concat(parts).equals(fs.readFileSync(file)))
  assert.throws(()=>dispatch({id:bg,action:'background',offset:c.total+1}))
  assert.equal(dispatch({id:bg,action:'separate'}).background,'ready','never re-runs')
  assert.equal(fs.readdirSync(path.dirname(file)).filter(f=>f.includes('.tmp-')).length,0)
  // failure path: error state, no tmp left, separate re-queues
  const bad='ddddddddddd'
  process.env.REDUB_SEPARATE_FAKE_FAIL='1'
  assert.equal(dispatch({id:bad,action:'separate'}).background,'running')
  await waitFor(()=>dispatch({id:bad,action:'library'}).background==='error',10000)
  assert.match(dispatch({id:bad,action:'library'}).backgroundError,/fake failure: yt-dlp exploded/)
  assert.equal(fs.existsSync(lib.paths({id:bad}).background),false)
  assert.deepEqual(fs.readdirSync(path.dirname(lib.paths({id:bad}).background)),[])
  delete process.env.REDUB_SEPARATE_FAKE_FAIL
  assert.equal(dispatch({id:bad,action:'separate'}).background,'running','error is re-queueable')
  await waitFor(()=>dispatch({id:bad,action:'library'}).background==='ready',10000)
  fs.rmSync(lib.paths({id:bad}).background)
  assert.equal(dispatch({id:bad,action:'library'}).background,'none','ready without a file is not ready')
  console.log('PASS library paths, status, force, stale voice, input checks, audio')
  // link jobs: queued without a track, resolved by probe, then a normal job
  {
    const q=id=>dispatch({action:'queue'}).jobs.filter(j=>j.id===id)
    const link={id:'linkaaaaaaa',provider:'gemini',mode:'sub'}
    const first=dispatch({...link,action:'enqueue'})
    assert.equal(first.key,'linkaaaaaaa:auto~gemini~gemini-4-neon-medium~sub')
    assert.equal(first.duplicate,undefined)
    assert.equal(dispatch({...link,action:'enqueue'}).duplicate,true,'same link twice')
    assert.equal(q(link.id).length,1)
    assert.equal(q(link.id)[0].stage,'resolve')
    assert.throws(()=>dispatch({action:'enqueue',id:'../bad',provider:'gemini',mode:'sub'}))
    assert.throws(()=>dispatch({action:'enqueue',id:'linkaaaaaaa',provider:'gemini',model:'nope',mode:'sub'}))
    await idle()
    const [r]=q(link.id)
    assert.deepEqual([r.lang,r.track,r.stage,r.title,r.key],['ja','a.ja','probe','T','linkaaaaaaa:ja~a.ja~gemini~gemini-4-neon-medium~sub'])
    const st=dispatch({action:'status',id:'linkaaaaaaa',lang:'ja',track:'a.ja',provider:'gemini',mode:'sub'})
    assert.equal(st.stage,'probe','the panel sees the resolved job')
    assert.equal(jobsFor({id:'linkaaaaaaa',lang:'ja',track:'a.ja',provider:'gemini',mode:'sub'}).added!==undefined,true)
    assert.equal(dispatch({...link,action:'enqueue'}).duplicate,true,'resolved job is still a duplicate')
    const lj=dispatch({id:link.id,action:'library'}).jobs
    assert.deepEqual(lj.map(j=>[j.key,j.stage,j.lang,j.track,j.provider,j.model,j.mode,j.voice]),[[r.key,'probe','ja','a.ja','gemini','gemini-4-neon-medium','sub','edge-premwadee']])
    assert.deepEqual(dispatch({id:'abcdefghijk',action:'library'}).jobs.filter(j=>j.stage==='ready'),[],'library jobs are unfinished only')
  }
  {
    // already in the library: sub is a duplicate, dub is new work
    const id='linkbbbbbbb'
    lib.writeJsonAtomic(identify({id,lang:'en',track:'.en',provider:'gemini',model:'gemini-4-neon-medium',mode:'sub'}).subs,{format:1,created:'2026-12-17T01:00:00Z',provider:'gemini',model:'gemini-4-neon-medium',hash:'b',rows:[],cues:[[1,2,'สวัสดี']]})
    const sub=dispatch({action:'enqueue',id,provider:'gemini',model:'gemini-4-neon-medium',mode:'sub'})
    assert.deepEqual([sub.duplicate,sub.stage,sub.pct],[true,'ready',100])
    assert.equal(sub.key,id+':en~.en~gemini~gemini-4-neon-medium~sub')
    const dub=dispatch({action:'enqueue',id,provider:'gemini',mode:'dub',voice:'edge-niwat'})
    assert.equal(dub.duplicate,undefined)
    assert.equal(dub.key,id+':auto~gemini~gemini-4-neon-medium~edge-niwat')
    await idle()
    // resolved to ja/a.ja (the fake), not the library's track: a separate job
    assert.equal(dispatch({action:'queue'}).jobs.filter(j=>j.id===id).length,1)
  }
  {
    // probe failure: error, and the queue moves on
    process.env.REDUB_TRACKS_FAKE=path.join(__dirname,'fixtures/info-error.json')
    process.env.REDUB_TRACKS_FAKE_DELAY='200'
    const e=dispatch({action:'enqueue',id:'linkerrorxx',provider:'gemini',mode:'sub'})
    assert.equal(e.stage,'resolve')
    const after={id:'afterlinkxx',lang:'ja',track:'',provider:'gemini',mode:'sub'}
    assert.equal(dispatch({...after,action:'create'}).stage,'queued','waits behind the probe')
    assert.throws(()=>dispatch({action:'remove',key:e.key}),'a probing job cannot be removed')
    assert.equal(dispatch({action:'queue'}).jobs.filter(j=>j.key===e.key).length,1)
    const qs=dispatch({action:'queue'}).jobs
    assert.equal(qs.find(j=>j.id==='afterlinkxx').position,1)
    await idle()
    const [bad]=dispatch({action:'queue'}).jobs.filter(j=>j.key===e.key)
    assert.deepEqual([bad.stage,bad.failedAt,bad.error],['error','resolve','track-failed'])
    assert.equal(dispatch({...after,action:'status'}).stage,'probe','next job started')
    delete process.env.REDUB_TRACKS_FAKE_DELAY
    process.env.REDUB_TRACKS_FAKE=fake('fr',{language:'fr',subtitles:{fr:[{}]}})
    const n=dispatch({action:'enqueue',id:'linknosubsx',provider:'gemini',mode:'sub'})
    await idle()
    assert.equal(dispatch({action:'queue'}).jobs.find(j=>j.key===n.key).error,'no-track')
    // remove: error goes, running stays
    assert.deepEqual(dispatch({action:'remove',key:n.key}),{removed:true})
    assert.equal(dispatch({action:'queue'}).jobs.some(j=>j.key===n.key),false)
    const running=dispatch({action:'queue'}).jobs.find(j=>j.id==='afterlinkxx')
    assert.throws(()=>dispatch({action:'remove',key:running.key}))
    assert.throws(()=>dispatch({action:'remove',key:'nosuchjob'}))
    // a retry of a failed link makes a fresh job
    process.env.REDUB_TRACKS_FAKE=FAKE_JA
    assert.equal(dispatch({action:'enqueue',id:'linkerrorxx',provider:'gemini',mode:'sub'}).duplicate,undefined)
    await idle()
    assert.equal(dispatch({action:'queue'}).jobs.find(j=>j.id==='linkerrorxx').stage,'probe')
  }
  {
    // Thai-only clip: local translator, no Gemini model
    process.env.REDUB_TRACKS_FAKE=fake('th',{language:'ja',subtitles:{th:[{}]}})
    dispatch({action:'enqueue',id:'linkthaixxx',provider:'gemini',model:'gemini-4-carbon-low',mode:'sub'})
    await idle()
    const [t]=dispatch({action:'queue'}).jobs.filter(j=>j.id==='linkthaixxx')
    assert.deepEqual([t.provider,t.model,t.lang,t.track],['local','nllb','th','.th'])
    process.env.REDUB_TRACKS_FAKE=FAKE_JA
  }
  {
    // panel create and link enqueue that land on one key share one job
    const id='samejobxxxx', s={id,lang:'ja',track:'a.ja',provider:'gemini',mode:'sub'}
    process.env.REDUB_TRACKS_FAKE_DELAY='200'
    dispatch({action:'enqueue',id:'holdqueuexx',provider:'gemini',mode:'sub'})
    const e=dispatch({action:'enqueue',id,provider:'gemini',mode:'sub'})
    assert.equal(e.stage,'queued')
    assert.equal(dispatch({action:'queue'}).jobs.find(j=>j.key===e.key).position,1)
    assert.deepEqual(dispatch({action:'library',id}).jobs.map(j=>[j.stage,j.position]),[['queued',1]],'the panel sees the place in line')
    dispatch({...s,action:'create'})
    await idle()
    delete process.env.REDUB_TRACKS_FAKE_DELAY
    assert.equal(dispatch({action:'queue'}).jobs.filter(j=>j.id===id).length,1,'the resolved duplicate is dropped')
    assert.equal(dispatch({action:'library',id}).jobs.length,1)
  }
  {
    // a failed link drops out once the clip is ready on another track; other voices stay
    const id='prunedxxxxx', q=()=>dispatch({action:'queue'}).jobs.filter(j=>j.id===id)
    process.env.REDUB_TRACKS_FAKE=path.join(__dirname,'fixtures/info-error.json')
    dispatch({action:'enqueue',id,provider:'gemini',mode:'sub'})
    dispatch({action:'enqueue',id,provider:'gemini',mode:'dub',voice:'edge-niwat'})
    await idle()
    process.env.REDUB_TRACKS_FAKE=FAKE_JA
    assert.deepEqual(q().map(j=>j.stage),['error','error'])
    const s={id,lang:'en',track:'.en',provider:'gemini',mode:'sub'}
    dispatch({...s,action:'create'})
    lib.writeJsonAtomic(identify(s).subs,{format:1,created:'2026-12-17T02:00:00Z',provider:'gemini',model:'gemini-4-neon-medium',hash:'p',rows:[],cues:[[1,2,'สวัสดี']]})
    finish(jobsFor(s),0)
    assert.deepEqual(q().map(j=>[j.stage,j.mode]),[['error','dub']])
    assert.deepEqual(JSON.parse(fs.readFileSync(QUEUE_FILE(),'utf8')).jobs.filter(j=>j.id===id).map(j=>j.mode),['dub'],'saved after pruning')
  }
  {
    // videos: folders with subtitles only, newest first
    const sub=(id,created)=>lib.writeJsonAtomic(identify({id,lang:'ja',track:'',provider:'gemini',mode:'sub'}).subs,{format:1,created,provider:'gemini',model:'gemini-4-neon-medium',hash:'v',rows:[],cues:[[1,2,'x']]})
    sub('videooldxxx','2026-01-01T00:00:00Z'); sub('videonewxxx','2027-01-01T00:00:00Z')
    lib.writeJsonAtomic(lib.paths({id:'videonewxxx'}).meta,{format:1,id:'videonewxxx',title:'New one',channel:'Ch',duration:61})
    fs.mkdirSync(path.join(dir,'emptyvideox'))
    fs.writeFileSync(path.join(dir,'notafolder1'),'x')
    const v=dispatch({action:'videos'}).videos
    const ids=v.map(x=>x.id)
    assert(ids.indexOf('videonewxxx')<ids.indexOf('videooldxxx'))
    assert.equal(ids[0],'videonewxxx')
    const nv=v[0]
    assert.deepEqual([nv.title,nv.channel,nv.duration,nv.updated,nv.items.length,nv.background],['New one','Ch',61,'2027-01-01T00:00:00Z',1,false])
    assert.equal(v.find(x=>x.id==='videooldxxx').title,null)
    assert(!ids.includes('emptyvideox') && !ids.includes('notafolder1') && !ids.includes('queue.json'))
    assert(fs.existsSync(QUEUE_FILE()),'queue.json sits in the library root')
  }
  {
    // queue.json: saved on change, restored on start
    const saved=JSON.parse(fs.readFileSync(QUEUE_FILE(),'utf8'))
    assert.equal(saved.format,1)
    assert.equal(QUEUE_FILE(),path.join(dir,'queue.json'))
    const e=saved.jobs.find(j=>j.id==='linkerrorxx')
    assert.deepEqual(Object.keys(e).sort(),['added','direct','force','id','lang','mode','model','orModel','provider','repair','stage','track','voice'])
    assert.equal(e.direct,'listen','a job without a direction choice listens to the original')
    assert(!saved.jobs.some(j=>j.stage==='ready'))
    process.env.REDUB_TRACKS_FAKE_DELAY='200'
    const pend=dispatch({action:'enqueue',id:'savedlinkxx',provider:'claude',mode:'dub',voice:'piper',direct:'fast'})
    const raw=JSON.parse(fs.readFileSync(QUEUE_FILE(),'utf8')).jobs.find(j=>j.id==='savedlinkxx')
    assert.deepEqual([raw.stage,raw.provider,raw.model,raw.voice,raw.lang,raw.direct],['resolve','claude','default','piper',undefined,'fast'])
    await idle()
    delete process.env.REDUB_TRACKS_FAKE_DELAY
    assert(pend.key)
    lib.writeJsonAtomic(QUEUE_FILE(),{format:1,jobs:[
      {id:'queuedfirst',provider:'gemini',model:'gemini-4-neon-medium',mode:'sub',voice:'edge-premwadee',force:false,repair:false,stage:'queued',added:'a'},
      {id:'runningxxxx',lang:'ja',track:'',provider:'gemini',model:'gemini-4-neon-low',mode:'dub',voice:'edge-niwat',force:true,repair:false,stage:'voice',added:'b',direct:'fast'},
      {id:'failedxxxxx',provider:'gemini',model:'gemini-4-neon-medium',mode:'sub',voice:'edge-premwadee',force:false,repair:false,stage:'error',failedAt:'resolve',error:'ไม่มีซับภาษาที่รองรับ',added:'c'},
      {id:'resolvingxx',provider:'local',model:'nllb',mode:'sub',voice:'edge-premwadee',force:false,repair:false,stage:'resolve',added:'d'},
      {id:'../badjobxx',lang:'ja',track:'',provider:'gemini',model:'gemini-4-neon-medium',mode:'sub',voice:'edge-premwadee',stage:'queued'},
      null,
    ]})
    const errs=[]; const ce=console.error; console.error=(...a)=>errs.push(a.join(' '))
    try {load()} finally {console.error=ce}
    assert(errs.length>=2,'skipped jobs are logged')
    const lq=dispatch({action:'queue'}).jobs
    assert.deepEqual(lq.map(j=>[j.id,j.stage,j.position]),[['runningxxxx','queued',1],['resolvingxx','queued',2],['queuedfirst','queued',3],['failedxxxxx','error',null]])
    assert.deepEqual([lq[0].lang,lq[0].model,lq[0].key],['ja','gemini-4-neon-low','runningxxxx:ja~_~gemini~gemini-4-neon-low~edge-niwat'])
    assert.equal(lq[1].lang,undefined,'a link stuck at resolve is a link again')
    assert.deepEqual(lq.map(j=>j.direct),['fast','listen','listen','listen'],'the choice survives a restart; anything else listens')
    assert.equal(lq[3].error,'ไม่มีซับภาษาที่รองรับ')
    assert.equal(jobsFor({id:'runningxxxx',lang:'ja',track:'',provider:'gemini',model:'gemini-4-neon-low',mode:'dub',voice:'edge-niwat'}).force,true)
    fs.writeFileSync(QUEUE_FILE(),'{not json')
    console.error=(...a)=>errs.push(a.join(' '))
    try {load()} finally {console.error=ce}
    assert(fs.readdirSync(dir).some(f=>/^queue\.json\.bad-\d+$/.test(f)))
    assert(!fs.existsSync(QUEUE_FILE()))
    assert.deepEqual(dispatch({action:'queue'}).jobs,[])
    assert(!dispatch({action:'videos'}).videos.some(v=>v.id.startsWith('queue.json')))
    fs.rmSync(path.join(dir,'notafolder1'))
    load()
    assert.deepEqual(dispatch({action:'queue'}).jobs,[],'no file: empty queue')
    // start-up drops failures the library already has
    const f={provider:'gemini',model:'gemini-4-neon-medium',mode:'sub',voice:'edge-premwadee',force:false,repair:false,stage:'error',failedAt:'resolve',error:'x',added:'e'}
    lib.writeJsonAtomic(QUEUE_FILE(),{format:1,jobs:[{...f,id:'videonewxxx'},{...f,id:'videonewxxx',mode:'dub'},{...f,id:'stillfailed'}]})
    load()
    assert.deepEqual(dispatch({action:'queue'}).jobs.map(j=>[j.id,j.mode]),[['videonewxxx','dub'],['stillfailed','sub']])
    assert.deepEqual(JSON.parse(fs.readFileSync(QUEUE_FILE(),'utf8')).jobs.map(j=>j.id),['videonewxxx','stillfailed'])
  }
  {
    const id='ccupload001', j3={events:[{tStartMs:0,dDurationMs:1000,segs:[{utf8:'สวัสดี',junk:1}]}]}
    const src=lib.paths({id,lang:'th',track:'.th'}).source
    assert.deepEqual(dispatch({action:'captions',id,lang:'th',track:'.th',json:j3,meta:{title:'T',channel:'C',duration:60}}),{stored:true,events:1})
    assert.deepEqual(lib.readJson(src),{events:[{tStartMs:0,dDurationMs:1000,segs:[{utf8:'สวัสดี'}]}]})
    assert.equal(lib.readJson(lib.paths({id}).meta).title,'T')
    const other={events:[{tStartMs:0,segs:[{utf8:'อื่น'}]}]}
    assert.deepEqual(dispatch({action:'captions',id,lang:'th',track:'.th',json:other,meta:{title:'New'}}),{stored:false,kept:true})
    assert.equal(lib.readJson(src).events[0].segs[0].utf8,'สวัสดี')
    assert.equal(lib.readJson(lib.paths({id}).meta).title,'T','meta never overwritten')
    assert.equal(dispatch({action:'captions',id,lang:'th',track:'.th',json:other,replace:true}).stored,true)
    assert.equal(lib.readJson(src).events[0].segs[0].utf8,'อื่น')
    assert.equal(dispatch({action:'captions',id:'ccupload002',lang:'en',track:'.en-US',json:j3}).stored,true)
    assert.equal(dispatch({action:'captions',id:'ccupload003',lang:'en',track:'a.en',json:j3}).stored,true)
    assert.equal(dispatch({action:'captions',id:'ccupload006',lang:'zh',track:'.zh-Hant',json:j3}).stored,true)
    for (const bad of [{id:'../x'},{lang:'xx'},{track:''},{track:'../p'},{track:'.ja'},{track:'a.ja'},{track:'.english'},{json:{events:[]}},{json:null}])
      assert.throws(()=>dispatch({action:'captions',id:'ccupload004',lang:'en',track:'.en',json:j3,...bad}),/Invalid captions/,JSON.stringify(bad))
    dispatch({action:'captions',id:'ccupload005',lang:'en',track:'.en',json:j3,meta:{title:'x'.repeat(1000),duration:-5}})
    assert.equal(fs.existsSync(lib.paths({id:'ccupload005'}).meta),false,'bad meta ignored, nothing to write')
    assert.equal(dispatch({action:'create',id,lang:'th',track:'.th',provider:'local',mode:'sub'}).stage,'probe')
    console.log('PASS captions from the browser')
  }
  console.log('PASS link jobs, queue, remove, videos, queue.json')
  // coded failures: a REDUB_ERROR line on stderr reaches the panel, the queue and queue.json
  {
    assert.deepEqual(failureLine('REDUB_ERROR {"code":"feature-missing","feature":"piper","lines":3}'),{code:'feature-missing',feature:'piper',lines:3})
    assert.deepEqual(failureLine('REDUB_ERROR {"code":"x","a":{"b":1},"c":[1],"d":null,"e":true,"f":"g"}'),{code:'x',f:'g'})
    for (const bad of ['ValueError: x','REDUB_ERROR {bad','REDUB_ERROR {"code":1}','REDUB_ERROR null',' REDUB_ERROR {"code":"x"}'])
      assert.equal(failureLine(bad),undefined,bad)
    // a real run through prepare.cjs, with a stand-in uv on PATH instead of dub.py
    await idle()
    const bin=path.join(fakes,'bin')
    fs.mkdirSync(bin)
    fs.writeFileSync(path.join(bin,'uv'),'#!/bin/sh\necho \'REDUB_ERROR {"code": "feature-missing", "feature": "nllb"}\' >&2\nexit 3\n',{mode:0o755})
    const job={id:'failurejobx',lang:'ja',track:'a.ja',provider:'local',mode:'sub'}
    lib.writeJsonAtomic(identify(job).source,{events:[]})
    const oldPath=process.env.PATH
    process.env.PATH=bin+path.delimiter+oldPath
    delete process.env.REDUB_DRY
    try {
      dispatch({...job,action:'create'})
      await waitFor(()=>dispatch({...job,action:'status'}).stage==='error',20000)
    } finally {process.env.PATH=oldPath; process.env.REDUB_DRY='1'}
    const want={code:'feature-missing',feature:'nllb'}
    assert.deepEqual(dispatch({...job,action:'status'}).failure,want)
    const queued=()=>dispatch({action:'queue'}).jobs.find(j=>j.id===job.id)
    assert.deepEqual(queued().failure,want)
    load() // queue.json was written when the job ended
    assert.deepEqual(queued().failure,want,'failure survives a restart')
    // a new run starts clean
    dispatch({...job,action:'create'})
    assert.equal(dispatch({...job,action:'status'}).failure,undefined)
    // a failed force keeps the old subtitles and says why, next to lastError
    const ready={...job,id:'failureredo'}
    lib.writeJsonAtomic(identify(ready).subs,{format:1,created:'2026-12-20T01:00:00Z',provider:'local',model:'nllb',hash:'f',rows:[],cues:[[1,2,'สวัสดี']]})
    dispatch({...ready,action:'create',force:true})
    finish(jobsFor(ready),3,undefined,want)
    const after=dispatch({...ready,action:'status'})
    assert.deepEqual([after.stage,after.lastError,after.failure],['ready','probe',want])
    finish(jobsFor(ready),0)
    assert.equal(dispatch({...ready,action:'status'}).failure,undefined)
    // background separation: the same line from separate.py
    const nodemucs='eeeeeeeeeee'
    process.env.REDUB_SEPARATE_FAKE='0.1'
    process.env.REDUB_SEPARATE_FAKE_FAIL='feature'
    dispatch({id:nodemucs,action:'separate'})
    await waitFor(()=>dispatch({id:nodemucs,action:'library'}).background==='error',10000)
    assert.deepEqual(dispatch({id:nodemucs,action:'library'}).backgroundFailure,{code:'feature-missing',feature:'demucs'})
    delete process.env.REDUB_SEPARATE_FAKE_FAIL
    assert.equal(dispatch({id:nodemucs,action:'separate'}).backgroundFailure,undefined)
    await waitFor(()=>dispatch({id:nodemucs,action:'library'}).background==='ready',10000)
    console.log('PASS coded failures')
  }
  {
    // a real (not fake) separation: nothing is spawned without the weights; with them the child gets TORCH_HOME
    const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'redub-demucs-')), cache=path.join(tmp,'cache'), called=path.join(tmp,'called')
    const tool=(name,body)=>fs.writeFileSync(path.join(tmp,name),'#!/bin/sh\n'+body+'\n',{mode:0o755})
    tool('nice','touch "'+called+'"; shift 2; exec "$@"')
    tool('uv','echo "$TORCH_HOME" > "'+tmp+'/torch_home"; echo x > "$4"')
    const keep=['PATH','REDUB_CACHE','REDUB_SEPARATE_FAKE','TORCH_HOME'].map(k=>[k,process.env[k]])
    try {
      Object.assign(process.env,{PATH:tmp+path.delimiter+process.env.PATH,REDUB_CACHE:cache,TORCH_HOME:path.join(tmp,'elsewhere')})
      delete process.env.REDUB_SEPARATE_FAKE
      const id='realdemucsx'
      const r=dispatch({id,action:'separate'})
      assert.deepEqual([r.background,r.backgroundFailure],['error',{code:'feature-missing',feature:'demucs'}])
      assert.equal(fs.existsSync(called),false,'nothing is spawned')
      const ckpt=path.join(cache,'torch/hub/checkpoints')
      fs.mkdirSync(ckpt,{recursive:true}); fs.writeFileSync(path.join(ckpt,'955717e8-abc.th'),'x')
      assert.equal(dispatch({id,action:'separate'}).background,'running')
      await waitFor(()=>dispatch({id,action:'library'}).background==='ready',10000)
      assert.equal(fs.existsSync(called),true)
      assert.equal(fs.readFileSync(path.join(tmp,'torch_home'),'utf8').trim(),path.join(cache,'torch'))
      // separate.py --warm: loads the model into cache/torch and nothing else (stub demucs, no download)
      fs.mkdirSync(path.join(tmp,'demucs'))
      fs.writeFileSync(path.join(tmp,'demucs/__init__.py'),'')
      fs.writeFileSync(path.join(tmp,'demucs/pretrained.py'),'import os\ndef get_model(name): print(name, os.environ["TORCH_HOME"])\n')
      const warm=extra=>execFileSync('python3',['separate.py','--warm'],{cwd:__dirname,encoding:'utf8',env:{...process.env,PYTHONPATH:tmp,PYTHONDONTWRITEBYTECODE:'1',...extra}}).trim().split(/\r?\n/)
      assert.deepEqual(warm({TORCH_HOME:''}),['htdemucs '+path.join(cache,'torch'),'Warm ok'])
      assert.deepEqual(warm({TORCH_HOME:path.join(tmp,'mine')}),['htdemucs '+path.join(tmp,'mine'),'Warm ok'],'a set TORCH_HOME stays')
    } finally {
      for (const [k,v] of keep) v===undefined?delete process.env[k]:process.env[k]=v
      fs.rmSync(tmp,{recursive:true,force:true})
    }
    console.log('PASS demucs weights')
  }
  // ---- Task 6: range, live status/audio, stop file, replace, process group
  {
    const {spawn}=require('node:child_process')
    const http=require('node:http')
    const prevData=process.env.REDUB_DATA
    const dataTmp=path.join(fakes,'data-t6')
    fs.mkdirSync(dataTmp,{recursive:true})
    process.env.REDUB_DATA=dataTmp
    const sleep=ms=>new Promise(r=>setTimeout(r,ms))

    // 1. Range validation & update() windowed progress
    assert.deepEqual(identify({...spec,range:{from:0,to:60}}).range,{from:0,to:60})
    assert.equal(identify(spec).range,undefined)
    for (const bad of [{from:-1,to:10},{from:10,to:10},{from:20,to:10},{from:NaN,to:10},{from:0,to:Infinity},{from:'0',to:10},[],123]) {
      assert.throws(()=>identify({...spec,range:bad}),/Invalid job/,JSON.stringify(bad))
      assert.throws(()=>dispatch({...spec,action:'create',range:bad}),/Invalid job/,JSON.stringify(bad))
      assert.throws(()=>dispatch({action:'enqueue',id:'rangetest01',provider:'local',mode:'sub',range:bad}),/Invalid job/,JSON.stringify(bad))
    }
    {
      const j=identify({...spec,mode:'dub',range:{from:0,to:100}})
      update(j,'Range 4')
      update(j,'Voice 10 / 20') // ignored after Range
      assert.equal(j.pct,undefined,'old progress ignored after Range')
      update(j,'Window 1 / 4 0 50')
      assert.deepEqual([j.stage,j.pct,j.doing],['voice',0,{from:0,to:50}])
      update(j,'OpenRouter 5 / 10') // ignored after Range
      assert.equal(j.pct,0)
      update(j,'Window 3 / 4 100 150')
      assert.deepEqual([j.stage,j.pct,j.doing],['voice',50,{from:100,to:150}])
    }

    // 2. Format 1 still plays: cues have index as row, audio works by row or index
    {
      const f1={id:'format1play',lang:'ja',track:'',provider:'gemini',mode:'dub',voice:'edge-premwadee'}
      lib.writeJsonAtomic(identify(f1).subs,{format:1,created:'2026-12-20T00:00:00Z',provider:'gemini',model:'gemini-4-neon-medium',hash:'f1h',rows:[[1,2,'a'],[3,4,'b']],cues:[[1,2,'ก'],[3,4,'ข']]})
      lib.writeJsonAtomic(identify(f1).voiceDir+'/voice.json',{format:1,voice:'edge-premwadee',subsHash:'f1h',fallbackLines:[],cues:[[1,2,'ก'],[3,4,'ข']]})
      fs.writeFileSync(identify(f1).voiceDir+'/0.mp3','mp3-0')
      fs.writeFileSync(identify(f1).voiceDir+'/1.mp3','mp3-1')
      const st=dispatch({...f1,action:'status'})
      assert.deepEqual([st.stage,st.pct,st.complete],['ready',100,true])
      assert.deepEqual(st.cues,[[1,2,'ก',0],[3,4,'ข',1]])
      assert.deepEqual(st.subs,[[1,2,'ก',0],[3,4,'ข',1]])
      assert.deepEqual(st.covered,[[1,4]])
      assert.equal(dispatch({...f1,action:'audio',row:0}).audio,Buffer.from('mp3-0').toString('base64'))
      assert.equal(dispatch({...f1,action:'audio',index:1}).audio,Buffer.from('mp3-1').toString('base64'))
    }

    // Helper: create a small valid non-silent wav for REDUB_OPENROUTER_FAKE
    const wav=path.join(fakes,'tone.wav')
    execFileSync('ffmpeg',['-loglevel','error','-y','-f','lavfi','-i','sine=frequency=440:duration=0.4','-ar','24000','-ac','1',wav])

    // Helper: stand-in uv that runs real dub.py with python3
    const pyUvBin=path.join(fakes,'py-uv-bin')
    fs.mkdirSync(pyUvBin,{recursive:true})
    fs.writeFileSync(path.join(pyUvBin,'uv'),'#!/bin/sh\nshift\nexec python3 "$@"\n',{mode:0o755})

    // Helper: write a multi-window Thai source (50 rows so windows.split creates 2 windows: 0..39 and 40..49)
    const writeThaiSource=(id,count=50,step=3)=>{
      const rows=[]
      for (let i=0;i<count;i++) rows.push([i*step, i*step+2, `ประโยคที่ ${i+1} ครับ`])
      lib.writeJsonAtomic(identify({id,lang:'th',track:'',provider:'local',mode:'sub'}).source, rows)
      return rows
    }

    // Make sure OPENROUTER_API_KEY is set for paid voice tests
    fs.writeFileSync(keyFile,'OPENROUTER_API_KEY=sk-or-v1-test\n')
    const oldPath=process.env.PATH
    delete process.env.REDUB_DRY
    try {
      // 3. Status while running returns covered cues and audio; audio pending
      // 4. Stop keeps in-flight line (latency fake 1s + request log; stop after first request; new job logs no request for it)
      {
        const id='stopinfligh'
        const rows=[]
        for (let i=0;i<6;i++) rows.push([i*4, i*4+2.5, `บรรทัดที่ ${i+1} นะครับ.`])
        const jobSpec={id,lang:'th',track:'',provider:'local',mode:'dub',voice:'gemini-lite-kore'}
        lib.writeJsonAtomic(identify(jobSpec).source, rows)
        const reqLog=path.join(fakes,'stop-inflight.log')
        const savedEnv={
          PATH:process.env.PATH,
          REDUB_OPENROUTER_FAKE:process.env.REDUB_OPENROUTER_FAKE,
          REDUB_OPENROUTER_FAKE_LATENCY:process.env.REDUB_OPENROUTER_FAKE_LATENCY,
          REDUB_OPENROUTER_CONCURRENCY:process.env.REDUB_OPENROUTER_CONCURRENCY,
          REDUB_FAKE_REQUEST_LOG:process.env.REDUB_FAKE_REQUEST_LOG,
          REDUB_DIRECT:process.env.REDUB_DIRECT,
        }
        process.env.PATH=pyUvBin+path.delimiter+oldPath
        process.env.REDUB_OPENROUTER_FAKE=wav
        process.env.REDUB_OPENROUTER_FAKE_LATENCY='0.8'
        process.env.REDUB_OPENROUTER_CONCURRENCY='1'
        process.env.REDUB_FAKE_REQUEST_LOG=reqLog
        process.env.REDUB_DIRECT='0'
        try {
          const created=dispatch({...jobSpec,action:'create',range:{from:0,to:24}})
          assert.notEqual(created.stage,'ready')
          assert.deepEqual(created.range,{from:0,to:24})
          // Wait until first request is logged (in flight)
          await waitFor(()=>fs.existsSync(reqLog) && fs.readFileSync(reqLog,'utf8').trim().split('\n').filter(Boolean).length>=1,15000)
          // While running, row 5 is still pending
          assert.deepEqual(dispatch({...jobSpec,action:'audio',row:5}),{audio:null,pending:true})
          // Wait until clip 0 is written AND the next request is already in flight
          const readReqs=()=>fs.existsSync(reqLog)?fs.readFileSync(reqLog,'utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l).text):[]
          const waitFast=async(ok,ms)=>{for(const end=Date.now()+ms;!ok();){if(Date.now()>end)throw Error('timeout');await sleep(40)}}
          await waitFast(()=>{const c=dispatch({...jobSpec,action:'status'}).cues.length; return c>=1 && readReqs().length===c+1},15000)
          const mid=dispatch({...jobSpec,action:'status'})
          const reqsBeforeStop=readReqs()
          assert.equal(reqsBeforeStop.length,mid.cues.length+1,'exactly one request in flight at stop time')
          assert(mid.stage!=='ready' && mid.stage!=='idle' && mid.stage!=='error', 'still running: '+mid.stage)
          assert(mid.covered.length>=1,'live covered while running')
          assert(mid.cues.length>=1,'live cues while running')
          assert.equal(mid.complete,false)
          const firstRow=mid.cues[0][3]
          const liveAudio=dispatch({...jobSpec,action:'audio',row:firstRow})
          assert(typeof liveAudio.audio==='string' && liveAudio.audio.length>0,'live audio while running')
          // Now stop while next line is in flight
          const stopping=dispatch({...jobSpec,action:'stop'})
          assert.equal(stopping.stage,'stopping')
          // stopping job must NOT be persisted to queue.json
          const qWhileStopping=JSON.parse(fs.readFileSync(QUEUE_FILE(),'utf8')).jobs
          assert(!qWhileStopping.some(j=>j.id===id && j.stage==='stopping'),'stopping job not saved to queue.json')
          // Wait for job to close and be removed (status becomes idle with covered library)
          await waitFor(()=>dispatch({...jobSpec,action:'status'}).stage==='idle',15000)
          assert(!jobsFor(jobSpec),'stopped job deleted from jobs')
          const reqsAfterStop=readReqs()
          assert.equal(reqsAfterStop.length,reqsBeforeStop.length,'no request made after stop file appeared')
          const afterStop=dispatch({...jobSpec,action:'status'})
          assert.equal(afterStop.cues.length,mid.cues.length+1,'in-flight clip finished and kept after stop')
          assert(afterStop.covered.length>=1,'covered reflects kept clips')
          const savedTexts=new Set(afterStop.cues.map(c=>c[2]))
          for (const t of reqsBeforeStop) assert(savedTexts.has(t),'every text requested before stop has a ready clip: '+t)
          // New job after stop for same slot runs and logs NO request for already-saved clips
          fs.writeFileSync(reqLog,'')
          process.env.REDUB_OPENROUTER_FAKE_LATENCY='0'
          const resumed=dispatch({...jobSpec,action:'create',range:{from:0,to:24}})
          assert.notEqual(resumed.stage,'idle')
          await waitFor(()=>dispatch({...jobSpec,action:'status'}).stage==='ready',15000)
          const newReqs=readReqs()
          for (const t of savedTexts) assert(!newReqs.includes(t),'already-saved clip must not be re-requested: '+t)
        } finally {
          for (const [k,v] of Object.entries(savedEnv)) v===undefined?delete process.env[k]:process.env[k]=v
        }
        console.log('PASS live status/audio, audio pending, stop keeps in-flight, new job after stop')
      }

      // 5. Stop file honoured before dub.py (stop during stand-in prepare step -> dub never started)
      {
        const preBin=path.join(fakes,'pre-bin')
        fs.mkdirSync(preBin,{recursive:true})
        const ytdlpStarted=path.join(fakes,'ytdlp-started')
        const dubStarted=path.join(fakes,'dub-started')
        fs.writeFileSync(path.join(preBin,'uvx'),`#!/bin/sh\ntouch "${ytdlpStarted}"\nsleep 0.6\nexit 1\n`,{mode:0o755})
        fs.writeFileSync(path.join(preBin,'uv'),`#!/bin/sh\ntouch "${dubStarted}"\nexit 0\n`,{mode:0o755})
        const jobSpec={id:'stopbefored',lang:'th',track:'',provider:'local',mode:'sub'}
        process.env.PATH=preBin+path.delimiter+oldPath
        try {
          dispatch({...jobSpec,action:'create'})
          await waitFor(()=>fs.existsSync(ytdlpStarted),10000)
          assert.equal(dispatch({...jobSpec,action:'stop'}).stage,'stopping')
          await waitFor(()=>dispatch({...jobSpec,action:'status'}).stage==='idle',10000)
          assert.equal(fs.existsSync(dubStarted),false,'dub.py must never start when stopped during prepare')
        } finally { process.env.PATH=oldPath }
        console.log('PASS stop file honoured before dub.py')
      }

      // 6. SIGKILL after REDUB_STOP_KILL_MS: stand-in ignoring stop file, 500ms -> job gone within 2s, no process in group
      {
        const hangBin=path.join(fakes,'hang-bin')
        fs.mkdirSync(hangBin,{recursive:true})
        const pidFile=path.join(fakes,'hang-pids')
        fs.writeFileSync(path.join(hangBin,'uv'),`#!/bin/sh\nsleep 30 &\necho "$$ $!" > "${pidFile}"\nwait\n`,{mode:0o755})
        const jobSpec={id:'sigkilltest',lang:'th',track:'',provider:'local',mode:'sub'}
        lib.writeJsonAtomic(identify(jobSpec).source,[[0,2,'สวัสดี']])
        const prevKillMs=process.env.REDUB_STOP_KILL_MS
        process.env.REDUB_STOP_KILL_MS='500'
        process.env.PATH=hangBin+path.delimiter+oldPath
        try {
          dispatch({...jobSpec,action:'create'})
          await waitFor(()=>fs.existsSync(pidFile),10000)
          const pids=fs.readFileSync(pidFile,'utf8').trim().split(/\s+/).map(Number)
          const t0=Date.now()
          assert.equal(dispatch({...jobSpec,action:'stop'}).stage,'stopping')
          await waitFor(()=>dispatch({...jobSpec,action:'status'}).stage==='idle',2500)
          assert(Date.now()-t0<2000,'killed within 2 s')
          await sleep(100)
          for (const p of pids) {
            let alive=true
            try { process.kill(p,0) } catch { alive=false }
            assert.equal(alive,false,'no process left in group: '+p)
          }
        } finally {
          process.env.PATH=oldPath
          if (prevKillMs===undefined) delete process.env.REDUB_STOP_KILL_MS; else process.env.REDUB_STOP_KILL_MS=prevKillMs
        }
        console.log('PASS SIGKILL after REDUB_STOP_KILL_MS')
      }

      // 7. Second range on same slot: range A ready, create range B -> B runs
      {
        const id='secondrange'
        writeThaiSource(id, 50, 3) // 50 rows: 0..149s, 2 windows (0..39 -> 0..119s, 40..49 -> 120..149s)
        const jobSpec={id,lang:'th',track:'',provider:'local',mode:'dub',voice:'edge-premwadee'}
        process.env.PATH=pyUvBin+path.delimiter+oldPath
        process.env.REDUB_TTS_FAKE='1'
        try {
          dispatch({...jobSpec,action:'create',range:{from:0,to:10}})
          await waitFor(()=>dispatch({...jobSpec,action:'status'}).stage==='ready',15000)
          const stA=dispatch({...jobSpec,action:'status'})
          assert.equal(stA.complete,false,'only first window done')
          // Range B covers window 2 (120..149s) -> must run, not stay ready
          const b=dispatch({...jobSpec,action:'create',range:{from:125,to:145}})
          assert.notEqual(b.stage,'ready','range B must run')
          await waitFor(()=>dispatch({...jobSpec,action:'status'}).stage==='ready',15000)
          assert.equal(dispatch({...jobSpec,action:'status'}).complete,true,'both windows done -> complete')
        } finally {
          process.env.PATH=oldPath
          delete process.env.REDUB_TTS_FAKE
        }
        console.log('PASS second range on same slot')
      }

      // 8. Replace same video: running voice 1, create voice 2 -> old gone, new runs before a queued job of another video
      {
        const repBin=path.join(fakes,'replace-bin')
        fs.mkdirSync(repBin,{recursive:true})
        const orderFile=path.join(fakes,'replace-order.log')
        fs.writeFileSync(path.join(repBin,'uv'),`#!/bin/sh
echo "$REDUB_VOICE:$REDUB_MODE" >> "${orderFile}"
if [ "$REDUB_VOICE" = "edge-premwadee" ] && [ "$REDUB_MODE" = "dub" ]; then
  while [ ! -f "$REDUB_STOP_FILE" ]; do sleep 0.05; done
  exit 0
fi
shift
exec python3 "$@"
`,{mode:0o755})
        const v1={id:'replacevid1',lang:'th',track:'',provider:'local',mode:'dub',voice:'edge-premwadee'}
        const v2={id:'replacevid1',lang:'th',track:'',provider:'local',mode:'dub',voice:'edge-niwat'}
        const otherVid={id:'otherqueue1',lang:'th',track:'',provider:'local',mode:'sub'}
        lib.writeJsonAtomic(identify(v1).source,[[0,2,'สวัสดี']])
        lib.writeJsonAtomic(identify(otherVid).source,[[0,2,'สวัสดี']])
        process.env.PATH=repBin+path.delimiter+oldPath
        process.env.REDUB_TTS_FAKE='1'
        try {
          dispatch({...v1,action:'create'})
          await waitFor(()=>fs.existsSync(orderFile),10000)
          // Queue another video behind v1
          const qOther=dispatch({...otherVid,action:'create'})
          assert.equal(qOther.stage,'queued')
          // Replace v1 with v2 on same video
          const rep=dispatch({...v2,action:'create'})
          assert.equal(rep.stage,'queued')
          assert.equal(rep.replacing,true)
          await waitFor(()=>dispatch({...v2,action:'status'}).stage==='ready',15000)
          await waitFor(()=>dispatch({...otherVid,action:'status'}).stage==='ready',15000)
          assert(!jobsFor(v1),'old voice 1 job is gone')
          const ran=fs.readFileSync(orderFile,'utf8').trim().split('\n')
          assert.deepEqual(ran,['edge-premwadee:dub','edge-niwat:dub','edge-premwadee:sub'],'voice 2 runs before queued other video')
        } finally {
          process.env.PATH=oldPath
          delete process.env.REDUB_TTS_FAKE
        }
        console.log('PASS replace same video')
      }

      // 9. Restart mid-job keeps range: queue.json with a running ranged job -> resumes with REDUB_FROM/TO
      {
        const envBin=path.join(fakes,'env-bin')
        fs.mkdirSync(envBin,{recursive:true})
        const envOut=path.join(fakes,'resumed-env.txt')
        fs.writeFileSync(path.join(envBin,'uv'),`#!/bin/sh
echo "FROM=$REDUB_FROM TO=$REDUB_TO" > "${envOut}"
shift
exec python3 "$@"
`,{mode:0o755})
        const rid='resumerange'
        lib.writeJsonAtomic(identify({id:rid,lang:'th',track:'',provider:'local',mode:'sub'}).source,[[0,2,'สวัสดี'],[10,12,'ครับ']])
        lib.writeJsonAtomic(QUEUE_FILE(),{format:1,jobs:[
          {id:rid,lang:'th',track:'',provider:'local',model:'nllb',mode:'sub',voice:'edge-premwadee',
           range:{from:5,to:15},force:false,repair:false,stage:'translate',added:'2026-12-26T00:00:00Z'}
        ]})
        load()
        const resumedJob=jobsFor({id:rid,lang:'th',track:'',provider:'local',mode:'sub'})
        assert.deepEqual(resumedJob.range,{from:5,to:15})
        const ce=childEnv(resumedJob)
        assert.deepEqual([ce.REDUB_FROM,ce.REDUB_TO],['5','15'])
        assert(ce.REDUB_STOP_FILE && ce.REDUB_STOP_FILE.startsWith(path.join(dataTmp,'stop')+path.sep),ce.REDUB_STOP_FILE)
        // Trigger execution by spawning a real service or calling next via a second create? Let's test via service child process!
        process.env.PATH=envBin+path.delimiter+oldPath
        const srvPort=18376
        const srv=spawn(process.execPath,['service.cjs'],{cwd:__dirname,
          env:{...process.env,REDUB_PORT:String(srvPort),REDUB_LIBRARY:dir,REDUB_DATA:dataTmp,REDUB_KEYS:keyFile}})
        try {
          await waitFor(()=>fs.existsSync(envOut),10000)
          assert.equal(fs.readFileSync(envOut,'utf8').trim(),'FROM=5 TO=15')
        } finally {
          srv.kill('SIGTERM')
          await new Promise(r=>srv.once('close',r))
          process.env.PATH=oldPath
        }
        console.log('PASS restart mid-job keeps range')
      }

      // 10. Service exit kills the job group
      {
        const grpBin=path.join(fakes,'grp-bin')
        fs.mkdirSync(grpBin,{recursive:true})
        const grpPidFile=path.join(fakes,'grp-pids')
        fs.writeFileSync(path.join(grpBin,'uv'),`#!/bin/sh\nsleep 30 &\necho "$$ $!" > "${grpPidFile}"\nwait\n`,{mode:0o755})
        const gid='svcgroupkil'
        lib.writeJsonAtomic(identify({id:gid,lang:'th',track:'',provider:'local',mode:'sub'}).source,[[0,2,'สวัสดี']])
        lib.writeJsonAtomic(QUEUE_FILE(),{format:1,jobs:[]})
        const srvPort=18377
        const srv=spawn(process.execPath,['service.cjs'],{cwd:__dirname,
          env:{...process.env,PATH:grpBin+path.delimiter+oldPath,REDUB_PORT:String(srvPort),REDUB_LIBRARY:dir,REDUB_DATA:dataTmp,REDUB_KEYS:keyFile}})
        const post=(body)=>new Promise((resolve,reject)=>{
          const req=http.request({host:'127.0.0.1',port:srvPort,method:'POST',path:'/jobs',
            headers:{Host:'127.0.0.1:'+srvPort,Origin:origin,'X-Redub':'1','Content-Type':'application/json'}},res=>{
              let t=''; res.on('data',c=>t+=c); res.on('end',()=>resolve(JSON.parse(t)))
            })
          req.on('error',reject); req.end(JSON.stringify(body))
        })
        try {
          let up=false
          for (const end=Date.now()+5000; Date.now()<end; await sleep(100)) {
            try { if ((await post({action:'hello'})).protocol===2) { up=true; break } } catch {}
          }
          assert(up,'service did not answer hello with protocol 2')
          await post({action:'create',id:gid,lang:'th',track:'',provider:'local',mode:'sub'})
          await waitFor(()=>fs.existsSync(grpPidFile),10000)
          const pids=fs.readFileSync(grpPidFile,'utf8').trim().split(/\s+/).map(Number)
          srv.kill('SIGTERM')
          await new Promise(r=>srv.once('close',r))
          await sleep(100)
          for (const p of pids) {
            let alive=true
            try { process.kill(p,0) } catch { alive=false }
            assert.equal(alive,false,'job group process must die on service SIGTERM: '+p)
          }
        } finally {
          try { srv.kill('SIGKILL') } catch {}
        }
        console.log('PASS service exit kills job group')
      }

      // 11. Range edges: before first row, after last row, over silence -> ready
      {
        const eid='rangeedges1'
        // rows: [10..12] and [50..52], with silence 0..10, 12..50, and 52+
        const edgeRows=[[10,12,'บรรทัดแรก'],[50,52,'บรรทัดสอง']]
        const edgeSpec={id:eid,lang:'th',track:'',provider:'local',mode:'dub',voice:'edge-premwadee'}
        lib.writeJsonAtomic(identify(edgeSpec).source, edgeRows)
        process.env.PATH=pyUvBin+path.delimiter+oldPath
        process.env.REDUB_TTS_FAKE='1'
        try {
          // After last row (no subs on disk yet!)
          dispatch({...edgeSpec,action:'create',range:{from:60,to:90}})
          await waitFor(()=>dispatch({...edgeSpec,action:'status'}).stage==='ready',15000)
          // Before first row
          dispatch({...edgeSpec,action:'create',range:{from:0,to:5}})
          await waitFor(()=>dispatch({...edgeSpec,action:'status'}).stage==='ready',15000)
          // Over silence between rows
          dispatch({...edgeSpec,action:'create',range:{from:20,to:40}})
          await waitFor(()=>dispatch({...edgeSpec,action:'status'}).stage==='ready',15000)
        } finally {
          process.env.PATH=oldPath
          delete process.env.REDUB_TTS_FAKE
        }
        console.log('PASS range edges')
      }

      // 12. Stopping job in queue.json is never resumed on load()
      {
        lib.writeJsonAtomic(QUEUE_FILE(),{format:1,jobs:[
          {id:'stoppedjob1',lang:'th',track:'',provider:'local',model:'nllb',mode:'sub',voice:'edge-premwadee',
           force:false,repair:false,stage:'stopping',added:'2026-12-26T00:00:00Z'},
          {id:'keepqueued1',lang:'th',track:'',provider:'local',model:'nllb',mode:'sub',voice:'edge-premwadee',
           force:false,repair:false,stage:'queued',added:'2026-12-26T00:00:01Z'},
        ]})
        load()
        const q=dispatch({action:'queue'}).jobs
        assert(!q.some(j=>j.id==='stoppedjob1'),'stopping job must not be listed after load')
        assert(!jobsFor({id:'stoppedjob1',lang:'th',track:'',provider:'local',mode:'sub'}),'stopping job must not be in jobs')
        assert(q.some(j=>j.id==='keepqueued1' && j.stage==='queued'),'normal queued job kept')
        console.log('PASS stopping job not resumed on load')
      }

      // 13. Enqueue with partial format 2 subs does not report ready for whole clip, but does for covered range
      {
        process.env.REDUB_DRY='1'
        const pid='enqpartial1'
        const pSpec={id:pid,lang:'en',track:'.en',provider:'gemini',model:'gemini-4-neon-medium',mode:'sub'}
        const rows=[[0,2,'a'],[2,4,'b'],[120,122,'c'],[122,124,'d']]
        lib.writeJsonAtomic(identify(pSpec).subs,{
          format:2,created:'2026-12-26T00:00:00Z',provider:'gemini',model:'gemini-4-neon-medium',
          rows,cues:[[0,2,'ก',0],[2,4,'ข',1]],bounds:[[0,1],[2,3]],windows:[0],complete:false,
        })
        // Covered range -> ready duplicate
        const cov=dispatch({action:'enqueue',id:pid,provider:'gemini',model:'gemini-4-neon-medium',mode:'sub',range:{from:0,to:4}})
        assert.deepEqual([cov.duplicate,cov.stage,cov.pct],[true,'ready',100])
        // Whole clip -> NOT ready/duplicate; queues work
        const whole=dispatch({action:'enqueue',id:pid,provider:'gemini',model:'gemini-4-neon-medium',mode:'sub'})
        assert.equal(whole.duplicate,undefined,'partial format 2 subs must not report duplicate ready for whole clip')
        assert.notEqual(whole.stage,'ready')
        await idle()
        // Two enqueues with different ranges + one with no range while pending -> duplicate, no orphan/drop
        process.env.REDUB_TRACKS_FAKE_DELAY='200'
        try {
          const eid2='enqranges01'
          const r1=dispatch({action:'enqueue',id:eid2,provider:'gemini',model:'gemini-4-neon-medium',mode:'sub',range:{from:0,to:10}})
          assert.equal(r1.duplicate,undefined)
          const r2=dispatch({action:'enqueue',id:eid2,provider:'gemini',model:'gemini-4-neon-medium',mode:'sub',range:{from:20,to:30}})
          assert.equal(r2.duplicate,true)
          const r3=dispatch({action:'enqueue',id:eid2,provider:'gemini',model:'gemini-4-neon-medium',mode:'sub'})
          assert.equal(r3.duplicate,true)
          assert.equal(dispatch({action:'queue'}).jobs.filter(j=>j.id===eid2).length,1,'exactly one job in queue')
          await idle()
          assert.equal(dispatch({action:'queue'}).jobs.filter(j=>j.id===eid2).length,1,'resolved cleanly with no orphan')
        } finally { delete process.env.REDUB_TRACKS_FAKE_DELAY }
        console.log('PASS enqueue partial format 2 subs')
      }

      // 14. Stale format 2 voice (subs re-translated while voice.json still has done+complete)
      {
        process.env.REDUB_DRY='1'
        const sid='stalev2id01'
        const specB={id:sid,lang:'en',track:'.en',provider:'gemini',model:'gemini-4-neon-medium',mode:'dub',voice:'edge-niwat'}
        const pB=identify(specB)
        const rows=[[0,2,'a'],[2,4,'b'],[10,12,'c'],[12,14,'d']]
        const subsOrig={
          format:2,created:'2026-12-26T00:00:00Z',provider:'gemini',model:'gemini-4-neon-medium',
          rows,cues:[[0,2,'หนึ่ง',0],[2,4,'สอง',1],[10,12,'สาม',2],[12,14,'สี่',3]],
          bounds:[[0,1],[2,3]],windows:[0,2],complete:true,
        }
        lib.writeJsonAtomic(pB.subs, subsOrig)
        fs.mkdirSync(pB.voiceDir,{recursive:true})
        for (const r of [0,1,2,3]) fs.writeFileSync(path.join(pB.voiceDir,`r${r}.mp3`),'audio')
        lib.writeJsonAtomic(path.join(pB.voiceDir,'voice.json'),{
          format:2,voice:'edge-niwat',tone:null,
          clips:{
            '0':{start:0,end:2,text:'หนึ่ง',textHash:lib.textHash('หนึ่ง'),rows:[0,0],via:'main'},
            '1':{start:2,end:4,text:'สอง',textHash:lib.textHash('สอง'),rows:[1,1],via:'main'},
            '2':{start:10,end:12,text:'สาม',textHash:lib.textHash('สาม'),rows:[2,2],via:'main'},
            '3':{start:12,end:14,text:'สี่',textHash:lib.textHash('สี่'),rows:[3,3],via:'main'},
          },
          done:[0,2],altVoice:null,altReason:null,overrun:0,direction:{},complete:true,
        })
        assert.equal(dispatch({...specB,action:'create'}).stage, 'ready', 'initially complete voice B is cached')
        assert.equal(dispatch({...specB,action:'status'}).complete, true, 'initially complete voice B status complete')

        // Window 1 (row 2) re-translated in shared subs file; voice B voice.json untouched
        const subsRedo={...subsOrig, cues:[[0,2,'หนึ่ง',0],[2,4,'สอง',1],[10,12,'สามใหม่',2],[12,14,'สี่',3]]}
        lib.writeJsonAtomic(pB.subs, subsRedo)
        const st=dispatch({...specB,action:'status'})
        assert.equal(st.complete, false, 'stale format 2 voice status.complete must be false')
        assert.equal(st.cues.length, 3, 'status lists only the 3 hash-matching clips')
        const libItem=dispatch({action:'library',id:sid}).items[0]
        assert.deepEqual(libItem.voices, [], 'stale format 2 voice not in library voices')
        assert.equal(dispatch({...specB,action:'create',range:{from:0,to:4}}).stage, 'ready', 'unchanged window 0 still cached')
        const createdStale=dispatch({...specB,action:'create',range:{from:10,to:14}})
        assert.notEqual(createdStale.stage, 'ready', 'changed window 1 must not be cached')
        dispatch({...specB,action:'stop'})
        const enq=dispatch({action:'enqueue',id:sid,provider:'gemini',model:'gemini-4-neon-medium',mode:'dub',voice:'edge-niwat'})
        assert.equal(enq.duplicate, undefined, 'enqueue must not treat stale format 2 voice as duplicate ready')
        await idle()
        console.log('PASS stale format 2 voice not counted as done')
      }
    } finally {
      process.env.PATH=oldPath
      process.env.REDUB_DRY='1'
      if (prevData===undefined) delete process.env.REDUB_DATA; else process.env.REDUB_DATA=prevData
    }
  }
} finally {fs.rmSync(dir,{recursive:true,force:true}); fs.rmSync(fakes,{recursive:true,force:true})}
})().catch(e=>{console.error(e);process.exitCode=1})

// Isolate the Store allow-list fixture from the checkout and the running service.
;(async () => {
  const {spawn} = require('node:child_process')
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(),'redub-store-origins-'))
  const port = 18459
  let child
  try {
    for (const name of fs.readdirSync(__dirname).filter(name => name.endsWith('.cjs') || name.endsWith('.json'))) {
      fs.copyFileSync(path.join(__dirname,name),path.join(fixture,name))
    }
    fs.mkdirSync(path.join(fixture,'extension'))
    fs.copyFileSync(path.join(__dirname,'extension','manifest.json'),path.join(fixture,'extension','manifest.json'))
    const listed = 'a'.repeat(32)
    const call = id => fetch(`http://127.0.0.1:${port}/jobs`, {
      method:'POST', headers:{Origin:'chrome-extension://'+id,'X-Redub':'1'},
      body:JSON.stringify({action:'hello'}),
    })
    const cases = [
      [JSON.stringify([listed]),200],
      ['[',403],
      [JSON.stringify([listed,'bad']),403],
      [JSON.stringify([listed,'a'.repeat(31)+'\n']),403],
    ]
    for (const [contents,status] of cases) {
      fs.writeFileSync(path.join(fixture,'store-ids.json'),contents)
      child = spawn(process.execPath,['service.cjs'],{cwd:fixture,stdio:'ignore',env:{...process.env,
        REDUB_PORT:String(port),REDUB_DRY:'1',REDUB_DATA:path.join(fixture,'data'),
        REDUB_LIBRARY:path.join(fixture,'library'),REDUB_KEYS:path.join(fixture,'no-keys')}})
      let result
      for (let i=0;i<50 && !result;i++) {
        try { result = await call(listed) } catch { await new Promise(resolve => setTimeout(resolve,100)) }
      }
      assert.equal(result?.status,status)
      assert.equal((await call('b'.repeat(32))).status,403)
      assert.equal((await call(origin.split('://')[1])).status,200)
      await new Promise(resolve => { child.once('exit',resolve); child.kill() })
      child = undefined
    }
    console.log('PASS Store origins')
  } finally {
    child?.kill()
    fs.rmSync(fixture,{recursive:true,force:true})
  }
})().catch(error => { console.error(error); process.exitCode = 1 })
