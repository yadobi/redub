const vm = require('node:vm')
const fs = require('node:fs')
const assert = require('node:assert/strict')
const tracks = [
  {vssId:'.en',languageCode:'en',isTranslatable:true,baseUrl:'private'},
  {vssId:'a.ja',languageCode:'ja',isTranslatable:true,kind:'asr'},
  {vssId:'.th',languageCode:'th'}
]
let chosen, clicks=0
const player = {
  getPlayerResponse:()=>({captions:{playerCaptionsTracklistRenderer:{
    captionTracks:tracks,translationLanguages:[{languageCode:'th'}]
  }}}),
  getOption:()=>tracks[1],
  querySelector:()=>({getAttribute:()=> 'false',click:()=>clicks++}),
  setOption:(_,__,track)=>{chosen=track}
}
const listener = {addListener(){}}
const chrome = {action:{onClicked:listener},runtime:{onMessage:listener,onInstalled:listener},contextMenus:{onClicked:listener},storage:{onChanged:listener}}
const captions = vm.runInNewContext(fs.readFileSync(__dirname+'/extension/worker.js','utf8')+'\ncaptions',
  {chrome,importScripts(){},document:{querySelector:()=>player}})
const list=captions('list')
assert.equal(list.length,3)
assert(list[1].current && list[1].auto)
assert(!('baseUrl' in list[0]))
assert(captions('thai','a.ja'))
assert.equal(chosen.languageCode,'ja')
assert.equal(chosen.translationLanguage.languageCode,'th')
assert.equal(clicks,1)
assert(captions('source','.en'))
assert.equal(chosen,tracks[0])
assert(captions('thai','.th'))
assert.equal(chosen,tracks[2])
assert(!captions('thai','missing'))
tracks.length=0
assert.equal(captions('list').length,0)
console.log('PASS multilingual CC, Thai, ASR, missing tracks')

