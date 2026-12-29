const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {execFileSync, spawnSync} = require('node:child_process')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'redub-package-'))
const work = path.join(tmp,'poc')
fs.mkdirSync(work)
const run = () => spawnSync(process.execPath, ['package-ext.cjs'], {cwd: work, encoding: 'utf8'})
async function main() {
  try {
    for (const file of ['package-ext.cjs','package.json']) {
      if (fs.existsSync(path.join(__dirname,file))) fs.copyFileSync(path.join(__dirname,file),path.join(work,file))
    }
    fs.cpSync(path.join(__dirname,'extension'),path.join(work,'extension'),{recursive:true,
      filter: file => file !== path.join(__dirname,'extension','runtime')})
    const ext = path.join(work,'extension')
    assert.match(run().stderr,/runtime.*(?:missing|incomplete)/i)
    const runtime = path.join(__dirname,'extension','runtime')
    if (!fs.existsSync(runtime)) {
      console.log('SKIP package archives (npm run runtime)')
    } else {
      fs.cpSync(runtime,path.join(ext,'runtime'),{recursive:true})
      fs.writeFileSync(path.join(ext,'.DS_Store'),'excluded')
      fs.writeFileSync(path.join(ext,'local','.DS_Store'),'excluded')
      const license = path.join(__dirname,'..','LICENSE')
      if (fs.existsSync(license)) fs.copyFileSync(license,path.join(tmp,'LICENSE'))
      const result = run()
      assert.equal(result.status,0,result.stderr)
      const version = require('./package.json').version
      const files = ['github','store'].map(type => path.join(work,'dist',`redub-${version}-${type}.zip`))
      execFileSync('python3',['-I','-c',`
import json, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as github, zipfile.ZipFile(sys.argv[2]) as store:
    names = github.namelist()
    assert names == sorted(names) == store.namelist()
    assert 'LICENSE' in names and 'runtime/LICENSES.txt' in names
    assert 'runtime/g2p.tgz' in names
    assert not [name for name in names if name.endswith('.DS_Store')]
    assert {'icons/16.png','icons/32.png','icons/48.png','icons/128.png'}.issubset(names)
    for name in names:
        if name == 'manifest.json':
            manifest = json.loads(github.read(name))
            assert manifest.pop('key')
            assert manifest == json.loads(store.read(name))
        else:
            assert github.read(name) == store.read(name), name
`,...files],{stdio:'inherit'})
      const before = files.map(file => fs.readFileSync(file))
      assert.equal(run().status,0)
      files.forEach((file,i) => assert(fs.readFileSync(file).equals(before[i]),file))
      const manifest = fs.readFileSync(path.join(ext,'manifest.json'),'utf8')
      fs.writeFileSync(path.join(ext,'manifest.json'),manifest.replace(version,'0.0.0'))
      assert.match(run().stderr,/version differs/)
      fs.writeFileSync(path.join(ext,'manifest.json'),manifest)
      const worker = path.join(ext,'worker.js')
      const source = fs.readFileSync(worker)
      fs.appendFileSync(worker,"\nimportScripts('https://example.test/remote.js')\n")
      assert.match(run().stderr,/Remote code reference/)
      fs.writeFileSync(worker,source)
      // a file nobody decided about stops the build, wherever it lies
      for (const file of ['secret.pem','keys.env','widget.test.js','unexpected.js','local/notes.txt','runtime/extra.wasm','icons/16@2x.png']) {
        fs.writeFileSync(path.join(ext,file),'x')
        const {status,stderr} = run()
        assert.notEqual(status,0,file)
        assert(stderr.includes('Neither packed nor excluded: extension/'+file),stderr)
        fs.rmSync(path.join(ext,file))
      }
      // every way a file can be named leads into the package
      for (const [file,line] of [
        ['worker.js',"importScripts('gone.js')"],
        ['worker.js',"chrome.scripting.executeScript({target,files:['i18n.js','gone.js']})"],
        ['worker.js',"inject(target,'gone.js')"],
        ['local/offscreen.js',"new Worker(chrome.runtime.getURL('local/gone.js'))"],
        ['local/voice-worker.js',"import('../runtime/gone.mjs')"],
        ['local/voice-worker.js',"import gone from './gone.js'"],
        ['library.html','<script src="gone.js"></script>'],
        ['library.html','<link rel="stylesheet" href="gone.css">'],
        ['library.css','body{background:url(gone.png)}'],
      ]) {
        const target = path.join(ext,file), source = fs.readFileSync(target)
        fs.appendFileSync(target,'\n'+line+'\n')
        assert.match(run().stderr,/Reference outside the package in .*gone/,line)
        fs.writeFileSync(target,source)
      }
      for (const [change,why] of [
        [m => { m.icons['16'] = 'icons/gone.png' },/Manifest reference is outside the package: icons\/gone\.png/],
        [m => { m.content_scripts[0].js.push('gone.js') },/Manifest reference is outside the package: gone\.js/],
      ]) {
        const changed = JSON.parse(manifest)
        change(changed)
        fs.writeFileSync(path.join(ext,'manifest.json'),JSON.stringify(changed))
        assert.match(run().stderr,why)
      }
      fs.writeFileSync(path.join(ext,'manifest.json'),manifest)
      const icon = fs.readFileSync(path.join(ext,'icons','128.png'))
      fs.rmSync(path.join(ext,'icons','128.png'))
      assert.match(run().stderr,/missing or empty.*128\.png/)
      fs.writeFileSync(path.join(ext,'icons','128.png'),icon)
      // an address of a script server, also one the code never uses
      for (const [file,host] of [['runtime/pyodide/pyodide.mjs','https://cdn.jsdelivr.net/pyodide/'],['popup.js','//unpkg.com/x']]) {
        const target = path.join(ext,file), source = fs.readFileSync(target)
        fs.appendFileSync(target,'\nconst unused = "'+host+'"\n')
        assert.match(run().stderr,/Script CDN address in /,host)
        fs.writeFileSync(target,source)
      }
      assert.equal(run().status,0,'and the package builds again')
      if (process.argv.includes('--browser')) {
        for (const [i,file] of files.entries()) await openPackage(file,18424+i)
      }
      fs.rmSync(path.join(ext,'worker.js'))
      assert.match(run().stderr,/worker\.js/)
      fs.rmSync(path.join(ext,'runtime','g2p.tgz'))
      assert.match(run().stderr,/runtime.*(?:missing|incomplete)/i)
      console.log('PASS package inventory, manifest, exclusions and reproducibility')
    }
  } finally {
    fs.rmSync(tmp,{recursive:true,force:true})
  }
}

