/**
 * dsh-dingtalk-bridge —— 用钉钉「Stream 模式」机器人远程指挥本机 DSH agent。
 *
 * 通道：手机钉钉 @机器人 → Stream 长连接（本机出网即可，无需公网 IP）
 *       → sessionController 建会话/投递 → 监听回答 → POST sessionWebhook 回传。
 *
 * 设置：插件自带一个本地设置页（挂在 DSH 自己的 webserver 上，带 token），
 *       在浏览器里输入 ClientID / ClientSecret / 白名单，保存即写 $DSH_HOME/.env
 *       并立即重连，不需要重启。地址写入 $DSH_HOME/dsh-dingtalk.url。
 *
 * 安全边界（默认完全只读）：
 *   - 只有 allowedSenderIds 白名单里的发送者能用；白名单为空 = 全部拒绝。
 *   - 会话权限预设固定 permissionPreset（默认 read-only）。
 *   - 每条指令与结果追加审计日志；设置页只监听 127.0.0.1 且要求 token。
 *
 * 实现说明：不依赖 npm SDK —— Stream 就是 JSON over WebSocket，用 Node 内置
 * WebSocket / fetch 实现（Node 22+）。
 */
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import z from '@deepseek-ai/schemastery'

/** Cordis 插件名。 */
export const name = 'dingtalk-bridge'

/** 需要 webserver 挂设置页；其余服务用 ctx.get 防御式取。 */
export const inject = ['webServer']

const GATEWAY_URL = 'https://api.dingtalk.com/v1.0/gateway/connections/open'
const TOPIC_ROBOT = '/v1.0/im/bot/messages/get'
const SETTINGS_PREFIX = '/dingtalk'
/** 钉钉文件消息的限制：单个普通文件最大 20MB（上传接口的文档约定）。 */
const DINGTALK_FILE_MAX_BYTES = 20 * 1024 * 1024
const DINGTALK_FILE_TYPES = new Set(['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'zip', 'pdf', 'rar'])

function getService(ctx, serviceName) {
  try {
    return ctx.get?.(serviceName)
  } catch {
    return undefined
  }
}

function asString(value, fallback = '') {
  return typeof value === 'string' ? value : fallback
}

/** 读钉钉接口响应；HTTP 错误或 old-style errcode 非 0 都抛出可读的错误。 */
async function readDingTalkJson(response, action) {
  let text = ''
  try { text = await response.text() } catch { /* ignore */ }
  let data = null
  try { data = text === '' ? null : JSON.parse(text) } catch { /* 非 JSON */ }
  const errcode = data !== null && typeof data === 'object' ? data.errcode : undefined
  if (!response.ok || (errcode !== undefined && errcode !== 0)) {
    const code = data?.code ?? errcode ?? response.status
    const message = data?.message ?? data?.errmsg ?? text.trim().slice(0, 200) ?? ''
    throw new Error(`${action}失败（${String(code)}）：${message || response.statusText || '未知错误'}`)
  }
  return data
}

function dshHome() {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim()
  return join(homedir(), '.dsh')
}

/** 读 $DSH_HOME/.env。 */
function readDotEnv() {
  const values = {}
  try {
    const text = readFileSync(join(dshHome(), '.env'), 'utf8')
    for (const line of text.split(/\r?\n/)) {
      const match = /^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line)
      if (match) values[match[1]] = match[2].replace(/^['"]|['"]$/g, '')
    }
  } catch { /* 没有 .env 是正常情况 */ }
  return values
}

/** 写回 $DSH_HOME/.env 的指定键，保留其它行。 */
function writeDotEnv(updates) {
  const file = join(dshHome(), '.env')
  mkdirSync(dshHome(), { recursive: true })
  let lines = []
  try { lines = readFileSync(file, 'utf8').split(/\r?\n/) } catch { lines = [] }
  const pending = new Map(Object.entries(updates))
  lines = lines.map((line) => {
    const match = /^\s*([A-Za-z0-9_]+)\s*=/.exec(line)
    if (!match || !pending.has(match[1])) return line
    const value = pending.get(match[1])
    pending.delete(match[1])
    return `${match[1]}=${value}`
  })
  for (const [key, value] of pending) lines.push(`${key}=${value}`)
  writeFileSync(file, `${lines.join('\n').replace(/\n+$/, '')}\n`, 'utf8')
  return file
}

function audit(line) {
  try {
    mkdirSync(dshHome(), { recursive: true })
    appendFileSync(join(dshHome(), 'dsh-dingtalk-bridge.log'), `${JSON.stringify({ time: new Date().toISOString(), ...line })}\n`, 'utf8')
  } catch { /* 审计失败不影响主流程 */ }
}
/** 读最近 N 条审计记录（给设置页/配置页的「最近活动」用）。 */
function readRecentAudit(limit = 20) {
  try {
    const raw = readFileSync(join(dshHome(), 'dsh-dingtalk-bridge.log'), 'utf8')
    const lines = raw.split(/\r?\n/).filter((line) => line.trim() !== '')
    const entries = []
    for (let i = lines.length - 1; i >= 0 && entries.length < limit; i--) {
      try {
        const item = JSON.parse(lines[i])
        entries.unshift({
          time: item.time,
          kind: item.kind,
          sessionId: item.sessionId,
          senderId: item.senderId,
          reason: item.reason,
          chars: item.chars,
          parts: item.parts,
          text: typeof item.text === 'string' ? item.text.slice(0, 80) : undefined,
        })
      } catch { /* skip bad line */ }
    }
    return entries
  } catch { return [] }
}

function textOfContent(content) {
  if (!Array.isArray(content)) return null
  const text = content
    .filter((b) => b !== null && typeof b === 'object' && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
    .trim()
  return text === '' ? null : text
}

/** 读会话里最后一条非中断的 assistant 文本。 */
function lastAnswerOf(session) {
  try {
    const events = session?.snapshotEvents?.()
    if (!Array.isArray(events)) return null
    let last = null
    for (const event of events) {
      if (event?.type === 'assistant/message' && event.data?.interrupted !== true) {
        const text = textOfContent(event.data?.message?.content)
        if (text !== null) last = text
      }
    }
    return last
  } catch {
    return null
  }
}

/** 插件配置（DSH 设置页按这个 schema 生成/校验表单；钉钉凭据同样可以在这里改）。 */
export const Config = z.object({
  clientId: z.string().default('').volatile().description('钉钉企业内部应用的 ClientID / AppKey'),
  clientSecret: z.string().role('secret').default('').volatile().description('钉钉应用的 ClientSecret / AppSecret；留空则不修改'),
  allowedSenderIds: z.string().default('').volatile().description('允许发送指令的钉钉 userId，逗号分隔；留空 = 全部拒绝'),
  allowedCommandPrefixes: z.string().default('').volatile().description('指令必须以这些前缀之一开头（逗号分隔，留空 = 不限制）'),
  blockedKeywords: z.string().default('').volatile().description('包含这些关键词的指令会被拒绝（逗号分隔，留空 = 不限制）'),
  workspacePath: z.string().default('').volatile().description('agent 工作目录（绝对路径）'),
  agentPreset: z.string().default('standard').volatile().description('agent 预设'),
  permissionPreset: z.string().default('').volatile().description('权限预设 key（如 workspace-write / danger-full-access；留空 = 沿用 DSH 默认）'),
  permissionPresetBySender: z.string().default('').volatile().description('按发送者覆盖权限预设：userId=preset，多项用逗号或分号分隔；未列出的发送者用 permissionPreset'),
  ackText: z.string().default('已收到，正在本地处理…').volatile().description('受理提示文案'),
  maxReplyChars: z.number().step(1).min(1).default(1500).volatile().description('单条回传最大字符数'),
  replyTimeoutSec: z.number().step(1).min(10).default(300).volatile().description('等待回答超时（秒）'),
  pushWebhook: z.string().role('secret').default('').volatile().description('钉钉群自定义机器人 webhook；配置后自动化任务的结果会自动推送到该群'),
  pushSecret: z.string().role('secret').default('').volatile().description('群机器人「加签」密钥；不填则用 webhook 默认鉴权'),
  pushPrefix: z.string().default('【自动化任务】').volatile().description('推送消息前缀'),
  pushMaxChars: z.number().step(1).min(100).default(2000).volatile().description('单条推送最大字符数'),
  sendFiles: z.boolean().default(true).volatile().description('把 DSH present 声明的交付文件发回当前钉钉会话（单文件≤20MB）'),
  debug: z.boolean().default(false).volatile().description('打印调试日志'),
})

/** Cordis volatile 字段是访问器（.get()），普通字段是值。 */
function readField(field, fallback) {
  try {
    const value = field !== null && typeof field === 'object' && typeof field.get === 'function' ? field.get() : field
    if (value === undefined || value === null) return fallback
    return value
  } catch {
    return fallback
  }
}

function normalizeConfig(raw) {
  const cfg = raw !== null && typeof raw === 'object' ? raw : {}
  const envFile = readDotEnv()
  const fromEnv = (key) => {
    const value = process.env[key] ?? envFile[key]
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : ''
  }
  /** 配置页 > 环境变量 / .env。 */
  const pick = (field, envKey, fallback = '') => {
    const value = readField(field, '')
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
    return (envKey === '' ? '' : fromEnv(envKey)) || fallback
  }
  const listFrom = (value) => {
    if (Array.isArray(value)) {
      return value.filter((id) => typeof id === 'string' && id.trim() !== '').map((id) => id.trim())
    }
    if (typeof value === 'string') return value.split(/[,;\s]+/).filter((id) => id !== '')
    return []
  }
  const num = (field, fallback) => {
    const value = readField(field, undefined)
    return Number.isSafeInteger(value) && value > 0 ? value : fallback
  }
  const bool = (field, fallback = false) => {
    const value = readField(field, undefined)
    return typeof value === 'boolean' ? value : fallback
  }
  return {
    clientId: pick(cfg.clientId, 'DINGTALK_CLIENT_ID'),
    clientSecret: pick(cfg.clientSecret, 'DINGTALK_CLIENT_SECRET'),
    allowedSenderIds: [...new Set([
      ...listFrom(readField(cfg.allowedSenderIds, '')),
      ...listFrom(fromEnv('DINGTALK_ALLOWED_SENDER_IDS')),
    ])],
    allowedCommandPrefixes: String(readField(cfg.allowedCommandPrefixes, '')).split(/[,;]+/).map((x) => x.trim()).filter((x) => x !== ''),
    blockedKeywords: String(readField(cfg.blockedKeywords, '')).split(/[,;]+/).map((x) => x.trim()).filter((x) => x !== ''),
    workspacePath: pick(cfg.workspacePath, 'DINGTALK_WORKSPACE_PATH'),
    agentPreset: pick(cfg.agentPreset, ''),
    permissionPreset: pick(cfg.permissionPreset, 'DINGTALK_PERMISSION_PRESET', ''),
    permissionPresetBySender: (() => {
      const map = {}
      for (const pair of String(readField(cfg.permissionPresetBySender, '')).split(/[,;\n]+/)) {
        const item = pair.trim()
        if (item === '') continue
        const at = item.indexOf('=')
        if (at <= 0) continue
        const id = item.slice(0, at).trim()
        const preset = item.slice(at + 1).trim()
        if (id !== '' && preset !== '') map[id] = preset
      }
      return map
    })(),
    ackText: pick(cfg.ackText, '', '已收到，正在本地处理…'),
    maxReplyChars: num(cfg.maxReplyChars, 1500),
    replyTimeoutSec: num(cfg.replyTimeoutSec, 300),
    pushWebhook: pick(cfg.pushWebhook, 'DINGTALK_PUSH_WEBHOOK'),
    pushSecret: pick(cfg.pushSecret, 'DINGTALK_PUSH_SECRET'),
    pushPrefix: pick(cfg.pushPrefix, '', '【自动化任务】'),
    pushMaxChars: num(cfg.pushMaxChars, 2000),
    sendFiles: bool(cfg.sendFiles, true),
    debug: bool(cfg.debug),
  }
}

function buildPrompt(cfg, text) {
  const lines = [
    '这条指令来自钉钉（操作者在手机上下发的远程指令）。',
    '',
    '要求：',
    '- 直接执行并给出结论；结论会以钉钉消息返回，必须自洽、可独立阅读、不要依赖图形。',
    '- 遵守当前会话的权限限制（本通道默认只读）。',
    '- 回答尽量控制在 1200 字以内；超长内容先给结论与要点。',
  ]
  if (typeof cfg.promptPrefix === 'string' && cfg.promptPrefix.trim() !== '') {
    lines.push('', cfg.promptPrefix.trim())
  }
  if (cfg.sendFiles === true) {
    lines.push(
      '',
      '文件回传：',
      '- 需要把文件发给用户时，先在本地生成/准备好文件，再调用 present 声明；插件会把声明的文件作为钉钉文件消息发回。',
      '- 单文件不超过 20MB；支持 doc、docx、xls、xlsx、ppt、pptx、zip、pdf、rar。其他格式或超大文件请先压缩为 zip 或直接说明。',
    )
  }
  lines.push('', '指令：', String(text).trim())
  return lines.join('\n')
}

function buildTitle(text) {
  const preview = String(text).trim().replace(/\s+/g, ' ').slice(0, 30)
  return `钉钉 · ${preview}`
}

/**
 * 推送到钉钉群自定义机器人（可选「加签」）。
 * @param {object} cfg 当前配置
 * @param {string} content 文本
 */
async function sendPush(cfg, content) {
  if (typeof cfg.pushWebhook !== 'string' || cfg.pushWebhook === '') return false
  let url = cfg.pushWebhook
  if (typeof cfg.pushSecret === 'string' && cfg.pushSecret !== '') {
    const timestamp = Date.now()
    const sign = createHmac('sha256', cfg.pushSecret).update(`${timestamp}\n${cfg.pushSecret}`, 'utf8').digest('base64')
    url += `${url.includes('?') ? '&' : '?'}timestamp=${timestamp}&sign=${encodeURIComponent(sign)}`
  }
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ msgtype: 'text', text: { content } }),
  })
  return response.ok
}

