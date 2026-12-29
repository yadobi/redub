const assert = require('node:assert/strict')
const test = require('node:test')
require('./extension/i18n.js')
const view = require('./extension/panel-view.js')
globalThis.redubSetLang('th')

const FREE = {voice:0,fee:0,skipped:null,subs:0}
// a viewer without a key who chose the free voice; `keyed` below has a key and a voice that costs money
const show = state => view({engine:'local',basicChosen:true,noKey:true,covered:[[0,83]],tracks:[{code:'ja'}],hasSubs:true,prices:FREE,...state})
const NONE = {voice:null,fee:null,skipped:null,subs:null}, KNOWN = {voice:.14,fee:.03,skipped:.01,subs:.03}
const keyed = state => show({basicChosen:false,noKey:false,paid:true,prices:NONE,...state})
const labels = model => model.secondary.map(action=>action.label)

// name, state, title, primary, secondary, button state, "ปรับแต่ง" row
const rows = [
  ['idle', {stage:'idle'}, 'ฟังคลิปนี้เป็นภาษาไทย', 'พากย์ไทย', ['ดูแค่ซับไทย'], 'idle', true],
  ['first', {confirm:true}, 'ครั้งแรก ขอโหลดเสียงไทยก่อน', 'โหลดแล้วพากย์เลย', ['ไว้ทีหลัง'], 'idle', false],
  ['loading', {stage:'model',pct:38}, 'กำลังโหลดเสียงไทย', 'ยกเลิก', [], 'busy', false],
  ['preparing', {stage:'voice',pct:42}, 'กำลังเตรียมเสียงช่วงแรก', 'หยุดพากย์', [], 'busy', false],
  ['playing', {playing:true,stage:'voice'}, 'กำลังเล่นเสียงไทย', 'ปิดเสียงพากย์', ['หยุดพากย์'], 'playing', true],
  ['done', {saved:true,stage:'ready'}, 'คลิปนี้พากย์ไว้แล้ว', 'เล่นเสียงไทย', ['พากย์ช่วงอื่นหรือทำใหม่'], 'ready', true],
  ['nocaptions', {hasSubs:false,tracks:[]}, 'คลิปนี้ยังพากย์ไม่ได้', 'ตรวจอีกครั้ง', [], 'attention', false],
  ['language', {stage:'unsupported',tracks:[{code:'ar'},{code:'en'}]}, 'ยังพากย์จากภาษานี้ไม่ได้', 'เลือกซับภาษาอื่น', [], 'attention', false],
  ['translate', {stage:'error',failedAt:'translate'}, 'แปลคลิปนี้ไม่สำเร็จ', 'ลองอีกครั้ง', [], 'attention', true],
  ['download', {stage:'error',failure:{code:'voice-download'}}, 'เน็ตหลุดระหว่างโหลดเสียง', 'ลองอีกครั้ง', ['ไว้ทีหลัง'], 'attention', false],
  ['storage', {stage:'error',failure:{code:'storage-full'}}, 'ที่เก็บในเครื่องไม่พอ', 'เลือกคลิปที่จะลบ', ['ลองอีกครั้ง'], 'attention', false],
  ['service', {stage:'offline',engine:'ask'}, 'ต่อ Redub service ไม่ได้', 'เชื่อมต่อใหม่', ['พากย์ในเครื่องแทน'], 'attention', false],
  ['key', {engine:'service',keyMissing:true}, 'วิธีแปลนี้ต้องใช้ key', 'พากย์ในเครื่องแทน', [], 'attention', true],
  ['error', {stage:'error'}, 'พากย์ไม่สำเร็จ', 'ลองอีกครั้ง', [], 'attention', false],
  ['queued', {stage:'queued'}, 'รอคิว', 'ยกเลิก', [], 'busy', false],
  ['partial', {saved:true,stage:'idle'}, 'พากย์แล้วถึง 1:23', 'เล่นเสียงไทย', ['พากย์ต่อ','พากย์ใหม่ทั้งคลิป'], 'ready', true],
  ['unsupported', {stage:'error',canTranslate:false,failure:{code:'translate-unavailable'}}, 'Chrome รุ่นนี้ยังพากย์ไทยไม่ได้', null, ['ลองอีกครั้ง'], 'attention', false],
]
rows.push(
  ['novoice', {noVoice:true}, 'Redub ชุดนี้ไม่มีส่วนเสียงไทย', 'ดูแค่ซับไทย', [], 'attention', true],
  ['novoice', {noVoice:true,stage:'error',failure:{code:'runtime-missing'}}, 'Redub ชุดนี้ไม่มีส่วนเสียงไทย', 'ดูแค่ซับไทย', [], 'attention', true],
  ['preparing', {stage:'voice',saved:true,autoplayBlocked:true}, 'เสียงไทยพร้อมฟังแล้ว', 'เล่นเสียงไทย', ['หยุดพากย์'], 'ready', false],
  ['preparing', {stage:'voice',autoplayBlocked:true}, 'กำลังเตรียมเสียงช่วงแรก', 'หยุดพากย์', [], 'busy', false],
  ['done', {stage:'ready',saved:true,autoplayBlocked:true}, 'เสียงไทยพร้อมฟังแล้ว', 'เล่นเสียงไทย', ['พากย์ช่วงอื่นหรือทำใหม่'], 'ready', true],
  ['partial', {stage:'ready',saved:true,complete:false,autoplayBlocked:true}, 'พากย์แล้วถึง 1:23', 'เล่นเสียงไทย', ['พากย์ต่อ','พากย์ใหม่ทั้งคลิป'], 'ready', true],
  ['playing', {stage:'voice',saved:true,playing:true,autoplayBlocked:true}, 'กำลังเล่นเสียงไทย', 'ปิดเสียงพากย์', ['หยุดพากย์'], 'playing', true],
  ['error', {stage:'error',saved:true,autoplayBlocked:true}, 'พากย์ไม่สำเร็จ', 'ลองอีกครั้ง', ['เล่นเสียงไทย'], 'attention', false],
  ['queued', {stage:'queued',saved:true,autoplayBlocked:true}, 'รอคิว', 'ยกเลิก', ['เล่นเสียงไทย'], 'busy', false],
)
for (const [name,state,title,primary,secondary,button,tune] of rows) test(name, () => {
  const model = show(state)
  assert.equal(model.name,name)
  assert.equal(model.title,title)
  assert.equal(model.primary?.label ?? null,primary)
  assert.deepEqual(labels(model),secondary)
  assert.equal(model.button.state,button)
  assert.equal(model.showTune,tune)
  assert(model.progress===null || model.progress>=0 && model.progress<=100)
})

