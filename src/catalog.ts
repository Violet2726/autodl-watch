import { CLONE, LIST, SITE, type Page, type Catalog } from './domain'

export function pagePath(url?: string) {
  if (!url?.startsWith(SITE + '/')) return
  const path = new URL(url).pathname
  if (path === CLONE || path === LIST) return path
}
export const lifetime = 24 * 3600000
export function addCatalog(old: Catalog[], entry: Catalog, now: number) {
  const { account, region, choices } = entry
  if (
    !account ||
    !region ||
    !Array.isArray(choices) ||
    !choices.length ||
    choices.length > 150 ||
    !choices.every(
      (x) => typeof x === 'string' && x.trim() === x && x.length > 0 && x.length <= 64 && !/[\p{C}<>]/u.test(x)
    )
  )
    return old
  const previous = old.find((x) => x.account === account && x.region === region)
  if (
    previous &&
    now >= previous.at &&
    now - previous.at < 60000 &&
    JSON.stringify(choices) === JSON.stringify(previous.choices)
  )
    return old
  return [
    { account, region, choices: [...new Set(choices)], at: now },
    ...old.filter((x) => x.account === account && x.region !== region && now - x.at < lifetime)
  ].slice(0, 12)
}
export function modelSuggestions(page: Page, region: string, catalogs: Catalog[], now: number) {
  const entry = catalogs.find(
    (x) => x.account === page.account && x.region === region && now >= x.at && now - x.at < lifetime
  )
  if (page.kind === 'clone')
    return { choices: entry && entry.at >= page.at ? entry.choices : page.choices, caption: '选机页型号' }
  if (entry) return { choices: entry.choices, caption: region + ' · 最近读取的型号' }
  const choices = [...new Set(page.sources.filter((x) => !region || x.region === region).map((x) => x.gpu))]
  return { choices, caption: choices.length ? '实例列表中的型号 · 进入选机页自动补全' : '' }
}
