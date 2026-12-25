# 本机发布到 Kubernetes

2026-12-25 起，生产 Web 和 API 使用同一仓库、独立镜像和现有 MySQL。日常操作在项目根目录的 Windows PowerShell 5.1 中完成，无需 SSH、Jenkins 或在服务器上运行命令。旧的 [Docker 挂载部署](Docker部署.md) 已停用。请勿启动旧 API，它会自动执行后台任务。

## 发布命令

```powershell
# 查看当前镜像摘要、服务状态和实际访问地址，不更新资源
.\scripts\deploy.ps1 -Action Check

# 仅在本机构建和检查镜像，不访问生产库或集群，不推送镜像
.\scripts\deploy.ps1 -Action Validate

# 以下三条按本次需求任选其一。默认发布本地工作区，包含未提交的代码
.\scripts\deploy.ps1 -Target Web
.\scripts\deploy.ps1 -Target Api
.\scripts\deploy.ps1
```

只改页面用 Web，只改服务端用 Api。共享协议有变化时先确认客户端兼容，再全量发布。发布不执行 Git 提交、推送、桌面安装包或 MCP 分发。发版前检查工作区，按变更风险运行 `.\scripts\pnpm.ps1 check` 和相关回归。镜像标签中的提交号只代表构建基线，实际发布以镜像摘要为准。

## 本机准备与访问边界

- 安装 Python 3.12+、Git、Docker Desktop（Linux amd64 容器）及 [项目工具链](本地开发与启动.md)。脚本通过 `.node-version` 使用 Node 24.21.0 和 pnpm 10.28.2。依赖变化后运行 `.\scripts\pnpm.ps1 install --frozen-lockfile`。首次使用时需要能取得基础镜像和依赖。
- 本机 `.deploy.k8s.local` 为忽略入库的 JSON，字段为 `context`、`namespace`、`server`（集群 HTTPS 地址）、`node`（入口地址）、`webNode`（对应节点的主机名标签）、`nodePort`、`repository`（项目镜像前缀）、`pullSecret`、`dbHost`、`dbPort`。不写密码。发布前对照实际 Service、集群地址和项目归属，端口不符则退出。
- 使用 `$HOME\.kube\config` 指定项目上下文，配套 CA、客户端证书、私钥及与集群匹配的 `kubectl.exe` 放在 `$HOME\.kube\ntfs`，仅当前用户保管。脚本只对本次 kubectl 进程绕开环境代理。证书到期前由集群管理员续签，禁止将私钥发到聊天、仓库或镜像。新电脑需重新授权。参见 [Kubernetes 客户端证书](https://kubernetes.io/docs/tasks/tls/certificate-issue-client-csr/) 和 [客户端版本兼容范围](https://kubernetes.io/releases/version-skew-policy/)。
- 正式发布需要能访问内网 Harbor、Kubernetes API 和应用入口，Docker 使用本机已有的 Harbor 登录。API 发布还要求 Docker 容器能直连生产 MySQL。Web 发布和 Check 不读取数据库密码。后端从专用 Secret 读取运行配置，校验专用库和目标，不读取旧机的 SSH 配置。不要输出 Secret、环境变量、容器完整 inspect 或请求头。
- Web 使用固定 Service 和已分配的 NodePort。Nginx 对外提供页面及同源 `/api/`，保留原始 Host 和端口。API 只通过 ClusterIP 提供 3100 端口。当前使用受限内网 HTTP，旧公网穿透已停用。客户端改为 Check 打印的根网址后需要重新登录，安装包更新源保持原样。

## 入口和来源地址

Web Service 使用 [externalTrafficPolicy Local](https://kubernetes.io/docs/tutorials/services/source-ip/)，只向本节点就绪的 Web Pod 转发。Web 固定在对外公布的节点，采用先启动新副本再下线旧副本的滚动更新方式。该节点不可用时这个地址也会中断，其他节点的同端口不能直接替代。迁移节点时需同步调整本地配置、客户端和对外通知。

[入口配套资源](../../deploy/ntfs-ingress.yaml) 中的无头 Service 提供 Web Pod 地址，网络策略限制 API 的入站来源。Nginx 使用连接来源覆盖客户端提交的转发头。API 仅在直连方是当前 Web Pod 时读取单个合法的 `X-Real-IP`。未启用、解析失败或头无效时使用直接连接地址。若上游做了地址转换，入口看到的是转换后的地址。[账号限流](账号与组织使用说明.md) 不依赖代理后的来源地址。日常发版不需要重复创建这些资源。

## 备份、切换和恢复

1. 脚本先检查现有发布，构建所选组件和生产依赖，验证镜像并推送 Harbor。只更新现有 Deployment，不删除重建 Service，不自动改库地址或轮换密码。
2. API 先运行只读迁移状态检查。确认单实例停写后，用本机 MySQL 5.7.43 客户端容器导出专用库，保存至 `$HOME\.kube\ntfs\backups`，检查 gzip、导出结束标记和 SHA256。备份含业务数据，须另行安排受控异机备份和保留期限。
3. 有待执行迁移才运行迁移。全量更新先 API 后 Web，期间存在短暂停机。检查新一代副本、首页、周报入口、API 存活、数据库就绪及未登录工作区 401。受保护业务和真实登录需另行验收。
4. 未开始迁移时，脚本尝试恢复本次变更前的版本。并发变更、网络中断或恢复失败时先检查实际副本和镜像，不盲目重试。迁移一旦开始，保留现场，不自动降级或恢复 SQL。先核对实际结构、数据及备份，确认应用兼容性后再决定恢复。初次接管和灾难恢复需要管理员单独核对资源，普通发布证书不具备创建新部署的权限。
