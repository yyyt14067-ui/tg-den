// Собирает сайт в docs/. Запуск: npm run build
import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

const out = process.env.OUT ?? 'docs'
rmSync(out, { recursive: true, force: true })
cpSync('static', out, { recursive: true })
for (const f of ['mtcute.wasm', 'mtcute-simd.wasm']) cpSync(`node_modules/@mtcute/wasm/${f}`, `${out}/${f}`)
writeFileSync(`${out}/.nojekyll`, '')
await build({
  entryPoints: ['src/app.js'], outfile: `${out}/app.js`,
  bundle: true, minify: true, format: 'esm', target: 'es2022', legalComments: 'eof',
})

// Метка версии в адресах, чтобы браузер не смешал новую страницу со старыми файлами из кэша
let html = readFileSync(`${out}/index.html`, 'utf8')
for (const f of ['app.js', 'style.css']) {
  const hash = createHash('sha256').update(readFileSync(`${out}/${f}`)).digest('hex').slice(0, 10)
  html = html.replace(`"${f}"`, `"${f}?v=${hash}"`)
}
writeFileSync(`${out}/index.html`, html)
