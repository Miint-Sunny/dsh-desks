/**
 * 分币种的金额：`{ CNY: 数, USD: 数 }`，没有的币种不出现。用量页的金额一律是所用价格自己币种的数，不折算（feat#338 补充）；
 * 有可用汇率时，统计里另算一份人民币的。宿主和网页共用，都是纯函数。
 */

/**
 * 往合计里加一笔，就地改。没计价的行（cur 为 null）不写进去，已计价的 0 保留币种。
 * @param {Record<string, number>} money 合计。
 * @param {string | null | undefined} cur 币种。
 * @param {number} amount 金额。
 * @param {Record<string, number>} [correction] 同一合计各次累加共用的浮点补偿量。
 * @returns {void}
 */
export function moneyAdd(money, cur, amount, correction) {
  if (!Number.isFinite(amount) || (cur !== 'CNY' && cur !== 'USD')) return
  const previous = money[cur] ?? 0
  const adjusted = amount - (correction?.[cur] ?? 0)
  const next = previous + adjusted
  if (correction) correction[cur] = (next - previous) - adjusted
  money[cur] = next
}

/** 比较样本统一取 14 位十进制有效数字，保留极小单价。原始金额及份额分母不取整。 */
export function moneySample(value) {
  return value == null ? null : Number(value.toPrecision(14))
}

/**
 * 一组行的分币种合计。
 * @param {object[]} rows 行，带 `cur`。
 * @param {(row: object) => number} amount 行上的金额（它自己币种的数）。
 * @returns {Record<string, number>} 币种 → 金额。
 */
export function moneyOf(rows, amount) {
  const money = {}
  for (const row of rows) moneyAdd(money, row.cur, amount(row))
  return money
}

/**
 * 几个合计加在一起。
 * @param {Iterable<Record<string, number>>} list 合计。
 * @returns {Record<string, number>} 币种 → 金额。
 */
export function moneySum(list) {
  const money = {}, correction = {}
  for (const item of list) for (const [cur, amount] of Object.entries(item ?? {})) moneyAdd(money, cur, amount, correction)
  return money
}

/** 有没有一个币种不是 0。@param {Record<string, number> | null | undefined} money 合计。@returns {boolean} */
export function moneyHas(money) {
  return Object.values(money ?? {}).some(amount => amount !== 0)
}

/**
 * 折成人民币：美元部分乘汇率，其余（人民币）照加。没有美元时就是人民币那部分。
 * @param {Record<string, number> | null | undefined} money 合计。
 * @param {number} rate 1 美元换多少人民币。
 * @returns {number} 人民币的数。
 */
export function moneyToCny(money, rate) {
  return Object.entries(money ?? {}).reduce((sum, [cur, amount]) => sum + (cur === 'USD' ? amount * rate : amount), 0)
}

/**
 * 排序用的一个数：有汇率时按人民币，没有时取各币种里占那个币种合计最大的比例（没有合计时按金额）。分币种的数本身没法直接比大小。
 * @param {Record<string, number>} money 这一项的合计。
 * @param {{ rate?: number, totals?: Record<string, number>}} [options] 汇率，或各币种的总计。
 * @returns {number} 用来排序的数。
 */
export function moneyRank(money, { rate, totals } = {}) {
  if (rate !== undefined) return moneyToCny(money, rate)
  return Math.max(0, ...Object.entries(money).map(([cur, amount]) => totals?.[cur] > 0 ? amount / totals[cur] : amount))
}
