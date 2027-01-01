# 钉钉遥控台 · DingTalk Remote Console

> 包名 / 插件 id：`dsh-dingtalk-bridge`（保持不变，兼容旧安装）
> 版本：**0.2.0** · 适配 **DeepSeek Harness 0.4.0-rc.2**

用钉钉「Stream 模式」机器人，从手机给本机 DSH agent 下指令，结果回传到钉钉。**不需要公网 IP**（Stream 是 WebSocket 长连接，本机出网即可）。

```
手机钉钉 @机器人：查一下今天工作区改了什么
        │  Stream 长连接（wss）
        ▼
本机 DSH 里的 dsh-dingtalk-bridge
        │  sessionController.create / prompt
        ▼
本机 agent 干活（权限预设可控）→ 回答
        │  POST sessionWebhook
        ▼
手机钉钉收到结果
```

## 功能

- 📱 钉钉会话 ↔ DSH 会话：每个钉钉会话持久映射一个 DSH 会话（重启沿用，`/new` 才新建）
- 🔐 白名单：仅 `allowedSenderIds` 中的钉钉 userId 能发指令（留空 = 拒绝一切）
- 🎛 权限预设：全局 `permissionPreset` + 按发送者 `permissionPresetBySender`
- 🗂 工作区选择：钉钉发 `/ws` 选 DSH 工作区（选中自动新建会话）
- 🚦 指令过滤：`allowedCommandPrefixes` 允许前缀、`blockedKeywords` 禁止词（留空不限制）
- 🧾 审计：`$DSH_HOME/dsh-dingtalk-bridge.log`（JSON Lines）；配置表单底部「最近活动」；接口 `/dingtalk/api/audit`
- 🔁 钉钉消息按 msgId 去重（30 分钟）
- 📤 自动化（Schedule）任务结果推送到钉钉群机器人
- 📎 文件回传：DSH 用 `present` 声明的交付文件会自动上传并作为钉钉文件消息发回当前会话
- ✂️ 长回答超过 `maxReplyChars` 自动分条发送（`（i/N）` 前缀，最多 10 条）
- 🩺 配置表单显示连接状态（已连接 / 未连接 + lastError）与上次收/回时间
- ⚡ 快捷指令：`/help`、`/status`、`/id`、`/new`、`/ws`

## 从 GitHub 安装

```bash
dsh plugin --profile desktop add github:lemonchenjr/dsh-dingtalk-bridge#v0.2.0
```

或者启用实验性的「Custom plugin indexes」后，在 Discover → Add index source 添加：

```
https://cdn.jsdelivr.net/gh/lemonchenjr/dsh-dingtalk-bridge@main/market/index.json
```

> 建议安装时锁定 release tag 或完整 commit SHA。

## 本地目录 / 离线包安装

1. 把本目录放到任意位置（例如 `F:\开发工作目录\DSH_plugin\DingTalk Remote Console`）。
2. DSH → **插件** → 添加插件 → 选择该目录；
   或在对话里让 agent 调 `plugin_manager.install_bundle`，target 传该目录的绝对路径。
   （pnpm 不能直接装 zip，需要先解压后用目录安装。）
3. **完整退出并重新打开 DSH**（客户端 bundle 需要重启才加载）。
4. 插件页「已安装插件」里应出现 **钉钉遥控台**。

> 本包已内置 `node_modules` 依赖（`@deepseek-ai/schemastery` 等），离线可装。

## 钉钉侧准备

