/** 网页端的全部界面文字。中文先写，英文对照；状态词照 DSH 的词典（已完成、进行中、待处理、等待审批、等待回答、计划待审）。 */

const zh = {
  'wrap.summary': '这一轮的总结',
  'wrap.disconnected': '和 DSH 的连接已断开',
  'wrap.openFailed': '打开失败：{reason}',
  'wrap.openFailed.unknown': '未知原因',
  'wrap.toolRow': '收尾',
  'wrap.close': '关闭',
  'wrap.other': '输入其他答案',
  'wrap.send': '发送消息',
  'next.shortcut': '执行推荐的下一步（输入框为空时）',
  'notify.state.completed': '已完成',
  'notify.state.approval': '等待审批',
  'notify.state.question': '等待回答',
  'notify.state.planReview': '计划待审',
  'notify.stateLine': '{state}：{line}',
  'notify.page.summary': 'DSH 不在前台时发送 macOS 通知；点击通知打开对应会话。',
  'notify.page.summaryWindows': 'DSH 不在前台时发送系统通知；点击通知打开对应会话。',
  'notify.page.events': '会话进入这些状态时通知',
  'notify.page.event.completed': '已完成',
  'notify.page.event.approval': '等待审批',
  'notify.page.event.question': '等待回答',
  'notify.page.event.planReview': '计划待审',
  'notify.page.presets': '不通知这些预设的会话',
  'notify.page.other': '其他',
  'notify.page.notifyForeground': 'DSH 在前台时也发送通知',
  'notify.page.showFirstLine': '在通知里显示回复的第一句',
  'notify.page.showFirstLineHint': 'macOS 通知中心会保留通知里的文字。',
  'notify.page.showFirstLineHintWindows': 'Windows 通知中心会保留通知里的文字。',
  'notify.page.permissionInfo': '首次发送通知时，macOS 会请求通知权限；可在「系统设置 → 通知 → DeepSeek Harness」中修改。',
  'notify.page.permissionInfoWindows': '可在「设置 → 系统 → 通知」中修改通知权限；DeepSeek Harness 发出第一条通知后才会出现在列表中。开启「请勿打扰」时，通知只进入通知中心，不弹出。',
  'form.save': '保存',
  'form.saving': '正在保存…',
  'form.saveFailed': '保存失败：{message}',
  'form.readOnly': '本部署的设置为只读。',
  'notify.page.retry': '重试',
  'notify.form.unavailable': '通知设置暂不可用',
  'review.running': '会话进行中，结束后才能回退。仍可添加评论，发送的消息排在本轮之后。',
  'review.loading': '正在读取本轮改动…',
  'review.missingTitle': '本轮改动已不可用',
  'review.missingBody': 'DSH 重启或会话卸载后，无法再查看或回退本轮改动。',
  'review.revertedStrip': '已回退：{what}',
  'review.commentAt': '评论 · 第 {line} 行',
  'review.commentPlaceholder': '例如：这里改成只在提交时校验',
  'review.commentAdd': '添加评论',
  'review.commentSave': '保存',
  'review.commentCancel': '取消',
  'review.commentEdit': '编辑',
  'review.commentDelete': '删除',
  'review.selectLine': '选择第 {line} 行',
  'review.commentAria': '在第 {line} 行添加评论',
  'review.footerComments': '{n} 条评论',
  'review.toDraft': '添加到输入框',
  'review.toDraftFailed': '未能添加到输入框：输入框正在发送消息，请稍后重试。',
  'review.send': '发送消息',
  'review.queueSend': '排队发送',
  'review.sendFailed': '发送失败：{reason}',
  'review.disconnected': '和 DSH 的连接已断开',
  'session.status.running': '进行中',
  'session.status.approval': '等待审批',
  'session.status.planReview': '计划待审',
  'session.status.question': '等待回答',
  'sessionTitle.retitle': '重新生成标题',
}

