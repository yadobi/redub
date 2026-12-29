// The panel as a viewer meets it: what one button does, when the panel leaves the picture, and every
// state at both sizes and in both languages. Fake service and fake YouTube page from uilab.cjs.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {replaceOnce} = require('./testlib.cjs')
const uilab = require('./uilab.cjs')
const {SCENES, VIDEO, settle, scriptLocal, localVoices} = uilab

// The full stops keep them two sentences, each with its own clip.
const LINES = [
  {tStartMs:0,dDurationMs:2500,segs:[{utf8:'こんにちは。'}]},
  {tStartMs:3000,dDurationMs:2500,segs:[{utf8:'今日はいい天気。'}]},
]
const panelOf = p => p.locator('#redub-youtube')
const main = p => p.locator('#redub-youtube #generate')
const quiet = (p, name) => panelOf(p).locator('#secondary button',{hasText:name})
const playerButton = p => p.locator('#redub-player-button')
const card = (p, view) => p.locator('#redub-youtube .card[data-view="'+view+'"]')
const wait = ms => new Promise(resolve => setTimeout(resolve,ms))
async function until(read, matches, what) {
  let value
  for (let i = 0; i < 100; i++) {
    value = await read()
    if (matches(value)) return value
    await wait(80)
  }
  assert.fail(what+': '+JSON.stringify(value))
}

// The dub's own audio element lives in the content script; the copy of the extension hands it out.
const watchAudio = dir => replaceOnce(dir+'/youtube.js','  const audio = new Audio()','  const audio = globalThis.testAudio = new Audio()')
const sound = lab => lab.worker.evaluate(async () => {
  const [tab] = await chrome.tabs.query({active:true,url:'https://www.youtube.com/watch?*'})
  const [{result}] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>{
    const v = document.querySelector('video')
    return {time:testAudio.currentTime,paused:testAudio.paused,video:v.currentTime,volume:v.volume}
  }})
  return result
})
const sounding = lab => until(()=>sound(lab), s=>!s.paused && s.time>0, 'the Thai sound plays')
const advances = async (lab, why) => { const {video} = await sound(lab); await until(()=>sound(lab), s=>s.video>video+.4 && !s.paused, why) }
// Every state the panel tells the button in the player bar.
const recordStates = p => p.evaluate(() => {
  window.states = []
  document.addEventListener('redub-state',e => states.push(e.detail))
})

// The page swaps the video element's media for an ad, or back.
const swapAd = (p, ad) => p.evaluate(ad => {
  document.querySelector('#movie_player').classList.toggle('ad-showing',ad)
  document.querySelector('video').src = ad ? '/ad.webm' : '/clip.webm'
},ad)

async function withService(port, options, run) {
  if (typeof options==='function') { run = options; options = {} }
  const svc = await uilab.start({port})
  let lab
  try {
    lab = await uilab.launch({port,patchExtension:watchAudio,...options})
    await run({svc,lab})
  } finally { await lab?.close(); svc.close() }
}
async function withoutService(port, options, run) {
  if (typeof options==='function') { run = options; options = {} }
  const {patch, ...rest} = options
  const lab = await uilab.launch({port,local:true,patchExtension:dir => { watchAudio(dir); patch?.(dir) },...rest})
  try { await run({lab}) } finally { await lab.close() }
}
// The voice is not on this device until it has been downloaded, and neither is Chrome's language pack.
const nothingYet = dir => {
  replaceOnce(dir+'/local/offscreen.js','ready:async () => true, size:async () => 0, download:async () => {},',`
    ready:async () => globalThis.testVoice===true, size:async () => 0,
    download:async progress => {
      for (const pct of [20,60,100]) { progress(pct); await new Promise(resolve => setTimeout(resolve,700)) }
      globalThis.testVoice = true
    },`)
}

