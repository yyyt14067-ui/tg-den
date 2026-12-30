import {
  byTime, dayBounds, dayPosts, disorder, formatGroups, forwardQueue, isoDay, mediaKeys, mediaKind, mediaSince, parseGroups, parseList, parseTarget,
  planMemes, pool, renderGroup,
} from './core.js'
import { connect } from './telegram.js'
import * as vault from './vault.js'

const $ = id => document.getElementById(id)
const MONTHS = 'Январь Февраль Март Апрель Май Июнь Июль Август Сентябрь Октябрь Ноябрь Декабрь'.split(' ')
const LOCK_AFTER = 30 * 60_000
const ACTIONS = { news: 'Выгрузить', memes: 'Переслать мемы', delete: 'Удалить мемы' }
const sleep = ms => new Promise(done => setTimeout(done, ms))

let box = null // открытое хранилище
let tg = null
let busy = false
let waits = 0 // сколько раз Telegram просил подождать
let waitUntil = 0
let stage = '' // что делаем сейчас, для строки состояния
let replyAt = 0 // когда Telegram ответил последний раз
let stop = () => {}
let selected = new Date()
let shown = new Date(selected.getFullYear(), selected.getMonth(), 1)

const ERRORS = {
  PHONE_NUMBER_INVALID: 'Неверный номер. Нужен формат +380…',
  PHONE_CODE_INVALID: 'Неверный код',
  PHONE_CODE_EXPIRED: 'Код устарел, запроси новый',
  PASSWORD_HASH_INVALID: 'Неверный облачный пароль',
  API_ID_INVALID: 'Неверный api_id или api_hash',
  AUTH_KEY_UNREGISTERED: 'Сеанс завершён в Telegram. Нажми «Выйти и стереть всё» и войди снова',
  SESSION_REVOKED: 'Сеанс завершён в Telegram. Нажми «Выйти и стереть всё» и войди снова',
  USERNAME_NOT_OCCUPIED: 'такого канала нет',
  USERNAME_INVALID: 'неверное имя канала',
  CHANNEL_PRIVATE: 'канал закрыт для тебя',
  CHAT_FORWARDS_RESTRICTED: 'канал запрещает пересылку, пропускаю',
  CHAT_WRITE_FORBIDDEN: 'нет права писать в свой канал',
  CHAT_ADMIN_REQUIRED: 'в своём канале нужны права администратора',
  MESSAGE_DELETE_FORBIDDEN: 'нет права удалять в своём канале',
  INVITE_HASH_EXPIRED: 'ссылка на свой канал больше не действует',
}
const flood = e => (/^FLOOD_WAIT/.test(e?.text ?? '') ? e.seconds ?? Number(String(e.text).split('_').pop()) : 0)
function explainFlood(seconds) {
  const until = new Date(Date.now() + seconds * 1000).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' })
  return `Telegram просит не слать запросы ${Math.ceil(seconds / 60)} мин. Попробуй после ${until}`
}
const explain = e => flood(e) ? explainFlood(flood(e)) : ERRORS[e?.text] ?? e?.text ?? e?.message ?? String(e)

function screen(name) {
  for (const s of document.querySelectorAll('main > section')) s.hidden = s.id !== name
  $('error').textContent = ''
}

// Отправка формы: блокирует кнопку и показывает ошибку на экране
function onSubmit(id, handler) {
  $(id).addEventListener('submit', async event => {
    event.preventDefault()
    const button = event.target.querySelector('button[type=submit]')
    if (button.disabled) return
    button.disabled = true
    $('error').textContent = ''
    try { await handler() } catch (e) { $('error').textContent = explain(e) }
    button.disabled = false
  })
}

function log(line) {
  const p = document.createElement('p')
  p.textContent = line
  $('log').append(p)
  p.scrollIntoView({ block: 'nearest' })
}

const orSilent = (promise, seconds) => Promise.race([promise, new Promise((_, no) =>
  setTimeout(() => no(new Error('Telegram не отвечает. Проверь интернет или VPN')), seconds * 1000))])

const open = () => connect({
  apiId: box.data.apiId, apiHash: box.data.apiHash,
  onWait: s => { waits++; waitUntil = Date.now() + s * 1000; log(`Telegram просит подождать ${s} с, жду…`) },
})

