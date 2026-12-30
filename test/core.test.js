import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Document, Photo, Video } from '@mtcute/core'
import {
  batches, byTime, dayBounds, dayPosts, disorder, formatGroups, forwardQueue, mediaKeys, mediaSince, parseGroups, parseList, parseTarget, planMemes, pool, renderGroup,
} from '../src/core.js'

const day = new Date(2026, 11, 28)
const [start, end] = dayBounds(day)
const msg = (id, hours, text = '', type = null, album = null) =>
  ({ id, date: new Date(+start + hours * 3600e3), text, media: type && { type }, groupedId: album, isService: false })

// Поддельный канал: отдаёт страницы от новых к старым, как Telegram
const history = all => async ({ limit, offset }) => {
  const list = all.filter(m => (!offset || (offset.id ? m.id < offset.id : m.date < offset.date * 1000))).sort((a, b) => b.id - a.id)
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
  assert.deepEqual(parseGroups('[пусто]\n'), {})
  assert.deepEqual(parseList('["memes_a", "memes_b",\n"Memes_A"],'), ['memes_a', 'memes_b'])
  assert.equal(parseTarget('"https://t.me/+Ab-c_1",'), 'https://t.me/+Ab-c_1')
  assert.equal(parseTarget('@my_channel'), 'my_channel')
})

test('pool держит не больше 4 задач и сохраняет порядок', async () => {
  let now = 0, max = 0
  const out = await pool(Array.from({ length: 10 }, (_, i) => async () => {
    max = Math.max(max, ++now); await new Promise(r => setTimeout(r, 5)); now--; return i
  }), 4)
  assert.equal(max, 4)
  assert.deepEqual(out, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
})

const meme = (id, key, text = '', type = 'photo') => ({ ...msg(id, 1, text, type), media: { type, raw: { id: key } } })

test('мемы: повторы, реклама и посты без медиа не пересылаются', () => {
  const { plan, repeats, ads } = planMemes([
    { ch: 'a', posts: [[meme(1, 10), meme(2, 11)], [msg(3, 1, 'текст')], [meme(4, 12, 'erid: 1')], [meme(5, 13, 't.me/+x')], [meme(6, 14, '', 'sticker')]] },
    { ch: 'b', posts: [[meme(1, 10)], [meme(2, 99)], [meme(3, 20, '', 'video')]] },
  ], ['99'])
  assert.deepEqual(plan.map(p => p.posts.map(x => x.map(m => m.id))), [[[1, 2], [5]], [[3]]])
  assert.deepEqual([repeats, ads], [2, 1])
})

test('пачки не больше 100 и не рвут альбомы', () => {
  const posts = [60, 40, 3].map(n => Array.from({ length: n }, (_, i) => ({ id: i })))
  assert.deepEqual(batches(posts).map(b => [b.ids.length, b.posts]), [[100, 2], [3, 1]])
})

test('свой канал читается до начала дня включительно', async () => {
  const all = Array.from({ length: 250 }, (_, i) => ({ ...meme(i + 1, i + 1), date: new Date(+start + (i - 20) * 60e3) }))
  const found = await mediaSince(history(all), start)
  assert.equal(found.length, 230)
  assert.equal(Math.min(...found.map(x => x.id)), 21)
})

test('пересылка по времени: каналы чередуются, соседние посты идут вместе', () => {
  const at = (id, key, hour) => [{ ...meme(id, key), date: new Date(+start + hour * 3600e3) }]
  const parts = [{ ch: 'a', posts: [at(1, 1, 1), at(2, 2, 2), at(3, 3, 5)] }, { ch: 'b', posts: [at(7, 4, 3), at(8, 1, 4)] }]
  assert.deepEqual(forwardQueue(planMemes(byTime(parts), []).plan),
    [{ ch: 'a', ids: [1, 2], posts: 2 }, { ch: 'b', ids: [7], posts: 1 }, { ch: 'a', ids: [3], posts: 1 }])
  assert.deepEqual(forwardQueue(planMemes(parts, []).plan),
    [{ ch: 'a', ids: [1, 2, 3], posts: 3 }, { ch: 'b', ids: [7], posts: 1 }])
})

test('сбой порядка заметен', () => {
  assert.equal(disorder([1, 2, 5, 9]), 0)
  assert.equal(disorder([1, 5, 2, 9, 3]), 2)
})

test('у настоящих фото и видео библиотеки номера разные', () => {
  const attr = { _: 'documentAttributeVideo', duration: 1, w: 1, h: 1 }
  const video = id => new Video({ _: 'document', id, mimeType: 'video/mp4', attributes: [attr] }, attr)
  const photo = id => new Photo({ _: 'photo', id, sizes: [{ _: 'photoSize', type: 'x', w: 1, h: 1, size: 1 }] })
  const post = [video(1), video(2), photo(3)].map(media => ({ media }))
  assert.deepEqual(mediaKeys(post), ['1', '2', '3'])
  const file = (id, mimeType) => ({ media: new Document({ _: 'document', id, mimeType, attributes: [] }) })
  assert.deepEqual(mediaKeys([file(4, 'video/mp4'), file(5, 'application/pdf'), file(6, 'image/png')]), ['4', '6'])
  assert.throws(() => mediaKeys([{ media: { type: 'video' } }]))
})
