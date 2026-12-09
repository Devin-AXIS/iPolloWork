# Floo

Floo 的 DSH 原生新插件。通过 iPolloWork 市场或原生插件管理器安装 .tgz，选择已有工作区后打开工作台。插件通过 Floo 远程 MCP 服务器（`https://api.getfloo.com/mcp`，Streamable HTTP）把工作台的 Agent 团队连接到 Floo：Agent 可以创建和部署应用、查看部署状态和日志，并使用 Floo 托管的 Postgres、身份验证、定时任务和存储（共 40 个工具）。凭据使用 OAuth 或 Floo API 密钥（`FLOO_KEY`，作为 Bearer 令牌发送），由原生 Host 凭据提供方保存。停用或卸载释放工具、Skill、路由和子服务，保留用户文件。

运行 `npm run build`、`npm run check`、`npm run pack:check`。Floo 文档：https://getfloo.com/docs/guides/mcp
