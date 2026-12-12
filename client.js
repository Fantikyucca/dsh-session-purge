/**
 * dsh-session-purge — client half.
 *
 * Adds "删除会话" to the sidebar session context menu. The item opens a self-contained confirm
 * dialog (plain DOM, themed with the app's --dsw-alias-* variables), then calls the host route and
 * refreshes the session list so the row disappears.
 */

window.__ModuleLoader__.load({
  id: '@fantikyucca/dsh-session-purge',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    const NS = 'session-delete'

    const zh = {
      'menu.delete': '删除会话',
      'dialog.title': '永久删除会话',
      'dialog.body': '此操作会从磁盘永久删除会话「{title}」的全部记录，无法恢复。',
      'dialog.bodyUnknown': '此操作会从磁盘永久删除该会话的全部记录，无法恢复。',
      'dialog.cancel': '取消',
      'dialog.confirm': '永久删除',
      'dialog.busy': '正在删除…',
      'toast.deleted': '已永久删除会话',
      'toast.refreshed': '会话已不存在，列表已刷新',
      'error.in-use': '该会话正在运行，无法删除。请先停止它。',
      'error.rejected': '当前连接不允许这个操作。',
      'error.generic': '删除失败，请稍后重试。',
    }

    const en = {
      'menu.delete': 'Delete session',
      'dialog.title': 'Delete session permanently',
      'dialog.body': 'This permanently removes every record of "{title}" from disk. It cannot be undone.',
      'dialog.bodyUnknown': 'This permanently removes every record of the session from disk. It cannot be undone.',
      'dialog.cancel': 'Cancel',
      'dialog.confirm': 'Delete permanently',
      'dialog.busy': 'Deleting…',
      'toast.deleted': 'Session deleted permanently',
      'toast.refreshed': 'Session was already gone; list refreshed',
      'error.in-use': 'The session is running right now. Stop it first.',
      'error.rejected': 'This connection does not allow the operation.',
      'error.generic': 'Delete failed. Try again.',
    }

    const prefersChinese = typeof navigator !== 'undefined'
      && String(navigator.language ?? '').toLowerCase().startsWith('zh')
    const fallbackDictionary = prefersChinese ? zh : en

    function fallbackTranslate(key) {
      return fallbackDictionary[key] ?? zh[key] ?? key
    }

    function makeTranslator(ctx) {
      try {
        if (ctx.locale && typeof ctx.locale.bind === 'function') {
          const bound = ctx.locale.bind(NS)
          if (typeof bound === 'function') {
            return (key) => {
              try {
                return bound(key) ?? fallbackTranslate(key)
              } catch {
                return fallbackTranslate(key)
              }
            }
          }
        }
      } catch {
        // Fall back to the bundled Chinese strings.
      }
      return fallbackTranslate
    }

    function registerLocale(ctx) {
      try {
        if (ctx.locale && typeof ctx.locale.register === 'function') {
          ctx.locale.register(NS, { zh, en })
        }
      } catch (error) {
        console.warn('[session-delete] locale registration failed', error)
      }
    }

    let openDialog = false

    function style(element, rules) {
      Object.assign(element.style, rules)
      return element
    }

    function buildDialog(t, title) {
      const overlay = style(document.createElement('div'), {
        position: 'fixed',
        inset: '0',
        zIndex: '2147483000',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
        background: 'rgba(0, 0, 0, 0.45)',
      })
      overlay.setAttribute('role', 'presentation')

      const panel = style(document.createElement('div'), {
        width: '100%',
        maxWidth: '440px',
        boxSizing: 'border-box',
        padding: '20px',
        borderRadius: '14px',
        background: 'var(--dsw-alias-bg-layer-1, #1f1f24)',
        border: '1px solid var(--dsw-alias-border-l1, rgba(255,255,255,0.12))',
        boxShadow: '0 18px 48px rgba(0,0,0,0.45)',
        color: 'var(--dsw-alias-label-primary, #f2f3f5)',
        fontFamily: 'var(--dsw-font-family, system-ui, -apple-system, "Segoe UI", sans-serif)',
        fontSize: '14px',
        lineHeight: '1.6',
      })
      panel.setAttribute('role', 'dialog')
      panel.setAttribute('aria-modal', 'true')

      const heading = style(document.createElement('div'), {
        fontSize: '16px',
        fontWeight: '600',
        marginBottom: '8px',
      })
      heading.textContent = t('dialog.title')

      const body = style(document.createElement('div'), {
        color: 'var(--dsw-alias-label-tertiary, #a9adb6)',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
      })
      const trimmed = typeof title === 'string' ? title.trim() : ''
      body.textContent = trimmed.length > 0
        ? t('dialog.body').replace('{title}', trimmed)
        : t('dialog.bodyUnknown')

      const actions = style(document.createElement('div'), {
        display: 'flex',
        justifyContent: 'flex-end',
        gap: '10px',
        marginTop: '20px',
      })

      const cancel = style(document.createElement('button'), {
        padding: '7px 14px',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.18))',
        background: 'transparent',
        color: 'inherit',
        cursor: 'pointer',
        fontSize: '13px',
      })
      cancel.type = 'button'
      cancel.textContent = t('dialog.cancel')

      const confirm = style(document.createElement('button'), {
        padding: '7px 14px',
        borderRadius: '8px',
        border: '1px solid transparent',
        background: 'var(--dsw-alias-state-error-primary, #e5484d)',
        color: '#ffffff',
        cursor: 'pointer',
        fontSize: '13px',
        fontWeight: '600',
      })
      confirm.type = 'button'
      confirm.textContent = t('dialog.confirm')

      actions.append(cancel, confirm)
      panel.append(heading, body, actions)
      overlay.append(panel)
      return { overlay, panel, cancel, confirm }
    }

    function toast(ctx, t, message, danger) {
      const node = style(document.createElement('div'), {
        position: 'fixed',
        left: '50%',
        bottom: '28px',
        transform: 'translateX(-50%)',
        zIndex: '2147483001',
        maxWidth: '70vw',
        padding: '9px 16px',
        borderRadius: '10px',
        background: danger ? 'var(--dsw-alias-state-error-primary, #e5484d)' : 'var(--dsw-alias-bg-overlay, rgba(40,42,48,0.96))',
        color: danger ? '#ffffff' : 'var(--dsw-alias-label-primary, #f2f3f5)',
        border: '1px solid var(--dsw-alias-border-l1, rgba(255,255,255,0.12))',
        boxShadow: '0 10px 30px rgba(0,0,0,0.35)',
        fontSize: '13px',
        pointerEvents: 'none',
      })
      node.textContent = message
      document.body.append(node)
      setTimeout(() => node.remove(), 2600)
    }

    /**
     * Drop the deleted row from the live sidebar store. The service behind `ctx.sessions` exposes no
     * public list refresh in every release, so prefer its local removal reducer and fall back to a
     * host list pull when one is available.
     * @param ctx - Client plugin context.
     * @param sessionId - the session that no longer exists on disk.
     */
    async function forgetSession(ctx, sessionId) {
      const sessions = ctx.sessions
      if (!sessions) return
      if (typeof sessions.handleSessionRemoved === 'function') {
        try { sessions.handleSessionRemoved(sessionId) } catch (error) { console.warn('[session-delete] local removal failed', error) }
      }
      if (typeof sessions.refresh === 'function') {
        try { await sessions.refresh() } catch (error) { console.warn('[session-delete] list refresh failed', error) }
      }
    }

    function askAndDelete(ctx, t, sessionId, title) {
      if (openDialog) return Promise.resolve()
      openDialog = true
      return new Promise((resolve) => {
        const ui = buildDialog(t, title)
        document.body.append(ui.overlay)
        ui.cancel.focus()

        let settled = false
        const close = () => {
          if (settled) return
          settled = true
          openDialog = false
          ui.overlay.remove()
          document.removeEventListener('keydown', onKey, true)
          resolve()
        }
        const onKey = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            close()
          }
        }
        document.addEventListener('keydown', onKey, true)
        ui.overlay.addEventListener('mousedown', (event) => {
          if (event.target === ui.overlay) close()
        })
        ui.cancel.addEventListener('click', close)

        ui.confirm.addEventListener('click', async () => {
          ui.confirm.disabled = true
          ui.cancel.disabled = true
          ui.confirm.textContent = t('dialog.busy')
          try {
            const response = await fetch('/session-delete/api/delete', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ sessionId }),
            })
            if (response.ok) {
              close()
              toast(ctx, t, t('toast.deleted'))
              await forgetSession(ctx, sessionId)
              return
            }
            if (response.status === 409) {
              toast(ctx, t, t('error.in-use'), true)
            } else if (response.status === 404) {
              close()
              toast(ctx, t, t('toast.refreshed'))
              await forgetSession(ctx, sessionId)
              return
            } else if (response.status === 401 || response.status === 403) {
              toast(ctx, t, t('error.rejected'), true)
            } else {
              toast(ctx, t, t('error.generic'), true)
            }
          } catch (error) {
            console.warn('[session-delete] delete request failed', error)
            toast(ctx, t, t('error.generic'), true)
          }
          ui.confirm.disabled = false
          ui.cancel.disabled = false
          ui.confirm.textContent = t('dialog.confirm')
        })
      })
    }

    function apply(ctx) {
      const t = makeTranslator(ctx)
      ctx.effect(() => registerLocale(ctx), 'session-delete locale')

      ctx.effect(() => ctx.contextMenus.register({
        id: 'session.delete',
        target: 'session',
        order: 650,
        resolve(target) {
          const sessionId = target && target.sessionId
          if (typeof sessionId !== 'string' || sessionId.length === 0) return []
          const title = target && typeof target.displayTitle === 'string' ? target.displayTitle : ''
          return [{
            id: 'session.delete',
            label: t('menu.delete'),
            danger: true,
            separatorBefore: true,
            afterContent: true,
            run: () => askAndDelete(ctx, t, sessionId, title),
          }]
        },
      }), 'session-delete menu')
    }

    exports.apply = apply
    exports.inject = ['contextMenus', 'sessions', 'locale']
    return module.exports
  },
})
