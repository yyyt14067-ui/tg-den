// Хранилище: всё, что нужно запомнить, лежит в браузере одной зашифрованной записью.
// Ключ получается из пароля (PBKDF2-SHA256, 600 000 повторов), шифр AES-256-GCM.
// Пароль нигде не сохраняется.
const NAME = 'tg-den.vault'
const ROUNDS = 600_000
const b64 = bytes => btoa(Array.from(new Uint8Array(bytes), b => String.fromCharCode(b)).join(''))
const unb64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0))

async function derive(password, salt) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ROUNDS }, base,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}

export const exists = () => localStorage.getItem(NAME) !== null
export const wipe = () => localStorage.removeItem(NAME)

function opened(key, salt, data) {
  return {
    data,
    async save() {
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const box = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(data)))
      localStorage.setItem(NAME, JSON.stringify({ v: 1, salt: b64(salt), iv: b64(iv), box: b64(box) }))
    },
  }
}

export async function create(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  return opened(await derive(password, salt), salt, {})
}

export async function open(password) {
  const { salt, iv, box } = JSON.parse(localStorage.getItem(NAME))
  const key = await derive(password, unb64(salt))
  let plain
  try { plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, key, unb64(box)) }
  catch { throw new Error('Неверный пароль') }
  return opened(key, unb64(salt), JSON.parse(new TextDecoder().decode(plain)))
}
