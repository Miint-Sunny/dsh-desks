/** 给一批请求计价再汇总，走用量概览的同一套计价和分组。`prices` 传了就按明确配置的价格算。 */
import { GENERATED_CAPABILITIES } from '../../lib/model-settings/capabilities-generated.js'
import { createUsagePricer, DEFAULT_USAGE_PEAK, DEFAULT_USAGE_PRICES, groupPricedApiCost } from '../../lib/usage-api-cost.js'
import { hasExplicitUsagePrices } from '../../lib/usage-config.js'

export function equivalentApiCost(rows, { config, prices, peak, capabilities = GENERATED_CAPABILITIES, explicitPrices } = {}) {
  const price = createUsagePricer(prices ?? config?.prices ?? DEFAULT_USAGE_PRICES, peak ?? config?.peak ?? DEFAULT_USAGE_PEAK, capabilities,
    explicitPrices ?? (prices !== undefined || (config !== undefined && hasExplicitUsagePrices(config))))
  return groupPricedApiCost(rows.map(row => price({ input: 0, rd: 0, wr: 0, out: 0, ...row })))
}
