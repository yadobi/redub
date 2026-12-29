// Operate the normal transcript panel in a separate browser, without touching the viewer.
async function transcript(page, seconds, trackCount, name) {
  const segment='transcript-segment-view-model, ytd-transcript-segment-renderer'
  await page.evaluate(()=>{
    document.querySelector('ytd-watch-metadata #expand')?.click()
  })
  const show=page.locator('ytd-video-description-transcript-section-renderer button, button[aria-label="Show transcript"]').first()
  await show.waitFor({state:'attached',timeout:6000})
  await show.evaluate(button=>button.click())
  await page.locator(segment).first().waitFor({state:'attached',timeout:8000})
  if (trackCount>1) {
    // Only use a transcript whose language matches the selected CC track.
    const menu=page.locator('[target-id*="transcript"] :is(yt-dropdown-menu, ytd-menu-renderer, button[aria-haspopup])').filter({visible:true}).first()
    if (!name || !await menu.count()) return []
    if ((await menu.innerText()).trim()!==name) {
      await menu.click({timeout:2500})
      await page.getByText(name,{exact:true}).filter({visible:true}).last().click({timeout:2500})
      await page.waitForFunction(({name,segment})=>{
        const panel=document.querySelector(segment)?.closest('[target-id]')
        return [...panel?.querySelectorAll('yt-dropdown-menu,ytd-menu-renderer,button[aria-haspopup]') || []]
          .some(el=>el.innerText?.trim()===name)
      },{name,segment},{timeout:4500})
    }
  }
  const lines=await page.evaluate(selector=>Array.from(document.querySelectorAll(selector),el=>{
    const stamp=el.querySelector('.ytwTranscriptSegmentViewModelTimestamp,.segment-timestamp')?.textContent.trim()
    const text=el.querySelector('span[role="text"],.segment-text')?.textContent.trim()
    return [stamp,text]
  }),segment)
  return timedRows(lines,seconds)
}
function timedRows(lines,seconds) {
  const rows=[]
  for (const [stamp,text] of lines) {
    if (!/^\d+(?::\d\d){1,2}$/.test(stamp) || !text) continue
    const start=stamp.split(':').reduce((s,n)=>s*60+Number(n),0)
    if (start>=seconds) continue
    const last=rows.at(-1)
    if (last && start<last[0]) continue
    if (last && start===last[0]) {
      last[2]+=' '+text
      continue
    }
    if (last) last[1]=Math.min(last[1],start)
    rows.push([start,Math.min(seconds,start+15),text])
  }
  return rows.filter(row=>!/^\s*\[[^\]]+\]\s*$/.test(row[2]))
}
module.exports={transcript,timedRows}
