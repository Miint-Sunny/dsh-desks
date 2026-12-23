import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { buildTarballs } from './build-packs.mjs'

try {
  const [destination, ...extra] = process.argv.slice(2)
  if (!destination || extra.length) throw new Error('Usage: npm run release:assets -- <new output directory>')
  const output = resolve(destination)
  if (existsSync(output)) throw new Error(`Output already exists: ${output}`)

  mkdirSync(dirname(output), { recursive: true })
  const staging = mkdtempSync(join(dirname(output), '.release-assets-'))
  try {
    const packed = join(staging, 'packs')
    const artifacts = join(staging, 'assets')
    mkdirSync(artifacts)

    // 整包只在开发和测试时用，不进发布附件。
    const [, ...published] = buildTarballs({ output: packed })
    if (published.length !== 5) throw new Error('Expected four desks and the collection')
    const files = published.map(pack => {
      renameSync(pack.file, join(artifacts, basename(pack.file)))
      return basename(pack.file)
    })
    const checksums = files.map(file =>
      `${createHash('sha256').update(readFileSync(join(artifacts, file))).digest('hex')}  ${file}`)
    writeFileSync(join(artifacts, 'SHA256SUMS.txt'), checksums.join('\n') + '\n')
    if (existsSync(output)) throw new Error(`Output already exists: ${output}`)
    renameSync(artifacts, output)
    for (const file of [...files, 'SHA256SUMS.txt']) console.log(join(output, file))
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
