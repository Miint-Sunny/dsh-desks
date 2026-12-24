/** Short selector copy; installation commands belong in the README. */
const copy = {
  zh: {
    names: { coding: '代码模式', full: '全开模式' },
    coding: '默认先加载标准模式中的常用工具，其他工具按需加载。',
    full: '默认从一开始就加载标准模式的全部工具定义。',
    lsp: '已启用 LSP',
    missing: 'LSP 未启用（未安装对应包）',
    mismatch: 'LSP 未启用（包版本与 DSH 不一致）',
    config: 'LSP 未启用（未配置语言服务器）',
    imports: 'LSP 未启用（组件无法加载）',
    mcp: '已加载共享 MCP',
    mcpUnavailable: '共享 MCP 未加载',
    join: '；', end: '。',
  },
  en: {
    names: { coding: 'Code mode', full: 'Full mode' },
    coding: 'By default, Code mode loads common Standard mode tools first and other tools on demand.',
    full: 'By default, Full mode loads all Standard mode tool definitions from the start.',
    lsp: 'LSP enabled',
    missing: 'LSP disabled (packages not installed)',
    mismatch: 'LSP disabled (package version mismatch)',
    config: 'LSP disabled (language server not configured)',
    imports: 'LSP disabled (components could not load)',
    mcp: 'Shared MCP loaded',
    mcpUnavailable: 'Shared MCP not loaded',
    join: '; ', end: '.',
  },
}

export function presetText(locale, kind, status, settings) {
  const words = copy[locale]
  const reason = status.ready ? 'lsp' : status.missing.length ? 'missing' : status.mismatched.length ? 'mismatch'
    : status.configurationUnavailable || settings.lspUnavailable ? 'config' : 'imports'
  const states = [words[reason]]
  if (settings.mcpUnavailable) states.push(words.mcpUnavailable)
  else if (settings.mcpRows.some(row => !row.disabled)) states.push(words.mcp)
  return { name: words.names[kind], description: words[kind] + (locale === 'zh' ? '' : ' ') + states.join(words.join) + words.end }
}
