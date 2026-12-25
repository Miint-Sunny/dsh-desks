/** 审批规则、MCP 工具管理和项目记忆共用的预设排除名单。 */
import { readJsonConfig, writeJsonConfig } from './data-dir.js'
import { rulesFail } from './approval-rules-state.js'

const file = 'guard-presets.json'
const changed = 'dsh-workbench/guard-presets-changed'
const defaults = ['whale', 'whale-*']
// 旧版项目记忆的 skipPresets 替换默认的精确名称，前缀仍然生效。
export const defaultGuardPrefixes = defaults.filter(pattern => pattern.endsWith('*'))

export function guardPresetExcluded(preset, patterns = defaults) {
  return typeof preset === 'string' && patterns.some(pattern =>
    pattern.endsWith('*') ? preset.startsWith(pattern.slice(0, -1)) : preset === pattern)
}

function parse({ excludedPresets }) {
  if (!Array.isArray(excludedPresets) || excludedPresets.length > 128 ||
      excludedPresets.some(p => typeof p !== 'string' || p.length > 128 || !/^[^\s*]+\*?$/u.test(p)))
    rulesFail('invalid-input')
  return { excludedPresets: [...new Set(excludedPresets)] }
}

/** 各行可单独启停。只在挂载和保存时读文件，调用工具时直接查内存。 */
export function guardPresetSettings(ctx, dir, onChange) {
  const load = () => readJsonConfig(dir, file, parse, () => ({})).excludedPresets
  let patterns = load()
  ctx.on(changed, () => {
    patterns = load()
    onChange?.()
  })
  return {
    get patterns() { return patterns },
    read: () => ({ excludedPresets: patterns ?? defaults }),
    write(value) {
      const next = parse(value)
      writeJsonConfig(dir, file, next)
      ctx.emit(changed)
      return next
    },
  }
}
