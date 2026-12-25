# 原 Docker 生产部署（已停用）

> 2026-12-25 起日常发布请使用 [Kubernetes 生产发布](Kubernetes部署.md)。以下命令只适用于历史环境。旧容器和穿透服务已停用，禁止与 K8s API 同时连接生产库运行。历史流程须显式传入 `-LegacyDocker`。

> 适用 V2.0 发布流程；V1 升级必须显式提供已演练的转换材料。开发、演练和生产实际执行状态分别见[V2.0 实施记录](V2.0实施记录.md)。

## 文件与职责

- `scripts/deploy.ps1`：Windows PowerShell 5.1 的统一入口，需要 Python 3.12+ 和项目 Node/pnpm 工具链；仅首次准备基础镜像需要本机 Linux Docker 引擎。
- `deploy/production.env.example`：空白配置模板，不包含任何真实环境地址、账号、口令或目录。
- `.deploy.production.local`：本地私有生产配置，已被 Git 的 `*.local` 规则忽略。包含 SSH 和数据库连接，禁止提交或分享。
- `.deploy.production.notes.local`：本地环境检查记录，不进入仓库。
- `deploy/nginx.conf`：同源反向代理配置，随版本产物只读挂载到 Nginx。
- `database/`：空库初始化 SQL、校验 SQL 与迁移说明；部署默认执行应用的版本化迁移。

实际环境信息只填写在私有配置中。不要命名为 `.env.production.local`，避免 Vite 自动读取部署账号和服务器参数。开发环境继续使用原有 `.env.local`。

## 首次配置

复制模板并补齐所有空值：

```powershell
Copy-Item deploy/production.env.example .deploy.production.local
```

| 配置项 | 含义 |
| --- | --- |
| `DEPLOY_HOST`、`DEPLOY_SSH_PORT`、`DEPLOY_USER` | SSH 连接目标 |
| `DEPLOY_PASSWORD` | 可选 SSH 密码；留空时使用密钥或交互输入 |
| `INITIAL_ADMIN_PASSWORD` | 可选初始管理员密码，仅填写在本地私有配置；留空则随机生成 |
| `DEPLOY_PATH` | 服务器绝对目录，末级必须为 `next-time-for-sure`，不能包含 `..` |
| `HTTP_BIND`、`HTTP_PORT` | 网页入口绑定的服务器 IPv4 地址与空闲端口 |
| `DB_HOST`、`DB_PORT`、`DB_USERNAME`、`DB_PASSWORD` | 独立 MySQL 服务的连接参数 |
| `DB_DATABASE` | 固定为 `next_time_for_sure`，防止迁移误入其他业务库 |
| `API_HOST`、`API_PORT` | 固定为 `0.0.0.0`、`3100`；只在 Docker 网络内部可见 |
| `NODE_ENV` | 固定为 `production` |

文件为字面量 `KEY=value` 格式，不支持 shell 展开、行内注释或多行值；密码不添加额外引号。首次连接新主机时，先用 Windows OpenSSH 核验主机指纹并写入用户的 `known_hosts`，脚本拒绝未知或已变化的密钥。

仅执行 `Prepare` 时需要启动本机 Docker Desktop 并选择 Linux 容器；日常 `Deploy`、`Validate`、`Check`、`InitAdmin` 不依赖本机 Docker。SSH 账号需要 Docker 操作及部署目录写权限。服务器预置 Docker、Bash、`flock`、`curl`、`gzip`、`sha256sum`，以及 `docker.io/mysql:5.7.43` 客户端镜像。脚本不安装或升级系统 Docker。

## 环境准备与验证

在仓库根目录运行：

```powershell
.\scripts\deploy.ps1 -LegacyDocker -Action Prepare
.\scripts\deploy.ps1 -LegacyDocker -Action Check
```

`Prepare` 在本机获取官方 Node 24.21.0 Alpine、Nginx 1.30.6 Debian 镜像，打包上传并导入服务器；创建私有目录、写入首次配置，验证 Node、线程、加密、Nginx HTTP 服务和数据库连接。已有服务器配置不会被准备流程覆盖。它不创建业务库、运行迁移或发布业务服务。

