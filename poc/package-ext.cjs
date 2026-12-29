const fs = require('node:fs')
const path = require('node:path')
const {execFileSync} = require('node:child_process')

const extension = path.join(__dirname,'extension')
const runtime = [
  'LICENSES.txt','cmudict.txt','g2p.tgz','stubs.py',
  'ort/ort.wasm.min.mjs','ort/ort-wasm-simd-threaded.mjs','ort/ort-wasm-simd-threaded.wasm',
  'pyodide/pyodide.mjs','pyodide/pyodide.asm.mjs','pyodide/pyodide.asm.wasm',
  'pyodide/pyodide-lock.json','pyodide/python_stdlib.zip',
]
const files = [
  '_locales/en/messages.json','_locales/th/messages.json','defaults.js','i18n.js',
  'icons/16.png','icons/32.png','icons/48.png','icons/128.png',
  'library.css','library.html','library.js','manifest.json','offscreen.html',
  'local/core.js','local/engine.js','local/key.js','local/model.js','local/openrouter.js','local/paid-data.js','local/paid.js','local/offscreen.js','local/prices.js','local/reading.js','local/store.js','local/voice-worker.js',
  'options.css','options.html','options.js','panel-view.js','player-button.js',
  'popup.css','popup.html','popup.js','route.js','welcome.html','welcome.js','worker.js','youtube.js',
  ...runtime.map(file => 'runtime/'+file),
]

// Files that may lie in extension/ and never go into a package. Anything else unknown stops the build.
const excluded = file => path.posix.basename(file) === '.DS_Store'

const inventory = (dir, base = '') => fs.readdirSync(path.join(dir,base),{withFileTypes:true}).flatMap(entry => {
  const file = path.posix.join(base,entry.name)
  return entry.isDirectory() ? inventory(dir,file) : [file]
})

// The package files a script, page or style sheet names: importScripts, import, executeScript, getURL, Worker,
// <script>, <link> and <a> all hold a plain path in quotes. It is relative to the file, the package or runtime/.
const PATH = /["'`]([\w./-]+\.(?:m?js|html|css|json|png|svg|wasm|py|tgz|zip))["'`]/g
const URL_IN_CSS = /url\(\s*["']?([^"')]+)/g
function named(file, source) {
  const names = [...source.matchAll(PATH)].map(match => match[1])
  if (file.endsWith('.css')) names.push(...[...source.matchAll(URL_IN_CSS)].map(match => match[1]).filter(name => !name.startsWith('data:')))
  return names
}
function reaches(file, name) {
  return [path.posix.dirname(file),'.','runtime'].some(base => files.includes(path.posix.join(base,name.replace(/^\//,''))))
}
// Servers that hand out scripts. Chrome's store does not allow code from them, not even an unused address.
const SCRIPT_CDN = /\b(?:jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com|esm\.(?:sh|run)|skypack\.dev|jspm\.(?:io|dev)|ajax\.googleapis\.com|ajax\.aspnetcdn\.com|code\.jquery\.com|statically\.io|raw\.githack\.com|rawgit\.com|bootcdn\.net|staticfile\.(?:org|net))\b/i

function check(file, label) {
  const stat = fs.lstatSync(file,{throwIfNoEntry:false})
  if (!stat?.isFile() || !stat.size || fs.realpathSync(file) !== file)
    throw new Error(label+': '+file)
}

function main() {
  const {version} = require('./package.json')
  const manifest = require('./extension/manifest.json')
  if (manifest.version !== version) throw new Error('Manifest version differs from package.json')
  for (const file of runtime) check(path.join(extension,'runtime',file),'Runtime missing or incomplete (npm run runtime)')
  const icons = value => typeof value === 'string' ? [value] : Object.values(value || {})
  const references = [
    manifest.action?.default_popup, manifest.background?.service_worker,
    manifest.options_page, manifest.options_ui?.page, manifest.devtools_page, manifest.side_panel?.default_path,
    ...icons(manifest.icons), ...icons(manifest.action?.default_icon),
    ...Object.values(manifest.chrome_url_overrides || {}),
    ...(manifest.content_scripts || []).flatMap(entry => [...(entry.js || []),...(entry.css || [])]),
    ...(manifest.web_accessible_resources || []).flatMap(entry => entry.resources),
  ].filter(Boolean)
  for (const file of references) {
    if (!files.includes(file)) throw new Error('Manifest reference is outside the package: '+file)
  }
  for (const file of inventory(extension)) {
    if (!files.includes(file) && !excluded(file)) throw new Error('Neither packed nor excluded: extension/'+file)
  }
  const remoteScript = /<script\b[^>]*\bsrc\s*=\s*["']?(?:https?:)?\/\//i
  const remoteImport = /\b(?:importScripts\s*\(\s*|import\s*(?:\(\s*|[^;]*?\bfrom\s*)?|export\s+[^;]*?\bfrom\s*)["'`](?:https?:)?\/\//i
  for (const file of files) {
    const source = path.join(extension,file)
    check(source,'Extension file missing or empty')
    if (/\.(?:m?js|html)$/.test(file) && (file.endsWith('.html') ? remoteScript : remoteImport).test(fs.readFileSync(source,'utf8'))) {
      throw new Error('Remote code reference: '+file)
    }
    if (!/\.(?:m?js|html|css)$/.test(file)) continue
    const text = fs.readFileSync(source,'utf8')
    const cdn = text.match(SCRIPT_CDN)
    if (cdn) throw new Error('Script CDN address in '+file+': '+cdn[0])
    if (file.startsWith('runtime/')) continue
    for (const name of named(file,text)) {
      if (!reaches(file,name)) throw new Error('Reference outside the package in '+file+': '+name)
    }
  }
  const license = path.join(__dirname,'..','LICENSE')
  check(license,'LICENSE missing or empty')
  const dist = path.join(__dirname,'dist')
  fs.mkdirSync(dist,{recursive:true})
  const stage = fs.mkdtempSync(path.join(dist,'.package-'))
  try {
    execFileSync('python3',['-I','-c',`
import json, sys
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

root, license, dest = map(Path, sys.argv[1:4])
files = sorted(['LICENSE', *sys.argv[4:]])
for kind in ('github', 'store'):
    with ZipFile(dest / (kind + '.zip'), 'w') as archive:
        for name in files:
            data = (license if name == 'LICENSE' else root / name).read_bytes()
            if kind == 'store' and name == 'manifest.json':
                manifest = json.loads(data)
                del manifest['key']
                data = (json.dumps(manifest, ensure_ascii=False, indent=2) + '\\n').encode()
            info = ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=9)
`,extension,license,stage,...files],{stdio:'inherit'})
    for (const kind of ['github','store']) {
      const name = `redub-${version}-${kind}.zip`
      fs.renameSync(path.join(stage,kind+'.zip'),path.join(dist,name))
      console.log('dist/'+name)
    }
  } finally {
    fs.rmSync(stage,{recursive:true,force:true})
  }
}

try { main() } catch (error) { console.error(error.message); process.exitCode = 1 }
