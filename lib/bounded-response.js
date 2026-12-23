/**
 * 按字节上限读取 Fetch Response 正文：先看可信的 content-length，再按流分块累计；
 * 超过上限立刻取消流，不把超大响应读进内存。供汇率与额度查询共用。
 */

/**
 * 响应体不超过 maxBytes 时返回 UTF-8 文本；超限时取消流并返回 `{ ok: false, reason: 'too-large' }`。
 * @param {Response} response Fetch 响应对象（或测试替身）。
 * @param {number} maxBytes 允许的最大字节数。
 * @returns {Promise<{ ok: true, text: string } | { ok: false, reason: 'too-large' }>} 读取结果。
 */
export async function readBoundedResponseText(response, maxBytes) {
  const contentLength = response.headers?.get?.('content-length')
  if (contentLength !== null && contentLength !== undefined && /^\d+$/.test(contentLength.trim()) && Number(contentLength) > maxBytes) {
    await response.body?.cancel?.().catch(() => {})
    return { ok: false, reason: 'too-large' }
  }
  if (!response.body || typeof response.body.getReader !== 'function') {
    // 兼容无 ReadableStream 的测试替身：优先走字节缓冲，否则退回 text()。
    if (typeof response.arrayBuffer === 'function') {
      const bytes = Buffer.from(await response.arrayBuffer())
      if (bytes.byteLength > maxBytes) return { ok: false, reason: 'too-large' }
      return { ok: true, text: bytes.toString('utf8') }
    }
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > maxBytes) return { ok: false, reason: 'too-large' }
    return { ok: true, text }
  }
  const reader = response.body.getReader()
  const chunks = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      const chunk = Buffer.from(value instanceof Uint8Array ? value : new Uint8Array(value))
      total += chunk.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        return { ok: false, reason: 'too-large' }
      }
      chunks.push(chunk)
    }
  } finally {
    reader.releaseLock?.()
  }
  return { ok: true, text: Buffer.concat(chunks, total).toString('utf8') }
}
