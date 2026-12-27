/**
 * 会话迁移用到的会话日志格式，照 DSH 0.2.2 的 dsh-session-persistence-jsonl：
 * 日志是 `sessions/<项目目录名>/<会话目录名>/session.v<N>.jsonl.zstd`（不压缩时没有 `.zstd`）。
 * zstd 日志由多个各自带校验和的帧首尾相接组成，第一帧只放会话头这一行；不压缩时第一行是会话头。
 * 项目目录名由会话头的 cwd 算出（format.ts projectKey），打开会话时 DSH 核对日志所在目录和
 * 会话头 cwd 对得上（index.ts assertStoredIdentity），所以换目录要「换会话头 + 挪目录」一起做。
 * 本模块只做纯函数，不读写磁盘，不 import 任何 @deepseek-ai 包。
 */
import { isAbsolute } from 'node:path'
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib'

const ZSTD_MAGIC = 0xFD2FB528
const SAFE_UNIT = /^[A-Za-z0-9._-]$/

/** 一个 UTF-16 码元写成 `~XXXX`（DSH 的转义写法）。 */
const escapeUnit = code => '~' + code.toString(16).toUpperCase().padStart(4, '0')

/**
 * 项目目录名：DSH 的 projectKey。分隔符（/ \ :）连着的只记一个 `-`，安全字符照写，其余按 UTF-16 码元转义；
 * 去掉开头的 `-`，空了写 root，最长 251 个字符，前后各加 `--`。
 * @param {string} cwd 会话头里的目录。
 * @returns {string} 目录名。
 */
export function projectKey(cwd) {
  if (typeof cwd !== 'string' || cwd === '') throw new Error('cannot encode an empty project path')
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < cwd.length; i++) {
    const code = cwd.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else {
      readable += ch !== '~' && SAFE_UNIT.test(ch) ? ch : escapeUnit(code)
      separatorRun = false
    }
  }
  return `--${(readable.replace(/^-+/, '') || 'root').slice(0, 251)}--`
}

/**
 * 会话目录名：DSH 的 encodeSegment。安全字符照写，其余（含 `~`）按 UTF-16 码元转义；`.` 和 `..` 整段转义。
 * @param {string} id 会话 id。
 * @returns {string} 目录名。
 */
export function encodeSegment(id) {
  if (typeof id !== 'string' || id === '') throw new Error('cannot encode an empty path segment')
  if (id === '.') return '~002E'
  if (id === '..') return '~002E~002E'
  let out = ''
  for (let i = 0; i < id.length; i++) {
    const ch = id[i]
    out += ch !== '~' && SAFE_UNIT.test(ch) ? ch : escapeUnit(id.charCodeAt(i))
  }
  return out
}

/**
 * 认日志文件名：`session.jsonl`、`session.v4.jsonl.zstd` 这类。
 * @param {string} name 文件名。
 * @returns {{ version: number, compression: 'zstd' | 'none' } | undefined} 不是日志时 undefined；没写版本的旧日志 version 为 -1。
 */
export function parseLogFileName(name) {
  const match = /^session(?:\.v(\d+))?\.jsonl(\.zstd)?$/.exec(name)
  if (match === null) return undefined
  return { version: match[1] === undefined ? -1 : Number(match[1]), compression: match[2] ? 'zstd' : 'none' }
}

/**
 * 从 start 开始的那一个 zstd 帧在哪里结束（RFC 8878 的帧结构；跳过帧也算一帧）。
 * @param {Buffer} buf 日志字节。
 * @param {number} start 帧的开头。
 * @returns {{ end: number, skippable: boolean } | undefined} 帧的位置及类型，尚未读完整时返回 undefined。
 * @throws {Error} 不是 zstd 帧时。
 */
