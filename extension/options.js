const APP = 'http://127.0.0.1:17651'
const field = (id) => document.getElementById(id)

chrome.storage.local.get({ pairingCode: '', capture: true, minimumMegabytes: 1 }).then((saved) => {
  field('pairingCode').value = saved.pairingCode
  field('capture').checked = saved.capture
  field('minimumMegabytes').value = saved.minimumMegabytes
})

field('save').addEventListener('click', async () => {
  const pairingCode = field('pairingCode').value.trim()
  await chrome.storage.local.set({
    pairingCode,
    capture: field('capture').checked,
    minimumMegabytes: Math.max(0, Number(field('minimumMegabytes').value) || 0)
  })
  const result = field('result')
  try {
    const response = await fetch(`${APP}/ping`, { headers: { 'x-pairing-code': pairingCode } })
    result.textContent = response.ok
      ? 'Connected. New downloads will open in Rivulet.'
      : 'Rivulet is running, but the pairing code is wrong. Copy it again from Settings.'
    if (response.ok) chrome.action.setBadgeText({ text: '' })
  } catch {
    result.textContent = 'Rivulet is not running, or browser integration is turned off in its settings.'
  }
})
