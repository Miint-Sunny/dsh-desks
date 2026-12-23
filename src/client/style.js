/** dsh-workbench 网页端的样式。颜色用 DSH 的 --dsw-alias-* 变量（跟随深浅色），任务条的位置和宽度照官方 TodoPanel 的算法。 */

const CSS = `
.dwb-select-field{display:grid;gap:6px;min-width:0}
.dwb-select-field>span:last-child{display:block;min-width:0}
.dwb-select-trigger{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;min-height:36px;padding:0 14px;border:0;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);font:inherit;cursor:pointer}
.dwb-select-trigger>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dwb-select-trigger>svg{flex:none}
.dwb-select-trigger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dwb-select-trigger:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}

.dwb-row-sep{flex:none;width:2px;height:2px;margin:0 8px;border-radius:50%;background:var(--dsw-alias-label-caption)}
.dwb-row-summary{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--dsh-content-font-size-secondary,13px);line-height:calc(24px + var(--dsh-content-font-delta,0px))}
.dwb-row-summary[data-error]{color:var(--dsw-alias-state-error-primary)}
.dwb-row-suffix{flex:none;display:inline-flex;align-items:center;margin-left:8px}
.dwb-row-link{margin:0;padding:0;border:none;background:none;font:inherit;color:inherit;cursor:pointer;text-decoration:underline dotted;text-decoration-thickness:1px;text-underline-offset:3px}
.dwb-row-link:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}

.dwb-wrapup-close{flex:none;margin:-3px -3px -3px 0}
.dwb-wrapup-other{display:grid;grid-template-columns:minmax(0,1fr);align-items:center;min-width:0;border-radius:var(--dsw-radius-md);font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}
.dwb-wrapup-other input{grid-area:1/1;min-width:0;width:100%;height:36px;padding:0;padding-inline:10px 42px;border:0;outline:0;background:transparent;color:inherit;font:inherit}
.dwb-wrapup-other input::placeholder{color:var(--dsw-alias-label-secondary)}
.dwb-wrapup-other button{grid-area:1/1;justify-self:end;margin-inline-end:4px;display:grid;place-items:center;width:28px;height:28px;padding:0;border:0;border-radius:var(--dsw-radius-sm);color:inherit;background:transparent;cursor:pointer}
.dwb-wrapup-other button:disabled{color:var(--dsw-alias-label-tertiary);cursor:default;pointer-events:none}
.dwb-wrapup-other:focus-within{background:var(--dsw-alias-interactive-bg-hover)}
.dwb-wrapup-other:has(input:focus),.dwb-wrapup-other button:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
@media (hover:hover){.dwb-wrapup-other:hover,.dwb-wrapup-other button:enabled:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.dwb-wrapup-results{list-style:none;margin:0;padding:0;display:grid;gap:2px}
.dwb-wrapup-res{display:flex;align-items:center;gap:8px;width:100%;min-height:28px;padding:2px 10px;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;text-align:left}
.dwb-wrapup-res-ico{display:grid;flex:none;place-items:center;width:16px;height:16px;color:var(--dsw-alias-label-tertiary)}
.dwb-wrapup-res-title{flex:0 1 auto;min-width:0;overflow-wrap:anywhere}
.dwb-wrapup-res-detail{flex:1 1 0;min-width:0;overflow-wrap:anywhere;color:var(--dsw-alias-label-tertiary)}
.dwb-wrapup-res-go{display:grid;flex:none;place-items:center;width:16px;height:16px;color:var(--dsw-alias-label-caption)}
.dwb-wrapup-res[data-open]{cursor:pointer;text-decoration:none}
.dwb-wrapup-res[data-open]:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dwb-wrapup-res[data-open]:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.dwb-next-keys{margin-left:6px;flex:none;color:inherit;opacity:.55}
.dwb-wrapup-note{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);display:flex;gap:6px;align-items:center}
.dwb-wrapup-note[data-tone=error]{color:var(--dsw-alias-state-error-primary)}
.dwb-linklike{color:var(--dsw-alias-link);cursor:pointer;background:none;border:none;padding:0;font:inherit}
.dwb-linklike:disabled{opacity:.4;cursor:default}
.dwb-notify-page{display:grid;gap:14px;padding:18px 24px 22px}
.dwb-notify-group{display:grid;gap:8px;justify-items:start}
.dwb-notify-group>h4{margin:0;font-size:14px;font-weight:500;color:var(--dsw-alias-label-primary);justify-self:stretch}
.dwb-notify-hint{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);margin:0;justify-self:stretch;display:grid;gap:2px}
.dwb-notify-info{background:var(--dsw-alias-interactive-bg-hover);border-radius:var(--dsw-radius-lg);padding:10px 12px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
`

/**
 * 回答和提问下方的图标排（官方 ui-chat 的 MessageIconActions，排是带 data-clock 的 div）：官方按钮之间隔 8px，这里收到 2px；回答排最后的时间那一格（用量和时间）离前面的按钮 4px，格内间隔 6px。
 * 工作台加进这一排的按钮组（rerun 的 .dwb-rr）用同一个 --dwb-icon-gap，排里每个按钮之间都一样宽。选择器带元素名，比官方的单个类名优先。
 */
const ICON_ROW_CSS = `
div[data-clock]{--dwb-icon-gap:2px;gap:var(--dwb-icon-gap)}
div[data-clock='end'] > span:last-child{margin-left:4px;gap:6px}
`

/** 把样式挂到文档上；返回移除函数。 */
function mountStyle(ctx) {
  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.plugin = 'dsh-workbench'
    style.textContent = CSS + ICON_ROW_CSS
    document.head.appendChild(style)
    return () => { style.remove() }
  }, 'dsh-workbench: styles')
}

/**
 * 把一个功能行的样式挂到文档上，各功能行挂载时用；没有 document 的环境（node 里的测试）什么也不做。
 * @param {string} plugin style 元素的 data-plugin，例如 dsh-workbench-turn-nav。
 * @param {string} css 样式文字。
 * @returns {() => void} 移除函数。
 */
export function mountModuleStyle(plugin, css) {
  if (typeof document === 'undefined') return () => {}
  const style = document.createElement('style')
  style.dataset.plugin = plugin
  style.textContent = css
  document.head.appendChild(style)
  return () => { style.remove() }
}