const en = {
  'wrap.summary': 'This turn’s summary',
  'wrap.disconnected': 'the connection to DSH is down',
  'wrap.openFailed': 'Open failed: {reason}',
  'wrap.openFailed.unknown': 'unknown reason',
  'wrap.toolRow': 'Wrap-up',
  'wrap.close': 'Close',
  'wrap.other': 'Enter another answer',
  'wrap.send': 'Send message',
  'next.shortcut': 'Run the recommended next step (when the composer is empty)',
  'notify.state.completed': 'Completed',
  'notify.state.approval': 'Waiting for approval',
  'notify.state.question': 'Waiting for an answer',
  'notify.state.planReview': 'Plan review',
  'notify.stateLine': '{state}: {line}',
  'notify.page.summary': 'Sends macOS notifications while DSH is not in the foreground. Clicking a notification opens its session.',
  'notify.page.summaryWindows': 'Sends system notifications while DSH is not in the foreground. Clicking a notification opens its session.',
  'notify.page.events': 'Notify when a session enters these states',
  'notify.page.event.completed': 'Completed',
  'notify.page.event.approval': 'Waiting for approval',
  'notify.page.event.question': 'Waiting for an answer',
  'notify.page.event.planReview': 'Plan review',
  'notify.page.presets': 'Skip sessions on these agent presets',
  'notify.page.other': 'Other',
  'notify.page.notifyForeground': 'Also notify while DSH is in the foreground',
  'notify.page.showFirstLine': 'Show the first line of the reply in the notification',
  'notify.page.showFirstLineHint': 'macOS Notification Center keeps the text of notifications.',
  'notify.page.showFirstLineHintWindows': 'Windows keeps the text of notifications in notification center.',
  'notify.page.permissionInfo': 'macOS asks for notification permission the first time. Change it in System Settings → Notifications → DeepSeek Harness.',
  'notify.page.permissionInfoWindows': 'Change notification permission in Settings → System → Notifications. DeepSeek Harness is listed there only after it sends its first notification. With Do not disturb on, notifications go to notification center without popping up.',
  'form.save': 'Save',
  'form.saving': 'Saving…',
  'form.saveFailed': 'Save failed: {message}',
  'form.readOnly': 'This deployment stores settings read-only.',
  'notify.page.retry': 'Retry',
  'notify.form.unavailable': 'Notification settings are unavailable',
  'review.running': 'The session is running; roll back after it finishes. Comments can still be added; sent messages queue after this turn.',
  'review.loading': 'Reading this turn’s changes…',
  'review.missingTitle': "This turn's changes are no longer available",
  'review.missingBody': "After DSH restarts or the session is unloaded, this turn's changes cannot be viewed or rolled back.",
  'review.revertedStrip': 'Rolled back {what}',
  'review.commentAt': 'Comment · line {line}',
  'review.commentPlaceholder': 'e.g. validate on submit instead',
  'review.commentAdd': 'Add comment',
  'review.commentSave': 'Save',
  'review.commentCancel': 'Cancel',
  'review.commentEdit': 'Edit',
  'review.commentDelete': 'Delete',
  'review.selectLine': 'Select line {line}',
  'review.commentAria': 'Add comment on line {line}',
  'review.footerComments': '{n} comments',
  'review.toDraft': 'Add to input',
  'review.toDraftFailed': 'Could not add it to the input: a message is being sent. Try again shortly.',
  'review.send': 'Send message',
  'review.queueSend': 'Queue send',
  'review.sendFailed': 'Send failed: {reason}',
  'review.disconnected': 'the connection to DSH is down',
  'session.status.running': 'Running',
  'session.status.approval': 'Waiting for approval',
  'session.status.planReview': 'Plan awaiting review',
  'session.status.question': 'Waiting for answer',
  'sessionTitle.retitle': 'Regenerate title',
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
  models: 'model', 'App models': 'App model', 'models in the App catalog are': 'model in the App catalog is',
  differences: 'difference', changes: 'change', 'field changes': 'field change', 'custom values': 'custom value',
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