Docker Hub 拉取失败时，脚本可通过本机 Python HTTPS/系统代理下载官方镜像，按 Linux amd64 清单校验压缩层与解压层 SHA256，再生成旧引擎也能读取的镜像归档。不开启不安全镜像仓库，不关闭 TLS 验证。

需要验证当前代码的实际产物挂载时运行：

```powershell
.\scripts\deploy.ps1 -LegacyDocker -Action Validate
```

这会编译当前工作目录中的 API 和网页，导出生产依赖，通过只读目录挂载运行服务器已有基础镜像，检查生产依赖、只读数据库连接、API 存活、Nginx 转发和 SPA 页面。测试使用临时网络与随机回环端口，结束时回收测试容器、网络和测试产物目录；复用的依赖缓存保留，不执行业务迁移。首次部署前 readiness 返回 503 是预期行为，不能据此声称业务已就绪。

## 一键部署

代码修改完成并确认当前工作目录可发布后运行：

```powershell
.\scripts\deploy.ps1 -LegacyDocker
```

默认动作为 `Deploy`，**会发布当前工作目录，包括尚未提交的源码修改**。只打包 API 编译结果、网页产物和运行配置模板，不发布 Electron 或 MCP 客户端，不上传开发配置或 SSH 凭据。无需构建、保存或上传应用镜像。基础镜像预置后一直复用；生产依赖单独按内容 SHA256 缓存，只有首次或内容变化时上传（含编译后的共享 contracts 包）。

生产依赖按共享锁文件导出，仅为导出过程启用工作区包注入，不改变开发安装配置；SSH连接在本机构建期间每15秒保活。依赖已缓存时，可在当前发布进程设置 `$env:npm_config_offline = 'true'` 使用离线导出；缓存缺失会在切换生产前失败，应先补齐依赖再发布，不重新解析或猜测其他版本。

V1 生产升级必须使用经过审核的私有转换材料，否则脚本在停写前拒绝。材料包含 `decisions`（操作者及逐条补录批准）、隔离恢复演练得到的 `sourceHash` 和 `counts`，不得手工猜测摘要或数量：

```powershell
.\scripts\deploy.ps1 -LegacyDocker -Action Deploy -V2Cutover .cache/v2-cutover.local.json
```

切换在停写、完整备份和增量结构之后执行：来源摘要核对、事务转换、目标摘要与数量回读、登记实际备份、独立移除旧表，再启动新服务。任何失败保持停写并保留材料，不能自动运行 V1 对已转换的库写入。DDL 中断只能使用原切换材料继续或恢复完整备份；已升级 V2 的日常部署不传 `-V2Cutover`。

部署顺序：

1. 本机编译并生成版本号，上传轻量应用产物包与该版本私有配置；复用服务器已有依赖，缺失时才上传依赖包。服务器校验 SHA256 后解压到独立版本目录。
2. 检查基础镜像、端口、独立数据库目标和部署盘空间，使用 `flock` 阻止并发切换。
3. 停止本项目容器的写入；如果业务库存在，先导出完整 SQL 备份并检查压缩文件和摘要。备份失败立即终止。
4. 运行应用的版本化迁移，首次部署创建专用库；应用 CLI 校验 MySQL 5.7、迁移锁及中文表字段注释。
5. 将旧容器改名保留，用同一基础镜像、挂载新版本目录创建 API 和 Nginx；验证数据库就绪、主页与接口，成功后记录当前版本并删除旧容器。

应用目录、依赖目录、网页目录和 Nginx 配置均只读挂载；容器删除重建不会删除版本文件。不会就地覆盖运行版本。API 不映射宿主机端口。两个容器使用独立网络，设置内存上限、日志轮转和 `unless-stopped` 重启策略；API 使用普通用户、移除 Linux capabilities。Nginx 保留浏览器原始 Host 和端口，以满足同源校验。

## 首次管理员

首次正式部署成功后单独执行：

```powershell
.\scripts\deploy.ps1 -LegacyDocker -Action InitAdmin
```

程序仅在无账号时创建 `admin` 超级管理员，已有账号时拒绝；不会创建演示账号或业务数据。可在本地 `.deploy.production.local` 中设置 `INITIAL_ADMIN_PASSWORD`，须符合密码规则；留空时随机生成。指定密码通过 SSH 标准输入传递，不进入命令参数、运行环境或镜像。

