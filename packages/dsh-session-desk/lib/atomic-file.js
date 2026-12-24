/** 整份写文件：先独占写一份临时文件，再改名换上去。别的进程读到的总是完整的一份；写失败时删掉临时文件，原文件不动。 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

const temporary = file => `${file}.${randomUUID()}.tmp`

/**
 * @param {string} file 目标文件，上层目录不在就建。
 * @param {string} text 内容。
 * @param {{ mode?: number }} [options] 文件权限，例如 0o600；不给时按系统默认。
 */
export function writeFileAtomicSync(file, text, { mode } = {}) {
  mkdirSync(dirname(file), { recursive: true })
  const temp = temporary(file)
  try {
    writeFileSync(temp, text, { flag: 'wx', mode })
    renameSync(temp, file)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}

/**
 * writeFileAtomicSync 的异步版本。
 * @param {string} file 目标文件，上层目录不在就建。
 * @param {string} text 内容。
 * @param {{ mode?: number, check?: () => unknown }} [options] 文件权限；check 在改名之前调，抛错就不换上去（例如请求已经取消）。
 */
export async function writeFileAtomic(file, text, { mode, check } = {}) {
  await mkdir(dirname(file), { recursive: true })
  const temp = temporary(file)
  try {
    await writeFile(temp, text, { flag: 'wx', mode })
    await check?.()
    await rename(temp, file)
  } catch (error) {
    await rm(temp, { force: true })
    throw error
  }
}
