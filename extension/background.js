const APP = 'http://127.0.0.1:17651'
const DEFAULTS = { pairingCode: '', capture: true, minimumMegabytes: 1 }

async function send(download) {
  const { pairingCode } = await chrome.storage.local.get(DEFAULTS)
  if (!pairingCode) return false
  const cookies = await chrome.cookies.getAll({ url: download.url })
  const response = await fetch(`${APP}/add`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-pairing-code': pairingCode },
    body: JSON.stringify({
      ...download,
      userAgent: navigator.userAgent,
      cookies: cookies.map((c) => `${c.name}=${c.value}`).join('; ')
    })
  })
  return response.ok && (await response.json()).accepted === true
}

chrome.downloads.onCreated.addListener(async (item) => {
  const { pairingCode, capture, minimumMegabytes } = await chrome.storage.local.get(DEFAULTS)
  const url = item.finalUrl || item.url
  // Cookies of a private window must not leave it.
  if (!pairingCode || !capture || item.incognito || item.state !== 'in_progress' || !/^https?:/i.test(url)) return
  if (item.totalBytes > 0 && item.totalBytes < minimumMegabytes * 1024 * 1024) return

  // The browser keeps its own download until the app has confirmed that it can fetch the file.
  let accepted = false
  try {
    await chrome.downloads.pause(item.id)
    accepted = await send({ url, referrer: item.referrer, mime: item.mime, size: item.totalBytes })
  } catch {
    // The app is closed, or the download already finished.
  }
  if (accepted) {
    await chrome.downloads.cancel(item.id).catch(() => {})
    await chrome.downloads.erase({ id: item.id }).catch(() => {})
  } else {
    await chrome.downloads.resume(item.id).catch(() => {})
  }
})

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: 'download',
    title: 'Download with Rivulet',
    contexts: ['link', 'image', 'video', 'audio']
  })
})

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const url = info.linkUrl || info.srcUrl
  if (!url || tab?.incognito || !/^https?:/i.test(url)) return
  const accepted = await send({ url, referrer: info.pageUrl, mime: 'text/html' }).catch(() => false)
  chrome.action.setBadgeText({ text: accepted ? '' : '!' })
  chrome.action.setTitle({ title: accepted ? 'Rivulet Connector' : 'Rivulet could not take this link. Click to check the connection.' })
})

chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage())