test('details follow the spec', () => {
  for (const [state,detail] of [
    [{stage:'idle'}, 'เสียงพื้นฐาน ฟรี'],
    [{stage:'idle',basicChosen:false}, 'ฟรี ทำในเครื่องนี้'],
    [{confirm:true}, '60 MB ครั้งเดียว เก็บในเครื่องนี้ ใช้ได้ทุกคลิป'],
    [{stage:'model',pct:38}, '23 จาก 60 MB'],
    [{stage:'voice'}, 'พร้อมแล้วจะเล่นให้เอง'],
    [{saved:true,stage:'ready'}, 'เล่นได้ทันที ไม่ต้องรอ'],
    [{hasSubs:false,tracks:[]}, 'Redub พากย์จากซับของ YouTube แต่คลิปนี้ไม่มีซับ'],
    [{stage:'error',failedAt:'translate'}, 'ลองใหม่อีกครั้ง หรือเลือกวิธีแปลอื่น'],
    [{stage:'error'}, 'ส่วนที่เสร็จแล้วยังอยู่'],
    [{playing:true,stage:'ready'}, 'พากย์แล้วถึง 1:23'],
  ]) assert.equal(show(state).detail,detail)
  assert.match(show({stage:'error',failure:{code:'storage-full'}}).detail,/^ส่วนที่พากย์แล้วยังอยู่/)
  assert.match(show({confirm:true,langReady:false}).detail,/60 MB และชุดภาษาของ Chrome/)
  for (const word of ['ญี่ปุ่น','อังกฤษ','จีน','เกาหลี','ไทย']) assert.match(show({stage:'unsupported'}).detail,new RegExp(word))
})