const cases = {
  async 'first journey'(port) {
    await withoutService(port,{patch:nothingYet},async ({lab}) => {
      const p = await lab.open({localVoice:''},{captions:LINES})
      const pressed = ['พากย์ด้วยเสียงพื้นฐาน'], seen = new Set()
      await settle(p)
      assert.equal(await main(p).innerText(),'ดูซับไทย · ฟรี','without a key the free subtitles come first')
      await quiet(p,pressed[0]).click()
      for (let i = 0; i < 200; i++) {
        const now = await p.evaluate(() => {
          const root = document.querySelector('#redub-youtube').shadowRoot, go = root.querySelector('#generate')
          return {view:root.querySelector('.card').dataset.view,action:go.dataset.action,label:go.textContent,ready:!go.disabled,detail:root.querySelector('#view-detail').textContent}
        })
        seen.add(now.view)
        if (now.view==='first') assert.match(now.detail,/^60 MB/)
        if (now.view==='loading') assert.match(now.detail,/^\d+ จาก 60 MB$/)
        if (now.view==='playing') break
        if (now.ready && !['cancel','stop','mute'].includes(now.action)) { await main(p).click(); pressed.push(now.label) }
        await wait(100)
      }
      assert.deepEqual(pressed,['พากย์ด้วยเสียงพื้นฐาน','โหลดแล้วพากย์เลย · ฟรี'],'two presses from a fresh install to Thai sound')
      assert(seen.has('loading'),'the download shows: '+[...seen])
      await sounding(lab)
      assert.equal((await playerButton(p).innerText()).trim(),'เสียงไทย')
    })
  },

  async 'blocked shortcut'(port) {
    await withService(port,{patchExtension:dir => {
      replaceOnce(dir+'/youtube.js','const audio = new Audio()',`const audio = new Audio()
      audio.play = () => Promise.reject(new DOMException('Blocked', 'NotAllowedError'))`)
    }},async ({svc,lab}) => {
      svc.setScene(SCENES.ready)
      const p = await lab.open({mode:'dub'})
      await card(p,'done').waitFor()
      await p.evaluate(() => {
        const panel = document.querySelector('#redub-youtube')
        panel.dispatchEvent(new Event('toggle-panel'))
        if (!panel.hidden) throw Error('The panel should start hidden')
        panel.dispatchEvent(new Event('redub-listen'))
      })
      await card(p,'done').getByText('เสียงไทยพร้อมฟังแล้ว').waitFor({timeout:6000})
    })
  },

  async 'auto-hide'(port) {
    await withService(port,{clip:uilab.ensureClip()},async ({svc,lab}) => {
      const cues = Array.from({length:60},(_,i) => [i*4,i*4+4,'บรรทัดที่ '+i,i])
      svc.setScene({...SCENES.ready,status:{...SCENES.ready.status,cues}})
      const p = await lab.open({mode:'dub'})
      await card(p,'done').waitFor()
      const play = async () => { await main(p).click(); await sounding(lab) }
      // the pointer is still on the button that was pressed
      await play()
      await wait(3600)
      assert(await panelOf(p).isVisible(),'the panel stays under the pointer')
      const left = Date.now()
      await p.mouse.move(10,10)
      await wait(2300)
      assert(await panelOf(p).isVisible(),'not before three seconds')
      await panelOf(p).waitFor({state:'hidden',timeout:2500})
      assert(Date.now()-left>=2900)
      // opened again by the viewer: it stays
      await playerButton(p).click()
      await panelOf(p).waitFor()
      await p.mouse.move(10,10)
      await wait(4400)
      assert(await panelOf(p).isVisible(),'a panel the viewer reopened stays')
      // keyboard focus inside, and an open menu, keep it too
      await main(p).click()
      await play()
      await p.mouse.move(10,10)
      await p.keyboard.press('Tab')
      await wait(3600)
      assert(await panelOf(p).isVisible(),'the panel stays while it has the focus')
      await p.locator('#redub-youtube #tune').click()
      await p.mouse.move(10,10)
      await p.evaluate(() => document.querySelector('#redub-youtube').shadowRoot.activeElement?.blur())
      await wait(3600)
      assert(await panelOf(p).isVisible(),'the panel stays while "ปรับแต่ง" is open')
      await p.keyboard.press('Escape')
      await p.evaluate(() => document.querySelector('#redub-youtube').shadowRoot.activeElement?.blur())
      await panelOf(p).waitFor({state:'hidden',timeout:4500})
    })
  },

  async 'X keeps the dub'(port) {
    await withService(port,{clip:uilab.ensureClip()},async ({svc,lab}) => {
      const cues = Array.from({length:60},(_,i) => [i*4,i*4+4,'บรรทัดที่ '+i,i])
      svc.setScene({...SCENES.ready,status:{...SCENES.ready.status,cues}})
      const p = await lab.open({mode:'dub'})
      await card(p,'done').waitFor()
      await p.evaluate(() => { document.querySelector('video').volume = .8 })
      await main(p).click()
      await sounding(lab)
      await p.locator('#redub-youtube #close').click()
      assert(await panelOf(p).isHidden())
      assert.equal(await p.evaluate(() => document.activeElement.id),'redub-player-button','the focus goes to the player button')
      await advances(lab,'the dub goes on after X')
      assert.match(await p.locator('#redub-subs p').innerText(),/บรรทัดที่/,'and so do the subtitles')
      await playerButton(p).click()
      await panelOf(p).waitFor()
      assert.equal(await panelOf(p).count(),1,'the same panel comes back')
      // Escape leaves a menu first, then the panel
      await p.locator('#redub-youtube #tune').click()
      await p.keyboard.press('Escape')
      assert(await main(p).isVisible())
      await p.keyboard.press('Escape')
      assert(await panelOf(p).isHidden())
      await advances(lab,'the dub goes on after Escape')
      await playerButton(p).click()
      await panelOf(p).waitFor()
      await until(()=>sound(lab), s=>s.volume<.2, 'the original is lowered')
      await main(p).getByText('ปิดเสียงพากย์').click()
      const after = await sound(lab)
      assert(after.paused)
      assert.equal(after.volume,.8,'the video has its own volume back')
      assert.equal(await p.locator('#redub-subs p').innerText(),'')
      assert(await main(p).getByText('เล่นเสียงไทย').isVisible())
      // another control of the page keeps its own Escape
      await p.evaluate(() => {
        const field = document.createElement('input')
        field.id = 'other'
        document.querySelector('#movie_player').append(field)
        field.focus()
      })
      await p.keyboard.press('Escape')
      assert(await panelOf(p).isVisible())
    })
  },

  async 'error and wait while hidden'(port) {
    await withService(port,{clip:uilab.ensureClip()},async ({svc,lab}) => {
      const job = uilab.progressive({step:10})
      job.setFrozen(true)
      job.setEnd(10)
      svc.setScene(job)
      const p = await lab.open({mode:'dub'})
      await settle(p)
      await recordStates(p)
      await main(p).click()
      await sounding(lab)
      await p.locator('#redub-youtube #close').click()
      const pill = p.locator('#redub-wait')
      const reachGap = async () => {
        await p.evaluate(() => { document.querySelector('video').currentTime = 9.5 })
        await pill.getByRole('button',{name:'ดูต่อด้วยเสียงเดิม'}).waitFor({timeout:8000})
      }
      await reachGap()
      assert(await panelOf(p).isHidden(),'the wait does not open the panel')
      assert(await p.evaluate(() => document.querySelector('video').paused))
      await pill.getByRole('button').click()
      await until(()=>sound(lab), s=>s.video>10.4, 'the video goes on with its own sound')
      assert(await pill.isHidden())
      assert.equal((await playerButton(p).innerText()).trim(),'เสียงไทย')
      svc.setScene({...job,status:{stage:'error',failedAt:'voice',detail:'boom',covered:[[0,10]],cues:job.status().cues,complete:false}})
      await until(()=>playerButton(p).innerText(), text=>text.trim()==='ต้องดูแล', 'the button asks for attention')
      assert(await panelOf(p).isHidden(),'an error does not open the panel')
      await playerButton(p).click()
      await card(p,'error').waitFor()
      assert(await quiet(p,'ปิดเสียงพากย์').isVisible(),'the finished part is still playing')
      const states = await p.evaluate(() => states)
      assert(states.every(s => s.id===VIDEO))
      assert.deepEqual(states.map(s=>s.state).filter((s,i,all)=>s!==all[i-1]),['busy','playing','attention'])
    })
  },

  async 'partial'(port) {
    await withoutService(port,{patch:dir => replaceOnce(dir+'/local/offscreen.js','    async speak() {',`
      async speak() {
        const spoken = Number(sessionStorage.getItem('spoken')) + 1
        sessionStorage.setItem('spoken',spoken)
        if (spoken===2) await new Promise(resolve => setTimeout(resolve,15000))
    `)},async ({lab}) => {
      await scriptLocal(lab.worker,{})
      const creates = () => lab.worker.evaluate(() => localCalls.filter(m => m.action==='create').length)
      const p = await lab.open({mode:'dub'},{captions:LINES})
      await settle(p)
      await main(p).click()
      await sounding(lab)
      await quiet(p,'หยุดพากย์').click()
      await card(p,'partial').waitFor()
      assert.equal(await creates(),1)
      await p.reload()
      await lab.worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({active:true,url:'https://www.youtube.com/*'})
        await openPanel(tab.id)
      })
      await card(p,'partial').waitFor()
      assert.equal((await playerButton(p).innerText()).trim(),'พร้อมเล่น')
      await main(p).getByText('เล่นเสียงไทย').click()
      await sounding(lab)
      assert.equal(await creates(),1,'the finished part plays without a new job')
      await main(p).click()
      await quiet(p,'พากย์ต่อ').click()
      await until(creates, n=>n===2, 'going on makes the rest')
      await card(p,'playing').waitFor()
      await p.locator('#redub-youtube #close').click()
      await until(()=>lab.worker.evaluate(id => redubLocal({action:'status',id,lang:'ja',track:'a.ja',provider:'chrome',mode:'dub',voice:'piper'}),VIDEO),
        s=>s.stage==='ready' && s.complete, 'the job goes on while the panel is hidden')
    })
  },

  async 'cancel'(port) {
    await withService(port,async ({svc,lab}) => {
      let queued = false
      svc.setScene({
        status:() => queued ? {stage:'queued',pct:0,cues:[],covered:[]} : {stage:'idle',cues:[],covered:[]},
        create:() => { queued = true; return {stage:'queued',pct:0} },
        stop:() => { queued = false; return {stage:'idle',cues:[],covered:[]} },
      })
      const p = await lab.open({mode:'dub'})
      await settle(p)
      await main(p).click()
      await card(p,'queued').waitFor()
      await main(p).getByText('ยกเลิก').click()
      await card(p,'idle').waitFor()
      await main(p).getByText('พากย์ไทย').waitFor()
      assert(svc.calls.some(m => m.action==='stop'))
      assert.equal(queued,false)
      // a double click starts one job and does not cancel it at once
      const before = svc.calls.length
      await main(p).dblclick()
      await card(p,'queued').waitFor()
      await wait(300)
      assert.deepEqual(svc.calls.slice(before).filter(m=>['create','stop'].includes(m.action)).map(m=>m.action),['create'])
    })
  },

  async 'sample clip'(port) {
    await withService(port,async ({svc,lab}) => {
      svc.setScene(SCENES.idle)
      const p = await lab.open({},{id:'36U6Q3cP_lU'})
      await card(p,'idle').waitFor()
      await settle(p)
      assert.equal(await main(p).innerText(),'พากย์ไทย')
      assert.deepEqual(await panelOf(p).locator('#secondary button').allInnerTexts(),['ดูแค่ซับไทย'])
      await main(p).click()
      await until(()=>svc.calls.find(m=>m.action==='create'), Boolean, 'a job is made for it like for any clip')
    })
  },

  async 'subtitles only'(port) {
    await withoutService(port,{patch:nothingYet},async ({lab}) => {
      await scriptLocal(lab.worker,{})
      const calls = () => lab.worker.evaluate(() => localCalls.filter(m => m.action==='create').map(m => [m.mode,m.download ?? false]))
      const p = await lab.open({},{captions:LINES})
      await settle(p)
      await quiet(p,'ดูแค่ซับไทย').click()
      await p.waitForFunction(() => document.querySelector('#redub-subs').shadowRoot.textContent.includes('สวัสดี'),null,{timeout:8000})
      assert.deepEqual(await calls(),[['sub',false]],'subtitles need no voice')
      await quiet(p,'ซ่อนซับไทย').click()
      await quiet(p,'ดูแค่ซับไทย').waitFor()
      assert.equal((await lab.worker.evaluate(() => chrome.storage.local.get('settings'))).settings.mode,'sub')
      // the last choice was subtitles; the main button dubs all the same, and asks before the download
      await main(p).getByText('พากย์ไทย').click()
      await card(p,'first').waitFor()
      assert.deepEqual(await calls(),[['sub',false]],'nothing is downloaded before the answer')
      await quiet(p,'ไว้ทีหลัง').click()
      await card(p,'idle').waitFor()
      await main(p).click()
      await main(p).getByText('โหลดแล้วพากย์เลย').click()
      await sounding(lab)
      assert.deepEqual(await calls(),[['sub',false],['dub',true]])
    })
  },

  async 'service offline'(port) {
    await withoutService(port,async ({lab}) => {
      await scriptLocal(lab.worker,{})
      await lab.worker.evaluate(() => chrome.storage.local.set({serviceKnown:true}))
      const p = await lab.open({mode:'dub'},{captions:LINES})
      await card(p,'service').waitFor()
      assert.equal(await main(p).innerText(),'เชื่อมต่อใหม่')
      await main(p).click()
      await card(p,'service').waitFor()
      await quiet(p,'พากย์ในเครื่องแทน').click()
      await sounding(lab)
      const actions = await lab.worker.evaluate(() => localCalls.filter(m => ['prepare','create'].includes(m.action)).map(m => m.action))
      assert.deepEqual(actions,['prepare','create'],'the translator is prepared in the click itself')
    })
  },

  async 'technical detail'(port) {
    await withService(port,async ({svc,lab}) => {
      svc.setScene(SCENES.error)
      const p = await lab.open({mode:'dub'})
      await lab.ctx.grantPermissions(['clipboard-read','clipboard-write'])
      await card(p,'translate').waitFor()
      const detail = p.locator('#redub-youtube #detail')
      assert(await detail.isHidden(),'the raw words are not on the main screen')
      await panelOf(p).getByText('ดูรายละเอียด').click()
      assert.match(await detail.innerText(),/TranslateError: quota exceeded/)
      await panelOf(p).getByRole('button',{name:'คัดลอก'}).click()
      await panelOf(p).getByRole('button',{name:'คัดลอกแล้ว'}).waitFor()
      assert.equal(await p.evaluate(() => navigator.clipboard.readText()),await detail.innerText())
    })
  },

  // The player button and the toolbar menu can ask for a start.
  async 'asked to start'(port) {
    await withService(port,async ({svc,lab}) => {
      const open = (p, start) => lab.worker.evaluate(async start => {
        const [tab] = await chrome.tabs.query({active:true,url:'https://www.youtube.com/*'})
        await openPanel(tab.id,start)
        const [{result}] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>globalThis.redubStart})
        return result
      },start)
      const creates = () => svc.calls.filter(m => m.action==='create').length
      svc.setScene(SCENES.idle)
      let p = await lab.open({mode:'dub'})
      await settle(p)
      await p.locator('#redub-youtube #close').click()
      assert.equal(await open(p,true),null,'the request is used up')
      await until(creates, n=>n===1, 'an open panel starts')
      assert(await panelOf(p).isVisible())
      assert.equal(await panelOf(p).count(),1)
      await p.close()
      svc.setScene(SCENES.ready)
      p = await lab.open({mode:'dub'})
      await card(p,'done').waitFor()
      await open(p,true)
      await sounding(lab)
      await p.close()
      // a voice that costs money is only shown, never started
      svc.setScene(SCENES.idle)
      p = await lab.open({mode:'dub',voice:'gemini-lite-kore'})
      await p.locator('#redub-youtube #view-detail',{hasText:'≈ $'}).waitFor()
      await open(p,true)
      await wait(700)
      assert.equal(creates(),1,'no paid job without a press on the panel')
      await p.close()
    })
  },
  // The video element plays the ad then: its time and length are not the clip's.
  async 'advertisement'(port) {
    await withService(port,{clip:uilab.ensureClip()},async ({svc,lab}) => {
      svc.setScene(SCENES.idle)
      const creates = () => svc.calls.filter(m => m.action==='create')
      // before the clip: the start waits for the ad to end, with or without a length in the player response
      for (const length of [2460,0]) {
        svc.calls.length = 0
        const p = await lab.open({mode:'dub'},{ad:true,length})
        await settle(p)
        if (length) assert.match(await p.locator('#redub-youtube #range-whole').innerText(),/41:00/,'the range names the clip, not the ad')
        else assert(await p.locator('#redub-youtube #range-whole').isHidden(),'no length is made up')
        await main(p).click()
        await panelOf(p).getByText('จะเริ่มพากย์เมื่อโฆษณาจบ').waitFor()
        await wait(600)
        assert.equal(creates().length,0,'nothing starts from the time of the ad')
        await swapAd(p,false)
        await until(creates, list=>list.length, 'the start follows the ad')
        assert.deepEqual(creates()[0].range,{from:0,to:540})
        await wait(300)
        assert.equal(creates().length,1)
        await p.close()
      }
      // in the middle of the clip: the clip stands where the ad came
      svc.calls.length = 0
      const p = await lab.open({mode:'dub'},{time:720,length:2460})
      await settle(p)
      await swapAd(p,true)
      await p.waitForFunction(() => document.querySelector('video').duration<60)
      await wait(300)
      assert.match(await p.locator('#redub-youtube #range-whole').innerText(),/41:00/)
      await main(p).click()
      await until(creates, list=>list.length, 'the place in the clip is known')
      assert.deepEqual(creates()[0].range,{from:720,to:1260})
      await p.close()
    })
  },

  async 'retry repeats the request'(port) {
    await withService(port,{clip:uilab.ensureClip(),local:true},async ({svc,lab}) => {
      // Chrome wanted another click before it translates
      await lab.worker.evaluate(() => chrome.storage.local.set({noService:true}))
      const refused = {library:{items:[],jobs:[]},voices:localVoices(true),status:{stage:'idle'},create:{stage:'voice',pct:5}}
      await scriptLocal(lab.worker,{...refused,prepare:{stage:'error',failure:{code:'need-click'}}})
      let p = await lab.open({mode:'dub'},{time:720,captions:LINES})
      await settle(p)
      await main(p).click()
      await main(p).getByText('ลองอีกครั้ง').waitFor()
      await scriptLocal(lab.worker,{...refused,prepare:{langReady:true,modelReady:true}})
      await main(p).click()
      const local = await until(()=>lab.worker.evaluate(() => localCalls.filter(m => m.action==='create')), list=>list.length, 'the retry makes a job')
      assert.deepEqual(local[0].range,{from:720,to:1260},'the same part, not the whole clip')
      await p.close()
      // a forced job that fails is forced again
      await lab.worker.evaluate(() => chrome.storage.local.remove('noService'))
      svc.setScene({...SCENES.ready,create:()=>({stage:'error',failedAt:'voice'})})
      p = await lab.open({mode:'dub'})
      await card(p,'done').waitFor()
      await quiet(p,'พากย์ช่วงอื่นหรือทำใหม่').click()
      await p.locator('#redub-youtube #range-whole').click()
      await main(p).click()
      await main(p).getByText('ลองอีกครั้ง').click()
      const creates = () => svc.calls.filter(m => m.action==='create')
      await until(creates, list=>list.length===2, 'the retry makes a job')
      assert.equal(creates()[0].force,true)
      assert.deepEqual(creates()[1],creates()[0])
      await p.close()
    })
  },

  async 'price follows the job'(port) {
    await withService(port,{clip:uilab.ensureClip()},async ({svc,lab}) => {
      let answers = true
      const voices = m => {
        const chars = m.from===undefined ? 90000 : 9000
        return answers ? {chars,voices:require('./voices.cjs').list({OPENROUTER_API_KEY:'lab'},chars,m.uiLang)} : {}
      }
      svc.setScene({...SCENES.idle,voices})
      const p = await lab.open({mode:'dub',voice:'gemini-lite-kore'},{time:720})
      const detail = p.locator('#redub-youtube #view-detail')
      await detail.filter({hasText:'≈ $'}).waitFor()
      const small = await detail.innerText()
      answers = false
      await p.locator('#redub-youtube #range-whole').click()
      assert.match(await detail.innerText(),/ยังประเมินราคาไม่ได้/,'the price of the small job goes at once')
      await wait(800)
      assert.match(await detail.innerText(),/ยังประเมินราคาไม่ได้/)
      answers = true
      await detail.filter({hasText:'≈ $'}).waitFor({timeout:9000})
      assert.notEqual(await detail.innerText(),small,'asked again by itself, for the whole clip')
      // a failed job costs again: the price is beside "ลองอีกครั้ง", and voice and translator can be changed
      svc.setScene({...SCENES.missing,voices})
      await p.locator('#redub-youtube #range-here').click()
      await main(p).click()
      await card(p,'error').waitFor()
      await detail.filter({hasText:'≈ $'}).waitFor()
      assert(await p.locator('#redub-youtube #tune').isVisible())
      await p.close()
    })
  },

  async 'service goes away'(port) {
    for (const scene of [SCENES.idle,SCENES.ready]) await withService(port,async ({svc,lab}) => {
      svc.setScene(scene)
      const p = await lab.open({mode:'dub'})
      await card(p,scene===SCENES.idle ? 'idle' : 'done').waitFor()
      await settle(p)
      const closed = new Promise(resolve => svc.server.close(resolve))
      svc.server.closeAllConnections()
      await closed
      // as "พากย์ไทย" is pressed, or on a finished clip
      if (scene===SCENES.idle) await main(p).click()
      else await require('./testlib.cjs').choose(panelOf(p),'#voice','edge-niwat')
      await card(p,'service').waitFor()
      await quiet(p,'พากย์ในเครื่องแทน').waitFor({timeout:3000})
    })
  },

  async 'downloaded once'(port) {
    await withoutService(port,{patch:dir => {
      nothingYet(dir)
      replaceOnce(dir+'/local/offscreen.js','    async speak() {',`
      async speak() {
        globalThis.spoken = (globalThis.spoken || 0)+1
        if (spoken>1) await new Promise(resolve => setTimeout(resolve,15000))
    `)
    }},async ({lab}) => {
      const p = await lab.open({},{captions:LINES})
      await settle(p)
      await main(p).click()
      await main(p).getByText('โหลดแล้วพากย์เลย').click()
      await sounding(lab)
      await quiet(p,'หยุดพากย์').click()
      await main(p).getByText('ปิดเสียงพากย์').click()
      await card(p,'partial').waitFor()
      await quiet(p,'พากย์ต่อ').click()
      await card(p,'playing').waitFor({timeout:6000}).catch(async () => assert.fail('the panel shows '+await panelOf(p).locator('.card').getAttribute('data-view')))
    })
  },

  async 'stop is not mute'(port) {
    await withService(port,{clip:uilab.ensureClip()},async ({svc,lab}) => {
      const job = uilab.progressive({initial:30})
      svc.setScene(job)
      const p = await lab.open({mode:'dub'})
      await settle(p)
      await main(p).click()
      await sounding(lab)
      await quiet(p,'หยุดพากย์').click()
      await until(()=>svc.calls.some(m=>m.action==='stop'), Boolean, 'the job is told to stop')
      await quiet(p,'หยุดพากย์').waitFor({state:'hidden'})
      await advances(lab,'the finished lines go on')
      await until(()=>sound(lab), s=>!s.paused && s.video>5.2, 'the next line sounds too')
      await main(p).getByText('ปิดเสียงพากย์').click()
      assert((await sound(lab)).paused)
      await card(p,'partial').waitFor()
    })
  },

  async 'subtitles are a choice'(port) {
    await withService(port,async ({svc,lab}) => {
      const item = {lang:'ja',track:'a.ja',provider:'gemini',model:'gemini-4-neon-medium',voices:[]}
      svc.setScene({...SCENES.idle,items:[item],status:m => m.mode==='sub' ? SCENES.ready.status : {stage:'idle',hasSubs:true}})
      const p = await lab.open()   // no mode was ever chosen
      await settle(p)
      await wait(300)
      assert.equal(await p.locator('#redub-subs p').innerText(),'','stored subtitles wait to be asked for')
      await main(p).getByText('พากย์ไทย').click()
      await until(()=>lab.worker.evaluate(async () => (await chrome.storage.local.get('settings')).settings.mode), mode=>mode==='dub', 'dubbing is remembered')
    })
  },

  async 'going on after a reload'(port) {
    await withService(port,{clip:uilab.ensureClip()},async ({svc,lab}) => {
      const status = {...SCENES.ready.status,stage:'idle',complete:false,covered:[[600,2430]]}
      svc.setScene({...SCENES.ready,status})
      const p = await lab.open({mode:'dub'},{time:700})
      await card(p,'partial').waitFor()
      await quiet(p,'พากย์ต่อ').click()
      const create = await until(()=>svc.calls.find(m=>m.action==='create'), Boolean, 'a job starts')
      assert.deepEqual(create.range,{from:0,to:540},'the first gap, not the whole clip')
    })
  },

  async 'a redo puts other sentences under the same rows'(port) {
    const old = [[0,7,'เก่าหนึ่ง',0],[7,14,'เก่าสอง',1],[14,16,'เหมือนเดิม',2]], fresh = [[0,7,'ใหม่หนึ่ง',0],[7.2,14,'ใหม่สอง',1],[14,16,'เหมือนเดิม',2]]
    const line = fs.readFileSync(path.join(__dirname,'fixtures','line.mp3'))
    // the sound of the new lines is a byte longer, which nobody hears
    const sounds = {old:line.toString('base64'),fresh:Buffer.concat([line,Buffer.alloc(1)]).toString('base64')}
    const status = cues => ({stage:'voice',pct:50,cues,subs:cues,covered:[[0,16]],complete:false,speeds:{}})
    const src = async lab => {
      const src = await lab.worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({active:true,url:'https://www.youtube.com/watch?*'})
        return (await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>testAudio.src.split(',')[1]}))[0].result
      })
      return Object.keys(sounds).find(name=>sounds[name]===src)
    }
    const check = async (lab,change,calls) => {
      const p = await lab.open({mode:'dub',localVoice:'piper'})
      await main(p).filter({hasText:'เล่น'}).or(quiet(p,'เล่นเสียงไทย')).first().click()
      await sounding(lab)
      assert.equal(await src(lab),'old')
      await until(calls, list=>list.some(m=>m.row===1), 'the next old line is loaded ahead')
      await change()
      await until(()=>src(lab), now=>now==='fresh', 'the line that is on now is loaded again')
      await p.evaluate(()=>{ document.querySelector('video').currentTime = 7.5 })
      await until(async ()=>(await calls()).filter(m=>m.row===1).length, n=>n===2, 'the next line is asked for again, once')
      await sounding(lab)
      assert.equal(await src(lab),'fresh')
      await p.evaluate(()=>{ document.querySelector('video').currentTime = 14.2 })
      await until(async ()=>(await calls()).filter(m=>m.row===2).length, n=>n===1, 'a line that did not change is asked for once')
      await p.close()
    }
    await withService(port,async ({svc,lab}) => {
      svc.setScene({status:status(old),items:[],audio:{audio:sounds.old}})
      const calls = () => svc.calls.filter(m=>m.action==='audio')
      await check(lab,()=>svc.setScene({status:status(fresh),items:[],audio:{audio:sounds.fresh}}),calls)
      assert(calls().every(m=>!('text' in m)),'the service is asked as before')
    })
    await withoutService(port,async ({lab}) => {
      const set = (cues,audio) => scriptLocal(lab.worker,{library:{items:[],jobs:[]},voices:localVoices(true),status:{...status(cues),provider:'chrome'},audio:{audio,mime:'audio/mpeg',speed:1}})
      await set(old,sounds.old)
      const calls = () => lab.worker.evaluate(()=>localCalls.filter(m=>m.action==='audio'))
      // the wrapper of the first script stays below the second one
      await check(lab,()=>lab.worker.evaluate(([cues,audio])=>{
        const before = redubLocal
        globalThis.redubLocal = async message => {
          const answer = await before(message)
          return message.action==='status' ? {...answer,cues,subs:cues} : message.action==='audio' ? {...answer,audio} : answer
        }
      },[fresh,sounds.fresh]),calls)
      assert.deepEqual([...new Set((await calls()).map(m=>m.row+m.text))].sort(),['0เก่าหนึ่ง','0ใหม่หนึ่ง','1เก่าสอง','1ใหม่สอง','2เหมือนเดิม'].sort())
    })
  },

  async 'resize'(port) {
    await withService(port,async ({lab}) => {
      const p = await lab.open({mode:'dub'})
      await settle(p)
      const gap = () => p.evaluate(() => document.querySelector('.ytp-progress-bar').getBoundingClientRect().top-
        document.querySelector('#redub-youtube').shadowRoot.querySelector('.card').getBoundingClientRect().bottom)
      const before = await gap()
      // full screen: a larger player with a higher control bar
      await p.evaluate(() => {
        document.querySelector('.ytp-progress-bar').style.bottom = '60px'
        document.querySelector('#movie_player').style.height = '470px'
      })
      await until(gap, now=>Math.abs(now-before)<1.5, 'the panel stays above the bar')
    })
  },
  async 'library voice stays'(port) {
    await withService(port,{clip:uilab.ensureClip()},async ({svc,lab}) => {
      const item = {lang:'ja',track:'a.ja',provider:'gemini',model:'gemini-4-neon-medium',voices:['gemini-lite-kore']}
      for (const [view,status] of [['done',SCENES.ready.status],['partial',{...SCENES.ready.status,stage:'idle',complete:false,covered:[[0,8]]}]]) {
        svc.calls.length = 0
        svc.setScene({status,items:[item]})
        const p = await lab.open({mode:'dub',voice:'edge-premwadee'})
        await card(p,view).waitFor()
        await settle(p)
        await wait(800)   // the price is asked for again once the track is known
        assert.equal(await p.locator('#redub-youtube #voice').inputValue(),'gemini-lite-kore')
        if (view==='done') await main(p).click()
        else await quiet(p,'พากย์ต่อ').click()
        const call = await until(()=>svc.calls.find(m=>m.action===(view==='done' ? 'audio' : 'create')), Boolean, 'the service is asked')
        assert.equal(call.voice,'gemini-lite-kore',view)
        await p.close()
      }
    })
  },

  async 'range change cancels a held start'(port) {
    await withService(port,{clip:uilab.ensureClip()},async ({svc,lab}) => {
      svc.setScene(SCENES.idle)
      for (const change of ['picker','whole']) {
        const p = await lab.open({mode:'dub'},{ad:true,length:2460})
        await settle(p)
        await main(p).click()
        await panelOf(p).getByText('จะเริ่มพากย์เมื่อโฆษณาจบ').waitFor()
        if (change==='picker') {
          await p.locator('#redub-youtube #tune').click()
          await p.locator('#redub-youtube #pick-range').click()
          await p.locator('#redub-youtube #range-to').fill('1:')
        } else await p.locator('#redub-youtube #range-whole').click()
        await swapAd(p,false)
        await p.waitForFunction(() => document.querySelector('video').duration>60)
        await wait(700)
        assert.equal(svc.calls.filter(m=>m.action==='create').length,0,change)
        await p.close()
      }
    })
  },

  async 'paid retry while playing'(port) {
    await withService(port,{clip:uilab.ensureClip()},async ({svc,lab}) => {
      // a panel opened on a running job of five minutes: its price was never asked for
      const job = uilab.progressive({initial:30,range:{from:0,to:300}})
      job.setStage('voice')
      svc.setScene(job)
      const p = await lab.open({mode:'dub',voice:'gemini-lite-kore'})
      await quiet(p,'เล่นเสียงไทย').click()
      await sounding(lab)
      svc.setScene({...job,status:{stage:'error',failedAt:'voice',range:{from:0,to:300},covered:[[0,30]],cues:job.status().cues,complete:false}})
      await main(p).getByText('ลองอีกครั้ง').waitFor()
      await until(()=>main(p).isEnabled(), Boolean, 'the retry can be pressed')
      assert(await quiet(p,'ปิดเสียงพากย์').isVisible(),'the dub still plays')
      assert.match(await p.locator('#redub-youtube #view-detail').innerText(),/≈ \$/)
    })
  },

  async 'stop after the service went'(port) {
    await withService(port,{clip:uilab.ensureClip()},async ({svc,lab}) => {
      svc.setScene(uilab.progressive({initial:30}))
      const p = await lab.open({mode:'dub'})
      await settle(p)
      await main(p).click()
      await sounding(lab)
      const closed = new Promise(resolve => svc.server.close(resolve))
      svc.server.closeAllConnections()
      await closed
      await quiet(p,'หยุดพากย์').click({timeout:1500})
      await card(p,'service').waitFor()
      await quiet(p,'ปิดเสียงพากย์').click()
      await quiet(p,'ปิดเสียงพากย์').waitFor({state:'hidden'})
      assert.equal(await quiet(p,'พากย์ในเครื่องแทน').count(),0,'the job may still run on the service')
    })
  },

  async 'price while the video plays'(port) {
    await withService(port,{clip:uilab.ensureClip()},async ({svc,lab}) => {
      svc.setScene(SCENES.idle)
      // from 0:29 the start time rounds to another minute a second later; the second one is in the last nine minutes
      for (const time of [29,2249]) {
        const p = await lab.open({mode:'dub',voice:'gemini-lite-kore'},{time})
        await p.locator('#redub-youtube #view-detail',{hasText:'≈ $'}).waitFor()
        await until(()=>main(p).isEnabled(), Boolean, 'the price is there')
        const before = svc.calls.length
        const seen = await p.evaluate(async () => {
          const root = document.querySelector('#redub-youtube').shadowRoot, video = document.querySelector('video'), seen = new Set(), end = video.currentTime+3
          video.muted = true
          await video.play()
          while (video.currentTime<end) {
            seen.add(root.querySelector('#generate').disabled+' '+/≈ \$/.test(root.querySelector('#view-detail').textContent))
            await new Promise(requestAnimationFrame)
          }
          return [...seen]
        })
        assert(svc.calls.slice(before).some(m=>m.action==='voices'),'the price is refreshed on the way')
        assert.deepEqual(seen,['false true'],'the button and its price stay, from '+time)
        await p.close()
      }
    })
  },

  async 'video not loaded'(port) {
    await withService(port,{clip:uilab.ensureClip()},async ({svc,lab}) => {
      svc.setScene(SCENES.idle)
      for (const [t,from] of [[undefined,0],['12m',720],['720',720]]) {
        svc.calls.length = 0
        const p = await lab.open({mode:'dub'},{unloaded:true,length:2460,t})
        await settle(p)
        assert(await p.evaluate(() => Number.isNaN(document.querySelector('video').duration)))
        await main(p).click()
        const create = await until(()=>svc.calls.find(m=>m.action==='create'), Boolean, 'there is no ad to wait for')
        assert.deepEqual(create.range,{from,to:from+540})
        await p.close()
      }
    })
  },

  async 'ready during an ad'(port) {
    await withService(port,{clip:uilab.ensureClip()},async ({svc,lab}) => {
      svc.setScene({...SCENES.idle,create:()=>({stage:'voice',pct:5})})
      const p = await lab.open({mode:'dub'},{length:2460})
      await settle(p)
      svc.setScene({...SCENES.idle,status:{stage:'voice',pct:5},create:()=>({stage:'voice',pct:5})})
      await main(p).click()
      await card(p,'preparing').waitFor()
      await swapAd(p,true)
      svc.setScene(SCENES.ready)
      await card(p,'done').waitFor()
      await wait(400)
      await swapAd(p,false)
      await sounding(lab)
      await card(p,'playing').waitFor()
    })
  },

  async 'a retry is a dub start'(port) {
    await withService(port,async ({svc,lab}) => {
      svc.setScene(SCENES.error)
      const p = await lab.open()
      await main(p).getByText('ลองอีกครั้ง').click()
      await until(()=>lab.worker.evaluate(async () => (await chrome.storage.local.get('settings')).settings.mode), mode=>mode==='dub', 'dubbing is remembered')
    })
  },
  async 'price of another part'(port) {
    await withService(port,{clip:uilab.ensureClip()},async ({svc,lab}) => {
      let mode = 'answer'
      const voices = m => mode==='fail' ? {} : {chars:9000,voices:require('./voices.cjs').list({OPENROUTER_API_KEY:'lab'},9000,m.uiLang)}
      svc.setScene({...SCENES.idle,voices})
      const p = await lab.open({mode:'dub',voice:'gemini-lite-kore'},{time:5})
      const detail = p.locator('#redub-youtube #view-detail')
      const priced = () => detail.filter({hasText:'≈ $'}).waitFor({timeout:9000})
      const none = async why => { assert(await main(p).isDisabled(),why+': locked'); assert.match(await detail.innerText(),/ยังประเมินราคาไม่ได้/,why) }
      const seek = time => p.evaluate(time => new Promise(resolve => {
        const video = document.querySelector('video')
        video.addEventListener('timeupdate',() => resolve(),{once:true})
        video.currentTime = time
      }),time)
      await priced()
      await until(()=>main(p).isEnabled(), Boolean, 'the first part has its price')
      mode = 'fail'
      await seek(1800)
      await none('a seek')
      await until(()=>main(p).isEnabled(), Boolean, 'no price can be had: it may start all the same')
      assert.match(await detail.innerText(),/ยังประเมินราคาไม่ได้/)
      // still no price while the video plays over a minute step: the button stays usable
      await seek(1829)
      const disabled = await p.evaluate(async () => {
        const root = document.querySelector('#redub-youtube').shadowRoot, video = document.querySelector('video')
        let disabled = 0
        video.muted = true
        await video.play()
        while (video.currentTime<1832) {
          if (root.querySelector('#generate').disabled) disabled++
          await new Promise(requestAnimationFrame)
        }
        video.pause()
        return disabled
      })
      assert.equal(disabled,0,'the drift does not lock it')
      mode = 'answer'
      await priced()
      // a picked part of the same length
      await p.locator('#redub-youtube #tune').click()
      await p.locator('#redub-youtube #pick-range').click()
      await priced()
      await until(()=>main(p).isEnabled(), Boolean, 'the picked part has its price')
      await p.locator('#redub-youtube #range-to').fill('39:00')
      await p.locator('#redub-youtube #range-from').fill('30:00')
      await priced()
      await until(()=>main(p).isEnabled(), Boolean, 'and so has the next')
      mode = 'fail'
      await p.evaluate(() => {
        const root = document.querySelector('#redub-youtube').shadowRoot
        for (const [id,value] of [['from','10:00'],['to','19:00']]) root.querySelector('#range-'+id).value = value
        root.querySelector('#range-to').dispatchEvent(new Event('input'))
      })
      await none('another picked part')
    })
  },

  async 'subtitles take back the promised start'(port) {
    await withService(port,{clip:uilab.ensureClip()},async ({svc,lab}) => {
      svc.setScene({...SCENES.idle,status:{stage:'idle'},create:()=>({stage:'voice',pct:5})})
      const p = await lab.open({mode:'dub'},{length:2460})
      await settle(p)
      svc.setScene({...SCENES.idle,status:{stage:'voice',pct:5},create:()=>({stage:'voice',pct:5})})
      await main(p).click()
      await card(p,'preparing').waitFor()
      await swapAd(p,true)
      svc.setScene(SCENES.ready)
      await card(p,'done').waitFor()
      await quiet(p,'พากย์ช่วงอื่นหรือทำใหม่').click()
      await quiet(p,'ดูแค่ซับไทย').click()
      await until(()=>svc.calls.find(m=>m.action==='create' && m.mode==='sub'), Boolean, 'subtitles are asked for')
      await wait(300)
      await swapAd(p,false)
      await wait(1200)
      assert.notEqual(await panelOf(p).locator('.card').getAttribute('data-view'),'playing')
      assert.equal(svc.calls.filter(m=>m.action==='audio').length,0,'no dub starts')
    })
  },
  // The answers about the voices and the library come late: what was chosen meanwhile stays.
  async 'choice while loading'(port) {
    const item = {source:'service',lang:'ja',track:'a.ja',provider:'gemini',model:'gemini-4-neon-medium',voices:['edge-premwadee']}
    // holds the panel's answers back in the worker until they are let go (the player button names no engine)
    const hold = (lab, action) => lab.worker.evaluate(action => {
      globalThis.realRoute ??= redubRoute
      globalThis.waiting = []
      globalThis.redubRoute = async (...args) => {
        const answer = await realRoute(...args)
        if (args[0]?.action===action && (action!=='library' || args[0].engine)) await new Promise(resolve => waiting.push(resolve))
        return answer
      }
    },action)
    const release = lab => lab.worker.evaluate(() => { globalThis.redubRoute = realRoute; waiting.forEach(resolve => resolve()) })
    const choose = (p, id, value) => p.evaluate(([id,value]) => {
      const control = document.querySelector('#redub-youtube').shadowRoot.querySelector('#'+id)
      control.value = value
      control.dispatchEvent(new Event('change',{bubbles:true}))
    },[id,value])
    await withService(port,{patchExtension:dir => {
      watchAudio(dir)
      // opened from the library page: the item is taken over whatever happens
      replaceOnce(dir+'/youtube.js','  let itemSource = globalThis.redubItemSource',"  let itemSource = location.search.includes('t=1') ? 'service' : undefined")
    }},async ({svc,lab}) => {
      for (const action of ['voices','library']) for (const t of [undefined,'1']) {
        svc.setScene({...SCENES.idle,items:[item]})
        await hold(lab,action)
        const p = await lab.open({mode:'sub',voice:'edge-premwadee'},{t,deferPanel:true})
        await until(()=>lab.worker.evaluate(() => waiting.length), Boolean, action+' is asked for')
        await choose(p,'voice','edge-niwat')
        await choose(p,'provider','openrouter')
        await p.locator('#redub-youtube').evaluate(host => host.dispatchEvent(new Event('redub-listen')))
        svc.calls.length = 0
        await release(lab)
        await settle(p)
        await wait(400)
        const why = action+' '+t
        assert.equal(await p.locator('#redub-youtube #voice').inputValue(),'edge-niwat',why)
        assert.equal(await p.locator('#redub-youtube #provider').inputValue(),'openrouter',why)
        const asked = svc.calls.filter(m=>m.action==='status').at(-1)
        assert.deepEqual([asked.voice,asked.provider,asked.model,asked.mode],['edge-niwat','openrouter',undefined,'dub'],why)
        await p.locator('#redub-youtube #tune').click()
        assert.match(await p.locator('#redub-youtube [data-menu=translate] .v').innerText(),/^OpenRouter$/,why)
        await p.close()
      }
      // a choice after the library item was taken over: its own model does not stay behind
      const p = await lab.open({mode:'dub'})
      await settle(p)
      await choose(p,'provider','openrouter')
      await p.locator('#redub-youtube #tune').click()
      assert.equal(await p.locator('#redub-youtube [data-menu=translate] .v').innerText(),'OpenRouter')
    })
  },

  async 'unknown clip length'(port) {
    await withService(port,{clip:uilab.ensureClip()},async ({svc,lab}) => {
      svc.setScene(SCENES.idle)
      const creates = () => svc.calls.filter(m=>m.action==='create')
      for (const [uiLang,message] of [['th','กำลังอ่านข้อมูลคลิป'],['en',"Reading the clip's details"]]) {
        svc.calls.length = 0
        const p = await lab.open({mode:'dub',uiLang},{unloaded:true,length:0})
        await settle(p)
        const button = uiLang==='th' ? main(p) : panelOf(p).locator('#secondary [data-action=subs]')
        await button.click()
        await panelOf(p).getByText(message).waitFor()
        await wait(700)
        assert.equal(creates().length,0,'nothing starts without a length')
        assert(await panelOf(p).getByText(message).isVisible())
        await p.evaluate(() => { const video = document.querySelector('video'); video.preload = 'auto'; video.load() })
        await until(creates, list=>list.length, 'the start follows the length')
        assert.deepEqual(creates()[0].range,{from:0,to:540})
        await wait(300)
        assert.equal(creates().length,1)
        assert(await panelOf(p).getByText(message).isHidden())
        await p.close()
      }
      // subtitles from a picked part that is not valid never become the whole clip
      const p = await lab.open({mode:'dub'},{unloaded:true,length:0})
      await settle(p)
      await p.locator('#redub-youtube #tune').click()
      await p.locator('#redub-youtube #pick-range').click()
      assert(await panelOf(p).locator('#secondary [data-action=subs]').isDisabled())
    })
  },

  // Nothing states the clip's length, and an ad's media and its class do not change in the same moment.
  async 'advert without a stated length'(port) {
    await withService(port,{clip:uilab.ensureClip()},async ({svc,lab}) => {
      svc.setScene(SCENES.idle)
      const creates = () => svc.calls.filter(m=>m.action==='create')
      const media = (p, src) => p.evaluate(src => { const v = document.querySelector('video'); v.preload = 'auto'; v.src = src },src)
      const adClass = (p, on) => p.evaluate(on => { document.querySelector('#movie_player').classList.toggle('ad-showing',on) },on)
      const loaded = (p, long) => p.waitForFunction(long => { const d = document.querySelector('video').duration; return long ? d>60 : d<60 },long)
      const held = async (p, why) => { await wait(900); assert.deepEqual(creates(),[],why) }
      const oneStart = async why => {
        await until(creates, list=>list.length, why)
        await wait(400)
        assert.deepEqual(creates().map(m=>m.range),[{from:0,to:540}],why)
      }
      const cases = {
        async 'media before class'() {
          const p = await lab.open({mode:'dub'},{unloaded:true,length:0})
          await settle(p)
          await main(p).click()
          await media(p,'/ad.webm')
          await loaded(p,false)
          await held(p,'the length is the ad\'s')
          await adClass(p,true)
          await held(p,'the ad runs')
          await swapAd(p,false)
          await oneStart('media before class')
          return p
        },
        async 'class before media'() {
          const p = await lab.open({mode:'dub'},{ad:true,length:0})
          await settle(p)
          await main(p).click()
          await panelOf(p).getByText('จะเริ่มพากย์เมื่อโฆษณาจบ').waitFor()
          await loaded(p,false)
          await adClass(p,false)
          await held(p,'the media is still the ad\'s')
          await media(p,'/clip.webm')
          await oneStart('class before media')
          return p
        },
        async 'pressed on the ad media'() {
          const p = await lab.open({mode:'dub'},{unloaded:true,length:0})
          await settle(p)
          await media(p,'/ad.webm')
          await loaded(p,false)
          await main(p).click()
          await held(p,'pressed in the settle time')
          await media(p,'/clip.webm')
          await oneStart('pressed on the ad media')
          return p
        },
        async 'stated later'() {
          const p = await lab.open({mode:'dub'},{unloaded:true,length:0})
          await settle(p)
          await main(p).click()
          await held(p,'no length')
          await p.evaluate(id => {
            const player = document.querySelector('#movie_player'), before = player.getPlayerResponse()
            player.getPlayerResponse = () => ({...before,videoDetails:{videoId:id,lengthSeconds:'2460'}})
          },VIDEO)
          await oneStart('the stated length is asked for again')
          return p
        },
        async 'hidden after the clip loaded'() {
          const p = await lab.open({mode:'dub'},{unloaded:true,length:0})
          await settle(p)
          await main(p).click()
          await media(p,'/clip.webm')
          await loaded(p,true)
          await wait(300)
          // a hidden tab: no frames, and a paused clip has no timeupdate
          await lab.worker.evaluate(async () => {
            const [tab] = await chrome.tabs.query({active:true,url:'https://www.youtube.com/*'})
            await chrome.scripting.executeScript({target:{tabId:tab.id},func:() => {
              Object.defineProperty(document,'hidden',{configurable:true,get:()=>true})
              globalThis.requestAnimationFrame = () => 0
            }})
          })
          await oneStart('hidden after the clip loaded')
          return p
        },
        async 'settled long ago'() {
          const p = await lab.open({mode:'dub'},{length:0})
          await settle(p)
          await wait(3300)
          await main(p).click()
          await wait(500)
          assert.deepEqual(creates().map(m=>m.range),[{from:0,to:540}],'no delay')
          return p
        },
      }
      const failed = []
      for (const [name,run] of Object.entries(cases)) {
        svc.calls.length = 0
        try { await (await run()).close() } catch (error) { failed.push(name+': '+error.message) }
      }
      assert.deepEqual(failed,[])
    })
  },

  async 'a live clip is not waited for'(port) {
    await withService(port,async ({svc,lab}) => {
      svc.setScene(SCENES.idle)
      const endless = () => lab.worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({active:true,url:'https://www.youtube.com/*'})
        await chrome.scripting.executeScript({target:{tabId:tab.id},func:() => {
          const video = document.querySelector('video')
          Object.defineProperty(video,'duration',{configurable:true,get:()=>Infinity})
          video.dispatchEvent(new Event('durationchange'))
        }})
      })
      let p = await lab.open({mode:'dub'},{unloaded:true,length:0})
      await settle(p)
      await main(p).click()
      await panelOf(p).getByText('กำลังอ่านข้อมูลคลิป').waitFor()
      await endless()
      await panelOf(p).getByText('คลิปถ่ายทอดสดพากย์ไม่ได้').waitFor()
      assert(await main(p).isEnabled(),'nothing is held')
      await main(p).click()
      await wait(400)
      assert(await panelOf(p).getByText('คลิปถ่ายทอดสดพากย์ไม่ได้').isVisible())
      assert.equal(svc.calls.filter(m=>m.action==='create').length,0)
      await p.close()
      // a paid voice cannot be pressed: its line says what is missing
      p = await lab.open({mode:'dub',voice:'gemini-lite-kore'},{unloaded:true,length:0})
      await settle(p)
      await p.locator('#redub-youtube #view-detail',{hasText:'กำลังอ่านข้อมูลคลิป'}).waitFor({timeout:5000})
      await endless()
      await p.locator('#redub-youtube #view-detail',{hasText:'คลิปถ่ายทอดสดพากย์ไม่ได้'}).waitFor({timeout:5000})
    })
  },

  async 'a held start is used once'(port) {
    await withService(port,{clip:uilab.ensureClip()},async ({svc,lab}) => {
      svc.setScene(SCENES.idle)
      for (const [what,expected] of [['navigation',[]],['voice',[]],['subtitles',['sub']]]) {
        svc.calls.length = 0
        const p = await lab.open({mode:'dub'},{ad:true,length:2460})
        await settle(p)
        await main(p).click()
        await panelOf(p).getByText('จะเริ่มพากย์เมื่อโฆษณาจบ').waitFor()
        if (what==='navigation') await p.evaluate(() => {
          history.pushState({},'','/watch?v=otherclip01')
          document.dispatchEvent(new Event('yt-navigate-finish'))
        })
        else if (what==='voice') await p.evaluate(() => {
          const voice = document.querySelector('#redub-youtube').shadowRoot.querySelector('#voice')
          voice.value = 'edge-niwat'
          voice.dispatchEvent(new Event('change',{bubbles:true}))
        })
        else await quiet(p,'ดูแค่ซับไทย').click()
        await swapAd(p,false)
        await p.waitForFunction(() => document.querySelector('video').duration>60)
        await wait(1000)
        assert.deepEqual(svc.calls.filter(m=>m.action==='create').map(m=>m.mode),expected,what)
        await p.close()
      }
    })
  },

  // A dub made with the item's own model is found only when that model is asked for.
  async 'the model of the library item'(port) {
    const item = {source:'service',lang:'ja',track:'a.ja',provider:'openrouter',model:'vendor/made-by',voices:['edge-premwadee']}
    const choose = (p, value) => p.evaluate(value => {
      const control = document.querySelector('#redub-youtube').shadowRoot.querySelector('#provider')
      control.value = value
      control.dispatchEvent(new Event('change',{bubbles:true}))
    },value)
    await withService(port,async ({svc,lab}) => {
      svc.setScene({...SCENES.idle,items:[item]})
      const last = () => { const m = svc.calls.filter(m=>m.action==='status').at(-1); return [m?.provider,m?.model] }
      const shows = (provider, model, why) => until(last, now=>now[0]===provider && now[1]===model, why)
      let p = await lab.open({mode:'dub'})
      await settle(p)
      await shows('openrouter','vendor/made-by','the item as it is')
      await choose(p,'gemini')
      await shows('gemini','gemini-4-neon-medium','another translator')
      await choose(p,'openrouter')
      await shows('openrouter','vendor/made-by','back to its own')
      await p.locator('#redub-youtube #tune').click()
      assert.equal(await p.locator('#redub-youtube [data-menu=translate] .v').innerText(),'OpenRouter · made-by')
      await p.close()
      // picked while the library is still being read
      await lab.worker.evaluate(() => {
        const real = redubRoute
        globalThis.waiting = []
        globalThis.redubRoute = async (...args) => {
          const answer = await real(...args)
          if (args[0]?.action==='library' && args[0].engine) await new Promise(resolve => waiting.push(resolve))
          return answer
        }
        globalThis.release = () => { globalThis.redubRoute = real; waiting.forEach(resolve => resolve()) }
      })
      p = await lab.open({mode:'dub'},{deferPanel:true})
      await until(()=>lab.worker.evaluate(() => waiting.length), Boolean, 'the library is asked for')
      await choose(p,'openrouter')
      svc.calls.length = 0
      await lab.worker.evaluate(() => release())
      await settle(p)
      await shows('openrouter','vendor/made-by','its own translator, picked while loading')
    })
  },
}