async function openPackage(file,port) {
  const {launch,VIDEO} = require('./uilab.cjs')
  const {replaceOnce} = require('./testlib.cjs')
  const dir = path.join(tmp,path.basename(file,'.zip'))
  execFileSync('python3',['-I','-m','zipfile','-e',file,dir])
  const lab = await launch({port,local:true,extensionDir:dir,patchExtension:copy=>{
    replaceOnce(path.join(copy,'youtube.js'),'const audio = new Audio()',
      'const audio = globalThis.packageTestAudio = new Audio()')
  }})
  try {
    const spec = {id:VIDEO,lang:'ja',track:'a.ja',provider:'chrome',voice:'piper',mode:'dub'}
    await lab.worker.evaluate(spec => redubLocal({action:'captions',...spec,json:{events:[
      {tStartMs:0,dDurationMs:2200,segs:[{utf8:'Hello from the package test'}]},
    ]}}),spec)
    const page = await lab.open({mode:'dub'},{injectPanel:false})
    await page.locator('#redub-player-button').click()
    const generate = page.locator('#redub-youtube #generate')
    await generate.click()
    const download = generate.filter({hasText:'โหลดแล้วพากย์เลย'})
    if (await download.isVisible()) await download.click()
    let playing
    for (let i=0;i<100 && !playing;i++) {
      playing = await lab.worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({active:true,url:'https://www.youtube.com/watch?*'})
        const [check] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>{
          const audio = globalThis.packageTestAudio
          return !!audio && !audio.paused && audio.currentTime>0 && audio.currentSrc.startsWith('data:audio/wav')
        }})
        return check.result
      })
      if (!playing) await new Promise(resolve => setTimeout(resolve,100))
    }
    assert(playing,'Thai WAV playback advanced: '+path.basename(file))
    console.log('PASS Chrome for Testing: player button opened panel and played Thai audio from '+path.basename(file))
  } finally {
    await lab.close()
  }
}

main().catch(error => {console.error(error); process.exitCode = 1})