const PARTS = 'เสียง\u00a0$0.14 + แปล\u00a0$0.03'
const failed = (code,more) => ({stage:'error',failure:{code},prices:KNOWN,...more})
// a dub made again, or its skipped sentences, that failed: the old one is still finished
const tried = (code,more) => ({...failed(code),stage:'ready',saved:true,complete:true,...more})
const all = model => [model.primary,...model.secondary].filter(Boolean)
const off = model => all(model).filter(action=>action.disabled).map(action=>action.id)
const LAST = 'ลองล่าสุดไม่สำเร็จ · ', CREDIT = 'เครดิตหมด หรือถึงวงเงินของ key (แก้ได้ที่หน้า key) ส่วนที่เสร็จยังอยู่', SILENT = 'OpenRouter ไม่ตอบ ส่วนที่เสร็จยังอยู่'
// state, detail, and every button with its price, the main one first
const WAIT = 'กำลังคิดราคา', DUB = '≈ $0.17', SUBS = '≈ $0.03'
for (const [name,model,detail,...buttons] of [
  ['key saved, price known', keyed({prices:KNOWN}), PARTS, ['start','พากย์ไทย',DUB], ['subs','ดูแค่ซับไทย',SUBS]],
  ['key saved, no price', keyed({}), '', ['start','พากย์ไทย',WAIT], ['subs','ดูแค่ซับไทย',WAIT]],
  ['key saved, translation not priced', keyed({prices:{...KNOWN,fee:null}}), '', ['start','พากย์ไทย',WAIT], ['subs','ดูแค่ซับไทย',SUBS]],
  ['everything is translated', keyed({prices:{...KNOWN,fee:0,subs:0}}), 'เสียง\u00a0$0.14', ['start','พากย์ไทย','≈ $0.14'], ['subs','ดูแค่ซับไทย','ฟรี']],
  ['a picked part that is finished', keyed({picking:true,prices:{...KNOWN,voice:0,fee:0}}), 'ฟรี ทำในเครื่องนี้', ['start','พากย์ไทย','ฟรี'], ['subs','ดูแค่ซับไทย',SUBS], ['back','กลับ']],
  ['subtitles are on', keyed({prices:KNOWN,subOnly:true,saved:true,subsOn:true,stage:'ready'}), PARTS, ['start','พากย์ไทย',DUB], ['subs','ซ่อนซับไทย']],
  ['no key', show({basicChosen:false}), 'ฟรี ทำในเครื่องนี้', ['subs','ดูซับไทย','ฟรี'], ['basic','พากย์ด้วยเสียงพื้นฐาน','ฟรี']],
  ['no key, the basic voice', show({}), 'เสียงพื้นฐาน ฟรี', ['start','พากย์ไทย','ฟรี'], ['subs','ดูแค่ซับไทย','ฟรี']],
  ['the download card', show({confirm:true}), '60 MB ครั้งเดียว เก็บในเครื่องนี้ ใช้ได้ทุกคลิป', ['downloadStart','โหลดแล้วพากย์เลย','ฟรี'], ['later','ไว้ทีหลัง']],
  ['the download failed', show({stage:'error',failure:{code:'voice-download'}}), show({stage:'error',failure:{code:'voice-download'}}).detail, ['retryDownload','ลองอีกครั้ง','ฟรี'], ['later','ไว้ทีหลัง']],
  ['key-bad', keyed(failed('key-bad')), 'key ใช้ไม่ได้แล้ว', ['settings','เปิดตั้งค่า']],
  ['key-bad with sound', keyed(failed('key-bad',{saved:true})), 'key ใช้ไม่ได้แล้ว', ['settings','เปิดตั้งค่า'], ['play','เล่นเสียงไทย']],
  ['key-removed', keyed(failed('key-removed',{saved:true})), 'ลบ key ไปแล้ว ส่วนที่เสร็จยังอยู่', ['settings','เปิดตั้งค่า'], ['play','เล่นเสียงไทย']],
  ['model-missing', keyed(failed('model-missing',{playing:true})), 'รุ่นนี้ใช้ไม่ได้แล้ว', ['settings','เปิดตั้งค่า'], ['mute','ปิดเสียงพากย์']],
  ['key-permission', keyed(failed('key-permission')), 'ต้องอนุญาตให้เชื่อม OpenRouter', ['settings','เปิดตั้งค่า']],
  ['credit', keyed(failed('credit')), CREDIT, ['credits','เติมเครดิต'], ['retry','ลองอีกครั้ง',DUB]],
  ['credit, no price', keyed(failed('credit',{prices:NONE})), CREDIT, ['credits','เติมเครดิต'], ['retry','ลองอีกครั้ง',WAIT]],
  ['provider', keyed(failed('provider',{saved:true})), SILENT+' · '+PARTS, ['retry','ลองอีกครั้ง',DUB], ['play','เล่นเสียงไทย']],
  ['provider, subtitles', keyed(failed('provider',{subOnly:true,prices:{...NONE,subs:.03}})), SILENT+' · แปล\u00a0$0.03', ['retry','ลองอีกครั้ง',SUBS]],
  ['price', keyed(failed('price')), 'ราคาเปลี่ยนแล้ว · '+PARTS, ['start','พากย์ไทย',DUB], ['subs','ดูแค่ซับไทย',SUBS]],
  ['price, not known yet', keyed(failed('price',{prices:NONE})), 'ราคาเปลี่ยนแล้ว', ['start','พากย์ไทย',WAIT], ['subs','ดูแค่ซับไทย',WAIT]],
  ['price of the skipped sentences', keyed(failed('price',{refused:'retrySkipped',saved:true})), 'เสียง\u00a0$0.01', ['retrySkipped','ลองประโยคที่ข้าม','≈ $0.01'], ['later','ไว้ทีหลัง']],
  ['price of the first subtitles', keyed(failed('price',{refused:'subs',subOnly:true})), 'แปล\u00a0$0.03', ['subs','ดูแค่ซับไทย',SUBS], ['later','ไว้ทีหลัง']],
  ['price of the subtitles again', keyed(failed('price',{refused:'resub',subOnly:true,saved:true,subsOn:true})), 'ราคาเปลี่ยนแล้ว · แปล\u00a0$0.03', ['resub','แปลซับใหม่',SUBS], ['later','ไว้ทีหลัง']],
  ['price refused when its turn came', keyed(tried('price',{refused:'resub',subOnly:true,subsOn:true})), 'ราคาเปลี่ยนแล้ว · แปล\u00a0$0.03', ['resub','แปลซับใหม่',SUBS], ['later','ไว้ทีหลัง']],
  ['partial', keyed({saved:true,stage:'idle',prices:KNOWN}), 'ส่วนที่เสร็จแล้วยังอยู่ · '+PARTS, ['play','เล่นเสียงไทย'], ['continue','พากย์ต่อ',DUB], ['again','พากย์ใหม่ทั้งคลิป']],
  ['finished with skipped sentences', keyed({saved:true,stage:'ready',skipped:2,prices:KNOWN}), 'ข้าม 2 ประโยค',
    ['play','เล่นเสียงไทย'], ['retrySkipped','ลองประโยคที่ข้าม','≈ $0.01'], ['redo','พากย์ช่วงอื่นหรือทำใหม่']],
  ['finished with skipped sentences, no price', keyed({saved:true,stage:'ready',skipped:2,prices:{...KNOWN,skipped:null}}), 'ข้าม 2 ประโยค',
    ['play','เล่นเสียงไทย'], ['retrySkipped','ลองประโยคที่ข้าม',WAIT], ['redo','พากย์ช่วงอื่นหรือทำใหม่']],
  ['redo failed: credit', keyed(tried('credit',{canRetry:true})), LAST+CREDIT, ['play','เล่นเสียงไทย'], ['credits','เติมเครดิต'], ['redo','พากย์ช่วงอื่นหรือทำใหม่']],
  ['redo failed: provider', keyed(tried('provider',{canRetry:true,skipped:2})), LAST+SILENT, ['play','เล่นเสียงไทย'], ['retry','ลองอีกครั้ง',DUB], ['redo','พากย์ช่วงอื่นหรือทำใหม่']],
  ['skipped sentences failed: provider', keyed(tried('provider',{skipped:2})), LAST+SILENT, ['play','เล่นเสียงไทย'], ['retrySkipped','ลองประโยคที่ข้าม','≈ $0.01'], ['redo','พากย์ช่วงอื่นหรือทำใหม่']],
  ['skipped sentences failed: key', keyed(tried('key-bad',{skipped:2})), LAST+'key ใช้ไม่ได้แล้ว',
    ['play','เล่นเสียงไทย'], ['settings','เปิดตั้งค่า'], ['retrySkipped','ลองประโยคที่ข้าม','≈ $0.01'], ['redo','พากย์ช่วงอื่นหรือทำใหม่']],
  ['redo failed while the old dub plays', keyed(tried('model-missing',{playing:true})), LAST+'รุ่นนี้ใช้ไม่ได้แล้ว', ['mute','ปิดเสียงพากย์'], ['settings','เปิดตั้งค่า']],
  ['redo of a part failed', keyed(tried('key-permission',{complete:false})), LAST+'ต้องอนุญาตให้เชื่อม OpenRouter · '+PARTS,
    ['play','เล่นเสียงไทย'], ['settings','เปิดตั้งค่า'], ['continue','พากย์ต่อ',DUB], ['again','พากย์ใหม่ทั้งคลิป']],
  ['redo failed for another reason', keyed(tried('local-error')), 'เล่นได้ทันที ไม่ต้องรอ', ['play','เล่นเสียงไทย'], ['redo','พากย์ช่วงอื่นหรือทำใหม่']],
]) test('this device: '+name, () => {
  assert.equal(model.detail,detail)
  assert.deepEqual(all(model).map(({id,label,price})=>[id,label,...(price===undefined ? [] : [price])]),buttons)
  assert.deepEqual(off(model),buttons.filter(b=>b[2]===WAIT).map(b=>b[0]))
})