// Every state, both sizes, both languages: nothing spills out and the main button is in sight.
const tracks = [{languageCode:'ar',vssId:'a.ar',name:'Arabic'},{languageCode:'en',vssId:'a.en',name:'English'}]
const problem = (code, more) => ({local:{status:{stage:'error',pct:0,failure:{code},...more}}})
// With the viewer's own key: the better voices of this device and what they cost.
const better = (usd, more) => ({...localVoices(true),translators:{chrome:{ready:true},openrouter:{ready:true}},chars:9000,translateUsd:4.05,redoTranslateUsd:4.05,
  voices:[...localVoices(true).voices,{id:'gemini-lite-kore',provider:'openrouter',label:'Gemini Flash-Lite • Kore (หญิง)',free:false,ready:true,usd,redoUsd:usd,skippedUsd:.03,...more}]})
// the voice and the translation are 12.34 together, and so is every other price
const keyed = (status, usd = 8.29, more) => ({view:status.view,local:{status:{...status,view:undefined},voices:{...better(usd,{skippedUsd:12.34}),...more}},settings:{localVoice:''}})
const refused = (code, more) => keyed({view:code==='price' ? 'repriced' : 'error',stage:'error',pct:0,failure:{code},...more})
const covered = {covered:[[0,8]],cues:SCENES.ready.status.cues}
const STATES = {
  idle:{scene:SCENES.idle},
  first:{local:{status:{stage:'idle'},voices:localVoices(false,false)},press:'พากย์ไทย|Dub in Thai'},
  loading:{local:{status:{stage:'model',pct:38}}},
  preparing:{scene:{status:{stage:'voice',pct:45,seconds:3}}},
  playing:{scene:{...SCENES.ready,status:{stage:'voice',pct:50,seconds:3,...covered}},press:'เล่นเสียงไทย|Play Thai audio',quiet:true},
  done:{scene:SCENES.readyFallback},
  partial:{scene:{status:{stage:'idle',complete:false,...covered}}},
  queued:{scene:{status:{stage:'queued',pct:0}}},
  nocaptions:{scene:SCENES.idle,tracks:[]},
  language:{scene:SCENES.idle,tracks:[tracks[0]],noMain:true},
  translate:{scene:SCENES.error},
  download:problem('voice-download'),
  storage:problem('storage-full'),
  unsupported:{...problem('translate-unavailable'),noMain:true},
  error:{scene:SCENES.missing,details:true},
  service:{scene:{status:{stage:'offline'}},details:true},
  key:{scene:{...SCENES.idle,voices:{chars:0,voices:require('./voices.cjs').list({},0),translators:{gemini:{ready:true},openrouter:{ready:false,why:'OPENROUTER_API_KEY'}}}},settings:{provider:'openrouter'}},
  'no-key':{view:'idle',local:{status:{stage:'idle'}},settings:{localVoice:''}},
  'basic-voice':{view:'idle',local:{status:{stage:'idle'}}},
  priced:keyed({view:'idle',stage:'idle'}),
  'no-price':keyed({view:'idle',stage:'idle'},null),
  'key-bad':refused('key-bad',covered),
  'key-removed':refused('key-removed',covered),
  'model-missing':refused('model-missing',covered),
  'key-permission':refused('key-permission',covered),
  credit:refused('credit',covered),
  provider:refused('provider',covered),
  price:refused('price'),
  'storage-priced':{...refused('storage-full',covered),view:'storage'},
  skipped:keyed({view:'done',...SCENES.ready.status,complete:true,skipped:12}),
  // the last try of a finished dub failed: the longest texts and the most buttons
  'redo-credit':keyed({view:'done',...SCENES.ready.status,complete:true,skipped:12,lastError:'voice',failure:{code:'credit'}}),
  'redo-key':keyed({view:'done',...SCENES.ready.status,complete:true,skipped:12,lastError:'voice',failure:{code:'key-permission'}}),
  'redo-playing':{...keyed({view:'playing',...SCENES.ready.status,complete:true,lastError:'voice',failure:{code:'credit'}}),press:'เล่นเสียงไทย|Play Thai audio'},
  'better-partial':keyed({view:'partial',stage:'idle',complete:false,...covered}),
  // the most there is below the title: a long clip's two parts are not in this 16 s clip, the note is
  unchecked:keyed({view:'idle',stage:'idle'},8.29,{priceChecked:false}),
  'unchecked-credit':{...refused('credit',covered),local:{status:{stage:'error',pct:0,failure:{code:'credit'},...covered},voices:{...better(8.29,{skippedUsd:12.34}),priceChecked:false}}},
  'only-subtitles':keyed({view:'idle',stage:'idle'},8.29,{translateUsd:12.34}),
}
async function states(port, size, uiLang) {
  // Chrome's translator is taken away for the one state that needs it gone
  await withService(port,{size,local:true,patchExtension:dir => replaceOnce(dir+'/youtube.js',"canTranslate:'Translator' in globalThis",'canTranslate:false')},async ({svc,lab}) => {
    for (const [name,state] of Object.entries(STATES)) {
      const scene = state.scene || SCENES.idle
      svc.setScene(scene)
      await lab.worker.evaluate(async local => {
        await (local ? chrome.storage.local.set({noService:true}) : chrome.storage.local.remove('noService'))
      },!!state.local)
      await scriptLocal(lab.worker,{library:{items:[],jobs:[]},voices:localVoices(true),...state.local})
      const p = await lab.open({mode:'dub',uiLang,...state.settings},{tracks:state.tracks})
      await settle(p)
      if (state.press) await panelOf(p).locator(state.quiet ? '#secondary button' : '#generate').getByText(new RegExp(state.press)).click()
      await card(p,state.view || name).waitFor({timeout:5000}).catch(async () => assert.fail(name+': the panel shows '+await panelOf(p).locator('.card').getAttribute('data-view')))
      const problems = () => p.evaluate(noMain => {
        const player = document.querySelector('#movie_player').getBoundingClientRect(), bar = document.querySelector('.ytp-progress-bar').getBoundingClientRect()
        const root = document.querySelector('#redub-youtube').shadowRoot, card = root.querySelector('.card').getBoundingClientRect()
        const found = []
        if (card.width!==320) found.push('width '+card.width)
        if (card.top<player.top || card.bottom>bar.top || card.right>player.right) found.push('outside the player')
        const go = root.querySelector('#generate'), box = go.getBoundingClientRect()
        if (go.hidden!==!!noMain) found.push('main button hidden: '+go.hidden)
        for (const b of root.querySelectorAll('button,p,h3,summary,input,label')) {
          const r = b.getBoundingClientRect()
          if (!r.width || b.closest('details:not([open])') && b.tagName!=='SUMMARY') continue
          if (r.left<card.left-1 || r.right>card.right+1 || b.scrollWidth>b.clientWidth+1 && getComputedStyle(b).display!=='inline') found.push('spills: '+(b.id || b.className || b.textContent))
        }
        for (const words of root.querySelectorAll('.words')) {
          const button = words.parentElement.getBoundingClientRect(), price = words.lastChild.textContent
          if (!button.width || !price) continue
          const lines = new Set([...words.children].flatMap(part => [...part.getClientRects()]).filter(r => r.width).map(r => Math.round(r.top)))
          if (lines.size>1) found.push('two lines: '+words.textContent)
          const text = words.getBoundingClientRect()
          if (text.left<button.left || text.right>button.right || text.top<button.top || text.bottom>button.bottom) found.push('cut: '+words.textContent)
        }
        if (!noMain && !(box.height>=40 && box.top>=card.top && box.bottom<=card.bottom+.5)) found.push('main button out of sight')
        if (root.querySelectorAll('.go:not([hidden])').length>1) found.push('two main buttons')
        const detail = root.querySelector('.view').innerText
        if (!root.querySelector('details[open]') && /Piper|\.\/redub|CORS|gemini-/.test(detail)) found.push('technical words: '+detail)
        return found
      },state.noMain)
      assert.deepEqual(await problems(),[],name+' '+size.join('x')+' '+uiLang)
      if (process.env.PANEL_SHOTS && state.view) await p.screenshot({path:process.env.PANEL_SHOTS+'/'+[size.join('x'),name,uiLang].join('-')+'.png'})
      if (process.env.PANEL_SHOTS && ['no-key','priced'].includes(name)) {
        await p.locator('#redub-youtube #tune').click()
        await p.locator('#redub-youtube [data-menu=voice]').click()
        await p.screenshot({path:process.env.PANEL_SHOTS+'/'+[size.join('x'),name,'voices',uiLang].join('-')+'.png'})
      }
      if (state.details) {
        await panelOf(p).locator('summary').click()
        assert.deepEqual(await problems(),[],name+' with its details, '+size.join('x')+' '+uiLang)
      }
      if (name==='idle') {
        // the page behind "ปรับแต่ง" with every row of the service
        await p.locator('#redub-youtube #tune').click()
        const rows = await panelOf(p).locator('.menu .row').evaluateAll(rows => rows.map(r => r.scrollWidth<=r.clientWidth+1))
        assert(rows.length>=6 && rows.every(Boolean),'rows fit '+JSON.stringify(rows))
      }
      await p.close()
    }
  })
}
for (const [size,lang] of [[[854,480],'th'],[[854,480],'en'],[[1280,720],'th'],[[1280,720],'en']]) {
  cases['every state '+size.join('x')+' '+lang] = port => states(port,size,lang)
}

// Each case has its own browser and port; five run at a time.
;(async () => {
  const only = process.argv[2]
  const waiting = Object.entries(cases).filter(([name]) => !only || only.split(',').some(part => name.includes(part)))
  const ports = [18440,18441,18442,18443,18444]
  await Promise.all(ports.map(async port => {
    while (waiting.length) {
      const [name,run] = waiting.shift()
      const began = Date.now()
      try { await run(port); console.log('PASS',name,Math.round((Date.now()-began)/1000)+' s') }
      catch (error) { console.log('FAIL',name,'\n ',error.stack); process.exitCode = 1 }
    }
  }))
})()