// ---------- вход ----------
let login = {}

onSubmit('create-form', async () => {
  const password = $('new-password').value
  if (password.length < 10) throw new Error('Пароль должен быть не короче 10 символов')
  if (password !== $('new-password2').value) throw new Error('Пароли не совпадают')
  box = await vault.create(password)
  $('create-form').reset()
  screen('keys')
})

onSubmit('unlock-form', async () => {
  box = await vault.open($('password').value)
  $('unlock-form').reset()
  tg = open()
  await tg.restore(box.data.session)
  showMain()
})

onSubmit('keys-form', async () => {
  const apiId = Number($('api-id').value.trim())
  const apiHash = $('api-hash').value.trim()
  if (!Number.isInteger(apiId) || apiId <= 0) throw new Error('api_id должен быть числом')
  if (!/^[0-9a-f]{32}$/i.test(apiHash)) throw new Error('api_hash должен состоять из 32 символов 0-9 и a-f')
  Object.assign(box.data, { apiId, apiHash })
  await tg?.close()
  tg = open()
  login.phone = $('phone').value.trim()
  const sent = await orSilent(tg.sendCode(login.phone), 40)
  if (!sent.phoneCodeHash) return finishLogin() // уже вошли
  login.hash = sent.phoneCodeHash
  $('code-hint').textContent = sent.type === 'app'
    ? 'Код пришёл в приложение Telegram.' : 'Код отправлен другим способом: проверь SMS, звонок или почту.'
  screen('code')
})

onSubmit('code-form', async () => {
  try {
    await tg.signIn(login.phone, login.hash, $('login-code').value.replace(/\D/g, ''))
  } catch (e) {
    if (e?.text === 'SESSION_PASSWORD_NEEDED') return screen('cloud')
    throw e
  }
  await finishLogin()
})

onSubmit('cloud-form', async () => {
  await tg.checkPassword($('cloud-password').value)
  await finishLogin()
})

async function finishLogin() {
  box.data.session = await tg.session()
  box.data.groups ??= {}
  box.data.peers ??= {}
  await box.save()
  login = {}
  for (const id of ['keys-form', 'code-form', 'cloud-form']) $(id).reset()
  showMain()
}

// ---------- каналы ----------
function showMain() {
  const { groups, memes = [] } = box.data
  if (!Object.keys(groups).length && !memes.length) return showChannels()
  screen('main')
  draw()
}

function showChannels() {
  $('groups').value = formatGroups(box.data.groups)
  $('memes').value = (box.data.memes ?? []).join('\n')
  $('target').value = box.data.target ?? ''
  screen('channels')
}

onSubmit('channels-form', async () => {
  const groups = parseGroups($('groups').value)
  const memes = parseList($('memes').value)
  const target = parseTarget($('target').value)
  if (!Object.keys(groups).length && !memes.length) throw new Error('Добавь хотя бы один канал')
  if (memes.length && !target) throw new Error('Укажи свой канал, куда пересылать мемы')
  if (memes.some(ch => ch.toLowerCase() === target.toLowerCase())) throw new Error('Свой канал не может быть и источником мемов')
  Object.assign(box.data, { groups, memes, target })
  await box.save()
  showMain()
})

// ---------- календарь ----------
// Режим читается с экрана: браузер может восстановить выбор после обновления страницы
const currentMode = () => document.querySelector('[name=mode]:checked').value

function draw() {
  const today = new Date()
  $('month').textContent = `${MONTHS[shown.getMonth()]} ${shown.getFullYear()}`
  $('next').disabled = shown.getFullYear() === today.getFullYear() && shown.getMonth() === today.getMonth()
  const skip = (shown.getDay() + 6) % 7
  const count = new Date(shown.getFullYear(), shown.getMonth() + 1, 0).getDate()
  $('days').replaceChildren(...Array.from({ length: count }, (_, i) => {
    const day = new Date(shown.getFullYear(), shown.getMonth(), i + 1)
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = i + 1
    if (!i) b.style.gridColumnStart = skip + 1
    b.disabled = day > today
    b.setAttribute('aria-pressed', isoDay(day) === isoDay(selected))
    if (isoDay(day) === isoDay(today)) b.className = 'today'
    b.onclick = () => { selected = day; draw() }
    return b
  }))
  $('order').hidden = currentMode() !== 'memes'
  $('run').textContent = `${ACTIONS[currentMode()]} за ${selected.toLocaleDateString('ru', { day: 'numeric', month: 'long' })}`
}
function shift(n) {
  shown = new Date(shown.getFullYear(), shown.getMonth() + n, 1)
  draw()
}

