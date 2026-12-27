import { check } from '../domain'
import { limit } from './browser'

export async function notify(title: string, message: string) {
  const results = await limit(
    Promise.allSettled([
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
    ]),
    4500,
    '通知超时，请检查 Edge 和系统通知'
  )
  const failed = results.map((v, i) => (v.status === 'rejected' ? ['桌面通知', '提示音'][i] : '')).filter(Boolean)
  check(!failed.length, failed.join('、') + '未能送达，请检查 Edge 和系统通知', '任务')
}
