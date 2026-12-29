// Логика без интерфейса: дни, альбомы, фильтр, текст файлов. Перенесено из tg.py.
export const AD = /промокод|розіграш|розігру|розыгрыш|за підписк|t\.me\/\+/i

const two = n => String(n).padStart(2, '0')
export const isoDay = d => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
const stamp = d => `${two(d.getDate())}.${two(d.getMonth() + 1)} ${two(d.getHours())}:${two(d.getMinutes())}`

// Начало дня и начало следующего по времени телефона
export function dayBounds(day) {
  const y = day.getFullYear(), m = day.getMonth(), d = day.getDate()
  return [new Date(y, m, d), new Date(y, m, d + 1)]
}

// Альбом = один пост (массив сообщений). Служебные сообщения пропускаются.
export function groupAlbums(messages) {
  const posts = []
  for (const m of messages) {
    if (m.isService) continue
    const id = m.groupedId ? String(m.groupedId) : null
    const last = posts.at(-1)
    if (id && last && last.album === id) last.messages.push(m)
    else posts.push({ album: id, messages: [m] })
  }
  return posts.map(p => p.messages)
}

// Все посты канала за день, от старых к новым
export async function dayPosts(getHistory, day) {
  const [start, end] = dayBounds(day)
  const found = new Map()
  let offset = { id: 0, date: Math.floor(end / 1000) }
  while (offset) {
    const page = await getHistory({ limit: 100, offset })
    if (!page.length) break
    for (const m of page) if (m.date >= start && m.date < end) found.set(m.id, m)
    if (page.at(-1).date < start) break
    const next = page.next
    if (!next || next.id === offset.id) break
    offset = next
  }
  return groupAlbums([...found.values()].sort((a, b) => a.id - b.id))
}

function mediaLabel(post) {
  const photos = post.filter(m => m.media?.type === 'photo').length
  const labels = photos ? [`фото: ${photos}`] : []
  if (post.some(m => m.media?.type === 'video')) labels.push('есть видео')
  return labels.join(', ')
}

// items: [{ch, post}] одной группы -> {text, count, ads}
export function renderGroup(items) {
  const sorted = [...items].sort((a, b) => a.post[0].date - b.post[0].date)
  const taken = new Set()
  const blocks = []
  let ads = 0
  for (const { ch, post } of sorted) {
    const text = post.map(m => m.text).filter(Boolean).join('\n').trim()
    const label = mediaLabel(post)
    if (AD.test(text)) { ads++; continue }
    if (!text && !label) continue
    const key = text ? 't' + text.toLowerCase().split(/\s+/).join(' ') : `m${ch}/${post[0].id}`
    if (taken.has(key)) continue
    taken.add(key)
    blocks.push(`## ${ch} | ${stamp(post[0].date)}\nhttps://t.me/${ch}/${post[0].id}\n` +
      (label ? `[${label}]\n` : '') + `\n${text}\n\n`)
  }
  return { text: blocks.join(''), count: blocks.length, ads }
}

const channelName = raw => raw.trim().replace(/^(https?:\/\/)?t\.me\/(s\/)?/i, '').replace(/^@/, '').replace(/[/?].*$/, '')

// Список каналов: строки «[группа]» и каналы под ними, либо блок news_groups из config.json.
// Из config.json берутся только каналы, ключи игнорируются.
export function parseGroups(input) {
  const groups = {}
  const add = (g, raw) => {
    const ch = channelName(raw)
    if (!ch) return
    if (!/^[a-z][a-z0-9_]{3,31}$/i.test(ch)) throw new Error(`Не похоже на имя канала: ${raw.trim()}`)
    const list = groups[g] ??= []
    if (!list.some(x => x.toLowerCase() === ch.toLowerCase())) list.push(ch)
  }
  const text = input.trim()
  if (text.startsWith('{') || text.startsWith('"news_groups"')) {
    let data
    try { data = JSON.parse(text.startsWith('{') ? text : `{${text.replace(/,\s*$/, '')}}`) }
    catch { throw new Error('Не удалось прочитать JSON: проверь скобки и запятые') }
    for (const [g, list] of Object.entries(data.news_groups ?? data)) {
      if (Array.isArray(list)) for (const ch of list) add(g, String(ch))
    }
  } else {
    let g = 'news'
    for (const line of text.split('\n')) {
      const head = line.match(/^\s*\[(.+)\]\s*$/)
      if (head) g = head[1].trim()
      else for (const ch of line.split(/[\s,]+/)) add(g, ch)
    }
  }
  if (!Object.keys(groups).length) throw new Error('Добавь хотя бы один канал')
  return groups
}

export const formatGroups = groups =>
  Object.entries(groups).map(([g, list]) => `[${g}]\n${list.join('\n')}`).join('\n\n')

// Выполняет задачи не более limit одновременно
export async function pool(tasks, limit) {
  const queue = tasks.entries()
  const results = []
  await Promise.all(Array.from({ length: limit }, async () => {
    for (const [i, task] of queue) results[i] = await task()
  }))
  return results
}
