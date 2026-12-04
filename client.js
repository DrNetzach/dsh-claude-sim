/**
 * dsh-claude-sim — Web Client half (M4, docs/DESIGN.md §3.4, §4.8, §4.9).
 * Registers composer dock button and general settings row (reminder card is rendered as in-chat Markdown by Core).
 */

window.__ModuleLoader__.load({
  id: 'dsh-claude-sim',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'claude-sim'
    const SETTINGS_KEY = 'dsh-claude-sim.settings.v1'

    const DEFAULT_SETTINGS = {
      mode: 'full',
      expectedProxyDeclared: null,
    }

    const ZH = {
      'dock.button': 'Claude 体检',
      'dock.running': '正在开启体检…',
      'dock.title': '在独立新会话中运行只读 Claude 使用环境体检',
      'settings.title': 'Claude 模拟器设置',
      'settings.hint': '修改后立即保存，仅影响下一次点击「Claude 体检」。普通聊天不加载角色。',
      'settings.reset': '恢复默认',
      'settings.mode': '默认扫描模式',
      'settings.mode.full': '完整体检 (full)',
      'settings.mode.quick': '快速扫描 (quick)',
      'settings.proxy': '预期网络路径',
      'settings.proxy.unset': '每次体检前确认（默认）',
      'settings.proxy.true': '声明应走代理',
      'settings.proxy.false': '直连 / 未声明代理',
    }

    function loadSettings() {
      try {
        const raw = globalThis.localStorage?.getItem(SETTINGS_KEY)
        if (!raw) return { ...DEFAULT_SETTINGS }
        const parsed = JSON.parse(raw)
        return { ...DEFAULT_SETTINGS, ...(parsed && typeof parsed === 'object' ? parsed : {}) }
      } catch {
        return { ...DEFAULT_SETTINGS }
      }
    }

    function saveSettings(settings) {
      try {
        globalThis.localStorage?.setItem(SETTINGS_KEY, JSON.stringify(settings))
      } catch {
        // ignore storage errors
      }
    }

    const pillStyle = {
      padding: '4px 10px',
      borderRadius: 6,
      border: '1px solid rgba(128,128,128,0.35)',
      background: 'transparent',
      color: 'inherit',
      cursor: 'pointer',
      fontSize: 12,
    }
    const activePillStyle = {
      borderColor: '#4f8ff7',
      background: 'rgba(79,143,247,0.16)',
      fontWeight: 600,
    }

    function makeButton(ctx, t) {
      return function ClaudeCheckupButton(props) {
        const [busy, setBusy] = React.useState(false)
        const [error, setError] = React.useState('')

        const onClick = async () => {
          if (busy) return
          setBusy(true)
          setError('')
          try {
            const settings = loadSettings()
            const workspaces = ctx.workspaces?.list?.getSnapshot?.()?.items ?? []
            const currentSessionId = props?.sessionId
            const workspace = currentSessionId
              ? workspaces.find((item) => Array.isArray(item.sessionIds) && item.sessionIds.includes(currentSessionId))
              : undefined
            const workspaceId = workspace?.workspaceId
            const sessionId = await ctx.sessions.create(workspaceId ? { workspaceId } : {})
            ctx.uiWorkspace.openSession(sessionId)
            const scanStep =
              settings.expectedProxyDeclared === null
                ? `1. 先请用户明确选择本次预期网络路径（是否声明走代理），再调用 claude_scan(mode="${settings.mode}", expectedProxyDeclared=<用户选择>)；`
                : `1. 调用 claude_scan(mode="${settings.mode}", expectedProxyDeclared=${Boolean(settings.expectedProxyDeclared)})；`
            const prompt = [
              '请立即开始一次只读 Claude 使用环境体检：',
              scanStep,
              '2. 调用 claude_evidence_status 与 claude_verdict；',
              '3. 调用 claude_report 生成中文只读报告，并以「⚠️ 封号风险提醒（模拟）」卡片形式展示风险等级、独立露马脚计数与 A/B/C/D 证据徽章（不写封号概率）；请原样保留 claude_report 返回的提醒卡与证据行，不要自行重算或改写数量。',
            ].join('\n')
            await ctx.sessions.using(sessionId, { source: 'workspaceOperation' }, async (reference) => {
              if (reference?.ready) {
                await reference.ready
              }
              const result = await reference.binding.session.prompt([{ type: 'text', text: prompt }], 'queue')
              if (result && result.ok === false) {
                throw new Error(result.error?.message || result.error?.code || 'prompt rejected')
              }
            })
          } catch (cause) {
            setError(cause?.message || String(cause))
          } finally {
            setBusy(false)
          }
        }

        return h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          error
            ? h('span', { role: 'status', style: { fontSize: 11, color: '#d9534f' } }, error)
            : null,
          h(
            'button',
            {
              type: 'button',
              disabled: busy,
              title: t('dock.title'),
              onClick,
              style: { ...pillStyle, fontSize: 12 },
            },
            busy ? t('dock.running') : t('dock.button'),
          ),
        )
      }
    }

    function makeSettingsRow(t) {
      return function ClaudeSimSettingsRow() {
        const [settings, setSettings] = React.useState(loadSettings)
        const update = (patch) => {
          const next = { ...settings, ...patch }
          setSettings(next)
          saveSettings(next)
        }
        const reset = () => {
          const next = { ...DEFAULT_SETTINGS }
          setSettings(next)
          saveSettings(next)
        }

        return h(
          'div',
          { style: { border: '1px solid rgba(128,128,128,0.25)', borderRadius: 8, padding: 12, marginTop: 8 } },
          h(
            'div',
            { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 } },
            h('strong', { style: { fontSize: 13 } }, t('settings.title')),
            h('button', { type: 'button', onClick: reset, style: pillStyle }, t('settings.reset')),
          ),
          h('div', { style: { fontSize: 12, opacity: 0.75, marginBottom: 10 } }, t('settings.hint')),
          h(
            'div',
            { style: { display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 } },
            h('span', { style: { fontSize: 12, minWidth: 96 } }, t('settings.mode')),
            ['full', 'quick'].map((m) =>
              h(
                'button',
                {
                  key: m,
                  type: 'button',
                  onClick: () => update({ mode: m }),
                  style: settings.mode === m ? { ...pillStyle, ...activePillStyle } : pillStyle,
                },
                t(`settings.mode.${m}`),
              ),
            ),
          ),
          h(
            'div',
            { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 12, minWidth: 96 } }, t('settings.proxy')),
            [
              { val: null, key: 'settings.proxy.unset' },
              { val: true, key: 'settings.proxy.true' },
              { val: false, key: 'settings.proxy.false' },
            ].map((opt) =>
              h(
                'button',
                {
                  key: String(opt.val),
                  type: 'button',
                  onClick: () => update({ expectedProxyDeclared: opt.val }),
                  style: settings.expectedProxyDeclared === opt.val ? { ...pillStyle, ...activePillStyle } : pillStyle,
                },
                t(opt.key),
              ),
            ),
          ),
        )
      }
    }

    return {
      inject: ['slots', 'locale', 'sessions', 'workspaces', 'uiWorkspace'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, 'zh', ZH), 'claude-sim: locale')
        const t = ctx.locale.bind(NS)
        const Button = makeButton(ctx, t)
        const SettingsRow = makeSettingsRow(t)

        ctx.slots.inject('conversation.composer.dock', () =>
          ctx.slots.register(
            { name: 'conversation.composer.dock', id: 'claude-sim-checkup', order: 22, locale: NS },
            Button,
          ),
        )

        ctx.slots.inject('settings.general.item', () =>
          ctx.slots.register(
            { name: 'settings.general.item', id: 'claude-sim-settings', order: 42, locale: NS },
            SettingsRow,
          ),
        )
      },
    }
  },
})
