// Логика без интерфейса: дни, альбомы, фильтр, текст файлов. Перенесено из tg.py.
export const AD = /промокод|розіграш|розігру|розыгрыш|за підписк|t\.me\/\+/i
// Для мемов отдельно: подписи вида t.me/+... там бывают в каждом посте
const AD_MEMES = /промокод|розіграш|розыгрыш|#реклама|(^|[^a-z0-9_])erid([^a-z0-9_]|$)/i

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
  const photos = post.filter(m => mediaKind(m) === 'photo').length
  const labels = photos ? [`фото: ${photos}`] : []
  if (post.some(m => mediaKind(m) === 'video')) labels.push('есть видео')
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

// 'photo', 'video' или null. Бывает, что картинку или ролик отправляют файлом.
export function mediaKind(m) {
  const type = m.media?.type
  if (type === 'photo' || type === 'video') return type
  if (type !== 'document') return null
  const mime = m.media.mimeType ?? ''
  return mime.startsWith('video/') ? 'video' : mime.startsWith('image/') ? 'photo' : null
}

// Номера фото и видео поста. У пересланной копии они те же, по ним находятся повторы.
// Номер берётся из raw: у видео в библиотеке нет своего поля id.
export const mediaKeys = post => post.filter(mediaKind).map(m => {
  const id = m.media.raw?.id
  if (id == null) throw new Error('не удалось узнать номер фото или видео')
  return String(id)
})

// Что пересылать. parts: [{ch, posts}] -> {plan: [{ch, posts}], repeats, ads}
export function planMemes(parts, already) {
  const known = new Set(already)
  let repeats = 0, ads = 0
  const plan = parts.map(({ ch, posts }) => ({ ch, posts: posts.filter(post => {
    const keys = mediaKeys(post)
    if (!keys.length) return false
    if (AD_MEMES.test(post.map(m => m.text).join('\n'))) { ads++; return false }
    if (keys.every(k => known.has(k))) { repeats++; return false }
    keys.forEach(k => known.add(k))
    return true
  }) }))
  return { plan, repeats, ads }
}

// Сколько раз номера идут не по возрастанию, то есть порядок сбился
export const disorder = ids => ids.filter((id, i) => i && id < ids[i - 1]).length

// Посты всех каналов в общем порядке публикации
export const byTime = parts => parts
  .flatMap(({ ch, posts }) => posts.map(post => ({ ch, posts: [post] })))
  .sort((a, b) => a.posts[0][0].date - b.posts[0][0].date)

// Очередь запросов: соседние посты одного канала идут вместе -> [{ch, ids, posts}]
export function forwardQueue(plan) {
  const runs = []
  for (const { ch, posts } of plan) {
    if (!posts.length) continue
    if (runs.at(-1)?.ch === ch) runs.at(-1).posts.push(...posts)
    else runs.push({ ch, posts: [...posts] })
  }
  return runs.flatMap(({ ch, posts }) => batches(posts).map(b => ({ ch, ...b })))
}

// Пачки не больше size сообщений (предел Telegram), альбомы не разрываются
export function batches(posts, size = 100) {
  const out = []
  for (const post of posts) {
    const ids = post.map(m => m.id)
    const last = out.at(-1)
    if (last && last.ids.length + ids.length <= size) { last.ids.push(...ids); last.posts++ }
    else out.push({ ids, posts: 1 })
  }
  return out
}

// Сообщения с фото и видео в своём канале, начиная с даты: [{id, key}]
export async function mediaSince(getHistory, start) {
  const found = []
  let offset
  while (true) {
    const page = await getHistory({ limit: 100, offset })
    for (const m of page) if (m.date >= start) for (const key of mediaKeys([m])) found.push({ id: m.id, key })
    if (!page.length || page.at(-1).date < start || !page.next || page.next.id === offset?.id) return found
    offset = page.next
  }
}

const channelName = raw => raw.trim().replace(/^(https?:\/\/)?t\.me\/(s\/)?/i, '').replace(/^@/, '').replace(/[/?].*$/, '')

function addChannel(list, raw) {
  const ch = channelName(raw)
  if (!ch) return
  if (!/^[a-z][a-z0-9_]{3,31}$/i.test(ch)) throw new Error(`Не похоже на имя канала: ${raw.trim()}`)
  if (!list.some(x => x.toLowerCase() === ch.toLowerCase())) list.push(ch)
}

// Каналы мемов: по одному в строке, через запятую или в кавычках, как в config.json
export function parseList(input) {
  const list = []
  for (const raw of input.split(/[\s,"'\[\]]+/)) addChannel(list, raw)
  return list
}

// Свой канал: ссылка-приглашение t.me/+... или имя публичного канала
export function parseTarget(input) {
  const text = input.trim().replace(/^["']|["'],?$/g, '')
  if (!text) return ''
  const invite = text.match(/t\.me\/(?:\+|joinchat\/)([\w-]+)/i)
  if (invite) return `https://t.me/+${invite[1]}`
  const list = parseList(text)
  if (list.length !== 1) throw new Error('Свой канал: вставь одну ссылку или имя')
  return list[0]
}

// Список каналов: строки «[группа]» и каналы под ними, либо блок news_groups из config.json.
// Из config.json берутся только каналы, ключи игнорируются.
export function parseGroups(input) {
  const groups = {}
  const add = (g, raw) => addChannel(groups[g] ??= [], raw)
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
  for (const g in groups) if (!groups[g].length) delete groups[g]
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