// ---------- выгрузка ----------
// Каждая задача держится за своё соединение tg: после «Стоп» оно закрыто, и старая задача не продолжится
async function readChannel(tg, name, day) {
  const cache = box.data.peers
  const read = async () => {
    const peer = await tg.channel(name, cache)
    return dayPosts(params => tg.history(peer, params).then(replied), day)
  }
  try { return await read() } catch (e) {
    if (e?.text !== 'CHANNEL_INVALID' || !cache[name]) throw e
    delete cache[name] // запомненный адрес устарел
    return read()
  }
}

// Строка состояния: видно, чего ждём. Если Telegram молчит минуту без просьбы подождать, прекращаем.
const SILENCE = 60_000
async function watched(work) {
  waitUntil = 0
  replyAt = Date.now()
  let timer
  const halt = new Promise((_, no) => {
    stop = () => no(new Error('остановлено'))
    timer = setInterval(() => {
      const now = Date.now()
      const left = Math.ceil((waitUntil - now) / 1000)
      if (left > 0) replyAt = now
      const silent = Math.round((now - replyAt) / 1000)
      $('status').textContent = left > 0 ? `${stage}. Telegram попросил паузу, осталось ${left} с`
        : stage + (silent > 2 ? `. Жду ответа ${silent} с` : '')
      if (now - replyAt > SILENCE) no(new Error('Telegram не отвечает уже минуту. Проверь интернет или VPN'))
    }, 500)
  })
  try { return await Promise.race([work(), halt]) } catch (e) {
    // Обрываем соединение, чтобы недоделанные запросы не выполнились потом сами
    tg.close().catch(() => {})
    tg = open()
    await tg.restore(box.data.session)
    throw e
  } finally {
    clearInterval(timer)
    $('status').textContent = ''
  }
}
const replied = value => { replyAt = Date.now(); return value }

// Читает каналы по 4 сразу. Канал с ошибкой не мешает остальным.
async function readAll(tg, names, day, describe) {
  stage = 'Читаю каналы'
  $('progress').max = names.length
  $('progress').value = 0
  $('progress').hidden = false
  let failed = 0
  const parts = await pool(names.map(ch => async () => {
    let posts = []
    try {
      posts = await readChannel(tg, ch, day)
      log(`${ch}: ${describe(posts)}`)
    } catch (e) {
      if (tg.closed) throw e
      failed++
      log(`${ch}: ОШИБКА ${explain(e)}`)
    }
    $('progress').value++
    return { ch, posts }
  }), 4)
  return { parts, failed }
}

function countMemes(posts) {
  const kinds = posts.flat().map(mediaKind)
  const n = kind => kinds.filter(k => k === kind).length
  return `мемов ${posts.filter(p => p.some(mediaKind)).length} (фото ${n('photo')}, видео ${n('video')})`
}

async function exportNews(tg, day) {
  const { groups } = box.data
  if (!Object.keys(groups).length) throw new Error('сначала добавь каналы новостей: кнопка «Каналы»')
  const names = [...new Set(Object.values(groups).flat())]
  const { parts, failed } = await readAll(tg, names, day, posts => `постов ${posts.length}`)
  const sections = [], info = []
  for (const [g, list] of Object.entries(groups)) {
    const items = parts.filter(p => list.includes(p.ch)).flatMap(({ ch, posts }) => posts.map(post => ({ ch, post })))
    const { text, count, ads } = renderGroup(items)
    if (count) sections.push(`# ${g} (постов: ${count})\n\n${text}`)
    info.push(`${g}: ${count}` + (ads ? `, рекламы пропущено ${ads}` : ''))
  }
  showFile(info, sections.length ? { name: `Новости_${isoDay(day)}.txt`, text: sections.join('\n') } : null)
  return failed
}

