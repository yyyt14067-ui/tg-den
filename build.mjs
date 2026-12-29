// Собирает сайт в docs/. Запуск: npm run build
import { build } from 'esbuild'
import { cpSync, rmSync, writeFileSync } from 'node:fs'

const out = process.env.OUT ?? 'docs'
rmSync(out, { recursive: true, force: true })
cpSync('static', out, { recursive: true })
for (const f of ['mtcute.wasm', 'mtcute-simd.wasm']) cpSync(`node_modules/@mtcute/wasm/${f}`, `${out}/${f}`)
writeFileSync(`${out}/.nojekyll`, '')
await build({
  entryPoints: ['src/app.js'], outfile: `${out}/app.js`,
  bundle: true, minify: true, format: 'esm', target: 'es2022', legalComments: 'eof',
})
