// What the running service is working on, so a restart does not cut it off.
const {execFile} = require('node:child_process')
const http = require('./http.cjs')

const exec = (cmd,args) => new Promise(resolve=>execFile(cmd,args,(e,stdout)=>
  resolve({code:e ? e.code : 0,stdout:stdout||''})))

// Short "<id> <stage>" lines, empty when idle or when the service does not answer. With no job listed,
// any child process of the service counts: better one too many than a job cut off.
async function check({port,pid,run=exec,queue=http.queue}) {
  const state = await queue(port)
  if (!state) return []
  const work = [
    ...(state.jobs||[]).filter(j=>!['ready','error','queued'].includes(j.stage)).map(j=>j.id+' '+j.stage),
    ...(state.background||[]).filter(j=>j.state==='running').map(j=>j.id+' '+(j.phase||j.state))
  ]
  if (work.length || !pid) return work
  const {code,stdout} = await run('pgrep',['-P',String(pid)])
  return code===0 ? stdout.split('\n').filter(Boolean).map(child=>'child '+child.trim()) : []
}

module.exports = {check}