test('on this device every button that starts work carries its own price, and waits only for that one', () => {
  const codes = [undefined,'key-bad','key-removed','credit','model-missing','key-permission','provider','price','storage-full','need-click','no-captions',
    'translate-unavailable','runtime-missing','voice-missing','voice-download','local-error','stalled']
  const stages = [undefined,'idle','starting','queued','model','translate','voice','ready','stopping','unsupported','offline','rejected']
  const states = [...codes.flatMap(code=>[undefined,'probe','transcript','translate','voice'].map(failedAt=>({stage:'error',failure:code && {code},failedAt}))),
    ...codes.flatMap(code=>[true,false].map(canRetry=>({stage:'ready',failure:code && {code},canRetry}))),
    ...stages.map(stage=>({stage}))]
  const flags = [{},{saved:true},{saved:true,complete:false},{saved:true,complete:true,skipped:2},{saved:true,playing:true},{redo:true,saved:true},
    {picking:true},{subOnly:true},{subOnly:true,saved:true},{subOnly:true,saved:true,subsOn:true},{replacing:true,saved:true},
    {autoplayBlocked:true,saved:true},{waiting:true},{noVoice:true},{redo:true,saved:true,subOnly:true},{redo:true,saved:true,playing:true},{canTranslate:false},{tracks:[]},
    {refused:'subs',subOnly:true},{refused:'resub',subOnly:true,saved:true},{refused:'retrySkipped',saved:true}]
  // every number is another one, so a button cannot carry the price of its neighbour unnoticed
  const prices = [NONE,{voice:.14,fee:null,skipped:null,subs:.05},{voice:.14,fee:.06,skipped:.03,subs:.05},{voice:.14,fee:0,skipped:null,subs:0},{voice:null,fee:.06,skipped:.03,subs:null},{voice:0,fee:0,skipped:0,subs:0}]
  const FREE_ONLY = ['basic','downloadStart','retryDownload'], NO_PRICE = ['play','mute','again','redo','back','stop','cancel','later','settings','credits','library','track','check','reconnect','original']
  const seen = new Set()
  try {
    for (const [lang,free,wait] of [['th','ฟรี','กำลังคิดราคา'],['en','Free','Checking price']]) {
      globalThis.redubSetLang(lang)
      for (const state of states) for (const flag of flags) for (const known of prices) {
        const input = {...state,...flag,prices:known}, model = keyed(input)
        const dub = known.voice===null || known.fee===null ? null : Math.round((known.voice+known.fee)*100)/100
        for (const {id,label,price,usd,disabled} of all(model)) {
          const why = JSON.stringify([lang,id,label,price,model.detail,input])
          seen.add(id)
          if (NO_PRICE.includes(id) || label===globalThis.redubT('pv.hideSubs')) { assert.deepEqual([price,usd,disabled],[undefined,undefined,undefined],why); continue }
          const want = FREE_ONLY.includes(id) ? 0 : id==='retrySkipped' ? known.skipped : id==='subs' || id==='resub' || id==='retry' && input.subOnly ? known.subs : dub
          assert.equal(usd,want,why)
          assert.equal(price,want===null ? wait : want===0 ? free : '≈ $'+want.toFixed(2),why)
          assert.equal(!!disabled,want===null,why)
        }
        if (model.primary?.usd>0) {
          const cents = [...model.detail.matchAll(/\$(\d+)\.(\d\d)/g)].reduce((sum,[,d,c])=>sum+100*d+Number(c),0)
          assert.equal(cents,Math.round(model.primary.usd*100),'the parts add up: '+model.detail)
        }
        // what was refused is confirmed or left; refused subtitles never turn into a dub
        if (model.name==='repriced') assert.equal(model.primary.id,input.refused || 'start')
      }
    }
  } finally { globalThis.redubSetLang('th') }
  for (const id of ['start','subs','retry','continue','retrySkipped','resub','downloadStart','retryDownload','redo','play']) assert(seen.has(id),id)
})

