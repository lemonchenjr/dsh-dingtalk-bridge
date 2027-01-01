/**
 * dsh-dingtalk-bridge — 浏览器半边：在 Plugins 页「钉钉遥控台」这一行上提供设置表单。
 *
 * 表单写的是 Host 的插件配置（settings 命名空间，由 Host 的 Config schema 提供），
 * 所以改完保存后插件会按其配置重新激活并重连钉钉；凭据字段 role('secret') 不会回读到浏览器。
 */
window.__ModuleLoader__.load({
  id: 'dsh-dingtalk-bridge',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'dingtalk-bridge'
    const KEY = 'dsh-dingtalk-bridge#dingtalk-bridge'

    const zh = {
      summary: '钉钉凭据、发送者白名单与工作目录',
      title: '钉钉遥控台',
      clientId: 'ClientID / AppKey',
      clientSecret: 'ClientSecret / AppSecret',
      allowed: '允许的钉钉 userId（逗号分隔）',
      workspace: '工作目录（绝对路径）',
      pushWebhook: '钉钉群机器人 webhook（自动化任务推送，可选）',
      pushSecret: '群机器人「加签」密钥（可选）',
      permissionPreset: '权限预设（留空 = 使用 DSH 默认）',
      agentPreset: 'Agent 预设（留空 = standard）',
      permissionHint: '权限预设的可选值以 DSH 实际配置为准（默认有 workspace-write、danger-full-access）。留空 = 不覆盖，沿用 DSH 默认。',
      statusLabel: '连接状态',
      statusConnected: '已连接（钉钉 Stream）',
      statusDisconnected: '未连接',
      statusNotConfigured: '未配置 ClientID / ClientSecret',
      allowedCount: '允许的发送者',
      lastIncoming: '上次收到指令',
      lastReply: '上次回复',
      never: '暂无',
      permissionDefault: '（留空 = 使用 DSH 默认）',
      permissionPresetBySender: '按发送者覆盖权限（userId=preset，逗号分隔，可选）',
      auditTitle: '最近活动（审计日志）',
      invalidMaxReply: 'maxReplyChars 必须是 ≥1 的数字',
      invalidReplyTimeout: 'replyTimeoutSec 必须是 ≥10 的数字',
      invalidPushMaxChars: 'pushMaxChars 必须是 ≥100 的数字',
      ackText: '受理提示文案（ackText）',
      maxReplyChars: '单条回复最大字符数（maxReplyChars）',
      replyTimeoutSec: '等待回答超时秒数（replyTimeoutSec）',
      pushPrefix: '自动化推送前缀（pushPrefix）',
      pushMaxChars: '单条推送最大字符数（pushMaxChars）',
      debugLabel: '调试日志（debug）',
      sendFilesLabel: '把 present 交付文件回传钉钉（≤20MB）',
      allowedPrefixes: '允许的指令前缀（逗号分隔，留空 = 不限制）',
      blockedKeywords: '禁止关键词（逗号分隔，留空 = 不限制）',
      save: '保存',
      saving: '保存中…',
      saved: '已保存',
      failed: '保存失败',
      emptyHint: '留空表示不修改凭据；白名单留空 = 拒绝所有消息。',
      readonly: '当前配置不可写（只读 profile）。',
      unavailable: '配置不可用：Host 未提供 settings 命名空间。',
    }
    const en = {
      summary: 'DingTalk credentials, sender allowlist and working directory',
      title: 'DingTalk Remote Console',
      clientId: 'ClientID / AppKey',
      clientSecret: 'ClientSecret / AppSecret',
      allowed: 'Allowed DingTalk user IDs (comma separated)',
      workspace: 'Working directory (absolute path)',
      pushWebhook: 'DingTalk group robot webhook (optional, for automation results)',
      pushSecret: 'Group robot signing secret (optional)',
      permissionPreset: 'Permission preset (empty = use DSH default)',
      agentPreset: 'Agent preset (empty = standard)',
      permissionHint: 'Valid permission values come from DSH (defaults: workspace-write, danger-full-access). Empty = leave the DSH default.',
      statusLabel: 'Connection',
      statusConnected: 'Connected (DingTalk Stream)',
      statusDisconnected: 'Not connected',
      statusNotConfigured: 'ClientID / ClientSecret not configured',
      allowedCount: 'Allowed senders',
      lastIncoming: 'Last instruction',
      lastReply: 'Last reply',
      never: 'Never',
      permissionDefault: '(empty = DSH default)',
      permissionPresetBySender: 'Per-sender permission overrides (userId=preset, comma separated, optional)',
      auditTitle: 'Recent activity (audit log)',
      invalidMaxReply: 'maxReplyChars must be a number ≥ 1',
      invalidReplyTimeout: 'replyTimeoutSec must be a number ≥ 10',
      invalidPushMaxChars: 'pushMaxChars must be a number ≥ 100',
      ackText: 'Ack text (ackText)',
      maxReplyChars: 'Max reply characters (maxReplyChars)',
      replyTimeoutSec: 'Reply timeout seconds (replyTimeoutSec)',
      pushPrefix: 'Automation push prefix (pushPrefix)',
      pushMaxChars: 'Max push characters (pushMaxChars)',
      debugLabel: 'Debug logging (debug)',
      sendFilesLabel: 'Send files declared with present back to DingTalk (≤20MB)',
      allowedPrefixes: 'Allowed command prefixes (comma separated, empty = no restriction)',
      blockedKeywords: 'Blocked keywords (comma separated, empty = no restriction)',
      save: 'Save',
      saving: 'Saving…',
      saved: 'Saved',
      failed: 'Save failed',
      emptyHint: 'Leave a credential empty to keep the current one. Empty allowlist rejects every message.',
      readonly: 'This configuration is read-only in the current profile.',
      unavailable: 'Configuration unavailable: the Host exposes no settings namespace.',
    }

    const inputStyle = {
      width: '100%',
      boxSizing: 'border-box',
      padding: '7px 10px',
      borderRadius: '6px',
      border: '1px solid rgba(128,128,128,0.4)',
      background: 'transparent',
      color: 'inherit',
      fontSize: '13px',
    }
    const labelStyle = { display: 'block', fontSize: '12px', opacity: 0.8, marginTop: '12px', marginBottom: '4px' }

    function Field(label, props) {
      return h('div', null,
        h('label', { style: labelStyle }, label),
        h('input', { ...props, style: inputStyle }),
      )
    }

    function SettingsForm(props) {
      const form = props.form
      const t = props.t !== undefined ? props.t : (key) => zh[key] !== undefined ? zh[key] : key
      const state = form !== undefined ? form.state : undefined
      const values = state !== undefined && typeof state.value === 'object' && state.value !== null ? state.value : {}
      const [draft, setDraft] = React.useState(() => ({
        clientId: typeof values.clientId === 'string' ? values.clientId : '',
        clientSecret: '',
        allowedSenderIds: typeof values.allowedSenderIds === 'string' ? values.allowedSenderIds : '',
        workspacePath: typeof values.workspacePath === 'string' ? values.workspacePath : '',
        permissionPreset: typeof values.permissionPreset === 'string' ? values.permissionPreset : '',
        agentPreset: typeof values.agentPreset === 'string' ? values.agentPreset : '',
        pushWebhook: typeof values.pushWebhook === 'string' ? values.pushWebhook : '',
        pushSecret: '',
        ackText: typeof values.ackText === 'string' ? values.ackText : '',
        maxReplyChars: values.maxReplyChars !== undefined ? String(values.maxReplyChars) : '1500',
        replyTimeoutSec: values.replyTimeoutSec !== undefined ? String(values.replyTimeoutSec) : '300',
        pushPrefix: typeof values.pushPrefix === 'string' ? values.pushPrefix : '',
        pushMaxChars: values.pushMaxChars !== undefined ? String(values.pushMaxChars) : '2000',
        debug: values.debug === true,
        sendFiles: values.sendFiles !== false,
        allowedCommandPrefixes: typeof values.allowedCommandPrefixes === 'string' ? values.allowedCommandPrefixes : '',
        blockedKeywords: typeof values.blockedKeywords === 'string' ? values.blockedKeywords : '',
        permissionPresetBySender: typeof values.permissionPresetBySender === 'string' ? values.permissionPresetBySender : '',
      }))
      const [phase, setPhase] = React.useState('idle')
      const [error, setError] = React.useState('')
      const [runtime, setRuntime] = React.useState(null)
      React.useEffect(() => {
        let alive = true
        const pull = async () => {
          try {
            const res = await fetch('/dingtalk/api/ui-status', { cache: 'no-store' })
            if (!res.ok) return
            const data = await res.json()
            if (alive && data && data.ok) setRuntime(data)
          } catch { /* ignore */ }
        }
        void pull()
        const timer = setInterval(pull, 3000)
        return () => { alive = false; clearInterval(timer) }
      }, [])
      const [audit, setAudit] = React.useState([])
      React.useEffect(() => {
        let alive = true
        const pull = async () => {
          try {
            const res = await fetch('/dingtalk/api/ui-audit', { cache: 'no-store' })
            if (!res.ok) return
            const data = await res.json()
            if (alive && data && data.ok) setAudit(Array.isArray(data.entries) ? data.entries : [])
          } catch { /* ignore */ }
        }
        void pull()
        const timer = setInterval(pull, 10000)
        return () => { alive = false; clearInterval(timer) }
      }, [])
      const fmtTime = (value) => {
        if (!value) return t('never')
        try { return new Date(value).toLocaleString() } catch { return String(value) }
      }

      if (props.view === 'summary') return t('summary')
      if (form === undefined || state === undefined) return h('div', { style: { fontSize: '12px', opacity: 0.75 } }, t('unavailable'))
      const writable = state.writable !== false
      const edit = (field) => (event) => {
        const next = event.target.value
        setDraft((prev) => ({ ...prev, [field]: next }))
        setPhase('idle')
      }
      const save = async () => {
        const ops = []
        if (draft.clientId !== '') ops.push({ op: 'set', path: ['clientId'], value: draft.clientId })
        if (draft.clientSecret !== '') ops.push({ op: 'set', path: ['clientSecret'], value: draft.clientSecret })
        ops.push({ op: 'set', path: ['allowedSenderIds'], value: draft.allowedSenderIds })
        if (draft.workspacePath !== '') ops.push({ op: 'set', path: ['workspacePath'], value: draft.workspacePath })
        ops.push({ op: 'set', path: ['permissionPreset'], value: draft.permissionPreset })
        ops.push({ op: 'set', path: ['agentPreset'], value: draft.agentPreset })
        if (draft.pushWebhook !== '') ops.push({ op: 'set', path: ['pushWebhook'], value: draft.pushWebhook })
        if (draft.pushSecret !== '') ops.push({ op: 'set', path: ['pushSecret'], value: draft.pushSecret })
        if (draft.ackText !== '') ops.push({ op: 'set', path: ['ackText'], value: draft.ackText })
        const maxReply = Number(draft.maxReplyChars)
        if (Number.isFinite(maxReply) && maxReply >= 1) ops.push({ op: 'set', path: ['maxReplyChars'], value: Math.round(maxReply) })
        const replyTimeout = Number(draft.replyTimeoutSec)
        if (Number.isFinite(replyTimeout) && replyTimeout >= 10) ops.push({ op: 'set', path: ['replyTimeoutSec'], value: Math.round(replyTimeout) })
        if (draft.pushPrefix !== '') ops.push({ op: 'set', path: ['pushPrefix'], value: draft.pushPrefix })
        const pushMaxChars = Number(draft.pushMaxChars)
        if (Number.isFinite(pushMaxChars) && pushMaxChars >= 100) ops.push({ op: 'set', path: ['pushMaxChars'], value: Math.round(pushMaxChars) })
        ops.push({ op: 'set', path: ['debug'], value: draft.debug === true })
        ops.push({ op: 'set', path: ['sendFiles'], value: draft.sendFiles !== false })
        ops.push({ op: 'set', path: ['allowedCommandPrefixes'], value: draft.allowedCommandPrefixes })
        ops.push({ op: 'set', path: ['blockedKeywords'], value: draft.blockedKeywords })
        ops.push({ op: 'set', path: ['permissionPresetBySender'], value: draft.permissionPresetBySender })
        const problems = []
        if (!Number.isFinite(maxReply) || maxReply < 1) problems.push(t('invalidMaxReply'))
        if (!Number.isFinite(replyTimeout) || replyTimeout < 10) problems.push(t('invalidReplyTimeout'))
        if (!Number.isFinite(pushMaxChars) || pushMaxChars < 100) problems.push(t('invalidPushMaxChars'))
        if (problems.length > 0) { setPhase('failed'); setError(problems.join('；')); return }
        if (ops.length === 0) { setPhase('saved'); return }
        setPhase('saving')
        setError('')
        try {
          const accepted = await form.mutate(ops, state.revision)
          setPhase(accepted ? 'saved' : 'failed')
          if (!accepted) setError(t('failed'))
        } catch (cause) {
          setPhase('failed')
          setError(String(cause))
        }
      }
      const status = phase === 'saving' ? t('saving') : phase === 'saved' ? t('saved') : phase === 'failed' ? `${t('failed')}${error === '' ? '' : `：${error}`}` : ''
      return h('div', { style: { maxWidth: '520px', paddingBottom: '8px' } },
        runtime !== null ? h('div', {
          style: { padding: '8px 10px', borderRadius: '6px', border: '1px solid rgba(128,128,128,0.3)', fontSize: '12px', lineHeight: '1.6', marginBottom: '6px' },
        },
          h('div', null, `${t('statusLabel')}：${runtime.configured ? (runtime.connected ? t('statusConnected') : t('statusDisconnected') + (runtime.lastError ? '：' + runtime.lastError : '')) : t('statusNotConfigured')}`),
          h('div', null, `${t('allowedCount')}：${String(runtime.allowed ?? 0)}　${t('lastIncoming')}：${fmtTime(runtime.lastIncomingAt)}　${t('lastReply')}：${fmtTime(runtime.lastReplyAt)}`)
        ) : null,
        Field(t('clientId'), { value: draft.clientId, disabled: !writable, onChange: edit('clientId'), placeholder: 'dingxxxxxxxx' }),
        Field(t('clientSecret'), { type: 'password', value: draft.clientSecret, disabled: !writable, onChange: edit('clientSecret'), placeholder: '••••••••' }),
        Field(t('allowed'), { value: draft.allowedSenderIds, disabled: !writable, onChange: edit('allowedSenderIds'), placeholder: 'userid1,userid2' }),
        Field(t('allowedPrefixes'), { value: draft.allowedCommandPrefixes, disabled: !writable, onChange: edit('allowedCommandPrefixes'), placeholder: '/ask, /ai（留空 = 不限制）' }),
        Field(t('blockedKeywords'), { value: draft.blockedKeywords, disabled: !writable, onChange: edit('blockedKeywords'), placeholder: 'rm -rf, format（留空 = 不限制）' }),
        Field(t('workspace'), { value: draft.workspacePath, disabled: !writable, onChange: edit('workspacePath') }),
        (runtime && Array.isArray(runtime.permissionOptions) && runtime.permissionOptions.length > 0
          ? h('div', null,
              h('label', { style: labelStyle }, t('permissionPreset')),
              h('select', {
                value: draft.permissionPreset,
                disabled: !writable,
                onChange: edit('permissionPreset'),
                style: { ...inputStyle, padding: '7px 10px' },
              },
                h('option', { value: '' }, t('permissionDefault')),
                runtime.permissionOptions.map((item) => h('option', { key: item.value, value: item.value }, `${item.name || item.value}（${item.value}）`))
              )
            )
          : Field(t('permissionPreset'), { value: draft.permissionPreset, disabled: !writable, onChange: edit('permissionPreset'), placeholder: 'workspace-write / danger-full-access（留空 = DSH 默认）' })),
        h('div', { style: { fontSize: '11px', opacity: 0.65, marginTop: '4px' } }, t('permissionHint')),
        Field(t('permissionPresetBySender'), { value: draft.permissionPresetBySender, disabled: !writable, onChange: edit('permissionPresetBySender'), placeholder: 'userId1=workspace-write, userId2=danger-full-access' }),
        Field(t('agentPreset'), { value: draft.agentPreset, disabled: !writable, onChange: edit('agentPreset'), placeholder: 'standard' }),
        Field(t('pushWebhook'), { value: draft.pushWebhook, disabled: !writable, onChange: edit('pushWebhook'), placeholder: 'https://oapi.dingtalk.com/robot/send?access_token=...' }),
        Field(t('pushSecret'), { type: 'password', value: draft.pushSecret, disabled: !writable, onChange: edit('pushSecret'), placeholder: 'SEC...' }),
        Field(t('ackText'), { value: draft.ackText, disabled: !writable, onChange: edit('ackText') }),
        Field(t('maxReplyChars'), { type: 'number', value: draft.maxReplyChars, disabled: !writable, onChange: edit('maxReplyChars') }),
        Field(t('replyTimeoutSec'), { type: 'number', value: draft.replyTimeoutSec, disabled: !writable, onChange: edit('replyTimeoutSec') }),
        Field(t('pushPrefix'), { value: draft.pushPrefix, disabled: !writable, onChange: edit('pushPrefix') }),
        Field(t('pushMaxChars'), { type: 'number', value: draft.pushMaxChars, disabled: !writable, onChange: edit('pushMaxChars') }),
        h('label', { style: { display: 'flex', alignItems: 'center', gap: '6px', marginTop: '12px', fontSize: '12px', opacity: 0.9 } },
          h('input', { type: 'checkbox', checked: draft.debug === true, disabled: !writable, onChange: (e) => { setDraft((prev) => ({ ...prev, debug: e.target.checked })); setPhase('idle') } }),
          t('debugLabel')
        ),
        h('label', { style: { display: 'flex', alignItems: 'center', gap: '6px', marginTop: '12px', fontSize: '12px', opacity: 0.9 } },
          h('input', { type: 'checkbox', checked: draft.sendFiles !== false, disabled: !writable, onChange: (e) => { setDraft((prev) => ({ ...prev, sendFiles: e.target.checked })); setPhase('idle') } }),
          t('sendFilesLabel')
        ),
        h('div', { style: { fontSize: '11px', opacity: 0.7, marginTop: '8px' } }, t('emptyHint')),
        audit.length > 0 ? h('div', { style: { marginTop: '12px', padding: '8px 10px', borderRadius: '6px', border: '1px solid rgba(128,128,128,0.25)', fontSize: '12px', lineHeight: '1.5' } },
          h('div', { style: { fontSize: '11px', opacity: 0.7, marginBottom: '4px' } }, t('auditTitle')),
          audit.slice().reverse().map((e, i) => h('div', { key: i }, `${e.time ? String(e.time).replace('T', ' ').slice(0, 19) : ''} · ${e.kind || ''}${e.reason ? ' · ' + e.reason : ''}${e.chars !== undefined ? ' · ' + e.chars + '字' : ''}${e.parts ? ' · ' + e.parts + '条' : ''}`))
        ) : null,
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '12px', marginTop: '14px' } },
          h('button', {
            type: 'button',
            disabled: !writable || phase === 'saving',
            onClick: save,
            style: {
              padding: '7px 16px', borderRadius: '6px', border: '1px solid rgba(128,128,128,0.45)',
              background: 'rgba(201,162,39,0.18)', color: 'inherit', cursor: writable ? 'pointer' : 'default', fontSize: '13px',
            },
          }, t('save')),
          status === '' ? null : h('span', { style: { fontSize: '12px', opacity: 0.8 } }, status),
        ),
        writable ? null : h('div', { style: { fontSize: '12px', opacity: 0.75, marginTop: '8px' } }, t('readonly')),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dingtalk-bridge: locale')
        ctx.effect(
          () => ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
            name: 'plugins.row.config',
            key: KEY,
            locale: NS,
          }, SettingsForm)),
          'dingtalk-bridge: settings form',
        )
      },
    }
  },
})