// Мемы источников за день и то, что уже лежит в своём канале
async function memesOf(tg, day) {
  const { memes = [], target, peers } = box.data
  if (!memes.length || !target) throw new Error('сначала добавь каналы мемов и свой канал: кнопка «Каналы»')
  stage = 'Открываю твой канал'
  const own = await tg.target(target, peers).then(replied)
  const { parts, failed } = await readAll(tg, memes, day, countMemes)
  stage = 'Смотрю твой канал'
  log('Смотрю, что уже есть в твоём канале…')
  // пересланное не может быть старше начала этого дня
  const have = await mediaSince(params => tg.history(own, params).then(replied), dayBounds(day)[0])
  return { own, parts, have, failed }
}

async function forwardMemes(tg, day) {
  let { own, parts, have, failed } = await memesOf(tg, day)
  const timeline = $('order').querySelector(':checked').value === 'time'
  const { plan, repeats, ads } = planMemes(timeline ? byTime(parts) : parts, have.map(x => x.key))
  const queue = forwardQueue(plan)
  $('progress').max = Math.max(1, queue.length)
  $('progress').value = 0
  log(`Запросов к Telegram: ${queue.length}`)
  const began = Date.now()
  const blocked = new Set()
  const newIds = []
  const waitsBefore = waits
  let sent = 0, asked = 0
  for (const { ch, ids, posts } of queue) {
    $('progress').value++
    stage = `Пересылаю ${$('progress').value} из ${queue.length}`
    if (blocked.has(ch)) continue
    // Строго по одному: иначе после просьбы подождать следующие запросы обгоняют отложенный
    try {
      newIds.push(...replied(await tg.forward(await tg.channel(ch, box.data.peers), own, ids)))
    } catch (e) {
      if (tg.closed) throw e
      if (e?.text !== 'CHAT_FORWARDS_RESTRICTED') {
        log(`Успел переслать ${sent}. Запусти этот день ещё раз, дойдёт только остаток`)
        throw e
      }
      failed++
      blocked.add(ch)
      log(`${ch}: ${explain(e)}`)
      continue
    }
    sent += posts
    asked += ids.length
    if (!timeline) log(`${ch}: переслано ${posts}`)
    // Без пауз, пока Telegram не попросит. После каждой просьбы идём чуть медленнее
    const gap = Math.min(600, (waits - waitsBefore) * 150)
    if (gap) await sleep(gap)
  }
  if (newIds.length < asked) log(`Telegram принял ${newIds.length} из ${asked} фото и видео`)
  if (timeline && newIds.length) {
    const breaks = disorder(newIds)
    log(breaks ? `Порядок сбился, мест: ${breaks}` : 'Порядок по времени верный')
  }
  log(`Пересылка заняла ${((Date.now() - began) / 1000).toFixed(1)} с`)
  log(`Переслано ${sent}, уже было ${repeats}, рекламы пропущено ${ads}`)
  return failed
}

async function deleteMemes(tg, day) {
  const { own, parts, have, failed } = await memesOf(tg, day)
  const wanted = new Set(parts.flatMap(p => p.posts.flatMap(mediaKeys)))
  const ids = have.filter(x => wanted.has(x.key)).map(x => x.id)
  if (!ids.length) log('В твоём канале нет мемов за этот день')
  else if (replied(confirm(`Удалить из твоего канала сообщений: ${ids.length}? Отменить нельзя.`))) {
    stage = 'Удаляю'
    for (let i = 0; i < ids.length; i += 100) replied(await tg.remove(own, ids.slice(i, i + 100)))
    log(`Удалено сообщений: ${ids.length}`)
  } else log('Ничего не удалено')
  return failed
}

async function run() {
  if (busy) return
  busy = true
  setBusy(true)
  $('log').replaceChildren()
  $('results').replaceChildren()
  const day = selected
  const wake = await navigator.wakeLock?.request('screen').catch(() => null) // не гасить экран
  try {
    const before = Object.keys(box.data.peers).length
    const action = { news: exportNews, memes: forwardMemes, delete: deleteMemes }[currentMode()]
    const failed = await watched(() => action(tg, day))
    if (Object.keys(box.data.peers).length !== before) await box.save()
    log(failed ? `Готово, но каналов с ошибкой: ${failed}` : 'Готово')
  } catch (e) {
    log(`ОШИБКА ${explain(e)}`)
  } finally {
    wake?.release().catch(() => {})
    busy = false
    setBusy(false)
  }
}