function frameAt(buf, start) {
  let p = start
  if (p + 4 > buf.length) return
  const magic = buf.readUInt32LE(p)
  if (magic >>> 4 === 0x184D2A5) {
    if (p + 8 > buf.length) return
    p += 8 + buf.readUInt32LE(p + 4)
    if (p > buf.length) return
    return { end: p, skippable: true }
  }
  if (magic !== ZSTD_MAGIC) throw new Error('not a zstd frame')
  p += 4
  const descriptor = buf[p++]
  const fcsFlag = descriptor >> 6, singleSegment = (descriptor >> 5) & 1, checksum = (descriptor >> 2) & 1, dictFlag = descriptor & 3
  if (!singleSegment) p += 1
  p += [0, 1, 2, 4][dictFlag]
  p += fcsFlag === 0 ? (singleSegment ? 1 : 0) : [0, 2, 4, 8][fcsFlag]
  for (let last = 0; !last;) {
    if (p + 3 > buf.length) return
    const blockHeader = buf[p] | (buf[p + 1] << 8) | (buf[p + 2] << 16)
    p += 3
    last = blockHeader & 1
    const type = (blockHeader >> 1) & 3
    if (type === 3) throw new Error('reserved zstd block type')
    p += type === 1 ? 1 : blockHeader >>> 3
  }
  if (checksum) p += 4
  if (p > buf.length) return
  return { end: p, skippable: false }
}

/**
 * 依次给出每个 zstd 帧的结束位置。
 * @param {Buffer} buf 日志字节。
 * @returns {{ end: number, skippable: boolean }[]} 帧。
 * @throws {Error} 有帧不是 zstd 帧或不完整时。
 */
export function zstdFrames(buf) {
  const frames = []
  for (let start = 0; start < buf.length;) {
    const frame = frameAt(buf, start)
    if (!frame) throw new Error('truncated zstd frame')
    frames.push(frame)
    start = frame.end
  }
  return frames
}

/** 一段 zstd 帧解开后的文字；有截断、不是 zstd 帧或解不开时抛错。 */
function decodeFrames(buf) {
  let start = 0
  const parts = []
  for (const frame of zstdFrames(buf)) {
    if (!frame.skippable) parts.push(zstdDecompressSync(buf.subarray(start, frame.end)))
    start = frame.end
  }
  return Buffer.concat(parts)
}

/**
 * 日志从 offset 开始的那一段是不是完整的事件：压缩时是一个或几个完整的 zstd 帧（offset 正好在帧边界上，最后一帧完整结束），
 * 解开以后是整行；不压缩时以换行结束。会话迁移撤回时据此判断搬后在末尾追加的内容能不能原样接到搬前原件后面。
 * @param {Buffer} buf 日志现在的字节。
 * @param {number} offset 搬时写下的日志长度。
 * @param {'zstd' | 'none'} compression 压缩方式。
 * @returns {boolean} 是完整的追加。
 */
export function completeTail(buf, offset, compression) {
  if (!Number.isSafeInteger(offset) || offset <= 0 || offset >= buf.length) return false
  const decode = bytes => new TextDecoder('utf-8', { fatal: true }).decode(compression === 'zstd' ? decodeFrames(bytes) : bytes)
  try {
    const prefix = decode(buf.subarray(0, offset))
    const tail = decode(buf.subarray(offset))
    if (!prefix.endsWith('\n') || !tail.endsWith('\n')) return false
    const last = JSON.parse(prefix.slice(prefix.lastIndexOf('\n', prefix.length - 2) + 1, -1))
    let seq = last.type === 'session' ? 0 : last.seq + 1
    for (const line of tail.slice(0, -1).split('\n')) {
      const event = JSON.parse(line)
      if (typeof event?.type !== 'string' || !event.type || event.type === 'session'
        || !Number.isSafeInteger(event.seq) || event.seq !== seq++ || !Number.isSafeInteger(event.time)
        || !Object.hasOwn(event, 'data')) return false
      if (Object.hasOwn(REWRITTEN, event.type)) checkRewritten(event, line)
    }
    return true
  } catch {
    return false // 帧、UTF-8 或 JSON 不完整时保留现场。
  }
}

/** 会话头那一行的字节长度（压缩时是第一帧的长度）和内容。 */
function headerPart(buf, compression, partial = false) {
  if (compression === 'zstd') {
    const first = frameAt(buf, 0)
    if (!first && partial) return
    if (!first) throw new Error('truncated zstd frame')
    if (first.skippable) throw new Error('session log has no header frame')
    const line = zstdDecompressSync(buf.subarray(0, first.end)).toString('utf8')
    if (line.indexOf('\n') !== line.length - 1) throw new Error('first zstd frame is not exactly one header line')
    return { line, bytes: first.end }
  }
  const newline = buf.indexOf(0x0A)
  if (newline === -1 && partial) return
  if (newline === -1) throw new Error('session log has no header line')
  return { line: buf.subarray(0, newline + 1).toString('utf8'), bytes: newline + 1 }
}