test('a refused price leaves the dub that plays its off switch', () => {
  for (const refused of ['start','retrySkipped','resub']) for (const input of [tried('price',{refused}),failed('price',{refused,saved:true})]) {
    const mute = playing => all(keyed({...input,playing})).some(a=>a.id==='mute')
    assert.deepEqual([mute(true),mute(false)],[true,false],refused)
  }
})

test('prices are dollars with two decimals, added up without a rounding error', () => {
  const model = keyed({prices:{...NONE,voice:12.1,fee:.24,subs:.24}})
  assert.deepEqual([model.primary.price,model.primary.usd,model.detail],['≈ $12.34',12.34,'เสียง\u00a0$12.10 + แปล\u00a0$0.24'])
  assert.equal(keyed({prices:{...NONE,voice:.1,fee:.2}}).primary.usd,.3)
})

test('a price from an old list says so and can be pressed', () => {
  const note = 'เช็กราคาล่าสุดไม่ได้'
  const old = keyed({prices:KNOWN,priceChecked:false})
  assert.deepEqual([old.note,off(old)],[note,[]])
  assert.equal(keyed(failed('credit',{priceChecked:false})).note,note,'also when the paid button is the second one')
  assert.equal(keyed({prices:KNOWN,priceChecked:true}).note,'')
  assert.equal(keyed({priceChecked:false}).note,'','no price, nothing to check')
  assert.equal(show({priceChecked:false}).note,'','free')
  assert.equal(show({engine:'service',paid:true,price:'≈ $0.40'}).note,'')
})

