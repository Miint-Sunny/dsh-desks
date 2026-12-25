/**
 * 插件的数据目录（`$DSH_HOME/dsh-workbench`），和各宿主行共用的 JSON 配置读写、JSON 回答、
 * 对象与会话 ID 的判断。
 */
import { lstatSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { writeFileAtomicSync } from './atomic-file.js'

/** 128 位常规会话 ID 格式（会拼入目录名，只允许字母、数字、短横线、下划线，首字符为字母数字）。 */
export const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

/** 200 位会话 ID 格式（供压缩路由放宽上限）。 */
export const SESSION_ID_200_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/

/** 判断是否为非数组纯对象。 */
export const isPlainObject = value => typeof value === 'object' && value !== null && !Array.isArray(value)

/** JSON 回答，不带缓存策略。 */
export const plainJsonResponse = (value, status = 200, extraHeaders) => new Response(JSON.stringify(value), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', ...extraHeaders },
})

/** JSON 回答，不让浏览器缓存。 */
export const jsonResponse = (value, status = 200, extraHeaders) =>
  plainJsonResponse(value, status, { 'cache-control': 'no-store', ...extraHeaders })

/**
 * DSH 的数据目录，解析规则照 DSH：没设或只有空白时是 `~/.dsh`，开头的 `~` 展开成主目录。
 * @param {{DSH_HOME?: string}} env 进程环境（默认 process.env）。
 * @param {string} home 主目录。
 * @returns {string} 绝对路径。
 */
export function dshHomeDir(env = process.env, home = homedir()) {
  const configured = env.DSH_HOME
  if (configured === undefined || configured.trim() === '') return resolve(home, '.dsh')
  if (configured === '~') return resolve(home)
  return resolve(/^~[\\/]/.test(configured) ? join(home, configured.slice(2)) : configured)
}

/**
 * 插件自己的数据目录。
 * @param {{DSH_HOME?: string}} env 进程环境（默认 process.env）。
 * @returns {string} 绝对路径。
 */
export const workbenchDataDir = (env = process.env) => join(dshHomeDir(env), 'dsh-workbench')

// 需要依据配置清理或覆盖数据时，只有文件确实不存在才可以采用默认值。
export function readJsonConfigResult(dir, file, parse) {
  let path, text
  try {
    path = join(dir, file)
    text = readFileSync(path, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') {
      // 链接目标不存在时，配置文件本身仍在。
      try { lstatSync(path) } catch (statError) {
        if (statError.code === 'ENOENT') return { status: 'missing' }
      }
    }
    return { status: 'unreadable' }
  }
  try {
    return { status: 'ok', config: parse(JSON.parse(text)) }
  } catch {
    return { status: 'malformed' }
  }
}

/**
 * 读数据目录里的一份行配置；文件不存在或坏了时用默认值回答，不写回（保存时才覆盖）。
 * @param {string} dir 数据目录。
 * @param {string} file 文件名，如 notify.json。
 * @param {(value: unknown) => object} parse 校验并规范化，形状不对时抛错。
 * @param {() => object} fallback 给出默认配置。
 * @returns {object} 当前配置。
 */
export function readJsonConfig(dir, file, parse, fallback) {
  const result = readJsonConfigResult(dir, file, parse)
  return result.status === 'ok' ? result.config : fallback()
}

/**
 * 把一份 JSON 写进数据目录，整份换上去（atomic-file.js）。
 * @param {string} dir 数据目录。
 * @param {string} file 文件名。
 * @param {object} config 已经校验过的配置。
 * @param {{ indent?: number, mode?: number }} [options] JSON 缩进空格数，默认 2，0 写紧凑 JSON；文件权限，不给时按系统默认。
 * @returns {void}
 */
export function writeJsonConfig(dir, file, config, { indent = 2, mode } = {}) {
  writeFileAtomicSync(join(dir, file), `${JSON.stringify(config, null, indent)}\n`, { mode })
}

/**
 * 注册一份行配置的 GET/POST 路由：GET 回当前配置；POST 校验后写入，回 `{ ok: true, config }`；
 * 请求体不是 JSON、校验不过、写不进都回 400 `{ ok: false, message }`。检查点的配置路由错误回答
 * 带 reason、写不进回 500，在 lib/checkpoints.js 里单独写。
 * @param {object} scope 带有 connection 服务的插件作用域（进来前已过鉴权）。
 * @param {{ path: string, file: string, parse: (value: unknown) => object, fallback: () => object, dir?: string }} route 路由地址、文件名、校验和默认配置；dir 覆盖数据目录（测试用）。
 * @returns {() => void} 注销函数。
 */
export function registerJsonConfigRoute(scope, { path, file, parse, fallback, dir, strictRead = false }) {
  return scope.connection.fetch.register({
    path,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      const configDir = dir ?? workbenchDataDir(process.env)
      if (request.method === 'GET' && strictRead) {
        try { return plainJsonResponse(parse(JSON.parse(readFileSync(join(configDir, file), 'utf8')))) }
        catch (error) {
          return error.code === 'ENOENT' ? plainJsonResponse(fallback()) : plainJsonResponse({ ok: false }, 503)
        }
      }
      if (request.method === 'GET') return plainJsonResponse(readJsonConfig(configDir, file, parse, fallback))
      let body
      try {
        body = await request.json()
      } catch {
        return plainJsonResponse({ ok: false, message: 'invalid request body' }, 400)
      }
      try {
        const config = parse(body)
        writeJsonConfig(configDir, file, config)
        return plainJsonResponse({ ok: true, config })
      } catch (error) {
        return plainJsonResponse({ ok: false, message: error instanceof Error ? error.message : String(error) }, 400)
      }
    },
  })
}
