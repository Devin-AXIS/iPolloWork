# 官网 Release 镜像

[English](README.md) | 中文

`ipollo-publish.yml` 在更新 GitHub Latest 之前，将 Release 的全部附件写入两个
现有官网 Bucket。逐个通过公开地址读取文件，核对 GitHub 的 SHA-256 和字节数，
随后发布 GitHub Release，沿用既有的更新清单检查，最后才更新官网下载清单。

| Bucket | 区域 | 官网 |
| --- | --- | --- |
| `ipollo-official-site-sg` | `ap-southeast-1` | `https://ipollo.ai` |
| `ipollo-official-site-cn` | `cn-beijing` | `https://work.ipollo.net` |

GitHub Actions 使用锁定提交的阿里云官方 OIDC Action 换取有效期一小时的
STS 临时凭据，不在 GitHub 保存长期 AccessKey。身份提供商为
github-actions-ipollowork，颁发者为 https://token.actions.githubusercontent.com，
受众为 sts.aliyuncs.com。ipollowork-release-oss 角色只信任本仓库的
release-mirror 环境。[role-trust-policy.json](role-trust-policy.json) 定义信任边界，
[ram-policy.json](ram-policy.json) 限制为两个 Bucket 的下载目录和清单。
保留现有环境保护规则和 Bucket 公开下载策略。本地操作者也可通过既有的
IPOLLO_OSS_* 环境变量提供凭据。不要把凭据放入源码或官网。

附件保留原文件名，存放在 `downloads/v<版本>/<附件集合SHA256前16位>/`。
修订号覆盖所有附件的名称、字节数和 SHA-256，同一版本重新打包后也会生成新的
不可变下载路径。`data/desktop-downloads.json` 最后发布，缓存策略为
`Cache-Control: no-store`。双区全部校验成功后才启用新清单。启用失败时恢复已更改
的清单，正式发布失败时恢复之前的 GitHub Latest。恢复失败也会明确使工作流失败。

`release-mirror.yml` 还会同步手动发布或编辑的 Release，只接受已公开的纯数字
稳定版本，且仅当前 GitHub Latest 可以更新官网清单。手动发布的新版本正在同步时，
`syncing` 清单让官网使用 GitHub Latest 安装包。编辑历史版本不会使官网降级。
GitHub Token 触发的发布不会再次触发 Release 工作流，因此正常发布直接调用镜像
工具。三个发布流程共用 `ipollo-publish` 并发锁。OSS 的 PutObject 不支持条件写入，
这些工作流应保持为唯一自动清单写入者。普通官网部署必须排除该清单。

工作流合入 main 后，可以补同步或重试现有版本：

```sh
gh workflow run release-mirror.yml --ref main -f release_tag=v1.0.23
```

使用实际当前版本，不要在官网源码维护固定版本号。发布新版本继续使用
`ipollo-publish.yml`。官网保留一个按钮，识别 Windows x64、Mac arm64/x64 和
Linux x64，打开同站点下载解析页。每次点击都会重新获取实时清单，通过 HEAD 和
字节数检查对应区域的 OSS 文件。清单或文件缺失、无效、同步中或超时时使用 GitHub
Latest。静态网页无法监控已开始的文件传输，解析页同时提供备用下载链接。两个 Bucket 仅允许各自官网来源的 GET/HEAD 跨域读取，安装包直接从 OSS 下载，不经过官网服务器中转。
软件内自动更新的地址保持既有配置。

CI 在此目录通过 `npm ci --ignore-scripts` 安装锁定的传输依赖，不加入桌面端运行时。
保留旧版本下载目录，供已有链接继续使用。
