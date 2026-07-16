# 安全策略

请不要通过公开 issue 提交密钥、微信用户 ID、二维码、会话文件、`data/` 内容、Codex 配置、线程 UUID 或完整日志。

发现安全问题时，请使用 GitHub Security Advisory 私密报告；如果该仓库尚未启用私密报告，请先创建最小复现并移除所有凭据，再在 issue 中描述风险类型。

## 本机敏感文件

以下内容必须只保留在本机，并已被 `.gitignore` 忽略：

- `config/projects.json`
- `data/`
- `.env*`
- 证书、私钥、二维码、SQLite 和日志文件

自动执行器会恢复本机 Codex 线程。请仅授权自己的微信账号，并仅在目标线程已完成或确认空闲时发送下一步指令。
