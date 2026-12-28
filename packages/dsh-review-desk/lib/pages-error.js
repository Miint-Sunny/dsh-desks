/**
 * 网页发布（dsh-workbench/pages）共用的错误类型、宿主与网页端的中英文句子和字节数写法。错误的
 * message 会原样交给模型（工具抛错时 DSH 把它作为工具结果给模型），也会显示给用户（对话里的
 * 工具行、文件预览的「发布为页面」），所以写成完整的一句话：哪个文件、为什么、怎么办。message
 * 默认是中文；publish_page 按界面语言另取英文（lib/pages-tool.js），网页端按 key 和 params 取
 * PAGES_ERRORS 里的同一句（src/client/pages.js 的 pages.err.*）。
 * 本模块不 import 任何 @deepseek-ai 包。
 */

/** 工具结果和手动发布的预览最多列出前十条资源警告。 */
export const PUBLISH_WARNINGS_SHOWN = 10

/** 带词典键的报错：工具和网页端（词条 pages.err.<键>）共用。`{名字}` 由 params 填。 */
export const PAGES_ERRORS = {
  zh: {
    'not-a-relative-path': '路径 {path} 必须是工作区中的相对路径。',
    'file-missing': '文件 {path} 不存在。',
    'not-a-file': '文件 {path} 不是普通文件。',
    'outside-workspace': '文件 {path} 在工作区之外，不能发布。',
    changed: '文件 {path} 在读取时发生变化，请重试。',
    'not-html-extension': '文件 {path} 不是 HTML。请使用 .html 或 .htm 文件。',
    'not-html-binary': '文件 {path} 不是 HTML（内容是二进制）。',
    'html-too-large': '文件 {path} 大小为 {size}，超过 {limit} 的上限。',
    'unknown-asset-type': '无法识别资源 {path} 的类型，不能内联。',
    'asset-too-large': '资源 {path} 大小为 {size}，超过单个资源 {limit} 的上限。请压缩后重新发布；脚本和样式也可以改为从 cdnjs、jsDelivr 或 unpkg 加载。',
    'published-too-large': '发布后的页面超过 32 MiB。',
    'page-too-large': '内联后整页超过 {limit}（放进 {path} 时达到 {output}）：同一资源每引用一次，页面中就多一份完整副本。请减少引用次数，或压缩大图后重新发布。',
    'too-many-assets': '这一版引用的资源超过 {max} 个（第 {next} 个是 {path}）。减少引用的数量再发布。',
    'assets-too-large': '这一版的资源总共超过 {limit} 的上限（加上 {path} 的 {size} 将达到 {total}）。减少或压缩资源再发布。',
    'page-ids-exhausted': '页面 ID 前缀 {base} 的四位编号已用尽。请改用含有其他英文字母或数字的标题。',
    'invalid-page-id': '页面 ID 不合法：{id}',
    'page-corrupt': '页面 {id} 的记录已损坏，无法添加版本。请省略页面 ID 重新发布。已有同来源的可用页面时将添加新版本，否则新建页面。',
    'page-missing': '页面 {id} 不存在。',
    'trash-ids-exhausted': '回收目录中已有过多同名记录，无法删除页面 {id}，请重试。',
    'page-exists': '页面 {id} 已存在，无法用同一个 ID 恢复。',
  },
  en: {
    'not-a-relative-path': 'The path {path} must be a relative path in the workspace.',
    'file-missing': 'The file {path} does not exist.',
    'not-a-file': '{path} is not a regular file.',
    'outside-workspace': 'The file {path} is outside the workspace and cannot be published.',
    changed: 'The file {path} changed while it was being read. Try again.',
    'not-html-extension': '{path} is not an HTML file. Use a .html or .htm file.',
    'not-html-binary': '{path} is not an HTML file: its content is binary.',
    'html-too-large': 'The file {path} is {size}, over the {limit} limit.',
    'unknown-asset-type': 'The type of the asset {path} is not recognized, so it cannot be inlined.',
    'asset-too-large': 'The asset {path} is {size}, over the {limit} limit for one asset. Compress it and publish again. Scripts and styles can also be loaded from cdnjs, jsDelivr or unpkg.',
    'published-too-large': 'The published page is over 32 MiB.',
    'page-too-large': 'The page is over {limit} after inlining (it reached {output} while adding {path}). Each reference to an asset adds a full copy of it. Reference it fewer times, or compress large images and publish again.',
    'too-many-assets': 'This version references more than {max} assets (number {next} is {path}). Reference fewer assets, then publish again.',
    'assets-too-large': 'The assets of this version are over the {limit} limit in total (adding {path} at {size} would make {total}). Remove or compress assets, then publish again.',
    'page-ids-exhausted': 'All four-digit page IDs that start with {base} are used. Use a title with other letters or digits.',
    'invalid-page-id': 'The page ID is not valid: {id}',
    'page-corrupt': 'Page {id} has damaged metadata and cannot accept another version. Publish without a page ID to update an available page from the same source or create a new page.',
    'page-missing': 'The page {id} does not exist.',
    'trash-ids-exhausted': 'The trash has no free name for page {id} at this time. Try deleting it again.',
    'page-exists': 'The page {id} already exists, so it cannot be restored with the same ID.',
  },
}

