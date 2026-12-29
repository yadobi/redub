const sample = document.querySelector('#sample-clip')
sample.href = 'https://www.youtube.com/watch?v='+REDUB_SAMPLE
sample.onclick = event => {
  event.preventDefault()
  chrome.runtime.sendMessage({action:'open-video',id:REDUB_SAMPLE})
}
redubStoredLang().then(lang => {
  document.documentElement.lang = redubSetLang(lang)
  redubApplyI18n(document)
})