test('a price that is missing never becomes a number, and says why when the clip is the reason', () => {
  for (const state of [{},{saved:true,stage:'idle'},failed('credit',{prices:NONE}),failed('price',{prices:NONE}),{redo:true,saved:true,stage:'ready'}]) {
    const model = keyed(state)
    assert.doesNotMatch([model.detail,...all(model).map(a=>a.price)].join(' '),/\$/)
  }
  assert.equal(keyed({noLength:true}).detail,'กำลังอ่านข้อมูลคลิป')
  assert.equal(keyed({noLength:true,live:true}).detail,'คลิปถ่ายทอดสดพากย์ไม่ได้')
  const checking = keyed({pending:true})
  assert.deepEqual([checking.primary.price,checking.detail],[undefined,'กำลังตรวจคลิปนี้…'],'nothing is said about a price before the first answer')
  assert.deepEqual(all(show({engine:'service',paid:true,prices:undefined})).map(a=>[a.id,a.price,a.disabled]),[['start',undefined,undefined],['subs',undefined,undefined]],'the service has no prices on its buttons')
})

test('without a key: subtitles first, also beside a dub made with one', () => {
  const again = show({basicChosen:false,paid:true,saved:true,stage:'ready',redo:true})
  assert.deepEqual([again.primary.id,...again.secondary.map(a=>a.id)],['subs','basic','back'])
  assert.deepEqual(off(again),[])
  const shown = show({basicChosen:false,subOnly:true,saved:true,subsOn:true,stage:'ready'})
  assert.deepEqual([shown.primary.label,...labels(shown)],['ซ่อนซับไทย','พากย์ด้วยเสียงพื้นฐาน'])
  assert.equal(show({basicChosen:false,duration:1200}).showRange,true)
  assert.equal(show({engine:'service',basicChosen:false}).primary.label,'พากย์ไทย','not for the service')
  // a copy without the voice part, a key removed: the finished dub plays and nothing else is promised
  assert.deepEqual(labels(show({basicChosen:false,paid:true,noVoice:true,saved:true,stage:'ready',skipped:1})),[])
  assert.equal(keyed(failed('key-bad',{noVoice:true})).primary.id,'settings')
})

test('dubbing again is offered over a dub that plays, and its button never waits for nothing', () => {
  const playing = keyed({saved:true,stage:'ready',playing:true,redo:true,prices:{...KNOWN,voice:.44}})
  assert.deepEqual([playing.name,playing.primary.id,playing.detail,playing.button.state],['idle','start','เสียง\u00a0$0.44 + แปล\u00a0$0.03','playing'])
  assert.deepEqual(playing.secondary.map(a=>a.id),['subs','back'])
  assert.deepEqual(off(playing),[])
  // the 60 MB question is not hidden behind the dub that plays
  assert.equal(show({saved:true,stage:'ready',playing:true,redo:true,confirm:true}).name,'first')
  const keyless = show({basicChosen:false,paid:true,saved:true,stage:'ready',playing:true,redo:true})
  assert.deepEqual([keyless.primary,...keyless.secondary].map(a=>[a.id,!a.disabled]),[['subs',true],['basic',true],['back',true]])
  assert.equal(show({engine:'service',saved:true,stage:'ready',playing:true,redo:true}).name,'playing','the service keeps its views')
  assert.deepEqual(labels(show({engine:'service',saved:true,stage:'idle'})),['พากย์ต่อ'])
  assert.deepEqual(labels(show({saved:true,stage:'idle',noVoice:true})),[])
})

test('subtitles are translated again from their own view', () => {
  const again = more => keyed({subOnly:true,saved:true,subsOn:true,stage:'ready',redo:true,...more})
  const paid = again({prices:KNOWN})
  assert.deepEqual([paid.title,paid.detail,paid.primary.label,paid.primary.price,...labels(paid)],['แปลซับของคลิปนี้ใหม่','แปล\u00a0$0.03','แปลซับใหม่','≈ $0.03','กลับ'])
  assert.deepEqual([again({}).detail,off(again({}))],['',['resub']])
  // the voice is free but the translation is not
  assert.deepEqual(off(again({paid:false})),['resub'])
  assert.deepEqual([again({prices:FREE}).detail,off(again({prices:FREE}))],['ฟรี ทำในเครื่องนี้',[]])
  assert.match(again({losesDub:true,prices:FREE}).detail,/ · เสียงพากย์ที่ทำไว้ต้องทำใหม่ด้วย$/)
  assert.equal(again({noVoice:true}).primary.id,'resub')
})

test('what is stored can be customized or deleted whatever the panel says', () => {
  for (const state of [{stage:'error',saved:true},failed('storage-full'),{stage:'unsupported'}]) {
    assert.equal(show(state).showTune,false)
    assert.equal(show({...state,stored:true}).showTune,true)
  }
  for (const state of [{stage:'voice'},{confirm:true},{redo:true,saved:true,stage:'ready'}]) assert.equal(show({...state,stored:true}).showTune,false)
})

