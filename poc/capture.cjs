// Record rendered audio in short, timestamped sessions. Use only for permitted media.
const {chromium} = require('playwright-core')
const fs = require('node:fs')
const path = require('node:path')
const [id, dir, totalArg] = process.argv.slice(2)
const total = Number(totalArg)
if (!/^[\w-]{11}$/.test(id) || !dir || !Number.isFinite(total) || total <= 0) throw Error('Usage: node capture.cjs VIDEO_ID DIRECTORY SECONDS')
fs.mkdirSync(dir,{recursive:true})
async function record(browser,start,end) {
  const p = await browser.newPage()
  try {
    await p.goto('https://www.youtube.com/watch?v='+id+'&t='+Math.floor(start)+'s',{waitUntil:'domcontentloaded'})
    await p.waitForFunction(id=>{
      const m=document.querySelector('#movie_player')
      return m?.getVideoData?.().video_id===id && !m.classList.contains('ad-showing') && m.querySelector('video')?.readyState>=3
    },id)
    await p.evaluate(start=>{
      const v=document.querySelector('#movie_player video')
      v.pause()
      v.currentTime=start
    },start)
    await p.waitForFunction(start=>{
      const v=document.querySelector('#movie_player video')
      return !v.seeking && v.readyState>=3 && Math.abs(v.currentTime-start)<.2
    },start)
    await p.evaluate(async()=>{
      const v=document.querySelector('#movie_player video')
      v.muted=false
      v.volume=1
      const audio = new MediaStream(v.captureStream().getAudioTracks())
      const rec = new MediaRecorder(audio)
      const chunks = []
      window.redubRecording = {rec,chunks}
      rec.ondataavailable=e=>chunks.push(e.data)
      rec.start(1000)
      await v.play()
    })
    await p.waitForFunction(end=>{
      const m=document.querySelector('#movie_player')
      const v=m.querySelector('video')
      if (m.classList.contains('ad-showing') || m.querySelector('.ytp-error')?.innerText) throw Error('Playback interrupted')
      return v.currentTime>=end || v.ended
    },end,{timeout:50000})
    const data=await p.evaluate(async(end)=>{
      const {rec,chunks}=window.redubRecording
      if (document.querySelector('#movie_player video').currentTime < end-.2) throw Error('Short recording')
      if (rec.state!=='inactive') {
        const done=new Promise(resolve=>rec.onstop=resolve)
        rec.stop()
        await done
      }
      return new Promise(resolve=>{
        const f=new FileReader()
        f.onload=()=>resolve(f.result.split(',')[1])
        f.readAsDataURL(new Blob(chunks))
      })
    },end)
    fs.writeFileSync(path.join(dir,start+'.webm'),Buffer.from(data,'base64'))
    console.log('Recorded',start,end)
  } finally {await p.close()}
}
;(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME,args:['--autoplay-policy=no-user-gesture-required']})
  try {
    const queue=[]
    for(let start=0;start<total;start+=30) if(!fs.existsSync(path.join(dir,start+'.webm'))) queue.push(start)
    const run=async()=>{
      while(queue.length){
        const start=queue.shift()
        try {await record(browser,start,Math.min(start+30,total))}
        catch(e){console.error(start,e.message.slice(0,140));process.exitCode=1}
      }
    }
    await Promise.all([run(),run(),run()])
  } finally {await browser.close()}
})()
