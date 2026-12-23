import { closeSync, existsSync, openSync, readSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 读得到这个文件的第一个字节才算有：沙箱可以让文件存在但打不开，正常启动时动态链接器要读它。
 * @param {string} file 文件路径。
 * @returns {boolean} 读得到时 true。
 */
function readable(file) {
  try {
    const descriptor = openSync(file, 'r')
    try { return readSync(descriptor, Buffer.alloc(1), 0, 1, 0) === 1 }
    finally { closeSync(descriptor) }
  } catch {
    return false
  }
}

/**
 * 探测测试要启动的 App。
 * @param {string} app App 的路径（`.app` 目录）。
 * @returns {{binary: string, skip: string | false}} 可执行文件路径；读不到 App 或它的 Electron 框架时 `skip` 是跳过的原因，能启动时是 false。
 */
export function probeDshApp(app) {
  const binary = join(app, 'Contents/MacOS/DeepSeek Harness')
  if (!existsSync(binary)) return { binary, skip: '这台机器没有 DSH App' }
  const framework = join(app, 'Contents/Frameworks/Electron Framework.framework/Electron Framework')
  return { binary, skip: readable(framework) ? false : '读不到正式 App 的 Electron 框架' }
}
