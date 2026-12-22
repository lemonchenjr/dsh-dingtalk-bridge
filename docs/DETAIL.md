# 钉钉遥控台（DingTalk Remote Console）

## 能力

在手机上用钉钉机器人（Stream 模式）给本机 DSH agent 下指令，agent 执行后把文本结果回传到钉钉。**本机不需要公网 IP**。

- 每个钉钉会话映射一个 DSH 会话（持久化，DSH 重启沿用）
- 发送者白名单；权限预设可控（全局 + 按发送者覆盖）；工作区可在钉钉端 `/ws` 选择
- 指令前缀白名单 / 禁止关键词过滤；钉钉 msgId 去重；审计日志
- 自动化任务（Schedule）结果推送到钉钉群机器人
- 长回答自动分条发送（不再截断）

## 配置（DSH → 插件 → 钉钉遥控台 → 配置）

| 字段 | 说明 |
|---|---|
| `clientId` / `clientSecret` | 钉钉企业内部应用的 AppKey / AppSecret（secret 保存后不回读） |
| `allowedSenderIds` | 允许发送指令的钉钉 userId，逗号分隔；为空 = 拒绝所有消息 |
| `allowedCommandPrefixes` | 指令前缀白名单（逗号分隔，留空不限制） |
| `blockedKeywords` | 禁止关键词（逗号分隔，留空不限制） |
| `workspacePath` | 默认工作目录（绝对路径） |
| `permissionPreset` | 权限预设（来自 DSH `permissionPresets` 目录；留空 = DSH 默认） |
| `permissionPresetBySender` | 按发送者覆盖：`userId=preset`，逗号分隔 |
| `agentPreset` | agent 预设，默认 `standard` |
| `ackText` / `maxReplyChars` / `replyTimeoutSec` | 受理文案 / 单条回复上限 / 等待超时 |
| `pushWebhook` / `pushSecret` / `pushPrefix` / `pushMaxChars` | 自动化任务推送到钉钉群机器人（可选） |
| `debug` | 调试日志 |

环境变量 `DINGTALK_CLIENT_ID` / `DINGTALK_CLIENT_SECRET` / `DINGTALK_ALLOWED_SENDER_IDS` 等可作回退；优先级：插件配置 > 环境变量 / `.env`。

本地设置页地址写入 `$DSH_HOME/dsh-dingtalk.url`（带 token，仅 127.0.0.1）。

## 钉钉端指令

- 任意文本 → 发给本机 DSH agent
- `/help` 帮助；`/status` 状态；`/id` 显示你的钉钉 userId
- `/new`（`/reset`、`新会话`…）开新会话
- `/ws` 列出 DSH 工作区；`/ws <编号|标题|路径片段>` 切换工作区（自动新建会话）；`/ws default` 恢复默认
- 长回答超过 `maxReplyChars` 会分多条 `（i/N）` 发送

## 限制

仅文本消息；不流式推送；DSH 进程需保持运行；自动化推送仅对 Schedule 触发的 turn 生效；权限预设会在每条钉钉消息到达时重新套用（手动在会话里改会被覆盖）。