// v0.17 captionBody: reads the chosen track's json3 in the page (MAIN world)
;(async()=>{
  const VID='VID00000001', base='https://www.youtube.com/api/timedtext?v='+VID
  const ccTracks=[
    {vssId:'.en',languageCode:'en',baseUrl:base+'&lang=en&signature=S'},
    {vssId:'.en.alt',languageCode:'en',baseUrl:base+'&lang=en&name=alt&signature=S'},
    {vssId:'a.ja',languageCode:'ja',kind:'asr',baseUrl:base+'&lang=ja&kind=asr&signature=S'},
    {vssId:'.th',languageCode:'th'}
  ]
  let entries=[], observers=[], fetched=[], current=null, pressed=false, status=200, noRequest=false, bufferFull=false, adShowing=false
  const bodies={
    en:{events:[{tStartMs:0,dDurationMs:900,segs:[{utf8:'Hello',acAsrConf:1}]}]},
    ja:{events:[{tStartMs:0,dDurationMs:900,wpWinPosId:1,segs:[{utf8:'今日',tOffsetMs:0,acAsrConf:200}]},{tStartMs:900,aAppend:1,segs:[{utf8:'\n'}]}]},
    th:{events:[{tStartMs:0,segs:[{utf8:'สวัสดี'}]}]}
  }
  const push=name=>{
    if (!bufferFull) entries.push({name})
    for (const o of observers) setTimeout(()=>o.cb({getEntries:()=>[{name}]}),0)
  }
  class PerformanceObserver {
    constructor(cb){this.cb=cb}
    observe({buffered}){observers.push(this); if (buffered) {const snap=[...entries]; setTimeout(()=>this.cb({getEntries:()=>snap}),0)}}
    disconnect(){observers=observers.filter(o=>o!==this)}
  }
  const button={getAttribute:()=>pressed?'true':'false',click:()=>{pressed=!pressed; if (!pressed) current=null}}
  const player={
    getPlayerResponse:()=>({captions:{playerCaptionsTracklistRenderer:{captionTracks:ccTracks}}}),
    getOption:()=>current,
    getVideoData:()=>({video_id:VID,title:'T',author:'A'}),
    getDuration:()=>61.4, classList:{contains:c=>c==='ad-showing'&&adShowing},
    loadModule(){}, unloadModule(){},
    setOption:(_,__,t)=>{current=t
      if (pressed && !noRequest) push(base+'&lang='+t.languageCode+(t.kind?'&kind=asr':'')+(t.vssId==='.en.alt'?'&name=alt':'')+'&pot=P&fmt=srv3')},
    querySelector:s=>s==='video'?{duration:adShowing?15:61.4}:s==='.ytp-subtitles-button'?button:null
  }
  const fetch=async url=>{
    fetched.push(url)
    const q=new URL(url).searchParams
    const body=bodies[q.get('lang')]
    return {ok:status<300,status,json:async()=>body}
  }
  const listener={addListener(){}}
  const chrome={action:{onClicked:listener},runtime:{onMessage:listener,onInstalled:listener},contextMenus:{onClicked:listener},storage:{onChanged:listener}}
  // the result is structured-cloned out of executeScript; JSON does the same across the vm realm
  const inPage=vm.runInNewContext(fs.readFileSync(__dirname+'/extension/worker.js','utf8')+'\ncaptionBody',
    {chrome,importScripts(){},document:{querySelector:()=>player},location:{href:'https://www.youtube.com/watch?v='+VID},
     performance:{getEntriesByType:()=>entries},PerformanceObserver,fetch,URL,AbortController,setTimeout,clearTimeout,console})
  const captionBody=async(...a)=>JSON.parse(JSON.stringify(await inPage(...a)))
  const fast={wait:300,step:20}
  // 1. only .en.alt was requested: .en must not take it, so the player is asked for .en
  entries.push({name:base+'&lang=en&name=alt&pot=P'})
  let r=await captionBody('.en',fast)
  assert.equal(r.ok,true,JSON.stringify(r))
  assert.match(fetched.at(-1),/lang=en&/); assert.doesNotMatch(fetched.at(-1),/name=alt/)
  assert.match(fetched.at(-1),/fmt=json3/); assert.match(fetched.at(-1),/pot=P/)
  assert.deepEqual(r.json,{events:[{tStartMs:0,dDurationMs:900,segs:[{utf8:'Hello'}]}]})
  assert.deepEqual(r.meta,{title:'T',channel:'A',duration:62})
  assert.equal(current,null,'CC was off before, off again after'); assert.equal(pressed,false)
  // 2. already requested: no track switch, CC left alone
  current=ccTracks[3]; pressed=true
  r=await captionBody('.en',fast)
  assert.equal(r.ok,true); assert.equal(current,ccTracks[3],'viewer track untouched')
  // 3. ASR keeps per-word fields
  current=ccTracks[3]; pressed=true
  r=await captionBody('a.ja',fast)
  assert.equal(r.json.events[0].segs[0].tOffsetMs,0)
  assert(!('acAsrConf' in r.json.events[0].segs[0]))
  assert.equal(r.json.events[1].aAppend,1)
  assert.equal(current,ccTracks[3],'previous track put back'); assert.equal(pressed,true)
  // 4. buffer full: only the observer sees the new request
  entries=[]; bufferFull=true; current=null; pressed=false
  r=await captionBody('.th',fast)
  assert.equal(r.ok,true,JSON.stringify(r)); bufferFull=false
  // 4b. the viewer watched .en translated to Thai (only tlang requests exist): that is put back
  const translated={...ccTracks[0],translationLanguage:{languageCode:'th',languageName:'Thai'}}
  entries=[{name:base+'&lang=en&tlang=th&pot=P'}]; current=translated; pressed=true
  r=await captionBody('.en',fast)
  assert.equal(r.ok,true,JSON.stringify(r)); assert.equal(current,translated,'translated track put back')
  // 4c. an ad is playing: its length is not the clip's
  adShowing=true
  r=await captionBody('.en',fast)
  assert.equal(r.meta.duration,undefined); adShowing=false
  // 5. failures
  assert.deepEqual(await captionBody('missing',fast),{ok:false,why:'no-track'})
  status=403; assert.deepEqual(await captionBody('.en',fast),{ok:false,why:'http-403'}); status=200
  const keep=bodies.en; bodies.en={events:[]}
  assert.deepEqual(await captionBody('.en',fast),{ok:false,why:'empty'}); bodies.en=keep
  // 6. other videos and translated requests do not count
  entries=[{name:'https://www.youtube.com/api/timedtext?v=OTHER000001&lang=en&pot=P'},{name:base+'&lang=en&tlang=th&pot=P'}]
  noRequest=true; current=null; pressed=false
  assert.deepEqual(await captionBody('.en',fast),{ok:false,why:'no-request'})
  assert.equal(pressed,false,'CC off again after a failed attempt')
  console.log('PASS captionBody: matching, restore, ASR, full buffer, failures')
})().catch(e=>{console.error(e); process.exit(1)})