/**
 * 只读会话头：压缩时只解第一帧，后面的帧不碰（扫全部会话时用，日志再大也只解一小段）。
 * @param {Buffer} buf 日志字节。
 * @param {'zstd' | 'none'} compression 压缩方式。
 * @param {boolean} [partial] 分块读取时允许首行或首帧尚未收齐。
 * @returns {Record<string, unknown> | undefined} 会话头，分块尚未读完时返回 undefined。
 */
export function readHeader(buf, compression, partial = false) {
  const part = headerPart(buf, compression, partial)
  if (part) return JSON.parse(part.line)
}

/**
 * 读整份日志：每一帧都解压后接起来，会话头单独解析。
 * @param {Buffer} buf 日志字节。
 * @param {'zstd' | 'none'} compression 压缩方式。
 * @returns {{ header: Record<string, unknown>, headerLine: string, headerBytes: number, text: string }} 日志内容。
 */
export function readLog(buf, compression) {
  const { line, bytes } = headerPart(buf, compression)
  let text
  if (compression === 'zstd') {
    let start = 0
    const parts = []
    for (const frame of zstdFrames(buf)) {
      if (!frame.skippable) parts.push(zstdDecompressSync(buf.subarray(start, frame.end)))
      start = frame.end
    }
    text = Buffer.concat(parts).toString('utf8')
  } else {
    text = buf.toString('utf8')
  }
  return { header: JSON.parse(line), headerLine: line, headerBytes: bytes, text }
}

/**
 * 迁移会改写的事件，都只有最后一条生效：
 * - workspace-root/change：rc.4 起用它的本地 cwd 覆盖会话头，旧的 working-directory/change 不生效。
 * - environment/change：DSH 0.4 起记下会话跟随的目录记录（工作区的 defaultEnvironmentId），合并工作区时源工作区的那份会删除。
 */
const REWRITTEN = {
  'workspace-root/change': { field: 'cwd', valid: value => isAbsolute(value) && !value.includes('\0') },
  'environment/change': { field: 'id', valid: value => value !== '' },
}

/** 只接受字段有效、可无损往返的事件，撤销带回的追加记录也按此检查。 */
function checkRewritten(event, line) {
  const { field, valid } = REWRITTEN[event.type]
  const value = event.data?.[field]
  if (typeof value !== 'string' || !valid(value) || JSON.stringify(event) !== line) throw new Error(`invalid ${event.type}`)
}

/** 最后一条这种事件的字段值，和只换掉这个值的写法。 */
function lastRewritten(text, type) {
  if (text && !text.endsWith('\n')) throw new Error('incomplete session log')
  const { field } = REWRITTEN[type]
  for (let end = text.length - 1; end > 0;) {
    const start = text.lastIndexOf('\n', end - 1) + 1
    const line = text.slice(start, end)
    const event = JSON.parse(line)
    if (event?.type === type) {
      checkRewritten(event, line)
      return {
        value: event.data[field],
        // 保留嵌套的 host.cwd、事件序号、继承边界和所有其他行。
        withValue: value => text.slice(0, start) + JSON.stringify({ ...event, data: { ...event.data, [field]: value } }) + text.slice(end),
      }
    }
    end = start - 1
  }
}

/** 会话最后一次选择的本地目录；没有选择过时 undefined。 */
export function lastWorkspaceChange(text) {
  const last = lastRewritten(text, 'workspace-root/change')
  return last && { cwd: last.value, withCwd: last.withValue }
}

/** 会话跟随的目录记录编号；没有记过时 undefined。 */
export function lastEnvironmentChange(text) {
  const last = lastRewritten(text, 'environment/change')
  return last && { id: last.value, withId: last.withValue }
}

const encodeFrame = text => zstdCompressSync(Buffer.from(text), { params: { [constants.ZSTD_c_checksumFlag]: 1 } })

