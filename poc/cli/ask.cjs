// One yes/no question, answered by its own flag or at a terminal. Anything unclear is no.
const readline = require('node:readline')
const {msg} = require('../messages.cjs')

// yesFlag: what to type for yes, when the flag takes a value (--piper=yes)
function confirm({question,flag,flags,yesFlag='--'+flag,defaultYes=false,input=process.stdin,output=process.stdout,lang}) {
  if (flags[flag]===true || flags[flag]==='yes') return Promise.resolve(true)
  if (flags[flag]==='no') return Promise.resolve(false)
  if (!input.isTTY) {
    output.write(msg(lang,'cli.needFlag',{flag:yesFlag})+'\n')
    return Promise.resolve(false)
  }
  return new Promise(resolve=>{
    if (input.readableEnded) return resolve(false) // a second question after Ctrl-D: no 'close' would come
    const rl = readline.createInterface({input,output:output.on ? output : undefined,terminal:Boolean(output.isTTY)})
    const done = answer=>{resolve(answer); rl.close()}
    rl.on('SIGINT',()=>done(false))
    rl.on('close',()=>resolve(false))
    // the question is readline's prompt, so that editing the answer redraws it
    const text = `${question} ${defaultYes ? '[Y/n]' : '[y/N]'} `
    rl.setPrompt(text)
    if (output.on) rl.prompt()
    else output.write(text)
    rl.once('line',line=>done(line.trim() ? /^y(es)?$/i.test(line.trim()) : defaultYes))
  })
}

module.exports = {confirm}
