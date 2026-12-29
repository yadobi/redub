// Draws extension/icons/*.png from the two SVG files here: CHROME=<chrome> node icons-src/build.cjs
// 128 px has the store's usual 16 px margin; the others fill their square.
const fs = require('node:fs')
const path = require('node:path')
const {chromium} = require('playwright-core')

const out = path.join(__dirname,'..','extension','icons')
const sizes = [[16,'icon-small.svg',0],[32,'icon-small.svg',0],[48,'icon.svg',0],[128,'icon.svg',16]]

;(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROME})
  try {
    // one page of a fixed size: after a resize a screenshot can be of the page before it
    const page = await browser.newPage({viewport:{width:256,height:256}})
    fs.mkdirSync(out,{recursive:true})
    for (const [size,file,margin] of sizes) {
      const svg = fs.readFileSync(path.join(__dirname,file),'utf8')
      await page.setContent('<!doctype html><style>body{margin:'+margin+'px}svg{display:block;width:'+(size-2*margin)+'px}</style>'+svg)
      await page.screenshot({path:path.join(out,size+'.png'),omitBackground:true,clip:{x:0,y:0,width:size,height:size}})
    }
  } finally { await browser.close() }
  console.log('Drew extension/icons: '+sizes.map(([size])=>size).join(', '))
})().catch(error => { console.error(error); process.exitCode = 1 })
