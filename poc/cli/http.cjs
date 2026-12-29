// Asking the running service from this machine. Any failure is null: not running, or not ours.
const http = require('node:http')
const origin = require('../origin.cjs')

const post = (port,action) => new Promise(resolve=>{
  const req = http.request({host:'127.0.0.1',port,method:'POST',path:'/jobs',setHost:false,signal:AbortSignal.timeout(2000),
    headers:{Host:'127.0.0.1:'+port,Origin:origin,'X-Redub':'1','Content-Type':'application/json'}},res=>{
    let text = ''
    res.setEncoding('utf8')
    res.on('data',c=>text+=c)
    res.on('error',()=>resolve(null))
    res.on('end',()=>{
      try {resolve(res.statusCode===200 ? JSON.parse(text) : null)} catch {resolve(null)}
    })
  })
  req.on('error',()=>resolve(null))
  req.end(JSON.stringify({action}))
})

module.exports = {hello:port=>post(port,'hello'), queue:port=>post(port,'queue')}