/** 只有宿主用的句子：找不到工作区、内联警告、给模型的结果文字和兜底标题。 */
const PAGES_HOST_TEXT = {
  zh: {
    'no-workspace': '找不到会话的工作区目录，不能发布。',
    'default-title': '页面',
    'result': '已发布页面“{title}”第 {n} 版（页面 ID {id}）。用户可以点击本次调用结果行的“打开”在右侧栏查看，也可以在侧边栏的“页面”中查看。',
    'result-warnings': '但有 {count} 处资源没有内联，页面在预览沙箱中可能显示不全：',
    'result-more': '（另有 {count} 条未列出。）',
    'warn-read-failed': '资源 {path} 读取失败（{reason}），页面在沙箱中可能无法加载它。',
    'warn-css-import': '样式里的 @import（{url}）不支持，没有内联；页面在沙箱中可能无法加载它。',
    'warn-css-escape': '样式里的 {url} 有 %2f、%5c、%00 这类编码（解码后是路径分隔符或 NUL），没有内联；页面在沙箱中无法加载它。',
    'warn-css-not-image': '样式里的 {url} 不是相对路径的图片，没有内联；页面在沙箱中可能无法加载它。',
    'noun-script': '脚本',
    'noun-style': '样式表',
    'noun-image': '图片',
    'warn-root': '{url} 使用站点根路径，无法内联。请改用相对路径。',
    'warn-query': '{noun} {url} 的地址带 ? 或 #，没有内联；页面在沙箱中可能无法加载它。',
    'warn-escape': '{noun} {url} 有 %2f、%5c、%00 这类编码（解码后是路径分隔符或 NUL），没有内联；页面在沙箱中无法加载它。',
    'warn-outside': '{noun} {url} 在 HTML 所在目录之外，没有内联；页面在沙箱中无法加载它。',
    'warn-image-type': '图片 {url} 的类型不在内联范围（png、jpg、gif、svg、webp、ico），没有内联；页面在沙箱中无法显示它。',
    'warn-base-href': '页面里有 <base href>，相对路径不按 HTML 所在目录解析，这一版没有内联任何资源；页面在沙箱中可能无法加载它们。',
    'warn-module': '模块脚本 {url}：其中 import 的相对路径文件不会内联；页面在沙箱中可能无法加载它们。',
    'warn-style-attribute': '元素的行内样式里的 {url} 没有内联；页面在沙箱中可能无法加载它。',
    'warn-srcset': 'srcset 里的图片（{url}）没有内联；页面在沙箱中可能无法显示它们。',
    'warn-source': 'source 元素的 src（{url}）没有内联；页面在沙箱中可能无法加载它。',
    'warn-poster': 'poster 封面图（{url}）没有内联；页面在沙箱中可能无法显示它。',
  },
  en: {
    'no-workspace': 'The workspace folder of the session was not found, so the page cannot be published.',
    'default-title': 'Page',
    'result': 'Published page “{title}”, version {n} (page ID {id}). The user can open it in the right sidebar with Open on this call’s row, or view it under Pages in the sidebar.',
    'result-warnings': 'Assets not inlined: {count}. The page may be incomplete in the preview sandbox:',
    'result-more': '({count} more not listed.)',
    'warn-read-failed': 'Could not read the asset {path} ({reason}). The page may not be able to load it in the sandbox.',
    'warn-css-import': '@import ({url}) in a style is not supported and was not inlined. The page may not be able to load it in the sandbox.',
    'warn-css-escape': '{url} in a style contains %2f, %5c or %00 (a path separator or NUL once decoded) and was not inlined. The page cannot load it in the sandbox.',
    'warn-css-not-image': '{url} in a style is not an image with a relative path and was not inlined. The page may not be able to load it in the sandbox.',
    'noun-script': 'Script',
    'noun-style': 'Stylesheet',
    'noun-image': 'Image',
    'warn-root': 'Cannot inline {url} because it starts at the site root. Use a relative path.',
    'warn-query': '{noun} {url} has ? or # in its address and was not inlined. The page may not be able to load it in the sandbox.',
    'warn-escape': '{noun} {url} contains %2f, %5c or %00 (a path separator or NUL once decoded) and was not inlined. The page cannot load it in the sandbox.',
    'warn-outside': '{noun} {url} is outside the folder of the HTML file and was not inlined. The page cannot load it in the sandbox.',
    'warn-image-type': 'Image {url} is not a type that can be inlined (png, jpg, gif, svg, webp, ico). The page cannot show it in the sandbox.',
    'warn-base-href': 'The page has <base href>, so relative paths do not resolve from the folder of the HTML file. No assets were inlined in this version, and the page may not be able to load them in the sandbox.',
    'warn-module': 'Module script {url}: relative files that it imports are not inlined. The page may not be able to load them in the sandbox.',
    'warn-style-attribute': '{url} in an inline style attribute was not inlined. The page may not be able to load it in the sandbox.',
    'warn-srcset': 'Images in srcset ({url}) were not inlined. The page may not be able to show them in the sandbox.',
    'warn-source': 'The src of a source element ({url}) was not inlined. The page may not be able to load it in the sandbox.',
    'warn-poster': 'The poster image ({url}) was not inlined. The page may not be able to show it in the sandbox.',
  },
}

