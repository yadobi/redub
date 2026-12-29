// What the Thai voice reads for a text. The voice knows Thai letters only: English words are spelled in Thai
// here, and a space between two Thai phrases becomes a pause. The text on the screen stays as it was.
;(root => {
  // Words the rules below say badly, or that Thai people say in their own way.
  const COMMON = new Map(`
    ai เอไอ|android แอนดรอยด์|anthropic แอนโทรปิก|api เอพีไอ|app แอป|apps แอป|apple แอปเปิล|amazon แอมะซอน
    blog บล็อก|bluetooth บลูทูท|browser เบราว์เซอร์|chat แชต|chatbot แชตบอต|chatgpt แชตจีพีที|chrome โครม|claude คล็อด
    cloud คลาวด์|code โค้ด|com คอม|net เน็ต|js เจเอส|coding โค้ดดิง|computer คอมพิวเตอร์|content คอนเทนต์|crypto คริปโต|data ดาต้า|database ดาต้าเบส
    deepmind ดีปมายด์|deepseek ดีปซีก|design ดีไซน์|desktop เดสก์ท็อป|digital ดิจิทัล|discord ดิสคอร์ด|docker ด็อกเกอร์
    download ดาวน์โหลด|elon อีลอน|email อีเมล|facebook เฟซบุ๊ก|figma ฟิกมา|file ไฟล์|framework เฟรมเวิร์ก|gemini เจมินาย
    git กิต|github กิตฮับ|gmail จีเมล|google กูเกิล|hardware ฮาร์ดแวร์|hello เฮลโล|ios ไอโอเอส|instagram อินสตาแกรม|internet อินเทอร์เน็ต
    ipad ไอแพด|iphone ไอโฟน|java จาวา|javascript จาวาสคริปต์|kubernetes คูเบอร์เนตีส|laptop แล็ปท็อป|linkedin ลิงก์อิน
    linux ลินุกซ์|london ลอนดอน|mac แมค|macbook แมคบุ๊ก|machine แมชชีน|marketing มาร์เก็ตติ้ง|meta เมตา|microsoft ไมโครซอฟท์
    model โมเดล|models โมเดล|netflix เน็ตฟลิกซ์|netlify เน็ตลิฟาย|notion โนชัน|nvidia เอ็นวิเดีย|ok โอเค|okay โอเค|online ออนไลน์|openai โอเพนเอไอ
    openrouter โอเพนเราเตอร์|paypal เพย์พาล|podcast พอดแคสต์|postgres โพสต์เกรส|postgresql โพสต์เกรสคิวแอล
    program โปรแกรม|programming โปรแกรมมิง|prompt พรอมต์|python ไพทอน|react รีแอกต์|reddit เรดดิต|robot โรบอต|rust รัสต์|samsung ซัมซุง
    server เซิร์ฟเวอร์|software ซอฟต์แวร์|spotify สปอติฟาย|sql เอสคิวแอล|startup สตาร์ทอัพ|supabase ซูปาเบส|tesla เทสลา
    tiktok ติ๊กต็อก|token โทเค็น|tokens โทเค็น|twitter ทวิตเตอร์|typescript ไทป์สคริปต์|uber อูเบอร์|ui ยูไอ|ux ยูเอกซ์|update อัปเดต
    vercel เวอร์เซล|video วิดีโอ|videos วิดีโอ|vs วีเอส|web เว็บ|website เว็บไซต์|whatsapp วอตส์แอปป์|wifi ไวไฟ|wi ไว|fi ไฟ|windows วินโดวส์
    workflow เวิร์กโฟลว์|youtube ยูทูบ|youtuber ยูทูบเบอร์|zoom ซูม
    algorithm อัลกอริทึม|business บิซิเนส|mistral มิสทรัล|llama ลามา|copilot โคไพลอต|security ซีเคียวริตี|image อิมเมจ|feature ฟีเจอร์
    trump ตรัมป์|interest อินเตอร์เรสต์|infrastructure อินฟราสตรักเจอร์|product โปรดักต์|project โปรเจกต์|pro โปร|problem โปรเบลม
    protein โปรตีน|prototype โปรโตไทป์|productivity โปรดักทิวิตี้|backend แบ็กเอนด์|frontend ฟรอนต์เอนด์|deploy ดีพลอย|deployment ดีพลอยเมนต์
    developer ดีเวลอปเปอร์|engineering เอนจิเนียริง|variable แวริเอเบิล|array อาร์เรย์|parameter พารามิเตอร์|library ไลบรารี|package แพ็กเกจ
    module โมดูล|plugin ปลั๊กอิน|extension เอ็กซ์เทนชัน|command คอมมานด์|branch บรานช์|network เน็ตเวิร์ก|query คิวรี|template เทมเพลต
    menu เมนู|icon ไอคอน|canvas แคนวาส|architecture อาร์คิเทกเจอร์|manager แมเนเจอร์|management แมเนจเมนต์|budget บัดเจ็ต|schedule สเกดูล
    bitcoin บิตคอยน์|ethereum อีเธอเรียม|endpoint เอนด์พอยต์|powerpoint พาวเวอร์พอยต์|trading เทรดดิง|trader เทรดเดอร์|training เทรนนิง|influencer อินฟลูเอนเซอร์
    economy อีโคโนมี|economic อีโคโนมิก|college คอลเลจ|university ยูนิเวอร์ซิตี|dataset ดาต้าเซต|language แลงเกว็จ|embedding เอ็มเบดดิง|generative เจเนอเรทีฟ
    gaming เกมมิง|creative ครีเอทีฟ|player เพลเยอร์|launch ล้อนช์|storage สโตเรจ|hallucination ฮัลลูซิเนชัน|vitamin วิตามิน|constructor คอนสตรักเตอร์
    japan เจแปน|iran อิหร่าน|russia รัสเซีย|america อเมริกา|american อเมริกัน|europe ยุโรป|european ยูโรเปียน|singapore สิงคโปร์|vietnam เวียดนาม|korea โคเรีย
    israel อิสราเอล|obama โอบามา|washington วอชิงตัน|covid โควิด|ram แรม|asean อาเซียน|the เดอะ|photoshop โฟโต้ช็อป|wordpress เวิร์ดเพรส|excel เอ็กเซล
    gemma เจ็มม่า|ollama โอลามา|huawei หัวเหว่ย|xiaomi เสียวหมี่|oppo ออปโป้|alibaba อาลีบาบา|baidu ไป่ตู้|shopify ช็อปปิฟาย|airbnb แอร์บีเอ็นบี|canva แคนวา
    tensorflow เทนเซอร์โฟลว์|pytorch ไพทอร์ช|langchain แลงก์เชน|json เจซัน|mysql มายเอสคิวแอล|mongodb มองโกดีบี|graphql กราฟคิวแอล|nextjs เน็กซ์เจเอส
    nodejs โนดเจเอส|aws เอดับเบิลยูเอส|amd เอเอ็มดี|url ยูอาร์แอล|saas แซส|macos แมคโอเอส|ubuntu อูบุนตู|xbox เอ็กซ์บ็อกซ์|spacex สเปซเอกซ์
    pichai พิชัย|nadella นาเดลลา|huang หวง|karpathy คาร์พาที
    news นิวส์|stop สต็อป|play เพล|day เดย์|today ทูเดย์
    display ดิสเพล่|service เซอร์วิส|services เซอร์วิส|can't แค้นต์|savings เซฟวิงส์|settings เซ็ตติงส์|interests อินเตอร์เรสต์|interesting อินเตอร์เรสติง
    temperature เทมเพอเรเชอร์|edit เอ็ดดิต|editing เอ็ดดิติง|tariff แทริฟ|weapon เว็ปพอน|broken โบรกเกน|programmer โปรแกรมเมอร์
    pressure เพรสเชอร์|treasury เตรสเชอรี|electronics อิเล็กทรอนิกส์|chemistry เค็มมิสตรี|hospital ฮอสพิทัล|capital แคปิทัล
    politics โพลิติกส์|society โซไซตี|community คอมมูนิตี|export เอ็กซ์พอร์ต|exit เอ็กซิต|exercise เอ็กเซอร์ไซส์|equity เอควิตี
    trade เทรด|redis เร็ดดิส|regex เร็กเจ็กซ์|signup ไซน์อัป|login ล็อกอิน|logout ล็อกเอาต์|epoch อีพอก|checkpoint เช็กพอยต์
    notebook โน้ตบุ๊ก|album อัลบัม|basketball บาสเกตบอล|malware มัลแวร์|ransomware แรนซัมแวร์|california แคลิฟอร์เนีย
    nuclear นิวเคลียร์|private ไพรเวต|privacy ไพรเวซี|climate ไคลเมต|create ครีเอท|piano เปียโน|message เมสเซจ|military มิลิทารี
    optimizer ออปติไมเซอร์|decoder ดีโคเดอร์|encoder เอ็นโคเดอร์|tokenizer โทเคไนเซอร์|quantization ควอนไทเซชัน
    nasa นาซา|nato นาโต|ikea อิเกีย|lego เลโก้|ceo ซีอีโอ|usa ยูเอสเอ|us ยูเอส|uk ยูเค|tv ทีวี|vr วีอาร์|pc พีซี|dj ดีเจ|mr มิสเตอร์|mrs มิสซิส|ms มิส|dr ดอกเตอร์
  `.split(/[|\n]/).map(entry => entry.trim().split(' ')).filter(([word]) => word))
  // Abbreviations that are often written small.
  const SMALL = new Set('ide roi kpi seo cli erp sso agi asi rag'.split(' '))
  const LETTERS = Object.fromEntries('เอ บี ซี ดี อี เอฟ จี เอช ไอ เจ เค แอล เอ็ม เอ็น โอ พี คิว อาร์ เอส ที ยู วี ดับเบิลยู เอกซ์ วาย แซด'
    .split(' ').map((name, i) => [String.fromCharCode(97 + i), name]))

  const PLAIN = {ø:'o',ł:'l',đ:'d',ı:'i',ß:'ss',æ:'ae',œ:'oe'}

  const ONSET = {B:'บ',CH:'ช',D:'ด',DH:'ด',F:'ฟ',G:'ก',HH:'ฮ',JH:'จ',K:'ค',L:'ล',M:'ม',N:'น',NG:'ง',P:'พ',R:'ร',S:'ซ',SH:'ช',T:'ท',TH:'ท',V:'ว',W:'ว',Y:'ย',Z:'ซ',ZH:'ช'}
  const CODA = {B:'บ',CH:'ช',D:'ด',DH:'ด',F:'ฟ',G:'ก',JH:'จ',K:'ก',L:'ล',M:'ม',N:'น',NG:'ง',P:'ป',S:'ส',SH:'ช',T:'ต',TH:'ท',V:'ฟ',Z:'ส',ZH:'ช'}
  // Open and closed syllable: C is the first consonant, K the last.
  const VOWEL = {
    AA:['Cอ','CอK'],AE:['แC','แCK'],AH:['Cา','CัK'],AX:['Cะ','CัK'],AO:['Cอ','CอK'],AW:['Cาว','CาวK'],AY:['ไC','ไCK'],EH:['เC','เCK'],
    ER:['เCอร์','เCิร์K'],EY:['เC','เCK'],IH:['Cิ','CิK'],IY:['Cี','CีK'],OW:['โC','โCK'],OY:['Cอย','CอยK'],UH:['Cู','CุK'],UW:['Cู','CูK'],
    // made here from two sounds
    AR:['Cาร์','Cาร์K'],OR:['Cอร์','Cอร์K'],AIR:['แCร์','แCร์K'],EAR:['เCียร์','เCียร์K'],IA:['เCีย','เCียK'],EW:['Cิว','CิวK'],UL:['เCิล','เCิลK'],
  }
  const SILENT = '์'
  const MARK = ';'   // the end of a syllable: voice-worker.js takes it out again after the phonemes are made
  const PAIRS = new Set('PR PL BR BL TR KR KL KW GR GL FR FL DR'.split(' '))
  const SHORT = new Set(['AE','EH','IH','AA','AX'])
  const GLIDES = new Set(['AW','AY','OY','EW','AIR','EAR'])
  const AFTER = {K:'ก',P:'ป',T:'ต'}   // inside a word, and after an S
  const isVowel = sound => sound in VOWEL

  // Two sounds that Thai writes as one vowel.
  function join(sounds) {
    const out = []
    for (let i = 0; i < sounds.length; i++) {
      const [a, b, c] = sounds.slice(i, i + 3)
      const r = b === 'R' && !isVowel(c)
      const pair = a === 'AA' && r ? 'AR' : a === 'AO' && r ? 'OR' : a === 'EH' && r ? 'AIR' : (a === 'IH' || a === 'IY') && r ? 'EAR'
        : a === 'IY' && (b === 'AH' || b === 'AX') ? 'IA' : a === 'Y' && b === 'UW' && i ? 'EW' : a === 'AX' && b === 'L' && i && c === undefined ? 'UL' : null
      out.push(pair || a)
      if (pair) i++
      if (a === 'ER' && isVowel(b)) out.push('R')
    }
    return out
  }

  // An unstressed vowel (AX) sounds the way it is written: agent เอเจนต์, service เซอร์วิส, compiler คอมไพเลอร์.
  const WRITTEN = {e:'EH',i:'IH',o:'AA'}
  function asWritten(sounds, word) {
    const letters = word.replace(/([^aeiouy])e$/, '$1').match(/(?:[aeiou]|(?!^)y)+/g) || []
    if (sounds.filter(isVowel).length !== letters.length) return sounds
    let n = 0
    return sounds.map((sound, i) => {
      if (!isVowel(sound)) return sound
      const written = letters[n++]
      return sound === 'AX' && !(sounds[i + 1] === 'L' && i === sounds.length - 2) && WRITTEN[written] || sound
    })
  }

  // The voice reads พรอ as two syllables, so product and project get the vowel of โปร.
  const soundOf = (sounds, at, word) => word.includes('pro') && sounds[at - 2] === 'P' && sounds[at - 1] === 'R' && ['AA','AO','AX'].includes(sounds[at]) ? 'OW' : sounds[at]

  // ARPAbet sounds to Thai spelling. Of the stress marks only AX is left, an unstressed AH.
  function spell(raw, word = '') {
    const sounds = join(asWritten(raw, word))
    const vowels = sounds.flatMap((sound, i) => isVowel(sound) ? [i] : [])
    if (!vowels.length) return ''
    let out = '', start = 0
    vowels.forEach((at, n) => {
      let onset = sounds.slice(start, at)
      const last = n === vowels.length - 1
      const between = sounds.slice(at + 1, last ? undefined : vowels[n + 1])
      let coda = between
      if (!last) {
        const two = between.length > 1 && (PAIRS.has(between.slice(-2).join('')) || between.at(-2) === 'S' && between.length > 2)
        const keep = Math.min(between.length, two ? 2 : 1)
        start = vowels[n + 1] - keep
        coda = between.slice(0, -keep || undefined)
        if (!keep) coda = []
        // docker: ด็อกเกอร์, happy: แฮปปี
        if (!coda.length && between.length && (SHORT.has(soundOf(sounds, at, word)) && AFTER[between[0]] || sounds[at] === 'AH' && CODA[between[0]])) coda = [between[0]]
        if (between[0] === 'NG' && between.length === 1) { coda = ['NG']; start = vowels[n + 1] }
      }
      let before = ''
      const known = PAIRS.has(onset.slice(-2).join(''))
      while (onset.length > (known ? 2 : 1)) { const [first] = onset; before += first === 'S' ? 'ส' : ONSET[first] + 'ะ'; onset = onset.slice(1) }
      const hard = before.endsWith('ส') || n > 0 && onset.length === 1
      const cluster = onset.join(''), vowel = soundOf(sounds, at, word)
      const first = cluster === 'TR' ? 'ตร' /* ทร is read as ซ */ : cluster === 'PR' && vowel === 'OW' ? 'ปร' : onset.map((sound, i) => !i && hard && AFTER[sound] || ONSET[sound]).join('') || 'อ'
      coda = coda.filter(sound => CODA[sound])
      const glide = GLIDES.has(vowel)
      let [open, closed] = VOWEL[vowel]
      if (last && vowel === 'AX') open = 'Cา'
      let syllable
      if (!coda.length) syllable = open.replace('C', first)
      else if (glide) syllable = open.replace('C', first) + CODA[coda[0]] + SILENT
      else syllable = closed.replace('C', first).replace('K', CODA[coda[0]]) + (coda.length > 1 ? CODA[coda.at(-1)] + SILENT : '')
      // Without a mark between them the voice takes the letters of two syllables for another word.
      out += (out && MARK) + before + syllable
    })
    return out
  }

  // The sounds of a word that is in no dictionary, guessed from its letters.
  const GUESS = [
    ['tion','SH AH N'],['sch','S K'],['igh','AY'],['eau','OW'],['ch','CH'],['ck','K'],['sh','SH'],['th','TH'],['ph','F'],['wh','W'],['qu','K W'],['ng$','NG'],
    ['ee','IY'],['ea','IY'],['oo','UW'],['ou','AW'],['ow','OW'],['ai','EY'],['ay','EY'],['ey','IY'],['oy','OY'],['oi','OY'],['au','AO'],['aw','AO'],['ew','UW'],['ie','IY'],
    ['ar','AA R'],['er','ER'],['ir','ER'],['or','AO R'],['ur','ER'],
    ['c(?=[eiy])','S'],['g(?=e$)','JH'],['([b-df-hj-np-tv-z])\\1',null],['x','K S'],['y$','IY'],['^y','Y'],['y','IH'],
    ['a(?=[^aeiou]e$)','EY'],['i(?=[^aeiou]e$)','AY'],['u(?=[^aeiou]e$)','UW'],
    ['a','AE'],['e','EH'],['i','IH'],['o','OW'],['u','AH'],['b','B'],['c','K'],['d','D'],['f','F'],['g','G'],['h','HH'],['j','JH'],['k','K'],['l','L'],
    ['m','M'],['n','N'],['p','P'],['q','K'],['r','R'],['s','S'],['t','T'],['v','V'],['w','W'],['z','Z'],
  ].map(([letters, sounds]) => [new RegExp(letters, 'y'), sounds])
  function guess(word) {
    const text = /[aeiouy].*[^aeiou]e$/.test(word) ? word : word + ' '
    const out = []
    for (let at = 0; at < word.length;) {
      if (at === word.length - 1 && word[at] === 'e' && text === word) break   // a final e is silent
      let step = 1
      for (const [pattern, sounds] of GUESS) {
        pattern.lastIndex = at
        const found = pattern.exec(word)
        if (!found) continue
        if (sounds) { out.push(...sounds.split(' ')); step = found[0].length }
        break   // a doubled consonant counts once
      }
      at += step
    }
    return out
  }

  // dictionary: lines of "word SOUND SOUND", each after a line break.
  function redubReading(dictionary = '') {
    const sounds = word => {
      const at = dictionary.indexOf('\n' + word + ' ')
      return at < 0 ? null : dictionary.slice(at + word.length + 2, dictionary.indexOf('\n', at + 1) >>> 0).trim().split(' ')
    }
    const letters = word => [...word].map(letter => LETTERS[letter]).join('')
    const known = word => COMMON.get(word) || (found => found && spell(found, word))(sounds(word))
    const cache = new Map()

    function say(word) {
      const lower = word.toLowerCase()
      if (COMMON.has(lower)) return COMMON.get(lower)
      if (/['’]/.test(word)) return known(lower.replace('’', "'")) || say(word.replace(/['’].*/, ''))
      if (word.length === 1 || SMALL.has(lower) || word === word.toUpperCase() && word.length <= 5 || !/[aeiouy]/.test(lower)) return letters(lower)
      const parts = word.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g)
      const whole = known(lower)
      if (whole) return whole
      if (parts.length > 1) return parts.map(say).join('')
      if (/[^s]s$/.test(lower) && known(lower.slice(0, -1))) return known(lower.slice(0, -1))
      for (let i = lower.length - 3; i >= 3; i--) {
        if (known(lower.slice(0, i)) && known(lower.slice(i))) return known(lower.slice(0, i)) + known(lower.slice(i))
      }
      return spell(guess(lower)) || letters(lower)
    }
    const word = text => {
      if (!cache.has(text)) cache.set(text, say(text))
      return cache.get(text)
    }

    // The parts to speak one after another, with a pause between them.
    function parts(text) {
      const lines = text.replaceAll(MARK, ',').replace(/[À-ɏ]/g, letter => letter.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))
        .replace(/[øØłŁđĐıßæÆœŒ]/g, letter => PLAIN[letter.toLowerCase()])
        .replace(/['’]s\b/g, '')
        // U.S. and Dr. are no ends of a sentence
        .replace(/\b(?:[A-Za-z]\.){2,}/g, dotted => dotted.replaceAll('.', '').toUpperCase())
        .replace(/\bPh\.D\.?/g, 'PHD').replace(/\bSt\.(?= [A-Z])/g, 'Saint').replace(/\b(Dr|Mr|Mrs|Ms|vs|Inc|Ltd|Co|etc)\./g, '$1')
        .replace(/([A-Za-z])-(?=[A-Za-z0-9])/g, '$1 ')
        .replace(/\s+ๆ/g, 'ๆ')
        // beside an English word or a number, and after ๆ, a space is only spelling
        .replace(/([\u0e01-\u0e3a\u0e40-\u0e45\u0e47-\u0e4f])[,:]?\s+(?=[\u0e01-\u0e3a\u0e40-\u0e4f])/g, '$1\n')
        .replace(/(^|[^.\d\u0e01-\u0e5b])\.(?=[A-Za-z])/g, '$1 ดอต ')
        .replace(/[A-Za-z]+(?:['’](?:t|m|re|ve|ll|d)\b)?/g, english => ' ' + word(english) + ' ').split('\n').map(line => line.trim().replace(/ +/g, ' '))
      const out = []
      let short = ''
      for (const line of lines) {
        short += (short && ' ') + line
        if (short.length < 6) continue
        out.push(short)
        short = ''
      }
      if (short) out.push((out.length ? out.pop() + ' ' : '') + short)
      return out
    }
    return {word, parts, MARK}
  }

  if (typeof module === 'object' && module.exports) module.exports = redubReading
  else root.redubReading = redubReading
})(globalThis)
