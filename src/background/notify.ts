export async function notify(title: string, message: string) {
  const results = await Promise.allSettled([
    chrome.notifications.create({ type: 'basic', iconUrl: 'icon128.png', title, message, priority: 2 }),
    (async () => {
      if (!(await chrome.offscreen.hasDocument())) {
        await chrome.offscreen.createDocument({
          url: 'audio.html',
          reasons: [chrome.offscreen.Reason.AUDIO_PLAYBACK],
          justification: '仅在任务提醒或用户测试时播放本地提示音'
        })
      }
      const played = await chrome.runtime.sendMessage({ channel: 'watch-sound' })
      if (!played) throw new Error()
    })()
  ])
  return results.map((v, i) => (v.status === 'rejected' ? ['桌面通知', '提示音'][i] : '')).filter(Boolean)
}
