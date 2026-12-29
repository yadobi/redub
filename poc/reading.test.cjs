const assert = require('node:assert/strict')
const redubReading = require('./extension/local/reading.js')

// The same lines as runtime/cmudict.txt, for the words used here.
const {word, parts, MARK} = redubReading(`
agent EY JH AX N T
better B EH T ER
compiler K AX M P AY L ER
don't D OW N T
country K AH N T R IY
customer K AH S T AX M ER
docks D AA K S
function F AH NG K SH AX N
hook HH UH K
open OW P AX N
learning L ER N IH NG
server S ER V ER
process P R AA S EH S
service S ER V AX S
steve S T IY V
stream S T R IY M
table T EY B AX L
web W EH B
world W ER L D
`)

const words = {
  // written by hand
  iPhone:'ไอโฟน', Google:'กูเกิล', server:'เซิร์ฟเวอร์', NASA:'นาซา',
  // letter by letter
  GPU:'จีพียู', K:'เค', HTML:'เอชทีเอ็มแอล', xml:'เอกซ์เอ็มแอล',
  // the dictionary and the rules
  agent:'เอเจนต์', better:'เบตเตอร์', compiler:'คอมไปเลอร์', customer:'คัสตอเมอร์', function:'ฟังก์ชัน', learning:'เลอร์นิง',
  service:'เซอร์วิส', Steve:'สตีฟ', stream:'สตรีม', table:'เทเบิล', WORLD:'ดับเบิลยูโออาร์แอลดี', world:'เวิร์ลด์',
  // two words, a plural, capitals inside
  webhook:'เว็บฮุก', agents:'เอเจนต์', StreamTable:'สตรีมเทเบิล', OpenAIAgent:'โอเปนเอไอเอเจนต์',
  // sounds the voice would misread: ทร as ซ, พรอ as two syllables
  country:'คันตรี', process:'โปรเซส', constructor:'คอนสตรักเตอร์', toString:'โทสตริง',
  "don't":'โดนต์', "don’t":'โดนต์', kpi:'เคพีไอ',
  // in no dictionary: guessed, not spelled out
  Zorbix:'ซอร์บิกส์', Plaxo:'แพลกโซ',
}
for (const [text, thai] of Object.entries(words)) assert.equal(word(text).replaceAll(MARK, ''), thai, text)
assert.equal(word('customer'), ['คัส', 'ตอ', 'เมอร์'].join(MARK), 'syllables of the rules are kept apart')

const texts = {
  'เราใช้ iPhone 15 และ Google ทุกวัน':['เราใช้ ไอโฟน 15 และ กูเกิล ทุกวัน'],
  'วันนี้ฝนตกหนัก แต่พรุ่งนี้แดดออก':['วันนี้ฝนตกหนัก', 'แต่พรุ่งนี้แดดออก'],
  'วันนี้ฝนตกหนัก, แต่พรุ่งนี้แดดออก':['วันนี้ฝนตกหนัก', 'แต่พรุ่งนี้แดดออก'],
  'ใช่ครับ เรามาเริ่มกันเลย ครับ':['ใช่ครับ', 'เรามาเริ่มกันเลย ครับ'],
  'เอา มาเริ่มกันเลย':['เอา มาเริ่มกันเลย'],
  'ตัวเล็ก ๆ น่ารัก':['ตัวเล็กๆ น่ารัก'],
  'GPT-4 ลดราคา 20 บาท':['จีพีที 4 ลดราคา 20 บาท'],
  'ของ Steve’s ที่ google.com':['ของ สตีฟ ที่ กูเกิล ดอต คอม'],
  'มีคนมา ๒๐๐ คน':['มีคนมา ๒๐๐ คน'], 'ราคา ฿500':['ราคา ฿500'],
  'U.S. ประกาศ':['ยูเอส ประกาศ'], 'ใช้ ASP.NET และ .NET':['ใช้ เอเอสพี ดอต เน็ต และ ดอต เน็ต'], 'Dr. Steve':['ดอกเตอร์ สตีฟ'],
  'เวลา 10 a.m. ครับ':['เวลา 10 เอเอ็ม ครับ'], 'ดีมาก.OpenAI':['ดีมาก. โอเพนเอไอ'], 'หนึ่งสองสาม; สี่ห้าหก':['หนึ่งสองสาม', 'สี่ห้าหก'],
  "can’t":['แค้นต์'],
  'Wi-Fi':['ไว ไฟ'],
  '':[], '   ':[], '♪':['♪'],
}
for (const [text, expected] of Object.entries(texts)) assert.deepEqual(parts(text).map(part => part.replaceAll(MARK, '')), expected, text)
// nothing of the Latin alphabet is left, also with no dictionary at all
const bare = redubReading()
for (const text of ['Hello World', 'naïve café', 'rhythm', 'e', 'Eee', 'Søren Straße', 'constructor', 'aaaaa', 'supercalifragilistic', "rock 'n' roll"]) {
  const out = bare.parts('คำว่า ' + text + ' อ่านแบบนี้').join(' ')
  assert.doesNotMatch(out, /[A-Za-z]|undefined/, text + ': ' + out)
}
console.log('PASS reading')