/** DSH 每批事件各占一个完整帧。只重压含最后一条这种事件的那一帧，保留其他帧的原始字节。 */
function rewriteLast(buf, compression, type, from, to) {
  const frames = compression === 'zstd' ? zstdFrames(buf) : [{ end: buf.length }]
  for (let i = frames.length - 1; i >= 0; i--) {
    const { end, skippable } = frames[i]
    if (skippable) continue
    const start = frames[i - 1]?.end ?? 0
    const raw = buf.subarray(start, end)
    const text = new TextDecoder('utf-8', { fatal: true }).decode(compression === 'zstd' ? zstdDecompressSync(raw) : raw)
    const last = lastRewritten(text, type)
    if (!last) continue
    if (last.value !== from) return buf
    const next = last.withValue(to)
    return Buffer.concat([buf.subarray(0, start), compression === 'zstd' ? encodeFrame(next) : Buffer.from(next), buf.subarray(end)])
  }
  return buf
}

/** 最后一次目录选择仍是 from 时换成 to。 */
export const rewriteWorkspaceChange = (buf, compression, from, to) => rewriteLast(buf, compression, 'workspace-root/change', from, to)

/** 会话跟随的目录记录仍是 from 时换成 to。 */
export const rewriteEnvironmentChange = (buf, compression, from, to) => rewriteLast(buf, compression, 'environment/change', from, to)

/**
 * 换会话头里的 cwd，并在最后一次目录选择仍指向原工作区时迁移该选择。
 * @param {Buffer} buf 日志字节。
 * @param {'zstd' | 'none'} compression 压缩方式。
 * @param {string} fromCwd 会话头里现在的目录，必须一字不差。
 * @param {string} toCwd 新目录；和 fromCwd 相同时会话头逐字节不变，只改 environment。
 * @param {string | null} [eventCwd] 预览确认需随迁的目录事件原值，null 表示保留事件（也用于重现旧迁移）。
 * @param {{ from: string, to: string }} [environment] 合并工作区时，会话跟随的目录记录从哪个换成哪个。
 * @returns {Buffer} 新日志。
 * @throws {Error} 会话头的目录不是 fromCwd，或会话头里认不出唯一的 cwd 字段时。
 */
export function rewriteHeaderCwd(buf, compression, fromCwd, toCwd, eventCwd = fromCwd, environment) {
  const { line, bytes } = headerPart(buf, compression)
  const header = JSON.parse(line)
  if (header.cwd !== fromCwd) throw new Error(`session header cwd is ${JSON.stringify(header.cwd)}, not ${JSON.stringify(fromCwd)}`)
  const field = `"cwd":${JSON.stringify(fromCwd)}`
  if (line.split(field).length !== 2) throw new Error('session header cwd field is not written exactly once')
  const nextLine = line.replace(field, () => `"cwd":${JSON.stringify(toCwd)}`)
  const next = JSON.parse(nextLine)
  for (const key of new Set([...Object.keys(header), ...Object.keys(next)])) {
    if (key !== 'cwd' && JSON.stringify(header[key]) !== JSON.stringify(next[key])) throw new Error(`session header field ${key} changed`)
  }
  const head = toCwd === fromCwd ? buf.subarray(0, bytes) : compression === 'zstd' ? encodeFrame(nextLine) : Buffer.from(nextLine)
  let events = buf.subarray(bytes)
  if (eventCwd !== null) events = rewriteWorkspaceChange(events, compression, eventCwd, toCwd)
  if (environment !== undefined) events = rewriteEnvironmentChange(events, compression, environment.from, environment.to)
  return Buffer.concat([head, events])
}

/**
 * 日志里还开着的轮次和后台任务：turn/start 没有对应 turn/end，job/registered 没有对应 job/settled。
 * @param {string} text 整份日志的文本。
 * @returns {{ openTurns: number[], openJobs: string[] }} 按出现顺序。
 */
export function sessionActivity(text) {
  const turns = new Set()
  const jobs = new Set()
  for (const line of text.split('\n')) {
    if (line === '') continue
    let event
    try { event = JSON.parse(line) } catch { continue } // 坏行不影响判断：DSH 读日志时自己会报损坏
    if (event?.type === 'turn/start') turns.add(event.data?.turn)
    else if (event?.type === 'turn/end') turns.delete(event.data?.turn)
    else if (event?.type === 'job/registered') jobs.add(event.data?.jobId)
    else if (event?.type === 'job/settled') jobs.delete(event.data?.jobId)
  }
  return { openTurns: [...turns], openJobs: [...jobs] }
}
