# CHANGELOG — 钉钉遥控台 / DingTalk Remote Console (dsh-dingtalk-bridge)

## 0.2.0 — 2027-01-01

### 新增

- 支持把 DSH 的 `present` 交付文件发回钉钉当前会话：
  - 监听 `deliverables/presented` 会话事件，收集 `files[].path`，在回合成功后通过钉钉 OpenAPI 发文件消息
  - 用 `gettoken` + `media/upload`（`type=file`）上传媒体，取得 `media_id`；文本仍走原来的 `sessionWebhook`
  - 群聊走 `/v1.0/robot/groupMessages/send`，单聊走 `/v1.0/robot/oToMessages/batchSend`，`msgKey: sampleFile`
  - 单文件 ≤20MB，支持 `doc/docx/xls/xlsx/ppt/pptx/zip/pdf/rar`；不支持的格式、超大文件或上传/发送失败会回一条失败提示文本
  - 新增 `sendFiles` 配置（默认 `true`）；给模型的钉钉提示中加入“用 `present` 声明要回传的文件”
- 适配 DSH 0.4.0-rc.2：`engines.dsh` 改为 `^0.4.0-rc.2`；rc.2 的升级指南仅涉及 POSIX 新文本文件的权限，本插件未使用 `ctx.fs.writeText` / `apply_patch`

### 验证

- 模拟钉钉接口的集成测试通过群聊、单聊两条路径：token 获取、媒体上传、`sampleFile` 参数、文本回传、审计记录均正常；不支持的 `.txt` 文件会回退为失败提示文本
- `node --check lib/index.js`、`node --check client.js` 通过

## 0.1.4 — 2026-12-29

适配 DeepSeek Harness 0.4.0-rc.1。

### 修复

- `engines.dsh` 从 `^0.3.0-rc.4` 改为 `^0.4.0-rc.1`（旧范围会拒绝 0.4.0-rc.1）
- DSH 0.4 的工作区存储升到 v3，`Workspace.path` 被移除：`/ws` 的工作区列表与切换改用 `workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)` 读取默认环境主目录（保留旧 `workspace.path` 回退）
- 已按 DSH 0.3.0-rc.4 → 0.4.0-rc.1 升级指南复核：`sessionController.create`（cwd / agentPreset）、`prompt`（mode=queue）、`resolveAgent`、`rename`，`sessions.get`、`agents.get`、`permissionPresets.set/current/catalog`、`session/event`、`agent/status`、`webServer.register` 仍可用

### 验证

- DSH 0.4.0-rc.1：从工作区目录重新安装并启用成功（`application: applied`，version 0.1.4）
- `/dingtalk/api/ui-status` 与 `/dingtalk/api/diag` 均返回 200，权限预设选项与诊断数据可正常读取
- 当前连接状态为 `connected: false`（`lastError: fetch failed`），属于网络/钉钉连接层面，插件加载本身正常

## 0.1.3 — 2026-12-23

适配 DeepSeek Harness 0.3.0-rc.4；展示名改为「钉钉遥控台 / DingTalk Remote Console」（包名、行 id、配置命名空间不变）。

### 修复（DSH 0.3 兼容）

- `sessionController.prompt` 的 `mode`：`followup` → `queue`（0.3 仅接受 queue/steer）
- `sessionController.resolveAgent()` 在 0.3 返回 `{ agent } | { error }`，新增 `getLiveAgent()` 解包
- 权限预设改用 `sessions` 服务取 Session 对象再 `permissionPresets.set(session, name)`
- 设置页路由 `webServer.register({ ..., auth: 'anonymous' })`（插件自己的 URL token 仍校验）
- bundle 默认 `workspacePath` 由作者路径 `D:/Lemon/...` 置空；`normalizeConfig` 的 `permissionPreset` fallback 由 `read-only` 改为 `''`

### 新增

- **权限设置**：表单新增 `permissionPreset` 下拉（DSH 实际选项）与 `permissionPresetBySender`（按发送者覆盖：`userId=preset`）
- **工作区选择**：钉钉发 `/ws` 列出 DSH 工作区、`/ws <编号|标题|路径片段>` 切换并**自动新建会话**、`/ws default` 恢复默认；按 conversationId 持久化到 `dsh-dingtalk-workspaces.json`
- **快捷指令**：`/help`、`/status`、`/id`
- **配置表单补全**：`allowedCommandPrefixes`、`blockedKeywords`、`ackText`、`maxReplyChars`、`replyTimeoutSec`、`pushPrefix`、`pushMaxChars`、`debug`
- **连接状态条 + 最近活动（审计日志）面板**；接口 `/dingtalk/api/ui-status`、`/dingtalk/api/ui-audit`、`/dingtalk/api/audit`
- **消息去重**：按钉钉 msgId（30 分钟窗口，内存）
- **长回答分段发送**（`（i/N）` 前缀，最多 10 条，间隔 300ms）
- **超时/错误回执细化**：会话短 ID、已生成部分内容
- **保存前数字校验**：maxReplyChars ≥1、replyTimeoutSec ≥10、pushMaxChars ≥100
- 文档整理：README / 安装说明 / DETAIL 更新；新增 CHANGELOG.md

## 0.1.2 — 2026-11-20

- 会话映射持久化（`dsh-dingtalk-sessions.json`），DSH 重启后沿用原会话
- 新增 `/new` 等新会话指令；原会话失效时自动新建

## 0.1.1 — 2026-11-15

- 自动化任务结果推送到钉钉群机器人（群 webhook，支持加签）

## 0.1.0 — 2026-11-15

- 首个版本：钉钉 Stream 通道、会话桥、只读预设、白名单、审计、面板配置表单、本地设置页、诊断接口