async function sendText(webhook, content) {
  const response = await fetch(webhook, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ msgtype: 'text', text: { content } }),
  })
  return { ok: response.ok, status: response.status }
}

/** 钉钉 Stream 通道：网关换端点 → WebSocket 长连接 → 收 CALLBACK 消息。 */
class DingTalkStream {
  constructor({ clientId, clientSecret, debug, onRobotMessage, log }) {
    this.clientId = clientId
    this.clientSecret = clientSecret
    this.debug = debug
    this.onRobotMessage = onRobotMessage
    this.log = log
    this.socket = undefined
    this.closed = false
    this.reconnectTimer = undefined
    this.attempt = 0
    this.lastError = ''
  }

  get connected() {
    return this.socket !== undefined && this.socket.readyState === 1
  }

  start() {
    this.closed = false
    void this.connect()
  }

  async connect() {
    if (this.closed) return
    try {
      const response = await fetch(GATEWAY_URL, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({
          clientId: this.clientId,
          clientSecret: this.clientSecret,
          ua: 'dsh-dingtalk-bridge/0.1.0',
          subscriptions: [{ type: 'CALLBACK', topic: TOPIC_ROBOT }],
        }),
      })
      if (!response.ok) throw new Error(`gateway open failed: HTTP ${response.status}`)
      const { endpoint, ticket } = await response.json()
      if (typeof endpoint !== 'string' || typeof ticket !== 'string') throw new Error('gateway open: missing endpoint/ticket')
      const socket = new WebSocket(`${endpoint}?ticket=${encodeURIComponent(ticket)}`)
      this.socket = socket
      socket.addEventListener('open', () => {
        this.attempt = 0
        this.lastError = ''
        this.log('info', '钉钉 Stream 已连接')
      })
      socket.addEventListener('message', (event) => {
        try { this.handleFrame(String(event.data)) } catch (error) { this.log('debug', `帧处理失败：${String(error)}`) }
      })
      socket.addEventListener('close', () => {
        this.lastError = 'Stream 已断开'
        this.scheduleReconnect()
      })
      socket.addEventListener('error', () => {
        this.lastError = 'WebSocket 错误'
        try { socket.close() } catch { /* ignore */ }
      })
    } catch (error) {
      this.lastError = String(error?.message ?? error)
      this.log('warn', `钉钉 Stream 连接失败：${this.lastError}`)
      this.scheduleReconnect()
    }
  }

  scheduleReconnect() {
    if (this.closed || this.reconnectTimer !== undefined) return
    this.attempt += 1
    const delay = Math.min(1000 * 2 ** (this.attempt - 1), 60000)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      void this.connect()
    }, delay)
    if (typeof this.reconnectTimer.unref === 'function') this.reconnectTimer.unref()
  }

  handleFrame(text) {
    const frame = JSON.parse(text)
    if (frame?.type === 'SYSTEM') {
      if (frame?.headers?.topic === 'ping') this.send({ code: 200, headers: frame.headers, message: 'OK', data: frame.data })
      return
    }
    if (frame?.type === 'CALLBACK' && frame?.headers?.topic === TOPIC_ROBOT) {
      this.ack(frame.headers?.messageId)
      let data
      try { data = JSON.parse(frame.data) } catch { return }
      void this.onRobotMessage(data)
    }
  }

  ack(messageId) {
    if (typeof messageId !== 'string' || messageId === '') return
    this.send({ code: 200, headers: { contentType: 'application/json', messageId }, message: 'OK', data: JSON.stringify({ status: 'SUCCESS' }) })
  }

  send(payload) {
    try {
      if (this.socket !== undefined && this.socket.readyState === 1) this.socket.send(JSON.stringify(payload))
    } catch { /* ignore */ }
  }

  stop() {
    this.closed = true
    if (this.reconnectTimer !== undefined) { clearTimeout(this.reconnectTimer); this.reconnectTimer = undefined }
    try { this.socket?.close() } catch { /* ignore */ }
    this.socket = undefined
  }
}

