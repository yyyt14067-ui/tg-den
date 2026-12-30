// Единственный файл, который общается с Telegram.
import { MemoryStorage, TelegramClient, networkMiddlewares } from '@mtcute/web'
import Long from 'long'

const randomLong = () => {
  const [low, high] = crypto.getRandomValues(new Int32Array(2))
  return new Long(low, high)
}

export function connect({ apiId, apiHash, onWait }) {
  const client = new TelegramClient({
    apiId, apiHash,
    storage: new MemoryStorage(), // сессия на диск сама не пишется, её шифрует vault.js
    disableUpdates: true,
    logLevel: 1, // только ошибки
    initConnectionOptions: { deviceModel: 'TG за день (браузер)' },
    network: { middlewares: networkMiddlewares.basic({
      floodWaiter: { maxWait: 600_000, onBeforeWait: (_, seconds) => onWait(seconds) },
    }) },
  })

  return {
    restore: session => client.importSession(session, true),
    session: () => client.exportSession(),
    sendCode: phone => client.sendCode({ phone }),
    signIn: (phone, phoneCodeHash, phoneCode) => client.signIn({ phone, phoneCodeHash, phoneCode }),
    checkPassword: password => client.checkPassword(password),
    logOut: () => client.logOut(),
    close: () => client.destroy(),

    // Адрес канала запоминается, чтобы не искать его каждый раз: поиск Telegram ограничивает строже всего
    async channel(name, cache) {
      const saved = cache[name]
      if (saved) return { _: 'inputPeerChannel', channelId: saved[0], accessHash: Long.fromString(saved[1]) }
      const peer = await client.resolvePeer(name)
      if (peer._ !== 'inputPeerChannel') throw new Error('это не канал')
      cache[name] = [peer.channelId, peer.accessHash.toString()]
      return peer
    },
    // Свой канал для мемов: по ссылке-приглашению или имени
    async target(name, cache) {
      if (!name.includes('/+')) return this.channel(name, cache)
      if (!cache[name]) {
        const { inputPeer } = await client.getChat(name)
        if (inputPeer._ !== 'inputPeerChannel') throw new Error('свой канал: это не канал')
        cache[name] = [inputPeer.channelId, inputPeer.accessHash.toString()]
      }
      return this.channel(name, cache)
    },
    // chainId: Telegram выполняет такие запросы строго по очереди, поэтому ответа можно не ждать.
    // Возвращает номера новых сообщений.
    async forward(from, to, ids) {
      const res = await client.call({
        _: 'messages.forwardMessages', fromPeer: from, toPeer: to, id: ids, randomId: ids.map(randomLong),
      }, { chainId: 'forward' })
      return (res.updates ?? []).filter(u => u._ === 'updateNewChannelMessage').map(u => u.message.id)
    },
    remove: (peer, ids) => client.deleteMessagesById(peer, ids),
    history: (peer, params) => client.getHistory(peer, params),
  }
}
