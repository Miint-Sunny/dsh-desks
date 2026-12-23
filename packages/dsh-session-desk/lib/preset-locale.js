import { execFileSync } from 'node:child_process'

// DSH 按系统顺序选第一个已登记的语言。插件只有中英词典，其他已登记语言回退到英文。
const uiLanguages = new Set(['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt'])
const systemLanguages = Symbol.for('dsh-workbench.systemLanguages')

function readSystemLanguages() {
  const options = { encoding: 'utf8', timeout: 200, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
  try {
    let tags
    if (process.platform === 'darwin') {
      const output = execFileSync('/usr/bin/defaults', ['read', '-g', 'AppleLanguages'], options)
      tags = output.trim().match(/^\(([\s\S]*)\)$/)?.[1].split(',')
    } else if (process.platform === 'win32') {
      const reg = `${process.env.SystemRoot || 'C:\\Windows'}\\System32\\reg.exe`
      const output = execFileSync(reg, ['query', 'HKCU\\Control Panel\\International\\User Profile', '/v', 'Languages'], options)
      tags = output.match(/REG_MULTI_SZ[ \t]+([^\r\n]+)/i)?.[1].split(/\\0|\0/)
    }
    // 界面登记的都是主语言，带地区或文字的标签也匹配同一个词典。
    return (tags ?? []).map(tag => tag.trim().replace(/^"|"$/g, '').toLowerCase())
      .filter(tag => /^[a-z]{2,3}(?:[-_][a-z0-9]+)*$/.test(tag))
      .map(tag => tag.split(/[-_]/)[0])
  } catch {
    return []
  }
}

function automaticLanguage() {
  // 四个台各带一份本模块。只在首次需要自动判断时读取，失败也不重复启动命令。
  const languages = globalThis[systemLanguages] ??= readSystemLanguages()
  if (languages.length) return languages.find(tag => uiLanguages.has(tag)) ?? 'en'
  for (const value of [process.env.LC_ALL, process.env.LANG]) {
    if (value && !/^(?:C|POSIX)(?:[.@]|$)/i.test(value)) return value
  }
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale
  } catch {
    return 'en'
  }
}

/** 行配置和 DSH 的手动选择始终优先，改设置后下次取值就能生效。 */
export function presetLocale(ctx, explicit) {
  if (explicit === 'zh' || explicit === 'en') return explicit
  const preference = [...(ctx.get('loader')?.entries() ?? [])]
    .find(entry => entry.options.id === 'locale')?.options.config?.preference
  const language = preference || automaticLanguage()
  return /^zh(?:[-_]|$)/i.test(language) ? 'zh' : 'en'
}

/** Invalidate the native roster using its existing settings notification seam.
 * Reuse the real revision: this is a display refresh, never a settings write.
 */
export function refreshPresetDisplay(ctx) {
  const descriptor = ctx.get('settings')?.describe().find(row => row.ns === 'agent-preset-registry')
  if (descriptor) ctx.emit('settings/document-updated', descriptor.ns, descriptor.revision)
}

export function watchPresetLocale(ctx) {
  ctx.on('settings/document-updated', ns => { if (ns === 'locale') refreshPresetDisplay(ctx) })
}