// ------------------------------- 设置页 HTML -------------------------------
function settingsHtml(cfg, status) {
  const mask = (value) => (value === '' ? '' : '••••••••')
  return `<!doctype html><html lang="zh"><meta charset="utf-8">
<title>钉钉遥控台 · 设置</title>
<style>
 :root{color-scheme:dark}
 body{margin:0;background:#0f141a;color:#e8e2d6;font:14px/1.6 "Microsoft YaHei",system-ui,sans-serif}
 .wrap{max-width:560px;margin:40px auto;padding:0 20px}
 h1{font-size:18px;font-weight:600;margin:0 0 6px}
 .sub{color:#9a9384;font-size:12px;margin-bottom:22px}
 .card{background:#151c24;border:1px solid #2a3441;border-radius:12px;padding:20px}
 label{display:block;font-size:12px;color:#b9b2a2;margin:14px 0 6px}
 input{width:100%;box-sizing:border-box;background:#0d1218;border:1px solid #2f3a48;border-radius:8px;color:#f2ecdf;padding:9px 11px;font-size:13px}
 .hint{color:#7f7a6d;font-size:11px;margin-top:4px}
 button{margin-top:20px;width:100%;background:#c9a227;color:#141414;border:0;border-radius:8px;padding:11px;font-size:14px;font-weight:600;cursor:pointer}
 button:disabled{opacity:.6;cursor:default}
 .status{margin-top:14px;font-size:12px;color:#9a9384;white-space:pre-wrap}
 .ok{color:#7fc98a}.err{color:#e08b7f}
</style>
<div class="wrap">
 <h1>钉钉遥控台</h1>
 <div class="sub">凭据只保存在本机 $DSH_HOME/.env；保存后立即重连，无需重启。</div>
 <div class="card">
  <label>ClientID / AppKey</label>
  <input id="clientId" value="${escapeHtml(mask(cfg.clientId))}" placeholder="dingxxxxxxxx">
  <div class="hint">当前已配置：${cfg.clientId === '' ? '否' : '是'}（留空保存表示不修改）</div>
  <label>ClientSecret / AppSecret</label>
  <input id="clientSecret" type="password" value="" placeholder="••••••••">
  <div class="hint">当前已配置：${cfg.clientSecret === '' ? '否' : '是'}（留空保存表示不修改）</div>
  <label>允许的钉钉 userId（逗号分隔）</label>
  <input id="allowed" value="${escapeHtml(cfg.allowedSenderIds.join(','))}" placeholder="userid1,userid2">
  <div class="hint">留空 = 拒绝所有消息；不知道自己的 ID？先保存并给机器人发一条消息，它会回复你的 ID。</div>
  <label>工作目录（绝对路径）</label>
  <input id="workspace" value="${escapeHtml(cfg.workspacePath)}">
  <label>钉钉群机器人 webhook（自动化任务结果推送，可选）</label>
  <input id="pushWebhook" value="${escapeHtml(mask(cfg.pushWebhook))}" placeholder="https://oapi.dingtalk.com/robot/send?access_token=...">
  <div class="hint">当前已配置：${cfg.pushWebhook === '' ? '否' : '是'}（留空保存表示不修改）</div>
  <label>群机器人「加签」密钥（可选）</label>
  <input id="pushSecret" type="password" value="" placeholder="SEC...">
  <div class="hint">当前已配置：${cfg.pushSecret === '' ? '否' : '是'}（留空保存表示不修改）</div>
  <button id="save">保存并重连</button>
  <div class="status" id="status">连接状态：${status.connected ? '<span class="ok">已连接</span>' : '<span class="err">未连接</span>'}${status.lastError === '' ? '' : `（${escapeHtml(status.lastError)}）`}</div>
 </div>
</div>
<script>
 const token = new URLSearchParams(location.search).get('token') || '';
 const api = (path) => '/dingtalk/api/' + path + '?token=' + encodeURIComponent(token);
 document.getElementById('save').onclick = async () => {
   const btn = document.getElementById('save'); btn.disabled = true;
   const status = document.getElementById('status'); status.textContent = '保存中…';
   const body = {
     clientId: document.getElementById('clientId').value.trim(),
     clientSecret: document.getElementById('clientSecret').value,
     allowedSenderIds: document.getElementById('allowed').value,
     workspacePath: document.getElementById('workspace').value.trim(),
     pushWebhook: document.getElementById('pushWebhook').value.trim(),
     pushSecret: document.getElementById('pushSecret').value,
   };
   try {
     const res = await fetch(api('save'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
     const data = await res.json();
     status.className = 'status ' + (data.ok ? 'ok' : 'err');
     status.textContent = data.ok ? '✅ 已保存，正在重连钉钉…' : ('❌ ' + (data.error || '保存失败'));
   } catch (e) { status.className = 'status err'; status.textContent = '❌ ' + e; }
   btn.disabled = false;
 };
</script></html>`
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
}

