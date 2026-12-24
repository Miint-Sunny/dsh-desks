/** 生成整包的 lib/client.js。四个台的网页由 build-packs.mjs 生成，拼法一样（client-bundle.mjs）。 */
import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { CLIENT_ORDER, bundleClient } from './client-bundle.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const output = bundleClient({
  id: '@miint-sunny/dsh-workbench',
  note: 'dsh-workbench 的浏览器端：由 scripts/build-client.mjs 从 src/client 生成，不要手改。',
  parts: CLIENT_ORDER.map(file => [file, readFileSync(join(root, file), 'utf8')]),
})
const target = join(root, 'lib/client.js')
const temp = `${target}.${randomUUID()}.tmp`
try {
  writeFileSync(temp, output, { flag: 'wx' })
  renameSync(temp, target)
} finally { rmSync(temp, { force: true }) }
// npm pack --json keeps stdout machine-readable when this runs as prepack.
console.error(`lib/client.js：${output.split('\n').length} 行`)
