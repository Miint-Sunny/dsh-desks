/** 闲时压缩阈值的通用档位，独立于模型是否提供输出上限。 */
export function idleThresholds({ min, step, max }) {
  const tiers = []
  for (let tier = min; tier <= max; tier += step) tiers.push(tier)
  return tiers
}