test('blocked sound says which button starts it, also when the clip is finished', () => {
  assert.match(show({stage:'voice',saved:true,autoplayBlocked:true}).detail,/กดเล่นเสียงไทย.*กำลังพากย์ต่อ/)
  for (const complete of [true,false])
    assert.match(show({stage:'ready',saved:true,complete,autoplayBlocked:true}).detail,/กดเล่นเสียงไทยเพื่อเริ่มฟัง$/)
  assert.equal(show({stage:'ready',subOnly:true,saved:true,autoplayBlocked:true}).name,'idle','subtitles make no sound')
  const again = show({stage:'ready',saved:true,redo:true,autoplayBlocked:true})
  assert.equal(again.primary.label,'พากย์ไทย','another range is asked for')
})

test('a copy without the Thai voice part offers subtitles, never a dub, a download or a retry', () => {
  for (const state of [{},{confirm:true},{redo:true,saved:true,stage:'ready'},{picking:true},{duration:1200},{subOnly:true},
    {stage:'error',failure:{code:'runtime-missing'}},{stage:'error',failure:{code:'voice-missing'}}]) {
    const model = show({noVoice:true,...state})
    assert.equal(model.name,'novoice')
    const ids = [model.primary,...model.secondary].map(action=>action.id)
    for (const id of ['start','continue','downloadStart','retry','retryDownload']) assert(!ids.includes(id),id)
    assert.equal(ids[0],'subs')
  }
  assert.equal(show({noVoice:true,duration:1200}).showRange,true)
  assert.deepEqual(labels(show({noVoice:true,redo:true})),['กลับ'])
  assert.equal(show({noVoice:true,subOnly:true,saved:true,subsOn:true,stage:'ready'}).primary.label,'ซ่อนซับไทย')
  // a dub made earlier still plays, without offers that cannot work
  assert.deepEqual(labels(show({noVoice:true,saved:true,stage:'ready'})),[])
  assert.deepEqual(labels(show({noVoice:true,saved:true,stage:'idle'})),[])
  // subtitles go their usual way
  assert.equal(show({noVoice:true,subOnly:true,stage:'translate'}).name,'preparing')
  assert.equal(show({noVoice:true,subOnly:true,stage:'error',failedAt:'translate'}).primary.id,'retry')
  assert.equal(show({noVoice:true,hasSubs:false,tracks:[]}).name,'nocaptions')
  assert.equal(show({noVoice:true,engine:'service'}).name,'idle','the service has its own voices')
})

test('free on this device is said for the local engine only, a paid voice says its price', () => {
  assert.doesNotMatch(show({engine:'service'}).detail,/ฟรี ทำในเครื่องนี้/)
  assert.match(show({engine:'service',paid:true,price:'≈ $0.40'}).detail,/≈ \$0\.40/)
  assert.match(show({engine:'service',paid:true}).detail,/จ่ายเงิน/)
  assert.equal(show({engine:'service',paid:true,noLength:true}).detail,'กำลังอ่านข้อมูลคลิป')
  assert.equal(show({engine:'service',paid:true,noLength:true,live:true}).detail,'คลิปถ่ายทอดสดพากย์ไม่ได้')
  assert.match(show({engine:'service',paid:true,price:'≈ $0.40',saved:true}).detail,/≈ \$0\.40/,'going on costs money too')
})

test('a failed service job can be made another way, and says what trying again costs', () => {
  for (const failed of [{failedAt:'voice'},{failedAt:'probe'},{failedAt:'translate'}]) {
    const state = {engine:'service',stage:'error',paid:true,price:'≈ $0.40',...failed}
    assert.equal(show(state).showTune,true)
    assert.match(show(state).detail,/ · .*≈ \$0\.40/)
    assert.match(show({...state,price:''}).detail,/ยังประเมินราคาไม่ได้/)
    assert.doesNotMatch(show({...state,paid:false}).detail,/จ่ายเงิน/)
  }
  assert.equal(show({stage:'error',failedAt:'voice'}).showTune,false,'nothing to choose on this device')
})

test('the range is offered from ten minutes, and names the real minutes', () => {
  assert.equal(show({duration:599}).showRange,false)
  assert.equal(show({duration:600}).showRange,true)
  assert.equal(show({duration:NaN}).showRange,false)
  assert.equal(show({duration:1200,currentTime:30}).range.label,'จากตรงนี้ 9 นาที')
  assert.equal(show({duration:600,currentTime:480}).range.label,'จากตรงนี้ 2 นาที')
  assert.equal(show({duration:600,currentTime:480}).range.whole,'ทั้งคลิป 10:00')
  assert.deepEqual(view.range(480.6,600.4),{from:480,to:600})
  assert.deepEqual(view.range(599,600),{from:540,to:600},'the last minute at least')
  assert.equal(show({duration:1200,picking:true}).showRange,false,'the fields replace the two buttons')
})

