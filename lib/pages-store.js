/**
 * 网页发布（dsh-workbench/pages）的存储：`<数据目录>/pages/<页面 id>/meta.json` 加
 * `v<N>.html`。页面 id 是标题转的短 slug 加 4 位数字；.issued 里的空文件永久保留已经用过的 id。删除不真删，
 * 整个目录挪进 `pages/.trash/<id>-<删除时间>/`，30 天后清掉。
 *
 * meta 损坏（JSON 坏了或形状不对）时那个页面在 listPages 里列为「损坏」（corrupt: true），
 * 不影响别的页面，也不覆盖它，直到下一次对它加版本才重写。
 * 写入都走先写临时文件再改名。文件操作全部异步，大页面读写期间不占用 DSH 的主线程。同一个数据目录的
 * 新建、加版、删除、恢复和清理排成一队（一条 promise 链），前一个完成后才开始下一个；读取不排队。
 * 本模块不 import 任何 @deepseek-ai 包，`node --test` 直接可跑。
 */
import { access, constants, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from './atomic-file.js'
import { PagesError } from './pages-error.js'

/** 回收目录里页面保留的天数。 */
export const TRASH_MAX_AGE_DAYS = 30

/** 一天的毫秒数。 */
const DAY_MS = 24 * 60 * 60 * 1000

/** 列出页面时同时读取的数量。DSH 的文件操作默认共用 4 个线程，更多只会让其他读写排队。 */
const READ_BATCH = 16

/** 页面 id 的合法字符（也是目录名安全字符）。 */
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/

/**
 * 标题转成短 slug：ASCII 字母数字留成一段一段、小写、连字符接起来，最长 24 个字符；
 * 一个可用字符都没有（纯中文、纯符号）就用 page。
 * @param {string} title 页面标题。
 * @returns {string} slug。
 */
export function slugOfTitle(title) {
  const slug = String(title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
    .replace(/-+$/g, '')
  return slug === '' ? 'page' : slug
}

/**
 * 校验 meta 的形状（读回来和测试用）：id、标题、时间、来源和版本清单都齐。
 * @param {unknown} value 读出来的 JSON。
 * @returns {{ id: string, title: string, createdAt: number, updatedAt: number, source: { sessionId: string, path: string }, versions: { n: number, createdAt: number, size: number, assets: { scripts: number, styles: number, images: number } }[] }} meta；形状不对时抛错。
 */
export function parseMeta(value) {
  if (typeof value !== 'object' || value === null) throw new Error('pages meta is not an object')
  const { id, title, createdAt, updatedAt, source, versions } = value
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) throw new Error('pages meta id is invalid')
  if (typeof title !== 'string' || title === '') throw new Error('pages meta title is invalid')
  if (!Number.isSafeInteger(createdAt) || !Number.isSafeInteger(updatedAt)) throw new Error('pages meta timestamps are invalid')
  if (typeof source !== 'object' || source === null || typeof source.sessionId !== 'string' || typeof source.path !== 'string') {
    throw new Error('pages meta source is invalid')
  }
  if (!Array.isArray(versions) || versions.length === 0) throw new Error('pages meta versions are invalid')
  for (const version of versions) {
    if (typeof version !== 'object' || version === null) throw new Error('pages meta version is invalid')
    if (!Number.isSafeInteger(version.n) || version.n < 1) throw new Error('pages meta version n is invalid')
    if (!Number.isSafeInteger(version.createdAt)) throw new Error('pages meta version createdAt is invalid')
    if (!Number.isSafeInteger(version.size)) throw new Error('pages meta version size is invalid')
    const assets = version.assets
    if (typeof assets !== 'object' || assets === null
      || !Number.isSafeInteger(assets.scripts) || !Number.isSafeInteger(assets.styles) || !Number.isSafeInteger(assets.images)) {
      throw new Error('pages meta version assets are invalid')
    }
  }
  return value
}

/** 随机选择起点，轮流试完四位后缀，每个候选只试一次。 */
async function chooseNumberedName(prefix, available) {
  const start = Math.floor(Math.random() * 9000)
  for (let offset = 0; offset < 9000; offset++) {
    const name = `${prefix}-${1000 + (start + offset) % 9000}`
    if (await available(name)) return name
  }
}

const exists = path => access(path).then(() => true, () => false)

/**
 * 各数据目录的写队列：目录 → 队尾。重新启用或更新插件后，新的存储实例开始工作时，旧实例可能还有没写完的
 * 发布。整个进程共用这一份，两个实例也不会同时分配同一个版本号。
 * @type {Map<string, Promise<void>>}
 */
const queues = globalThis[Symbol.for('dsh-workbench.pages.queues')] ??= new Map()

/**
 * 建一个页面存储。
 * @param {string} dir 数据目录（一般是 `$DSH_HOME/dsh-workbench/pages`；测试给临时目录）。
 */
export function createPagesStore(dir) {
  const issuedDir = join(dir, '.issued')
  const trashDir = join(dir, '.trash')
  let indexedTrash = false

  // wx 同时防止两个宿主分配同一个 id。标记只含编号，不保留页面正文或标题元数据。
  const reserveId = async (id) => {
    try {
      await writeFile(join(issuedDir, id), '', { flag: 'wx' })
      return true
    } catch (error) {
      if (error.code === 'EEXIST') return false
      throw error
    }
  }

  // 旧库没有编号记录。第一次分配或清回收目录之前，先把旧回收目录里的编号记下来。
  const indexTrash = async () => {
    if (indexedTrash) return
    await mkdir(issuedDir, { recursive: true })
    let names
    try {
      names = await readdir(trashDir)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      names = []
    }
    for (const name of names) {
      // 回收目录可叫 id、id-删除时间，重名时后面再加四位数字。meta 坏了也要保留可能的编号。
      const candidates = [name, name.replace(/-\d+$/, ''), name.replace(/-\d+-\d{4}$/, '')]
        .filter(id => ID_PATTERN.test(id) && /-\d{4}$/.test(id))
      if (candidates.length === 0) continue
      let metaId
      try { metaId = JSON.parse(await readFile(join(trashDir, name, 'meta.json'), 'utf8')).id } catch {}
      for (const id of candidates.includes(metaId) ? [metaId] : new Set(candidates)) await reserveId(id)
    }
    indexedTrash = true
  }

  /** 等待已经排队的写操作全部结束，卸载时用。@returns {Promise<void>} */
  const settled = () => queues.get(dir) ?? Promise.resolve()

  /** 写操作排队，同一个目录不并发写。排队的操作里不能再排队等待，否则互相等。 */
  const enqueue = (job) => {
    const next = settled().then(job)
    const tail = next.then(() => {}, () => {}).finally(() => { if (queues.get(dir) === tail) queues.delete(dir) })
    queues.set(dir, tail)
    return next
  }

  /**
   * 读一个页面的 meta；目录不在、meta 坏了都返回 undefined（listPages 另有损坏标记）。
   * @param {string} id 页面 id。
   * @returns {Promise<{ meta?: object, corrupt?: boolean }>} meta 或损坏标记。
   */
  const readMeta = async (id) => {
    const metaPath = join(dir, id, 'meta.json')
    let raw
    try {
      raw = await readFile(metaPath, 'utf8')
    } catch {
      return {}
    }
    try {
      return { meta: parseMeta(JSON.parse(raw)) }
    } catch {
      return { corrupt: true }
    }
  }

  // 登记信息改名换上之后才算发布成功。在这之前取消，正文和目录都不留下。
  const createNow = async ({ title, sessionId, path, html, assets, signal, now = Date.now() }) => {
    const check = () => signal?.throwIfAborted()
    check()
    const base = slugOfTitle(title)
    await indexTrash()
    const id = await chooseNumberedName(base, async candidate => !await exists(join(dir, candidate)) && reserveId(candidate))
    if (id === undefined) throw new PagesError('page-ids-exhausted', { params: { base } })
    await mkdir(join(dir, id))
    const meta = {
      id,
      title,
      createdAt: now,
      updatedAt: now,
      source: { sessionId, path },
      versions: [{ n: 1, createdAt: now, size: Buffer.byteLength(html), assets }],
    }
    try {
      await writeFileAtomic(join(dir, id, 'v1.html'), html, { check })
      await writeFileAtomic(join(dir, id, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`, { check })
    } catch (error) {
      await rm(join(dir, id), { recursive: true, force: true })
      throw error
    }
    return { meta }
  }

  const addNow = async (id, { sessionId, path, html, assets, title, signal, now = Date.now() }) => {
    const check = () => signal?.throwIfAborted()
    check()
    if (!ID_PATTERN.test(id)) throw new PagesError('invalid-page', { key: 'invalid-page-id', params: { id } })
    const { meta, corrupt } = await readMeta(id)
    if (corrupt === true) throw new PagesError('page-corrupt', { params: { id } })
    if (meta === undefined) throw new PagesError('page-missing', { params: { id } })
    const n = (meta.versions[meta.versions.length - 1]?.n ?? 0) + 1
    await writeFileAtomic(join(dir, id, `v${n}.html`), html, { check })
    meta.source = { sessionId, path }
    if (title !== undefined && title !== '') meta.title = title
    meta.versions.push({ n, createdAt: now, size: Buffer.byteLength(html), assets })
    meta.updatedAt = now
    try { await writeFileAtomic(join(dir, id, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`, { check }) }
    catch (error) { await rm(join(dir, id, `v${n}.html`), { force: true }); throw error }
    return { meta }
  }

  /**
   * 新建页面（第 1 版）。随机选起点，最多探完同一 slug 的全部四位后缀。
   * @param {{ title: string, sessionId: string, path: string, html: string | Uint8Array, assets: { scripts: number, styles: number, images: number }, now?: number }} input 新页面；html 是文本或已经编码成 UTF-8 的字节。
   * @returns {Promise<{ meta: object }>} 建好的 meta（第 1 版）。
   */
  const createPage = input => enqueue(() => createNow(input))

  /**
   * 给已有页面加一版（n 递增），来源跟着换成这次发布的文件；给了 title 也一并更新（发布是改标题
   * 的唯一入口）。页面不存在、meta 坏了、id 不合法时抛错。
   * @param {string} id 页面 id。
   * @param {{ sessionId: string, path: string, html: string | Uint8Array, assets: { scripts: number, styles: number, images: number }, title?: string, now?: number }} input 这一版。
   * @returns {Promise<{ meta: object }>} 加完的 meta。
   */
  const addVersion = (id, input) => enqueue(() => addNow(id, input))

  /**
   * 已有页面符合 sameSource 时给它加一版，没有时新建。查找和写入在同一次排队里，同时发布两次也只建一个页面。
   * @param {object} input 同 createPage。
   * @param {(page: object) => boolean} sameSource 判断是不是同一个来源；损坏的页面不参与。
   * @returns {Promise<{ meta: object }>} 新版所在页面的 meta。
   */
  const savePage = (input, sameSource) => enqueue(async () => {
    const existing = (await listPages()).pages.find(page => page.corrupt !== true && sameSource(page))
    return existing === undefined ? createNow(input) : addNow(existing.id, input)
  })

  /** 一个目录对应的列表条目；不是页面目录时 undefined。 */
  const pageEntry = async (name) => {
    const path = join(dir, name)
    let info
    try {
      info = await stat(path)
    } catch {
      return undefined
    }
    if (!info.isDirectory()) return undefined
    const { meta, corrupt } = await readMeta(name)
    if (meta !== undefined) return { ...meta, corrupt: false, dir: path }
    return corrupt === true ? { id: name, corrupt: true, updatedAt: info.mtimeMs } : undefined
  }

  /**
   * 全部页面，最近更新在前；meta 坏了的排在最后、带 corrupt: true（目录的修改时间当更新时间）。
   * @returns {Promise<{ pages: ({ id: string, corrupt: true, updatedAt: number } | ({ id: string, corrupt?: false, dir: string } & object))[] }>} 页面条目（好的带完整 meta 和目录绝对路径 dir）。
   */
  const listPages = async () => {
    let names
    try {
      names = (await readdir(dir)).filter(name => !name.startsWith('.'))
    } catch {
      return { pages: [] }
    }
    const pages = []
    for (let from = 0; from < names.length; from += READ_BATCH) {
      const entries = await Promise.all(names.slice(from, from + READ_BATCH).map(pageEntry))
      pages.push(...entries.filter(entry => entry !== undefined))
    }
    // 损坏的页面恒排最后：时间读不出来（meta 坏了），也不挡正常的页面。
    pages.sort((a, b) => ((a.corrupt === true ? 1 : 0) - (b.corrupt === true ? 1 : 0)) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    return { pages }
  }

  // 版本先查登记，再查文件。中断写入留下的孤立正文不对外提供。
  const versionInfo = async (id, n) => {
    if (!ID_PATTERN.test(id) || !Number.isSafeInteger(n) || n < 1) return undefined
    const { meta } = await readMeta(id)
    if (meta?.versions.some(version => version.n === n)) return { meta, path: join(dir, id, `v${n}.html`) }
  }

  /** 某一版是否可以读取，不读正文。@returns {Promise<boolean>} */
  const hasVersion = async (id, n) => {
    const found = await versionInfo(id, n)
    if (!found) return false
    try {
      await access(found.path, constants.R_OK)
      return (await stat(found.path)).isFile()
    } catch {
      return false
    }
  }

  /**
   * 读某一版的 HTML。
   * @param {string} id 页面 id。
   * @param {number} n 版本号。
   * @param {{ encoding?: 'utf8' | null }} [options] encoding 为 null 时 html 是文件的原始字节，直接用作响应，不必解码再编码。
   * @returns {Promise<{ html: string | Buffer, meta: object } | undefined>} 内容和 meta；页面或版本不存在时 undefined。
   */
  const readVersion = async (id, n, { encoding = 'utf8' } = {}) => {
    const found = await versionInfo(id, n)
    if (!found) return undefined
    try {
      return { html: await readFile(found.path, encoding), meta: found.meta }
    } catch {
      return undefined
    }
  }

  /**
   * 删除页面：整个目录挪进回收目录 `.trash/<id>-<删除时间>/`，不真删；挪完顺手清一次过期的。
   * @param {string} id 页面 id。
   * @param {{ now?: number }} [options] 时间（测试注入）。
   * @returns {Promise<boolean>} 删掉了；页面不存在时 false。
   */
  const deletePage = (id, { now = Date.now() } = {}) => enqueue(async () => {
    if (!ID_PATTERN.test(id)) return false
    const from = join(dir, id)
    if (!await exists(from)) return false
    await indexTrash()
    await reserveId(id) // 旧版创建的在用页面可能还没有标记。
    await mkdir(trashDir, { recursive: true })
    let name = `${id}-${now}`
    if (await exists(join(trashDir, name))) {
      name = await chooseNumberedName(name, async candidate => !await exists(join(trashDir, candidate)))
      if (name === undefined) throw new PagesError('trash-ids-exhausted', { params: { id } })
    }
    await rename(from, join(trashDir, name))
    await purgeNow({ now })
    return true
  })

  /**
   * 从回收目录恢复页面（按 meta.id 核实归属，候选里挑名字最大的那个挪回去）。
   * 页面已存在同名目录时抛错。
   * @param {string} id 页面 id。
   * @returns {Promise<boolean>} 恢复了；回收目录里没有它时 false。
   */
  const restorePage = id => enqueue(async () => {
    if (!ID_PATTERN.test(id)) return false
    let names
    try {
      names = await readdir(trashDir)
    } catch {
      return false
    }
    const hits = []
    for (const name of names) {
      if (name !== id && !name.startsWith(`${id}-`)) continue
      try {
        if (parseMeta(JSON.parse(await readFile(join(trashDir, name, 'meta.json'), 'utf8'))).id === id) hits.push(name)
      } catch { /* 读不出归属的不恢复 */ }
    }
    if (hits.length === 0) return false
    if (await exists(join(dir, id))) throw new PagesError('page-exists', { params: { id } })
    await rename(join(trashDir, hits.sort().at(-1)), join(dir, id))
    return true
  })

  const purgeNow = async ({ maxAgeDays = TRASH_MAX_AGE_DAYS, now = Date.now() } = {}) => {
    let names
    try {
      names = await readdir(trashDir)
    } catch {
      return 0
    }
    await indexTrash()
    let removed = 0
    for (const name of names) {
      const path = join(trashDir, name)
      let deletedAt
      try {
        const { id } = parseMeta(JSON.parse(await readFile(join(path, 'meta.json'), 'utf8')))
        if (!name.startsWith(id)) continue
        const suffix = name.slice(id.length)
        const named = /^-(\d+)(?:-\d{4})?$/.exec(suffix)
        if (suffix && !named) continue
        deletedAt = named ? Number(named[1]) : (await stat(path)).mtimeMs
      } catch {
        continue
      }
      if (now - deletedAt <= maxAgeDays * DAY_MS) continue
      try {
        await rm(path, { recursive: true, force: true })
        removed += 1
      } catch {
        // 删不掉留着下一轮；清回收是尽力而为。
      }
    }
    return removed
  }

  /**
   * 清回收目录里超过 maxAgeDays 的页面（默认 30 天）。删除时间按回收目录名里带的毫秒数算
   * （`<id>-<删除时间>`，重名冲突时后面多一段数字）；名字解析不出来的按目录修改时间兜底。
   * @param {{ maxAgeDays?: number, now?: number }} [options] 天数和时间（测试注入）。
   * @returns {Promise<number>} 清掉的目录数。
   */
  const purgeTrash = options => enqueue(() => purgeNow(options))

  return { createPage, addVersion, savePage, listPages, readVersion, hasVersion, deletePage, restorePage, purgeTrash, settled, dir }
}