/**
 * 按语言取一句话：名字以 Bytes 结尾的值是字节数，换算好了插进去掉后缀的占位符。
 * @param {'zh' | 'en'} locale 语言。
 * @param {string} key PAGES_ERRORS 或宿主句子的键。
 * @param {object} [params] 占位符的值。
 * @returns {string} 句子。
 */
export function pagesCopyText(locale, key, params = {}) {
  const template = PAGES_ERRORS[locale][key] ?? PAGES_HOST_TEXT[locale][key]
  const bytesText = locale === 'en' ? n => `${n} B` : undefined
  const values = Object.fromEntries(Object.entries(params).map(([name, value]) => (name.endsWith('Bytes')
    ? [name.slice(0, -'Bytes'.length), formatBytes(value, bytesText)] : [name, value])))
  return template.replace(/\{(\w+)\}/g, (_, name) => String(values[name]))
}

/** 网页发布的错误：code 供路由选 HTTP 状态、供测试断言；message 给模型看；key 和 params 按语言取字。 */
export class PagesError extends Error {
  /**
   * @param {string} code 错误种类，如 'not-found'、'outside-workspace'、'asset-too-large'。
   * @param {string | object} [message] 给模型看的原因；不是字符串时它就是 details，原因按键取词典里的中文。
   * @param {{size?: number, key?: string, params?: object}} [details] 超限时文件的字节数；词典键（缺省同 code）
   *   和插进那句话的值，名字以 Bytes 结尾的是字节数。
   */
  constructor(code, message, details = {}) {
    const fromCopy = typeof message !== 'string'
    if (fromCopy) details = message ?? {}
    const key = details.key ?? code
    super(fromCopy ? pagesCopyText('zh', key, details.params) : message)
    this.name = 'PagesError'
    this.code = code
    this.size = details.size
    this.key = key
    this.params = details.params
    /** message 取自词典时为 true，可以换成另一种语言。 */
    this.fromCopy = fromCopy
  }
}

const PAGES_KIB = 1024
const PAGES_MIB = 1024 * 1024

/**
 * 字节数的写法：不到 1 KB 写字节，不到 1 MiB 写 KB，再大写 MiB（如「182 KB」「6.2 MiB」）。
 * 宿主与客户端共用同一份实现。
 * @param {number} bytes 字节数。
 * @param {(n: number) => string} [bytesText] 不到 1 KB 时的写法；网页端按界面语言传。
 * @returns {string} 例如「182 KB」「6.2 MiB」「4 MiB」。
 */
export function formatBytes(bytes, bytesText = n => `${n} 字节`) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 KB'
  if (bytes < PAGES_KIB) return bytesText(bytes)
  if (bytes < PAGES_MIB) return `${Math.round(bytes / PAGES_KIB)} KB`
  const mib = bytes / PAGES_MIB
  return `${Number.isInteger(mib) ? mib : mib.toFixed(1)} MiB`
}
