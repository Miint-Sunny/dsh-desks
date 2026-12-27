/**
 * 上下文页的按需读取、估算及响应限额；不读取部署凭据或 profile。
 * @param {object} [value] 行配置。
 * @param {object} [policy] 当前 DSH 的默认压缩策略（compaction-policy.js 的 defaultPolicy），会话没有加载时按它估算；行配置可以改其中的比例和余量。
 * @returns {object} 校验过的配置，officialPolicy 是合并后的压缩策略。
 */
export function parseContextConfig(value = {}, policy = { thresholdRatio: .8, headroomTokens: 65536 }) {
  const defaults = { calibrationTolerance: .2, resultShare: .5, unusedToolShare: .2, baselineDays: 14, baselineMinDays: 3, zThreshold: 3, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, defaultThresholdRatio: policy.thresholdRatio, defaultHeadroomTokens: policy.headroomTokens, historyLimit: 40, toolLimit: 50, resultLimit: 12, maxConcurrentReads: 2, maxCachedSessions: 8, chunkEvents: 128 }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('context config must be an object')
  for (const key of Object.keys(value)) if (!Object.hasOwn(defaults, key)) throw new Error(`context config: unknown ${key}`)
  const config = { ...defaults, ...value }
  for (const key of ['baselineDays','baselineMinDays','historyLimit','toolLimit','resultLimit','maxConcurrentReads','maxCachedSessions','chunkEvents']) if (!Number.isSafeInteger(config[key]) || config[key] < 1) throw new Error(`context config: invalid ${key}`)
  for (const key of ['calibrationTolerance','defaultThresholdRatio','resultShare','unusedToolShare']) if (!Number.isFinite(config[key]) || config[key] < 0 || config[key] > 1) throw new Error(`context config: invalid ${key}`)
  if (config.defaultThresholdRatio === 0 || !Number.isFinite(config.zThreshold) || config.zThreshold <= 0 || !Number.isSafeInteger(config.defaultHeadroomTokens) || config.defaultHeadroomTokens < 0) throw new Error('context config: invalid threshold')
  new Intl.DateTimeFormat('en', { timeZone: config.timeZone }).format(0)
  return { ...config, officialPolicy: { ...policy, thresholdRatio: config.defaultThresholdRatio, headroomTokens: config.defaultHeadroomTokens } }
}
