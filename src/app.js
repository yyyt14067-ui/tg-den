import { dayPosts, formatGroups, isoDay, parseGroups, pool, renderGroup } from './core.js'
import { connect } from './telegram.js'
import * as vault from './vault.js'

const $ = id => document.getElementById(id)
const MONTHS = 'Январь Февраль Март Апрель Май Июнь Июль Август Сентябрь Октябрь Ноябрь Декабрь'.split(' ')
const LOCK_AFTER = 30 * 60_000

let box = null // открытое хранилище
let tg = null
let busy = false
let files = []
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
}
const explain = e => ERRORS[e?.text] ?? e?.text ?? e?.message ?? String(e)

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
  onWait: s => log(`Telegram просит подождать ${s} с, жду…`),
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
  if (!Object.keys(box.data.groups).length) return showChannels()
  screen('main')
  draw()
}

function showChannels() {
  $('groups').value = formatGroups(box.data.groups)
  screen('channels')
}

onSubmit('channels-form', async () => {
  box.data.groups = parseGroups($('groups').value)
  await box.save()
  showMain()
})

// ---------- календарь ----------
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
  $('run').textContent = `Выгрузить за ${selected.toLocaleDateString('ru', { day: 'numeric', month: 'long' })}`
}
function shift(n) {
  shown = new Date(shown.getFullYear(), shown.getMonth() + n, 1)
  draw()
}

// ---------- выгрузка ----------
async function readChannel(name, day) {
  const cache = box.data.peers
  const read = async () => {
    const peer = await tg.channel(name, cache)
    return dayPosts(params => tg.history(peer, params), day)
  }
  try { return await read() } catch (e) {
    if (e?.text !== 'CHANNEL_INVALID' || !cache[name]) throw e
    delete cache[name] // запомненный адрес устарел
    return read()
  }
}

async function run() {
  if (busy) return
  busy = true
  $('run').disabled = $('to-channels').disabled = $('logout').disabled = true
  $('log').replaceChildren()
  $('results').replaceChildren()
  $('share-all').hidden = true
  files = []
  const day = selected
  const hint = setTimeout(() => {
    if (!$('progress').value) log('Telegram пока не отвечает. Проверь интернет, я продолжаю пробовать…')
  }, 20_000)
  const wake = await navigator.wakeLock?.request('screen').catch(() => null) // не гасить экран
  try {
    const { groups, peers } = box.data
    const before = Object.keys(peers).length
    const pairs = Object.entries(groups).flatMap(([g, list]) => list.map(ch => ({ g, ch })))
    $('progress').max = pairs.length
    $('progress').value = 0
    $('progress').hidden = false
    let failed = 0
    const parts = await pool(pairs.map(({ g, ch }) => async () => {
      let posts = []
      try {
        posts = await readChannel(ch, day)
        log(`${ch}: постов ${posts.length}`)
      } catch (e) {
        failed++
        log(`${ch}: ОШИБКА ${explain(e)}`)
      }
      $('progress').value++
      return posts.map(post => ({ g, ch, post }))
    }), 4)
    if (Object.keys(peers).length !== before) await box.save()
    const all = parts.flat()
    for (const g of Object.keys(groups)) {
      const { text, count, ads } = renderGroup(all.filter(x => x.g === g))
      const name = `${g.replace(/[^\p{L}\p{N}_-]+/gu, '_')}_${isoDay(day)}`
      if (count) files.push({ name, text })
      card(g, count, ads, count ? files.at(-1) : null)
    }
    $('share-all').hidden = files.length < 2 || !navigator.share
    log(failed ? `Готово, но каналов с ошибкой: ${failed}` : 'Готово')
  } catch (e) {
    log(`ОШИБКА ${explain(e)}`)
  } finally {
    clearTimeout(hint)
    wake?.release().catch(() => {})
    busy = false
    $('run').disabled = $('to-channels').disabled = $('logout').disabled = false
  }
}

function card(title, count, ads, file) {
  const el = document.createElement('article')
  const head = document.createElement('h3')
  head.textContent = title
  const info = document.createElement('p')
  info.textContent = `Постов: ${count}` + (ads ? `, рекламы пропущено: ${ads}` : '')
  el.append(head, info)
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
    if (navigator.share) button('Поделиться', () => share([file]))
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

async function share(list) {
  // .md принимают не все браузеры, .txt принимают почти все
  for (const [ext, type] of [['md', 'text/markdown'], ['txt', 'text/plain']]) {
    const data = { files: list.map(f => new File([f.text], `${f.name}.${ext}`, { type })) }
    if (navigator.canShare?.(data)) return navigator.share(data)
  }
  throw new Error('этот браузер не умеет делиться файлами, нажми «Скачать»')
}

function download(file) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([file.text], { type: 'text/markdown' }))
  a.download = `${file.name}.md`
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
$('share-all').onclick = () => share(files).catch(e => { if (e.name !== 'AbortError') log(`ОШИБКА ${explain(e)}`) })
$('to-channels').onclick = showChannels
$('lock').onclick = () => location.reload()
$('logout').onclick = logout
$('forgot').onclick = () => {
  if (!confirm('Стереть сохранённые данные? Потом заверши старый сеанс «TG за день (браузер)» в Telegram: Настройки → Устройства.')) return
  vault.wipe()
  location.reload()
}

if (window.top !== window.self) document.body.textContent = 'Страница не работает внутри чужого сайта.'
else if (!window.crypto?.subtle) $('error').textContent = 'Открой страницу по https.'
else screen(vault.exists() ? 'unlock' : 'create')
