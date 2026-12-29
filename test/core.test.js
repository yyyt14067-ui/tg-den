import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dayBounds, dayPosts, formatGroups, parseGroups, pool, renderGroup } from '../src/core.js'

const day = new Date(2026, 11, 28)
const [start, end] = dayBounds(day)
const msg = (id, hours, text = '', type = null, album = null) =>
  ({ id, date: new Date(+start + hours * 3600e3), text, media: type && { type }, groupedId: album, isService: false })

// Поддельный канал: отдаёт страницы от новых к старым, как Telegram
const history = all => async ({ limit, offset }) => {
  const list = all.filter(m => (offset.id ? m.id < offset.id : m.date < offset.date * 1000)).sort((a, b) => b.id - a.id)
  const page = list.slice(0, limit)
  if (page.length) page.next = { id: page.at(-1).id, date: Math.floor(page.at(-1).date / 1000) }
  return page
}

test('берётся ровно один день, даже если страниц много', async () => {
  const all = Array.from({ length: 700 }, (_, i) => msg(i + 1, -20 + i * 0.1, `пост ${i}`))
  const posts = await dayPosts(history(all), day)
  const want = all.filter(m => m.date >= start && m.date < end)
  assert.deepEqual(posts.map(p => p[0].id), want.map(m => m.id))
  assert.equal(posts.length, 240)
})

test('альбом остаётся одним постом, служебные пропускаются', async () => {
  const all = [msg(1, 1, 'подпись', 'photo', 7n), msg(2, 1, '', 'photo', 7n), { ...msg(3, 2), isService: true }, msg(4, 3, 'текст')]
  assert.deepEqual((await dayPosts(history(all), day)).map(p => p.map(m => m.id)), [[1, 2], [4]])
})

test('текст файла: порядок, ссылки, метки, реклама, дубли', () => {
  const r = renderGroup([
    { ch: 'b', post: [msg(9, 5, 'Новость  дня')] },
    { ch: 'a', post: [msg(1, 1, 'новость дня', 'photo'), msg(2, 1, '', 'video')] },
    { ch: 'a', post: [msg(3, 6, 'Промокод внутри')] },
    { ch: 'a', post: [msg(4, 7)] },
    { ch: 'a', post: [msg(5, 8, '', 'video')] },
  ])
  assert.equal(r.text, '## a | 28.12 01:00\nhttps://t.me/a/1\n[фото: 1, есть видео]\n\nновость дня\n\n' +
    '## a | 28.12 08:00\nhttps://t.me/a/5\n[есть видео]\n\n\n\n')
  assert.deepEqual([r.count, r.ads], [2, 1])
})

test('список каналов: строки, ссылки, config.json без ключей', () => {
  const groups = parseGroups('[за]\n@channel_one\nhttps://t.me/channel_two/12\nCHANNEL_ONE\n[против]\nchannel_three')
  assert.deepEqual(groups, { за: ['channel_one', 'channel_two'], против: ['channel_three'] })
  assert.deepEqual(parseGroups(formatGroups(groups)), groups)
  const cfg = JSON.stringify({ api_hash: 'секрет', meme_channels: ['memes'], news_groups: { x: ['abcd'] } })
  assert.deepEqual(parseGroups(cfg), { x: ['abcd'] })
  assert.deepEqual(parseGroups('"news_groups": {"x": ["abcd"]},'), { x: ['abcd'] })
  assert.throws(() => parseGroups('плохое-имя'))
  assert.throws(() => parseGroups(''))
})

test('pool держит не больше 4 задач и сохраняет порядок', async () => {
  let now = 0, max = 0
  const out = await pool(Array.from({ length: 10 }, (_, i) => async () => {
    max = Math.max(max, ++now); await new Promise(r => setTimeout(r, 5)); now--; return i
  }), 4)
  assert.equal(max, 4)
  assert.deepEqual(out, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
})