1. [钉钉开发者后台](https://open-dev.dingtalk.com/) → 创建**企业内部应用**
2. 应用能力 → 添加「机器人」→ 接收模式选 **Stream 模式** → 发布应用
3. 记下 **ClientID / AppKey** 与 **ClientSecret / AppSecret**
4. 开通「收发消息」权限，把要用的钉钉账号拉进企业

## 配置（DSH → 插件 → 钉钉遥控台 → 该行配置）

| 字段 | 说明 |
|---|---|
| `clientId` / `clientSecret` | 钉钉企业内部应用凭据；secret 字段留空 = 不修改 |
| `allowedSenderIds` | 允许发指令的钉钉 userId，逗号分隔；**留空 = 拒绝所有消息** |
| `allowedCommandPrefixes` | 指令必须以此前缀开头（逗号分隔，留空 = 不限制；不区分大小写；`/new`、`/ws` 等快捷指令不受限） |
| `blockedKeywords` | 含这些关键词的指令直接拒绝（逗号分隔，可含空格，留空 = 不限制） |
| `workspacePath` | 默认工作目录（绝对路径；留空时回退 `.env` 的 `DINGTALK_WORKSPACE_PATH`） |
| `permissionPreset` | 权限预设下拉（来自 DSH `permissionPresets.catalog()`；留空 = 用 DSH 默认） |
| `permissionPresetBySender` | 按发送者覆盖权限：`userId=preset`，多项逗号/分号分隔（优先级：发送者 > 全局 > DSH 默认） |
| `agentPreset` | agent 预设，默认 `standard` |
| `ackText` | 受理提示文案（默认「已收到，正在本地处理…」） |
| `maxReplyChars` | 单条回复最大字符数（默认 1500；超出改为分条发送） |
| `replyTimeoutSec` | 等待回答超时秒数（默认 300） |
| `pushWebhook` / `pushSecret` | 钉钉群自定义机器人 webhook / 加签密钥（用于自动化任务推送，可选） |
| `pushPrefix` | 自动化推送前缀（默认「【自动化任务】」） |
| `pushMaxChars` | 单条推送最大字符数（默认 2000） |
| `sendFiles` | 是否把 DSH `present` 声明的交付文件发回当前钉钉会话（默认 `true`；单文件 ≤20MB） |
| `debug` | 调试日志 |

- 配置优先级：**插件配置（表单） > 环境变量 / `$DSH_HOME/.env`**
- 支持的环境变量：`DINGTALK_CLIENT_ID`、`DINGTALK_CLIENT_SECRET`、`DINGTALK_ALLOWED_SENDER_IDS`、`DINGTALK_WORKSPACE_PATH`、`DINGTALK_PUSH_WEBHOOK`、`DINGTALK_PUSH_SECRET` 等
- 不知道自己的钉钉 userId？给机器人发消息，它会回复「⛔ 未授权的钉钉账号：xxx」，或发 `/id` 直接显示你的 userId。
- 备用本地设置页：地址在 `$DSH_HOME/dsh-dingtalk.url`（带 token，只监听 127.0.0.1）。token 每次启动随机生成。

## 钉钉里怎么用

### 普通指令

在钉钉里单聊或 @机器人 发一句话，例如：

- 「查一下今天工作区改了什么」
- 「读一下 xxx.md 第三节，给我三点建议」
- 「跑一下测试并总结失败原因」

流程：先回一条 `ackText` → 在该钉钉会话对应的 DSH 会话执行 → 完成后把最终文本回答回传钉钉。

### 文件回传（`present`）

在钉钉里可以让 agent 生成文件并回传，例如「生成测试报告并把文件发给我」。agent 生成文件后需调用 DSH 的 `present` 工具声明交付文件；插件监听 `deliverables/presented` 事件，在回合完成后先回文本，再把文件通过钉钉官方的「上传媒体文件」和机器人文件消息接口发回**当前钉钉群聊或单聊**。

- 单文件上限 **20MB**，支持 `doc`、`docx`、`xls`、`xlsx`、`ppt`、`pptx`、`zip`、`pdf`、`rar`；其他格式或超大文件请先压缩为 zip。
- 钉钉企业内部应用需具备「企业内机器人发消息」权限（`qyapi_robot_sendmsg`）和调用企业 API 的基础权限（`qyapi_base`）；普通自定义群机器人 Webhook 不支持发文件。
- 文件上传/发送失败时，插件会回一条文本说明失败原因；原文本回答仍会正常回传。
- 默认开启，可在插件配置中设 `sendFiles: false` 关闭。

### 快捷指令（本地回复，不发给 agent）

| 指令 | 作用 |
|---|---|
| `/help`（或 `帮助`、`?`） | 列出快捷指令 |
| `/status`（或 `状态`） | 连接状态、当前会话短 ID、权限预设、实际工作目录、回复上限/超时、白名单人数 |
| `/id`（或 `我是谁`、`whoami`） | 显示你的钉钉 userId |
| `/new`（或 `/reset`、`新会话`、`开启新会话`、`重置会话`…） | 开启新会话 |
| `/ws`（或 `/workspace`、`/workspaces`、`工作区列表`） | 列出 DSH 已注册工作区（编号、标题、路径，✅ 当前选择） |
| `/ws <编号 \| 标题 \| 路径片段>` | 选择本钉钉会话的工作区，**并自动新建会话** |
| `/ws default`（或 `默认`、`clear`） | 恢复默认工作区，并自动新建会话 |

### 权限与工作区说明

- **权限**：`permissionPreset` 会按发送者覆盖规则在**每条钉钉消息到达时**重新套用到其 DSH 会话；
  若你在 DSH 会话界面手动改了权限，下一条钉钉消息会按配置覆盖回去。要改权限请改插件配置。
- **工作区**：`/ws` 选择只对**新建的会话**生效（DSH 会话的 cwd 创建后固定）。
  本版 `/ws <选择>` 成功后会立即 `createSession`（等同 `/new`）并在回复中给出新会话短 ID。
  选择按钉钉 `conversationId` 持久化到 `$DSH_HOME/dsh-dingtalk-workspaces.json`。
- `workspaceRegistry.list()` 里没有的目录，请先在 DSH 左侧「工作区」里添加。

## 状态与存储

| 内容 | 位置 |
|---|---|
| 钉钉会话 → DSH session 映射 | `$DSH_HOME/dsh-dingtalk-sessions.json` |
| 钉钉会话 → 工作区选择 | `$DSH_HOME/dsh-dingtalk-workspaces.json` |
| 审计日志（JSON Lines） | `$DSH_HOME/dsh-dingtalk-bridge.log` |
| 本地设置页地址（含 token） | `$DSH_HOME/dsh-dingtalk.url` |
| 运行时状态（内存，重启清零） | lastIncomingAt / lastReplyAt、msgId 去重表（30 分钟窗口） |

HTTP 接口（挂在 DSH webserver 上，路径前缀 `/dingtalk`）：

| 路径 | 鉴权 | 内容 |
|---|---|---|
| `/dingtalk/?token=…` | 插件 URL token | 本地设置页 |
| `/dingtalk/api/ui-status` | 免 token（仅非敏感状态） | 连接状态、权限选项 |
| `/dingtalk/api/ui-audit` | 免 token | 最近 10 条审计（无文本/发送者） |
| `/dingtalk/api/audit?limit=N&token=…` | 插件 token | 最近 N 条审计（含 text 前 80 字） |
| `/dingtalk/api/status?token=…` | 插件 token | 完整状态 |
| `/dingtalk/api/save` | 插件 token，POST | 写 `.env` 并重连（旧版设置页用） |
| `/dingtalk/api/diag` | 插件 token | 诊断信息 |

## 限制

- 仅文本消息；不流式推送（完成后回传）
- DSH 进程（及钉钉 Stream 连接）必须保持运行
- 超过 `replyTimeoutSec` 未完成：回「超时」并附已生成的部分内容（若已有）；任务可能仍在运行，请到本机查看
- 自动化推送只有 Schedule 触发的 turn 才推
- `/ws` 选择后旧会话目录不变（新会话才用新目录；`/ws` 已自动新建会话）

## 排障

| 现象 | 处理 |
|---|---|
| 显示「未连接」 | 看表单顶部 lastError；核对 ClientID/Secret、应用是否发布、机器人是否 Stream 模式 |
| 面板/配置不显示 | 确认已完整重启 DSH；看 `$DSH_HOME/dsh-dingtalk-bridge.log` |
| 白名单拒绝 | 发 `/id` 获取自己的 userId，填入 `allowedSenderIds` |
| 权限没生效 | 权限是每条消息重新套用的；改插件配置的 `permissionPreset` / `permissionPresetBySender` |
| 选完工作区没换 | 本版 `/ws` 已自动新建会话；若旧映射还在，再发一次 `/ws <选择>` |
| 网关/连接错误 | `/status` 或配置表单底部「最近活动」查看 |

## 版本

见 [CHANGELOG.md](CHANGELOG.md)。