// ------------------------------- 插件挂载 -------------------------------
export function apply(ctx, config) {
  let cfg = normalizeConfig(config)
  const settingsToken = process.env.DINGTALK_SETTINGS_TOKEN || randomBytes(16).toString('hex')
  const refreshConfig = () => { cfg = normalizeConfig(config); return cfg }
  const log = (level, message) => {
    const logger = ctx.logger
    if (logger && typeof logger[level] === 'function') logger[level](`dingtalk-bridge: ${message}`)
  }

  // ---- 钉钉 OpenAPI：上传媒体文件 + 机器人发送文件消息 ----
  // 上传接口（oapi）和机器人接口（api.dingtalk.com）使用两套 token，都按凭据缓存到过期前。
  let mediaToken = { key: '', value: '', expiresAt: 0 }
  let robotToken = { key: '', value: '', expiresAt: 0 }
  const credentialKey = () => `${cfg.clientId}\u0000${cfg.clientSecret}`

  const getMediaAccessToken = async () => {
    const key = credentialKey()
    if (mediaToken.key === key && mediaToken.expiresAt > Date.now()) return mediaToken.value
    if (cfg.clientId === '' || cfg.clientSecret === '') throw new Error('尚未配置 ClientID / ClientSecret')
    const url = `https://oapi.dingtalk.com/gettoken?appkey=${encodeURIComponent(cfg.clientId)}&appsecret=${encodeURIComponent(cfg.clientSecret)}`
    const data = await readDingTalkJson(await fetch(url), '获取钉钉媒体上传 access_token')
    if (typeof data?.access_token !== 'string' || data.access_token === '') throw new Error('钉钉没有返回 access_token')
    const ttl = Number(data.expires_in)
    mediaToken = {
      key,
      value: data.access_token,
      expiresAt: Date.now() + (Number.isFinite(ttl) && ttl > 120 ? ttl - 60 : 3600) * 1000,
    }
    return mediaToken.value
  }

  const getRobotAccessToken = async () => {
    const key = credentialKey()
    if (robotToken.key === key && robotToken.expiresAt > Date.now()) return robotToken.value
    if (cfg.clientId === '' || cfg.clientSecret === '') throw new Error('尚未配置 ClientID / ClientSecret')
    const response = await fetch('https://api.dingtalk.com/v1.0/oauth2/accessToken', {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ appKey: cfg.clientId, appSecret: cfg.clientSecret }),
    })
    const data = await readDingTalkJson(response, '获取钉钉机器人 accessToken')
    const token = typeof data?.accessToken === 'string' ? data.accessToken : (typeof data?.access_token === 'string' ? data.access_token : '')
    if (token === '') throw new Error('钉钉没有返回机器人 accessToken')
    const ttl = Number(data?.expireIn ?? data?.expiresIn)
    robotToken = {
      key,
      value: token,
      expiresAt: Date.now() + (Number.isFinite(ttl) && ttl > 120 ? ttl - 60 : 3600) * 1000,
    }
    return robotToken.value
  }

  const uploadDingTalkFile = async (filePath) => {
    const rawPath = asString(filePath).trim()
    if (rawPath === '') throw new Error('文件路径为空')
    const fileType = extname(rawPath).replace(/^\./, '').toLowerCase()
    if (!DINGTALK_FILE_TYPES.has(fileType)) {
      throw new Error(`钉钉不支持 .${fileType || '无扩展名'} 文件（支持 doc/docx/xls/xlsx/ppt/pptx/zip/pdf/rar，请先压缩为 zip）`)
    }
    let buf
    try { buf = readFileSync(rawPath) } catch (error) {
      throw new Error(`读取文件失败：${String(error?.code ?? error?.message ?? error)}`)
    }
    if (buf.length === 0) throw new Error('文件为空，未发送')
    if (buf.length > DINGTALK_FILE_MAX_BYTES) {
      throw new Error(`文件 ${(buf.length / 1048576).toFixed(1)}MB 超过钉钉 20MB 上限`)
    }
    const token = await getMediaAccessToken()
    const form = new FormData()
    form.append('media', new Blob([buf]), basename(rawPath))
    const response = await fetch(`https://oapi.dingtalk.com/media/upload?access_token=${encodeURIComponent(token)}&type=file`, {
      method: 'POST',
      body: form,
    })
    const data = await readDingTalkJson(response, '上传钉钉媒体文件')
    if (typeof data?.media_id !== 'string' || data.media_id === '') throw new Error('钉钉上传文件后没有返回 media_id')
    return { mediaId: data.media_id, fileName: basename(rawPath), fileType, bytes: buf.length }
  }

  const sendDingTalkFileMessage = async (target, uploaded) => {
    if (target === undefined || target === null || target.robotCode === '') throw new Error('收到的钉钉消息缺少 robotCode，无法发送文件')
    const token = await getRobotAccessToken()
    const msgParam = JSON.stringify({ mediaId: uploaded.mediaId, fileName: uploaded.fileName, fileType: uploaded.fileType })
    let endpoint
    let body
    let action
    if (target.conversationType === '2' && target.openConversationId !== '') {
      endpoint = 'https://api.dingtalk.com/v1.0/robot/groupMessages/send'
      action = '发送钉钉群文件'
      body = { robotCode: target.robotCode, openConversationId: target.openConversationId, msgKey: 'sampleFile', msgParam }
    } else if (target.senderStaffId !== '') {
      endpoint = 'https://api.dingtalk.com/v1.0/robot/oToMessages/batchSend'
      action = '发送钉钉单聊文件'
      body = { robotCode: target.robotCode, userIds: [target.senderStaffId], msgKey: 'sampleFile', msgParam }
    } else {
      throw new Error('这条钉钉消息缺少群 conversationId 或发送者 staffId，无法发送文件')
    }
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8', 'x-acs-dingtalk-access-token': token },
      body: JSON.stringify(body),
    })
    const data = await readDingTalkJson(response, action)
    if (Array.isArray(data?.invalidStaffIdList) && data.invalidStaffIdList.length > 0) {
      throw new Error(`钉钉拒绝接收者：${data.invalidStaffIdList.join(', ')}`)
    }
    if (Array.isArray(data?.flowControlledStaffIdList) && data.flowControlledStaffIdList.length > 0) {
      throw new Error(`钉钉限流接收者：${data.flowControlledStaffIdList.join(', ')}`)
    }
    return data
  }

  /** 会话级待回复记录：sessionId -> { webhook, last, done, timer } */
  const pending = new Map()
  /** 钉钉会话 -> DSH sessionId（持久化，DSH 重启后继续沿用） */
  const conversations = new Map()
  const sessionsFile = () => join(dshHome(), 'dsh-dingtalk-sessions.json')
  /** 从磁盘恢复会话映射。 */
  const loadConversations = () => {
    try {
      const raw = JSON.parse(readFileSync(sessionsFile(), 'utf8'))
      const saved = raw !== null && typeof raw === 'object' ? raw.conversations : undefined
      if (saved !== null && typeof saved === 'object') {
        for (const [conversationId, sessionId] of Object.entries(saved)) {
          if (typeof conversationId === 'string' && conversationId !== '' && typeof sessionId === 'string' && sessionId !== '') {
            conversations.set(conversationId, sessionId)
          }
        }
      }
    } catch { /* 没有历史映射是正常情况 */ }
  }
  /** 原子写回会话映射。 */
  const persistConversations = () => {
    try {
      mkdirSync(dshHome(), { recursive: true })
      const file = sessionsFile()
      const temp = `${file}.tmp`
      writeFileSync(temp, `${JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), conversations: Object.fromEntries(conversations) }, null, 2)}\n`, 'utf8')
      renameSync(temp, file)
    } catch (error) {
      log('warn', `保存会话映射失败：${String(error)}`)
    }
  }
  loadConversations()
  /** 钉钉会话 -> 选中的 DSH 工作区（可选；持久化）。缺省用配置的 workspacePath。 */
  const conversationWorkspaces = new Map()
  const workspacesFile = () => join(dshHome(), 'dsh-dingtalk-workspaces.json')
  const loadConversationWorkspaces = () => {
    try {
      const raw = JSON.parse(readFileSync(workspacesFile(), 'utf8'))
      const saved = raw !== null && typeof raw === 'object' ? raw.workspaces : undefined
      if (saved !== null && typeof saved === 'object') {
        for (const [conversationId, entry] of Object.entries(saved)) {
          if (typeof conversationId === 'string' && conversationId !== '' && entry !== null && typeof entry === 'object' && typeof entry.path === 'string' && entry.path !== '') {
            conversationWorkspaces.set(conversationId, { id: typeof entry.id === 'string' ? entry.id : '', path: entry.path, title: typeof entry.title === 'string' ? entry.title : entry.path })
          }
        }
      }
    } catch { /* 没有历史选择是正常情况 */ }
  }
  const persistConversationWorkspaces = () => {
    try {
      mkdirSync(dshHome(), { recursive: true })
      const file = workspacesFile()
      const temp = `${file}.tmp`
      writeFileSync(temp, `${JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), workspaces: Object.fromEntries(conversationWorkspaces) }, null, 2)}\n`, 'utf8')
      renameSync(temp, file)
    } catch (error) { log('warn', `保存工作区选择失败：${String(error)}`) }
  }
  /**
   * 0.4 起工作区通过“默认环境”保存目录：Workspace 对象不再有 path，
   * 主目录要从 workspaceRegistry.environments.mainDirectory(defaultEnvironmentId) 取。
   * 这里统一成 { id, title, path }，并保留旧版 workspace.path 作为回退。
   */
  const listDshWorkspaces = () => {
    try {
      const registry = getService(ctx, 'workspaceRegistry')
      return (registry?.list?.() ?? []).map((workspace) => {
        let path = asString(workspace?.path)
        if (path === '' && typeof workspace?.defaultEnvironmentId === 'string') {
          try {
            path = asString(registry?.environments?.mainDirectory?.(workspace.defaultEnvironmentId))
          } catch { /* 取不到路径时保留空字符串 */ }
        }
        return { id: asString(workspace?.id), title: asString(workspace?.title), path }
      })
    } catch { return [] }
  }
  /** 该钉钉会话使用的工作区：会话级选择 > 配置 workspacePath。 */
  const workspaceForConversation = (conversationId) => {
    const chosen = conversationWorkspaces.get(conversationId)
    if (chosen && typeof chosen.path === 'string' && chosen.path !== '') return chosen
    return { id: '', path: cfg.workspacePath, title: '' }
  }
  loadConversationWorkspaces()
  /** 当前 Stream 客户端 */
  let stream
  /** 最近一次收到钉钉指令 / 回复的时间（配置页状态用） */
  let lastIncomingAt = 0
  let lastReplyAt = 0
  /** 钉钉会重推同一条消息；按 msgId 去重（30 分钟窗口） */
  const seenMsgIds = new Map()
  const MSG_DEDUP_TTL_MS = 30 * 60 * 1000
  const isDuplicateMessage = (msg) => {
    const id = asString(msg?.msgId)
    if (id === '') return false
    const now = Date.now()
    for (const [key, time] of seenMsgIds) {
      if (now - time > MSG_DEDUP_TTL_MS) seenMsgIds.delete(key)
    }
    if (seenMsgIds.has(id)) return true
    seenMsgIds.set(id, now)
    return false
  }

  /** 把 DSH present 声明的交付文件上传后发回当前钉钉会话。 */
  const sendPresentedFiles = async (record, sessionId) => {
    if (!cfg.sendFiles) return
    const files = Array.isArray(record.files) ? record.files : []
    if (files.length === 0) return
    for (const file of files) {
      const fileName = basename(asString(file?.path)) || asString(file?.path) || '(未知文件)'
      try {
        const uploaded = await uploadDingTalkFile(file.path)
        await sendDingTalkFileMessage(record.fileTarget, uploaded)
        audit({ kind: 'file', sessionId, name: uploaded.fileName, bytes: uploaded.bytes })
      } catch (error) {
        const reason = String(error?.message ?? error)
        audit({ kind: 'file-error', sessionId, name: fileName, reason: reason.slice(0, 300) })
        log('warn', `发送钉钉文件失败（${fileName}）：${reason}`)
        await sendText(record.webhook, `⚠️ 文件「${fileName}」发送失败：${reason}`).catch(() => {})
      }
    }
  }

  const finish = (sessionId, reason) => {
    refreshConfig()
    const record = pending.get(sessionId)
    if (record === undefined || record.done) return
    record.done = true
    if (record.timer !== undefined) clearTimeout(record.timer)
    pending.delete(sessionId)
    const agent = getService(ctx, 'agents')?.get?.(sessionId)
    const answer = (record.last !== '' ? record.last : lastAnswerOf(agent?.session)) ?? ''
    let body
    const parts = []
    if (reason === 'timeout') {
      body = `⏳ 处理超时（等待超过 ${cfg.replyTimeoutSec} 秒）。任务可能仍在运行，请到本机 DSH 查看会话 ${String(sessionId).slice(0, 8)}…`
      if (record.last !== '') body += `\n\n已生成的部分内容：\n${record.last.slice(0, 500)}`
    } else if (reason === 'error') {
      body = `⚠️ 处理失败：${record.error ?? '未知错误'}\n请到本机 DSH 查看会话 ${String(sessionId).slice(0, 8)}… 的详情后重试。`
    }
    else if (answer === '') body = '✅ 已完成，但这条会话没有产生可回传的文本回答。'
    else if (answer.length <= cfg.maxReplyChars) body = answer
    else {
      // 长回答：按 maxReplyChars 切分成多条发送（不再截断；最多 10 条）
      const chunkSize = Math.max(cfg.maxReplyChars, Math.ceil(answer.length / 10))
      const total = Math.ceil(answer.length / chunkSize)
      for (let i = 0; i < total; i++) parts.push(`（${i + 1}/${total}）\n${answer.slice(i * chunkSize, (i + 1) * chunkSize)}`)
      body = answer
    }
    lastReplyAt = Date.now()
    audit({ kind: 'reply', sessionId, reason, chars: body.length, parts: parts.length > 0 ? parts.length : 1 })
    const outgoing = parts.length > 0 ? parts : [body]
    void (async () => {
      try {
        for (let i = 0; i < outgoing.length; i++) {
          if (i > 0) await new Promise((resolve) => setTimeout(resolve, 300))
          await sendText(record.webhook, outgoing[i])
        }
      } catch (error) { log('warn', `回复钉钉失败：${String(error)}`) }
      if (reason === 'done') {
        try { await sendPresentedFiles(record, sessionId) } catch (error) { log('warn', `发送钉钉文件失败：${String(error)}`) }
      }
    })()
  }

  /** 自动化任务（Schedule）触发的 turn：sessionId -> { scheduled, last } */
  const pushTurns = new Map()

  ctx.on('session/event', (session, event) => {
    const sessionId = asString(session?.id)
    if (sessionId === '') return
    const type = event?.type

    // 自动化任务（Schedule 投递的 user/message 带 source.kind = 'schedule'）：
    // 记下这次 turn，结束时把回答主动推到钉钉群机器人。
    if (type === 'user/message') {
      if (event.data?.source?.kind === 'schedule') pushTurns.set(sessionId, { scheduled: true, last: '' })
    } else if (type === 'assistant/message' && event.data?.interrupted !== true) {
      const entry = pushTurns.get(sessionId)
      if (entry?.scheduled === true) {
        const text = textOfContent(event.data?.message?.content)
        if (text !== null) entry.last = text
      }
    } else if (type === 'turn/end') {
      const entry = pushTurns.get(sessionId)
      if (entry?.scheduled === true) {
        pushTurns.delete(sessionId)
        refreshConfig()
        if (entry.last !== '' && cfg.pushWebhook !== '') {
          const body = entry.last.length > cfg.pushMaxChars
            ? `${entry.last.slice(0, cfg.pushMaxChars)}\n…（已截断）`
            : entry.last
          const content = `${cfg.pushPrefix}${body}`
          audit({ kind: 'push', sessionId, chars: content.length })
          void sendPush(cfg, content).catch((error) => log('warn', `推送钉钉失败：${String(error)}`))
        }
      }
    }

    // 钉钉来消息对应的会话：收回答后回传到 sessionWebhook。
    const record = pending.get(sessionId)
    if (record === undefined || record.done) return
    if (type === 'deliverables/presented') {
      const files = Array.isArray(event?.data?.files) ? event.data.files : []
      for (const file of files) {
        const filePath = asString(file?.path).trim()
        if (filePath !== '' && !record.files.some((item) => item.path === filePath)) {
          record.files.push({ path: filePath, description: asString(file?.description) })
        }
      }
      return
    }
    if (type === 'assistant/message' && event.data?.interrupted !== true) {
      const text = textOfContent(event.data?.message?.content)
      if (text !== null) record.last = text
    } else if (type === 'turn/end') {
      const kind = event.data?.reason?.kind ?? null
      if (kind === 'error' || kind === 'failed') record.error = String(event.data?.reason?.message ?? 'turn failed')
      finish(sessionId, kind === 'error' || kind === 'failed' ? 'error' : 'done')
    }
  })

  ctx.on('agent/status', (payload) => {
    const sessionId = asString(payload?.agent?.id)
    if (sessionId === '' || payload?.status !== 'idle') return
    finish(sessionId, 'done')
  })

  /** 0.3：Agent 只有 id；Session 对象从 sessions 服务取。 */
  const sessionOfAgent = (sessionId, agent) => {
    try {
      const fromStore = getService(ctx, 'sessions')?.get?.(sessionId)
      if (fromStore) return fromStore
    } catch { /* ignore */ }
    return agent?.session
  }

  /** 每个发送者可单独覆盖权限预设（permissionPresetBySender），未列出的用全局 permissionPreset。 */
  const permissionPresetForSender = (senderId) => {
    const key = typeof senderId === 'string' ? senderId.trim() : ''
    const bySender = cfg.permissionPresetBySender ?? {}
    if (key !== '' && typeof bySender[key] === 'string' && bySender[key] !== '') return bySender[key]
    return cfg.permissionPreset
  }

  /** 0.3：permissionPresets.set(session, name) 需要 Session 对象。 */
  const applyPermissionPreset = (sessionId, agent, senderId) => {
    // 留空 = 不覆盖，沿用 DSH 的默认权限预设。
    const preset = permissionPresetForSender(senderId)
    if (preset === '') return
    const presets = getService(ctx, 'permissionPresets')
    if (!presets || typeof presets.set !== 'function') return
    const session = sessionOfAgent(sessionId, agent)
    if (!session) return
    try {
      presets.set(session, preset)
    } catch (error) {
      let names = ''
      try { names = (presets.catalog?.().options ?? []).map((item) => item.value).join(', ') } catch { /* ignore */ }
      log('warn', `设置权限预设 "${preset}" 失败：${String(error)}；可用：${names}`)
    }
  }

  /** 取 live Agent：0.3 的 sessionController.resolveAgent 返回 { agent } | { error }。 */
  const getLiveAgent = async (sessionId) => {
    const live = getService(ctx, 'agents')?.get?.(sessionId)
    if (live) return live
    const controller = getService(ctx, 'sessionController')
    if (typeof controller?.resolveAgent !== 'function') return undefined
    const resolved = await controller.resolveAgent(sessionId)
    if (resolved && typeof resolved === 'object') {
      if ('agent' in resolved) return resolved.agent ?? undefined
      if (resolved.error) {
        const code = String(resolved.error.code ?? '')
        const detail = String(resolved.error.message ?? '')
        throw new Error(code !== '' && !detail.includes(code) ? `${code}: ${detail}` : (detail || code || 'session not found'))
      }
    }
    return resolved ?? undefined
  }
  /** 新建一个 DSH 会话，并登记为该钉钉会话的当前会话。 */
  const createSession = async (conversationId, text, senderId) => {
    const controller = getService(ctx, 'sessionController')
    if (controller === undefined || typeof controller.create !== 'function' || typeof controller.prompt !== 'function') {
      throw new Error('sessionController 不可用（需要 web/desktop profile）')
    }
    const chosenWorkspace = workspaceForConversation(conversationId)
    const cwd = chosenWorkspace.path || cfg.workspacePath
    const created = await controller.create({
      cwd,
      ...(cfg.agentPreset !== '' ? { agentPreset: cfg.agentPreset } : {}),
    })
    const sessionId = asString(created?.sessionId)
    if (sessionId === '') throw new Error('sessionController.create 未返回 sessionId')
    conversations.set(conversationId, sessionId)
    persistConversations()
    try {
      const registry = getService(ctx, 'workspaceRegistry')
      const workspace = await registry?.resolveByPath?.(cwd)
      await workspace?.attachSession?.(sessionId)
    } catch (error) { log('warn', `会话 ${sessionId} 未加入 Workspace：${String(error)}`) }
    try {
      const agent = await getLiveAgent(sessionId)
      applyPermissionPreset(sessionId, agent, senderId)
    } catch (error) { log('warn', `设置权限预设失败：${String(error)}`) }
    try { await controller.rename?.({ sessionId, title: buildTitle(text) }) } catch (error) { log('warn', `设置标题失败：${String(error)}`) }
    return sessionId
  }

  /** 取该钉钉会话对应的 DSH 会话：优先沿用（重启后也一样），确认失效才新建。 */
  const resolveSession = async (conversationId, text, senderId) => {
    const controller = getService(ctx, 'sessionController')
    const agentsService = getService(ctx, 'agents')
    const stored = conversations.get(conversationId)
    if (typeof stored === 'string' && stored !== '') {
      try {
        const agent = await getLiveAgent(stored)
        if (agent === undefined || agent === null) throw new Error('session not found')
        applyPermissionPreset(stored, agent, senderId)
        return stored
      } catch (error) {
        const message = String(error?.message ?? error)
        // 只有“会话确实不存在/被归档”才换新会话；忙、锁、临时错误等继续沿用原会话（prompt 会排队）。
        if (/not[-_ ]?found|missing|no such session|archived|deleted|invalid session|不存在|归档|已删除/iu.test(message)) {
          log('warn', `原会话 ${stored} 已失效，改为新建：${message}`)
          return createSession(conversationId, text, senderId)
        }
        log('warn', `校验原会话失败（继续沿用 ${stored}）：${message}`)
        return stored
      }
    }
    return createSession(conversationId, text, senderId)
  }

  const dispatch = async (conversationId, text, senderId) => {
    const controller = getService(ctx, 'sessionController')
    if (controller === undefined || typeof controller.create !== 'function' || typeof controller.prompt !== 'function') {
      throw new Error('sessionController 不可用（需要 web/desktop profile）')
    }
    const sessionId = await resolveSession(conversationId, text, senderId)
    const requestId = `dingtalk-${randomUUID()}`
    await controller.prompt(
      { sessionId, requestId, content: [{ type: 'text', text: buildPrompt(cfg, text) }], mode: 'queue' },
      new AbortController().signal,
    )
    return sessionId
  }

  /** 明确要求“开新会话”的指令（否则一律沿用原会话）。 */
  const NEW_SESSION_COMMAND = /^(?:\/new(?:-session)?|\/reset|新会话|新的会话|开启新会话|开新会话|开个新会话|新建会话|重置会话|重新开会话)$/u
  const isNewSessionCommand = (text) => NEW_SESSION_COMMAND.test(String(text).replace(/\s+/gu, '').toLowerCase())

  const handleMessage = async (msg) => {
    refreshConfig()
    if (isDuplicateMessage(msg)) { log('info', `忽略重复消息 msgId=${asString(msg?.msgId)}`); return }
    lastIncomingAt = Date.now()
    const senderId = asString(msg?.senderStaffId) || asString(msg?.senderId)
    const text = String(msg?.text?.content ?? '').replace(/^\s*@\S+\s*/u, '').trim()
    const webhook = asString(msg?.sessionWebhook)
    audit({ kind: 'incoming', senderId, text: text.slice(0, 500), conversationId: asString(msg?.conversationId) })
    if (webhook === '') { log('warn', '消息缺少 sessionWebhook，无法回复'); return }
    if (!cfg.allowedSenderIds.includes(senderId)) {
      await sendText(webhook, `⛔ 未授权的钉钉账号：${senderId || '(unknown)'}。请把该 ID 加入设置页的白名单。`).catch(() => {})
      return
    }
    if (text === '') { await sendText(webhook, '请 @我 并发送一条指令，例如「查一下今天的工作区有什么改动」。').catch(() => {}); return }
    const conversationId = asString(msg?.conversationId, `dm-${senderId}`)
    if (isNewSessionCommand(text)) {
      try {
        const fresh = await createSession(conversationId, '钉钉 · 新会话', senderId)
        audit({ kind: 'new-session', conversationId, sessionId: fresh, senderId })
        await sendText(webhook, `✅ 已开启新会话（${fresh.slice(0, 8)}…），之后这个钉钉会话都沿用这个会话。`).catch(() => {})
      } catch (error) {
        await sendText(webhook, `⚠️ 开启新会话失败：${String(error?.message ?? error)}`).catch(() => {})
      }
      return
    }
    const lowerCmd = text.trim().toLowerCase()
    if (lowerCmd === '/help' || lowerCmd === '帮助' || lowerCmd === '?') {
      const help = [
        '钉钉遥控台 · 快捷指令',
        '/new 开启新会话（也可：/reset、新会话）',
        '/ws 查看/选择工作区（/ws 编号 或 /ws default；选择后自动新建会话）',
        '/status 查看连接与会话状态',
        '/id 显示你的钉钉 userId（用于白名单）',
        '/help 显示本帮助',
        '其他任意文本 → 发给本机 DSH agent 执行',
      ].join('\n')
      await sendText(webhook, help).catch(() => {})
      return
    }
    if (lowerCmd === '/id' || lowerCmd === '我是谁' || lowerCmd === 'whoami') {
      await sendText(webhook, `你的钉钉 userId：${senderId || '(unknown)'}`).catch(() => {})
      return
    }
    if (lowerCmd === '/ws' || lowerCmd === '/workspaces' || lowerCmd === '/workspace' || lowerCmd === '工作区列表') {
      const all = listDshWorkspaces()
      const chosenNow = conversationWorkspaces.get(conversationId)
      const lines = ['🗂 DSH 工作区：']
      if (all.length === 0) lines.push('（没有已注册的工作区）')
      all.forEach((w, i) => lines.push(`${i + 1}. ${w.title || w.path} — ${w.path}${chosenNow && chosenNow.path === w.path ? '  ✅ 当前' : ''}`))
      lines.push(`默认：${cfg.workspacePath || '（未配置）'}`)
      lines.push('发「/ws 编号」选择，/ws default 恢复默认；选择后会自动新建会话并在新工作区运行')
      await sendText(webhook, lines.join('\n')).catch(() => {})
      return
    }
    const wsSelectMatch = text.trim().match(/^\/(?:ws|workspace|workspaces)\s+(.+)$/i) || text.trim().match(/^工作区\s+(.+)$/)
    if (wsSelectMatch) {
      const arg = wsSelectMatch[1].trim()
      if (/^(default|默认|clear|清除|reset)$/i.test(arg)) {
        conversationWorkspaces.delete(conversationId)
        persistConversationWorkspaces()
        try {
          const fresh = await createSession(conversationId, '钉钉 · 默认工作区', senderId)
          audit({ kind: 'new-session', conversationId, sessionId: fresh, senderId })
          await sendText(webhook, `✅ 已恢复默认工作区：${cfg.workspacePath || '（未配置）'}\n已新建会话（${fresh.slice(0, 8)}…），之后在该目录运行。`).catch(() => {})
        } catch (error) {
          await sendText(webhook, `⚠️ 已恢复默认工作区，但新建会话失败：${String(error?.message ?? error)}\n请发 /new 重试。`).catch(() => {})
        }
        return
      }
      const all = listDshWorkspaces()
      let picked
      if (/^\d+$/.test(arg)) picked = all[Number(arg) - 1]
      if (!picked) {
        const needle = arg.toLowerCase()
        picked = all.find((w) => String(w.title || '').toLowerCase() === needle || String(w.path || '').toLowerCase() === needle)
          || all.find((w) => String(w.title || '').toLowerCase().includes(needle) || String(w.path || '').toLowerCase().includes(needle))
      }
      if (!picked) {
        await sendText(webhook, `没找到匹配的工作区：「${arg}」\n发 /ws 查看可用列表（可用编号、标题或路径片段）。`).catch(() => {})
        return
      }
      conversationWorkspaces.set(conversationId, { id: asString(picked.id), path: asString(picked.path), title: asString(picked.title) || asString(picked.path) })
      persistConversationWorkspaces()
      try {
        const fresh = await createSession(conversationId, `钉钉 · ${picked.title || picked.path}`, senderId)
        audit({ kind: 'new-session', conversationId, sessionId: fresh, senderId })
        await sendText(webhook, `✅ 已切换工作区「${picked.title || picked.path}」\n路径：${picked.path}\n已新建会话（${fresh.slice(0, 8)}…），之后指令都在此目录运行。`).catch(() => {})
      } catch (error) {
        await sendText(webhook, `⚠️ 已保存工作区选择，但新建会话失败：${String(error?.message ?? error)}\n请发 /new 重试。`).catch(() => {})
      }
      return
    }
    if (lowerCmd === '/status' || lowerCmd === '状态') {
      const sid = conversations.get(conversationId) ?? ''
      let currentPreset = ''
      if (sid !== '') {
        try {
          const session = getService(ctx, 'sessions')?.get?.(sid)
          if (session) currentPreset = String(getService(ctx, 'permissionPresets')?.current?.(session) ?? '')
        } catch { /* ignore */ }
      }
      const presetNow = permissionPresetForSender(senderId)
      const lines = [
        '📊 钉钉遥控台 · 状态',
        `连接：${stream?.connected === true ? '已连接' : '未连接'}${stream?.lastError ? '（' + stream.lastError + '）' : ''}`,
        `当前会话：${sid !== '' ? sid.slice(0, 8) + '…' : '（未创建，下一条指令会新建）'}`,
        `会话权限：${currentPreset !== '' ? currentPreset : '（未读取）'}；本条消息将套用：${presetNow !== '' ? presetNow : '（DSH 默认）'}`,
        `工作目录：${workspaceForConversation(conversationId).path || '（空）'}`,
        `回复上限 ${cfg.maxReplyChars} 字；超时 ${cfg.replyTimeoutSec} 秒`,
        `白名单发送者：${cfg.allowedSenderIds.length} 人`,
      ]
      await sendText(webhook, lines.join('\n')).catch(() => {})
      return
    }
    if (cfg.allowedCommandPrefixes.length > 0) {
      const lowerPrefixText = text.toLowerCase()
      const okPrefix = cfg.allowedCommandPrefixes.some((prefix) => lowerPrefixText.startsWith(prefix.toLowerCase()))
      if (!okPrefix) {
        await sendText(webhook, `⚠️ 指令未以允许的前缀开头（允许：${cfg.allowedCommandPrefixes.join('、')}），未执行。`).catch(() => {})
        return
      }
    }
    if (cfg.blockedKeywords.length > 0) {
      const lowerKeywordText = text.toLowerCase()
      const hit = cfg.blockedKeywords.find((word) => lowerKeywordText.includes(word.toLowerCase()))
      if (hit !== undefined) {
        await sendText(webhook, `⚠️ 指令包含被禁止的关键词「${hit}」，已拒绝。`).catch(() => {})
        return
      }
    }
    await sendText(webhook, cfg.ackText).catch(() => {})
    let sessionId
    try { sessionId = await dispatch(conversationId, text, senderId) } catch (error) {
      log('warn', `投递失败：${String(error)}`)
      await sendText(webhook, `⚠️ 无法创建会话：${String(error?.message ?? error)}`).catch(() => {})
      return
    }
    pending.set(sessionId, {
      webhook,
      last: '',
      done: false,
      files: [],
      fileTarget: {
        robotCode: asString(msg?.robotCode),
        openConversationId: asString(msg?.openConversationId) || asString(msg?.conversationId),
        conversationType: String(msg?.conversationType ?? ''),
        senderStaffId: asString(msg?.senderStaffId),
      },
      timer: setTimeout(() => finish(sessionId, 'timeout'), cfg.replyTimeoutSec * 1000),
    })
  }

  const startStream = () => {
    refreshConfig()
    try { stream?.stop() } catch { /* ignore */ }
    stream = undefined
    if (cfg.clientId === '' || cfg.clientSecret === '') { log('warn', '未配置 ClientID/ClientSecret，等待在设置页填写'); return }
    if (cfg.workspacePath === '') { log('warn', '未配置 workspacePath，不会处理消息'); return }
    stream = new DingTalkStream({
      clientId: cfg.clientId,
      clientSecret: cfg.clientSecret,
      debug: cfg.debug,
      log,
      onRobotMessage: (message) => handleMessage(message).catch((error) => log('warn', `处理消息失败：${String(error)}`)),
    })
    stream.start()
  }

  // ---- 设置页 HTTP 接口（mock 便于测试） ----
  const readBody = async (request) => {
    const chunks = []
    let size = 0
    for await (const chunk of request) {
      size += chunk.length
      if (size > 256 * 1024) throw new Error('body too large')
      chunks.push(chunk)
    }
    return Buffer.concat(chunks).toString('utf8')
  }

  const json = (response, code, value) => {
    const body = Buffer.from(JSON.stringify(value), 'utf8')
    response.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'content-length': body.length, 'cache-control': 'no-store' })
    response.end(body)
  }

  /** 配置页用：免 token 的只读状态（仅非敏感字段），供表单里的状态条和权限下拉。 */
  const uiStatusPayload = () => {
    let catalog = null
    try { catalog = getService(ctx, 'permissionPresets')?.catalog?.() ?? null } catch { /* ignore */ }
    return {
      ok: true,
      configured: cfg.clientId !== '' && cfg.clientSecret !== '',
      connected: stream?.connected === true,
      lastError: stream?.lastError ?? '',
      allowed: cfg.allowedSenderIds.length,
      permissionPreset: cfg.permissionPreset,
      permissionOptions: (catalog?.options ?? []).map((item) => ({ value: item.value, name: item.name ?? item.value, description: item.description ?? '' })),
      defaultPreset: String(catalog?.defaultPreset ?? ''),
      lastIncomingAt,
      lastReplyAt,
    }
  }
  const authorized = (url, request) => {
    const header = asString(request.headers['x-dingtalk-token'])
    return url.searchParams.get('token') === settingsToken || header === settingsToken
  }

  const handler = async (request, response) => {
    refreshConfig()
    const url = new URL(request.url ?? SETTINGS_PREFIX, 'http://127.0.0.1')
    const sub = url.pathname === SETTINGS_PREFIX ? '/' : url.pathname.slice(SETTINGS_PREFIX.length)
    if (request.method === 'GET' && sub === '/api/ui-status') { json(response, 200, uiStatusPayload()); return }
    if (request.method === 'GET' && sub === '/api/ui-audit') {
      const entries = readRecentAudit(10).map((e) => ({ time: e.time, kind: e.kind, reason: e.reason, chars: e.chars, parts: e.parts }))
      json(response, 200, { ok: true, entries })
      return
    }
    if (request.method === 'GET' && sub === '/api/audit') {
      const n = Number(url.searchParams.get('limit') ?? '20')
      json(response, 200, { ok: true, entries: readRecentAudit(Number.isFinite(n) ? Math.min(100, Math.max(1, Math.round(n))) : 20) })
      return
    }
    if (!authorized(url, request)) { json(response, 401, { ok: false, error: 'unauthorized' }); return }

    if (request.method === 'GET' && (sub === '/' || sub === '' || sub === '/settings')) {
      const body = Buffer.from(settingsHtml(cfg, { connected: stream?.connected === true, lastError: stream?.lastError ?? '' }), 'utf8')
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': body.length, 'cache-control': 'no-store' })
      response.end(body)
      return
    }

    if (request.method === 'GET' && sub === '/api/status') {
      let permissionOptions = []
      try { permissionOptions = (getService(ctx, 'permissionPresets')?.catalog?.().options ?? []).map((item) => item.value) } catch { /* ignore */ }
      json(response, 200, { ok: true, configured: cfg.clientId !== '' && cfg.clientSecret !== '', connected: stream?.connected === true, lastError: stream?.lastError ?? '', allowed: cfg.allowedSenderIds.length, permissionPreset: cfg.permissionPreset, permissionOptions })
      return
    }

    if (request.method === 'POST' && sub === '/api/save') {
      let payload
      try { payload = JSON.parse(await readBody(request)) } catch { json(response, 400, { ok: false, error: 'invalid json' }); return }
      const clientId = asString(payload.clientId).trim()
      const clientSecret = asString(payload.clientSecret).trim()
      const allowed = asString(payload.allowedSenderIds).split(/[,;\s]+/).filter((id) => id !== '')
      const workspace = asString(payload.workspacePath).trim()
      const pushWebhook = asString(payload.pushWebhook).trim()
      const pushSecret = asString(payload.pushSecret).trim()
      if (workspace !== '' && !/^([A-Za-z]:[\\/]|\\\\|\/)/.test(workspace)) { json(response, 400, { ok: false, error: 'workspacePath 必须是绝对路径' }); return }
      const updates = {}
      if (clientId !== '' && !/^•+$/.test(clientId)) updates.DINGTALK_CLIENT_ID = clientId
      if (clientSecret !== '') updates.DINGTALK_CLIENT_SECRET = clientSecret
      if (pushWebhook !== '' && !/^•+$/.test(pushWebhook)) updates.DINGTALK_PUSH_WEBHOOK = pushWebhook
      if (pushSecret !== '') updates.DINGTALK_PUSH_SECRET = pushSecret
      updates.DINGTALK_ALLOWED_SENDER_IDS = allowed.join(',')
      try { writeDotEnv(updates) } catch (error) { json(response, 500, { ok: false, error: `写 .env 失败：${String(error)}` }); return }
      audit({ kind: 'settings-saved', hasClientId: cfg.clientId !== '', hasSecret: cfg.clientSecret !== '', allowed: allowed.length })
      startStream()
      json(response, 200, { ok: true })
      return
    }

    if (request.method === 'GET' && sub === '/api/diag') {
      let graph = null
      let namespaces = null
      let error = ''
      try { graph = getService(ctx, 'clientModules')?.graph?.() ?? null } catch (cause) { error += String(cause) }
      try { namespaces = getService(ctx, 'settings')?.describe?.().map((item) => item.ns) ?? null } catch (cause) { error += ` settings:${String(cause)}` }
      json(response, 200, { ok: true, graph, namespaces, error })
      return
    }

    json(response, 404, { ok: false, error: 'not found' })
  }

  ctx.effect(() => {
    const dispose = ctx.webServer.register({ kind: 'prefix', path: SETTINGS_PREFIX, auth: 'anonymous', handler })
    return () => { try { dispose() } catch { /* ignore */ } }
  }, 'dingtalk-bridge: settings route')

  const port = ctx.webServer?.port ?? '?'
  const url = `http://127.0.0.1:${port}${SETTINGS_PREFIX}/?token=${encodeURIComponent(settingsToken)}`
  try { mkdirSync(dshHome(), { recursive: true }); writeFileSync(join(dshHome(), 'dsh-dingtalk.url'), `${url}\n`, 'utf8') } catch { /* ignore */ }
  log('info', `设置页 ${url}（已写入 $DSH_HOME/dsh-dingtalk.url）`)

  startStream()

  // 配置是 volatile：保存后不重启插件，这里轮询凭据变化并重连。
  let lastKey = `${cfg.clientId}|${cfg.clientSecret}|${cfg.workspacePath}`
  const watch = setInterval(() => {
    refreshConfig()
    const key = `${cfg.clientId}|${cfg.clientSecret}|${cfg.workspacePath}`
    if (key !== lastKey) { lastKey = key; startStream() }
  }, 3000)
  if (typeof watch.unref === 'function') watch.unref()

  ctx.effect(() => () => { clearInterval(watch); try { stream?.stop() } catch { /* ignore */ } }, 'dingtalk-bridge: stream')
}