test('a language is offered only when another track can be dubbed', () => {
  assert.equal(show({stage:'unsupported',tracks:[{code:'ar'}]}).primary,null)
  const broken = show({stage:'error',failure:{code:'no-captions'},tracks:[{code:'ja'},{code:'en'}]})
  assert.equal(broken.name,'error')
  assert.deepEqual(labels(broken),['เลือกซับภาษาอื่น'])
  assert.equal(show({stage:'error',failure:{code:'no-captions'},tracks:[]}).name,'nocaptions')
})

test('an error keeps the finished part and the running sound reachable', () => {
  assert.deepEqual(labels(show({stage:'error',saved:true})),['เล่นเสียงไทย'])
  const playing = show({stage:'error',saved:true,playing:true})
  assert.deepEqual(labels(playing),['ปิดเสียงพากย์'])
  assert.equal(playing.button.state,'attention')
  assert.deepEqual(labels(show({stage:'offline',engine:'service',playing:true,pinned:true})),['ปิดเสียงพากย์'],
    'a job on the service is not moved to this device')
  assert.equal(show({stage:'offline'}).name,'error','this device has no service to reconnect')
  assert.equal(show({stage:'error',failure:{code:'voice-missing'}}).name,'first')
  assert.equal(show({stage:'error',canTranslate:true,failure:{code:'translate-unavailable'}}).name,'translate','one refused line is not an old Chrome')
})

test('waiting, subtitles only and another range', () => {
  const waiting = show({stage:'voice',playing:true,waiting:true})
  assert.equal(waiting.name,'playing')
  assert.equal(waiting.primary.label,'ดูต่อด้วยเสียงเดิม')
  assert.deepEqual(labels(waiting),['หยุดพากย์'])
  assert.equal(show({stage:'translate',subOnly:true}).title,'กำลังเตรียมซับไทย')
  assert.deepEqual(labels(show({stage:'ready',subOnly:true,saved:true,subsOn:true})),['ซ่อนซับไทย'])
  assert.equal(show({stage:'ready',subOnly:true,saved:true}).primary.label,'พากย์ไทย')
  const other = show({stage:'ready',saved:true,redo:true,duration:900})
  assert.equal(other.primary.label,'พากย์ไทย')
  assert.deepEqual(labels(other),['ดูแค่ซับไทย','กลับ'])
  assert.equal(other.showRange,true)
  assert.equal(show({stage:'ready',saved:true,complete:false}).name,'partial')
  assert.deepEqual(labels(show({stage:'voice',saved:true})),['เล่นเสียงไทย'],'the finished part plays while the job goes on')
})

test('every state in both languages has at most one main button and no technical word', () => {
  try {
    for (const lang of ['th','en']) {
      globalThis.redubSetLang(lang)
      const paid = ['key-bad','key-removed','credit','model-missing','key-permission','provider','price'].flatMap(code=>[['',failed(code)],['',tried(code,{canRetry:true})]])
      for (const [,state] of [...rows,...paid]) for (const engine of ['local','service','ask']) for (const more of [{},{basicChosen:false},{basicChosen:false,noKey:false,paid:true,prices:KNOWN,skipped:2}]) {
        const model = show({...state,engine,...more})
        assert(model.primary===null || typeof model.primary.id==='string')
        assert(!model.secondary.some(action=>action.id===model.primary?.id))
        const text = [model.title,model.detail,model.note,...[model.primary,...model.secondary].map(a=>a?.label+' '+a?.price)].join(' ')
        assert.doesNotMatch(text,/Piper|engine|model|CORS|\.\/redub|pv\.|gemini/i,text)
      }
    }
  } finally { globalThis.redubSetLang('th') }
})

test('the voice and the offer of this device, as the panel and the popup read them', () => {
  const list = ready => [{id:'piper',free:true,ready:true},{id:'gemini-a',free:false,ready},{id:'gemini-b',free:false,ready}]
  const {localVoice,localFacts} = view
  assert.equal(localVoice(list(true),''),'gemini-a')
  assert.equal(localVoice(list(true),'gemini-b'),'gemini-b')
  assert.equal(localVoice(list(true),'piper'),'piper')
  assert.equal(localVoice(list(false),'gemini-b'),'piper','without a key a better voice is no choice')
  assert.equal(localVoice([],'gemini-b'),'piper')
  assert.equal(localVoice(list(false),'piper','gemini-gone'),'gemini-gone','a clip keeps its own')
  const paid = (voice,voices=list(true)) => localFacts({voices,voice,keyed:true}).paid
  assert.deepEqual([paid('piper'),paid('gemini-a'),paid('gemini-gone'),paid('piper',[])],[false,true,true,false])
  assert.equal(paid('gemini-a',[{id:'gemini-a',free:true}]),false,'free is what counts, not the kind of voice')
})
