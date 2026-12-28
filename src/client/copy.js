/** 几个功能共用的界面文字：设置表单和会话状态。状态词照 DSH 的词典；各功能自己的文字写在各自的模块里。 */
const SHARED_ZH = {
  'form.save': '保存',
  'form.saving': '正在保存…',
  'form.saveFailed': '保存失败：{message}',
  'form.readOnly': '本部署的设置为只读。',
  'session.status.running': '进行中',
  'session.status.approval': '等待审批',
  'session.status.planReview': '计划待审',
  'session.status.question': '等待回答',
}

const SHARED_EN = {
  'form.save': 'Save',
  'form.saving': 'Saving…',
  'form.saveFailed': 'Save failed: {message}',
  'form.readOnly': 'This deployment stores settings read-only.',
  'session.status.running': 'Running',
  'session.status.approval': 'Waiting for approval',
  'session.status.planReview': 'Plan awaiting review',
  'session.status.question': 'Waiting for answer',
}

// 占位符后面的数量词组。动词和代词要跟着数量一起变，长词组优先。
const CLIENT_SINGULAR = {
  days: 'day', 'active days': 'active day', 'baseline days': 'baseline day', 'metric deviations': 'metric deviation',
  items: 'item', tokens: 'token', requests: 'request', sessions: 'session', turns: 'turn', times: 'time',
  'unpriced models': 'unpriced model', 'heartbeat wake-ups': 'heartbeat wake-up', metrics: 'metric',
  anomalies: 'anomaly', compactions: 'compaction', retries: 'retry', minutes: 'minute', hours: 'hour',
  comments: 'comment', files: 'file', 'more files': 'more file', commits: 'commit', 'commits are': 'commit is',
  'files have': 'file has', 'files are': 'file is', 'items were': 'item was', options: 'option',
  'sessions to their': 'session to its', 'local resources': 'local resource', 'more approvals': 'more approval',
  lines: 'line', characters: 'character', bytes: 'byte', versions: 'version', scripts: 'script',
  stylesheets: 'stylesheet', images: 'image', tools: 'tool', entries: 'entry',
  'show exceptions': 'show exception', 'exact tool names': 'exact tool name',
  'new-tool calls': 'new-tool call', 'in-flight correlations': 'in-flight correlation',
  'items cannot be reliably estimated and were': 'item cannot be reliably estimated and was',
  models: 'model', 'App models': 'App model', 'models in the built-in catalog are': 'model in the built-in catalog is',
  differences: 'difference', changes: 'change', 'field changes': 'field change', 'custom values': 'custom value',
  'comparable days': 'comparable day',
}
// 只认数量字段，例如 “{protocol} requests” 里的协议名不作数量处理。
const CLIENT_COUNT_FIELDS = 'n|N|count|t|skipped|calls|pending|bytes|scripts|styles|images|models|changes|days|minutes|tokens|requests|sessions|value|median'
const CLIENT_COUNT = new RegExp(`\\{(${CLIENT_COUNT_FIELDS})\\} (${Object.keys(CLIENT_SINGULAR).sort((a, b) => b.length - a.length).join('|')})\\b`, 'g')
const CLIENT_PLURALS = new Intl.PluralRules('en')

/**
 * DSH 只替换占位符。给词典补上各个数量独立选择的单数形式，中文在同一键上复用原句。
 * 只改模板，避免误改标题、模型名等参数。返回包装 DSH 词典函数的函数。
 */
export function clientCountForms({ zh, en }) {
  const counts = new Map()
  for (const [key, template] of Object.entries(en)) {
    const forms = [key], fields = []
    for (const [phrase, field, plural] of template.matchAll(CLIENT_COUNT)) {
      fields.push(field)
      for (const form of forms.slice()) {
        const single = form + '.one-' + field
        zh[single] = zh[key]
        en[single] = en[form].replace(phrase, `{${field}} ${CLIENT_SINGULAR[plural]}`)
        forms.push(single)
      }
    }
    if (fields.length) counts.set(key, fields)
  }
  return translate => (key, values) => {
    let form = key
    for (const field of counts.get(key) ?? []) {
      if (CLIENT_PLURALS.select(Number(values?.[field])) === 'one') form += '.one-' + field
    }
    return translate(form, values)
  }
}

export function registerClientCopy(ctx, namespace, messages, label) {
  const bind = clientCountForms(messages)
  ctx.effect(() => ctx.locale.register(namespace, messages), label)
  return bind(ctx.locale.bind(namespace))
}

/**
 * 设置页 ui.SettingsForm 的 labels：保存、保存中、保存失败、只读四条各页共用（form.*），「设置暂不可用」各页自己给。
 * @param {Function} t 词典函数（app.t）。
 * @param {string | undefined} failed 保存失败的原因；没失败时 undefined。
 * @param {string} unavailableKey 这一页「设置暂不可用」的词典键。
 * @returns {{save: string, saving: string, saveFailed: string, readOnly: string, unavailable: string}} labels。
 */
export function settingsFormLabels(t, failed, unavailableKey) {
  return {
    save: t('form.save'), saving: t('form.saving'),
    saveFailed: failed === undefined ? '' : t('form.saveFailed', { message: failed }),
    readOnly: t('form.readOnly'), unavailable: t(unavailableKey),
  }
}
