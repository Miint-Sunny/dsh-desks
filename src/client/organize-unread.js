export function createOrganizeStatusStore(fetchJson = async (path) => {
  const response = await fetch(path, { credentials: 'same-origin' })
  return { status: response.status, body: await response.json().catch(() => undefined) }
}) {
  let snapshot = { available: false, sessions: {} }
  const listeners = new Set()
  let inFlight
  let followUp = false
  let refreshTimer
  let requested = 0
  const publish = next => {
    snapshot = next
    for (const listener of listeners) listener()
  }
  const cancelRefresh = () => {
    if (refreshTimer !== undefined) clearTimeout(refreshTimer)
    refreshTimer = undefined
    followUp = false
  }
  const store = {
    getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    scheduleRefresh() {
      // 结束前后的快照可能相同。收到通知就记下补读，计时器到期只负责尝试发出请求。
      if (followUp) return
      followUp = true
      refreshTimer = setTimeout(() => {
        refreshTimer = undefined
        void store.load()
      }, 250)
    },
    cancelRefresh,
    load({ fresh = false, followUp: needsFollowUp = false } = {}) {
      if (inFlight !== undefined && !fresh) {
        if (needsFollowUp) followUp = true
        return inFlight
      }
      // 并入在途请求时不能清掉补读。只有真正发起的请求（包括重连）才覆盖它。
      cancelRefresh()
      const mine = ++requested
      inFlight = (async () => {
        try {
          const { body } = await fetchJson('api/dsh-workbench.session-status')
          if (mine !== requested) return
          if (body?.ok === true && body.state?.sessions && typeof body.state.sessions === 'object') {
            publish({ available: true, sessions: body.state.sessions })
          } else {
            publish({ available: false, sessions: {} })
          }
        } catch {
          if (mine !== requested) return
          publish({ available: false, sessions: {} })
        } finally {
          if (mine === requested) {
            inFlight = undefined
            if (followUp && refreshTimer === undefined) void store.load()
          }
        }
      })()
      return inFlight
    },
  }
  return store
}
