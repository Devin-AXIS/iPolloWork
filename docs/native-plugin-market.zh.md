# DSH 原生插件市场

准备固定版 DSH 源码和受支持的 Node.js 后，从 iPolloWork 精选目录及随包归档构建候选市场。构建会校验归档 SHA-256、包名、版本和 DSH 兼容范围。生成的 format-1 索引将每个产品插件的确切版本指向只读 npm registry。会话标题由 DSH 自带。

```powershell
npm run package:native-market -- dist/native-market-candidate --base http://127.0.0.1:18482/
npm run preview:native-market -- dist/native-market-candidate --port 18482
```

每次构建使用新的输出目录。在隔离 DSH profile 启用「自定义插件索引」，打开「插件 → 发现 → 添加索引源」，输入 `http://127.0.0.1:18482/index.json`。在原生安装对话框确认包名、版本和 registry。构建脚本审批和启用由 DSH 管理。目录之外的普通 npm 依赖通过公共 npm registry 解析。

快照包含 `index.json`、npm 元数据和未改动的归档字节。正式发布时，用获准的 HTTPS 基址重新构建，在 TLS 反向代理后提供相同路径的只读服务。服务监听回环地址，并沿用索引中配置的路径。保持已发布快照和旧版归档可访问，供现有 profile 继续使用。构建和预览只在本地执行。

安装时由索引提供对应 registry。如果重启后还要继续更新或卸载这些包，在原生 profile 补丁中把 `plugin-manager.config.registry` 设为同一个 `registry/` 地址。当前固定版本的插件管理器在重启后通过该配置执行包管理操作。

```yaml
- id: plugin-manager
  config:
    registry: http://127.0.0.1:18482/registry/
```

目录会提示云服务、桌面能力和第三方前置条件。决策情报可在本地工作区保存图谱并下载独立 HTML。已有云端图谱仍通过 iPolloWork 应用数据访问，在线分享需要网页发布权限。素材和短片工作台的本地素材及任务记录使用 DSH 工作区，云端生成及任务恢复依赖 iPolloWork 服务中心。