凭据保存到服务器部署目录下 `shared/.bootstrap-credentials.local`（权限 600），并下载至本地 `.deploy.production.account.local`，不打印到终端，不覆盖开发账号凭据。首次登录仍要求修改初始密码；修改后删除这些临时凭据。普通部署不会重复初始化管理员，也不会重置密码。不得将真实密码或其哈希写入 SQL、文档或 Git。

## 服务器目录与恢复

所有路径均相对于私有配置中的部署目录：

| 路径 | 内容 |
| --- | --- |
| `deploy.sh` | 本项目服务器执行脚本 |
| `shared/production.env`、`shared/mysql.cnf` | 当前生效的运行配置与数据库客户端凭据，权限 600 |
| `releases/<版本>/app/` | API 编译产物、网页、Nginx 配置及源码提交标识，只读挂载 |
| `releases/<版本>/` | 私有配置、迁移日志、产物摘要及依赖版本标识；传输压缩包解压后删除 |
| `dependencies/<SHA256>/` | 按内容复用的 API 生产依赖，只读挂载 |
| `backups/<版本>.sql.gz` | 迁移前数据库备份和对应 SHA256 |
| `current-release` | 最后一次成功部署版本 |
| `runtime/` | 环境镜像传输目录；归档导入后删除 |

若在迁移前失败，或迁移明确报告没有结构变化，脚本会恢复原容器。若迁移实际执行、部分失败或无法确定是否改变结构，则保留备份与原容器并停止切换，**不会自动降级数据库**。MySQL DDL 不支持本脚本所需的整体回滚，不能仅换回旧版本挂载目录就宣称恢复完成。

人工恢复须先核对失败阶段、备份与原版本，再决定数据库恢复及应用版本。备份文件含业务数据，应限制权限并另行配置异机备份与保留期限。脚本不会删除其他容器、镜像、数据库，也不执行全局 `docker system prune`。历史版本目录、共享依赖和备份保留，需定期按版本人工清理；删除依赖前必须确认没有任何保留版本引用。基础镜像仍位于 Docker 存储目录，日常发布不再累积应用镜像层。

## 边界与验证口径