function setBusy(on) {
  for (const id of ['run', 'to-channels', 'logout', 'modes', 'order']) $(id).disabled = on
  $('stop').hidden = !on
}

function showFile(lines, file) {
  const el = document.createElement('article')
  const head = document.createElement('h3')
  head.textContent = file ? file.name : 'Новостей за этот день нет'
  el.append(head, ...lines.map(line => {
    const p = document.createElement('p')
    p.textContent = line
    return p
  }))
  if (file) {
    const row = document.createElement('div')
    row.className = 'row'
    const button = (label, action) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.textContent = label
      b.onclick = async () => {
        try { await action(b) } catch (e) { if (e.name !== 'AbortError') log(`ОШИБКА ${explain(e)}`) }
      }
      row.append(b)
    }
    if (navigator.share) button('Поделиться', () => share(file))
    button('Скачать', () => download(file))
    button('Копировать', async b => {
      await navigator.clipboard.writeText(file.text)
      b.textContent = 'Скопировано'
      setTimeout(() => { b.textContent = 'Копировать' }, 1500)
    })
    el.append(row)
  }
  $('results').append(el)
}

async function share(file) {
  // Только .txt: файлы .md Chrome отклоняет с ошибкой Permission denied
  const data = { files: [new File([file.text], file.name, { type: 'text/plain' })] }
  try {
    if (!navigator.canShare?.(data)) throw new DOMException('', 'NotAllowedError')
    await navigator.share(data)
  } catch (e) {
    if (e.name !== 'NotAllowedError') throw e
    download(file)
    log('Браузер не дал поделиться, поэтому файл скачан')
  }
}

function download(file) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([file.text], { type: 'text/plain' }))
  a.download = file.name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
}

// ---------- выход и блокировка ----------
async function logout() {
  if (!confirm('Завершить сеанс в Telegram и стереть всё из этого браузера?')) return
  let ended = false
  try {
    await orSilent(tg.logOut(), 10)
    ended = true
  } catch {}
  vault.wipe()
  if (!ended) alert('Данные стёрты, но Telegram не ответил. Заверши сеанс «TG за день (браузер)» вручную: Настройки → Устройства.')
  location.reload()
}

let hiddenAt = 0
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now()
  else if (box && !busy && Date.now() - hiddenAt > LOCK_AFTER) location.reload() // снова спросит пароль
})

$('prev').onclick = () => shift(-1)
$('next').onclick = () => shift(1)
$('run').onclick = run
$('modes').onchange = draw
$('stop').onclick = () => stop()
$('to-channels').onclick = showChannels
$('lock').onclick = () => location.reload()
$('logout').onclick = logout
$('forgot').onclick = () => {
  if (!confirm('Стереть сохранённые данные? Потом заверши старый сеанс «TG за день (браузер)» в Telegram: Настройки → Устройства.')) return
  vault.wipe()
  location.reload()
}

// Браузер до 10 минут держит старую страницу. Сверяемся с сайтом и, если вышла новая версия, открываем её.
const version = new URL(import.meta.url).searchParams.get('v') ?? ''
$('version').textContent = version && `Версия ${version.slice(0, 6)}`
async function update() {
  const html = await (await fetch('./', { cache: 'no-store' })).text()
  const fresh = html.match(/app\.js\?v=([0-9a-f]+)/)?.[1]
  if (fresh && version && fresh !== version && !box && new URL(location).searchParams.get('v') !== fresh) location.replace(`./?v=${fresh}`)
}
update().catch(() => {}) // без интернета работаем с тем, что есть

if (window.top !== window.self) document.body.textContent = 'Страница не работает внутри чужого сайта.'
else if (!window.crypto?.subtle) $('error').textContent = 'Открой страницу по https.'
else screen(vault.exists() ? 'unlock' : 'create')
