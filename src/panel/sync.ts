// 浏览器只报告标签变化，后台会重新检查当前窗口和页面归属。
export function followActivePage(canRead: () => boolean, scan: (last: boolean) => Promise<boolean>) {
  let timer: ReturnType<typeof setTimeout> | undefined,
    token = 0,
    stopped = false
  const delays = [80, 200, 500, 1000, 2000, 3500]
  function schedule() {
    if (stopped) return
    const current = ++token
    clearTimeout(timer)
    function retry(index: number) {
      if (current !== token || index >= delays.length || !canRead()) return
      timer = setTimeout(async () => {
        if (current !== token || !canRead()) return
        try {
          if (await scan(index === delays.length - 1)) return
        } catch {
          /* 内容脚本可能还没随页面加载完成。 */
        }
        retry(index + 1)
      }, delays[index])
    }
    retry(0)
  }
  function updated(_id: number, change: chrome.tabs.OnUpdatedInfo, tab: chrome.tabs.Tab) {
    if (tab.active && (change.url || change.status)) schedule()
  }
  chrome.tabs.onActivated.addListener(schedule)
  chrome.tabs.onUpdated.addListener(updated)
  chrome.windows?.onFocusChanged?.addListener(schedule)
  schedule()
  function cancel() {
    ++token
    clearTimeout(timer)
  }
  function stop() {
    stopped = true
    cancel()
    chrome.tabs.onActivated.removeListener(schedule)
    chrome.tabs.onUpdated.removeListener(updated)
    chrome.windows?.onFocusChanged?.removeListener(schedule)
  }
  return { schedule, cancel, stop }
}