- 网页入口与未带哈希的静态文件使用 `Cache-Control: no-store`，关闭 ETag 与修改时间条件判断；`/assets/` 下带内容哈希的 JS/CSS 保留一年缓存及 `immutable`。归档为复用依赖固定了文件时间，同长度首页可能跨版本产生相同 ETag，仅使用 `no-cache` 会误返回 304，因此已有缓存的条件请求也必须返回完整新首页。[Nginx 条件请求配置](https://nginx.org/en/docs/http/ngx_http_core_module.html#if_modified_since)
- `Validate` 会在隔离网关覆盖首页、`/index.html`、`/reports`、`/weekly-plans` 和 `/account`，分别携带旧 ETag、旧修改时间及两者组合，检查 200、完整 HTML 和禁止存储；同时验证哈希资源仍可返回 304、缺失资源返回 404。修复发布后浏览器或桌面客户端需刷新一次；已打开的页面不会自动替换，桌面窗口关闭只隐藏到托盘。
- 2026-10-19 缓存修复的 5 项部署安全测试、API/网页及共享包构建通过；服务器隔离容器中的 15 组旧缓存请求、哈希资源 304/immutable、缺失资源 404、API 转发、数据库只读连接和 readiness 200 均通过。同日按授权部署源码 `6f360ac`（工作区干净），生产版本 `20261019-092433-750fd5`；备份 gzip/SHA256 校验通过，新增迁移 0 项，API/Nginx 均 healthy。从生产 EIP 复测 15 组旧缓存请求、JS/CSS 缓存及 readiness 均通过，真实 Chrome 从旧 `/reports` 进入新版周报并加载任务数据。临时容器、网络、打包目录和验收标签页已清理；已安装的 Electron 客户端未实测。

- 浏览器在内网 HTTP 页面上可能不提供 `crypto.randomUUID()`。前端统一通过 `createOperationId` 生成 UUID v4：优先使用原生方法，否则使用 HTTP 上可用的 `crypto.getRandomValues`，保持后端幂等键格式与随机性。2026-10-16 已覆盖周计划新建任务、分工、里程碑、个人事项与生命周期等 28 处调用；15 项前端测试、类型检查、构建与 ESLint 通过，并在生产 HTTP 来源的 Chromium 中验证原生方法缺失时兼容生成成功。该浏览器验证未写入生产业务数据。[浏览器接口说明](https://developer.mozilla.org/en-US/docs/Web/API/Crypto/getRandomValues)

- 当前认证实现只接受 HTTP Origin，Cookie 未启用 Secure；此部署方案适用于受限内网 HTTP。接入 HTTPS 前必须同步修改并验证认证行为，不能只在外层加 TLS 后宣称可用。
- Node 24 在 GNU/Linux x64 的官方支持基线为内核 4.18+；Alpine/musl 属实验支持。旧系统实测通过只能证明本次基础兼容性，不能等同于官方生产支持，生产环境仍应安排系统维护升级。[Node 官方平台说明](https://github.com/nodejs/node/blob/v24.x/BUILDING.md#platform-list)
- 构建、配置测试、临时挂载验证、数据库迁移、业务验收、正式上线是不同证据。`Prepare` 和 `Validate` 不代表正式发布成功；以正式部署的迁移结果、健康状态和实际账号登录回读为准。完整业务验收需另行覆盖。
- 当前脚本为单实例停机部署，不提供零停机、集群、自动数据库回滚或自动定时备份。生产数据库权限建议单独治理，运行与迁移账号目前使用同一配置。

## V1 历史验证记录

1.0.0 服务端发布使用 `server-v1.0.0` Git 标签，版本产物的 `app/source.json` 记录产品版本、源码提交和工作区是否有未提交改动。原有 `v1.0.0` 标签对应桌面安装包，不覆盖该标签。数据库基线为 [v1.0.0-initialize.sql](../../database/sql/v1.0.0-initialize.sql)。

2026-10-16 挂载部署已通过服务器临时容器验证：基础镜像直接运行，API 生产依赖、数据库只读查询、存活接口、Nginx 转发及 SPA 路由通过。应用压缩包约 0.49 MiB，首次生产依赖约 14.35 MiB，后续内容不变时只上传应用包。5 项打包／配置安全测试通过，数据库 SQL 验证见 [数据库脚本](../../database/README.md)。

同日完成 1.0.0 首次生产发布：MySQL 5.7 执行 19 个迁移，无待执行迁移，中文注释 272/272；API 和 Nginx 均为 healthy，启用自动重启及只读产物挂载。首页、账号页、存活和就绪接口返回 200。生产库仅一个 `admin` 超管，使用本地私有配置中的指定密码完成登录、当前身份与退出校验，首次登录改密要求保留。真实入口和凭据只记录在忽略的私有文件中。

本地完整类型检查、ESLint、30 项测试、全部应用构建，以及账号／组织／Token 的真实 API 与开发数据库回归通过。生产环境只验证部署与身份流程，未创建演示数据或执行破坏性业务回归；备份恢复演练仍未执行。

后续更新已实测：停写后数据库备份的 gzip 与 SHA256 校验通过，迁移新增 0 项，旧容器替换成功。再次独立构建并上传验证时命中服务器依赖缓存，只上传约 0.49 MiB 应用包，readiness 返回 200。该次记录的运行版本对应源码 `c8051c3`（`server-v1.0.0`），工作区标识为干净；临时验证容器与目录均已回收。

2026-10-15 已完成 API/网页构建、3 项环境配置测试、4 项部署打包与配置安全测试、相关 ESLint 和脚本语法检查。环境准备与实际镜像上传已执行；临时容器中的 API 存活、生产依赖、数据库只读查询、Nginx 转发及 SPA 路由均通过，验证资源已回收。真实环境地址与账号只记录在本地私有文件。

上述 2026-10-15 记录只代表当时的准备阶段，尚未包括正式发布、首次迁移或管理员初始化；后续生产部署结果以 2026-10-16 记录为准。

V2.0 生产迁移需先完成[数据映射与恢复演练](V2.0迁移与研发准备.md)，当前脚本通过显式 `-V2Cutover` 接入转换。以上 V1 记录仅供历史对照，线上版本以部署产物 source.json 及实际数据库回读为准。
