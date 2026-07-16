# 贡献指南

欢迎提交 issue 和 pull request。

## 本地准备

1. 使用 Node.js 22 或更高版本。
2. 复制 `config/projects.example.json` 为 `config/projects.json`，只填写自己的本机信息。
3. 运行 `npm ci` 与 `npm test`。
4. Windows 桌面端改动后运行 `pwsh -NoProfile -File .\desktop-app\build.ps1`。

## 提交要求

- 不提交 `data/`、二维码、SQLite、微信会话、日志、`config/projects.json`、`.env` 或任何密钥。
- 不在测试、截图、README 或 issue 中粘贴真实微信用户 ID、Codex 线程 UUID、绝对工作目录或完成摘要。
- 新增用户可见文案优先使用中文，文本文件使用 UTF-8。
- 为行为改动补充测试，并在 PR 中说明验证命令。

## 安全边界

本项目只应由设备所有者在本机使用。不要把第三方微信账号、Codex 配置或凭据交给不受信任的人，也不要在未理解影响时启用自动执行器。
