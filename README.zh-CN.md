# dsh-doctor

[English](README.md) · **简体中文**

一个 DSH 插件：打开设置页就在体检，需要给别人看的时候把原始数据打成一个 zip。

九项体检，每项一句结论——正常就一行字，不正常就写清楚哪儿不对、错在哪一行。

## 它做什么

设置 → 诊断。

- **体检结果** —— 进程树、监听端口、插件、日志、环境变量、安全软件、磁盘、自检、历史诊断包。每行给一个结论（`正常` / `注意` / `异常` / `跳过`），点开展示这条结论是根据什么数据算出来的。右上角「重新检查」重跑一遍。
- **收集内容** —— 六类数据的开关、每个日志取多少行、保留几份、是否替换用户名和主目录。
- **生成诊断包** —— 在 `%LOCALAPPDATA%\dsh-doctor\reports\` 下建一个带时间戳的目录，并在旁边打一个同名 zip。
- **最近的报告** —— 列出 zip、大小、本地时间，带「打开文件夹」。

它只读。不改你的配置、不杀进程、不删日志；唯一的写入是它自己的报告文件。

## 安装

需要：带插件管理器的 DSH 桌面端；进程 / 端口 / 安全软件三项只在 Windows 上有内容。没有构建步骤，纯 ESM、零依赖。

1. 把整个目录放在一个固定位置，默认就是用户自己的插件目录 `%USERPROFILE%\plugins\dsh-doctor`。**要装副本而不是临时目录**：DSH 是把目录链接进 profile 的，以后删了目录插件就废了。
2. 用宿主装，给绝对路径：

   ```
   plugin_manager(action: "install_bundle", target: "%USERPROFILE%\\plugins\\dsh-doctor")
   ```

   等效的界面路径：插件 → 安装 → 本地目录。
3. 装完默认就是启用的。打开 设置 → 诊断，它的入口会和其他插件页排在一起。
4. 更新：替换文件后要重新挂一次，否则跑的还是旧的宿主代码：

   ```
   plugin_manager(action: "set_bundle", target: "dsh-doctor", enabled: false)
   plugin_manager(action: "set_bundle", target: "dsh-doctor", enabled: true)
   ```

   客户端代码刷新页面就换，宿主代码不会，所以这一步不能省。

## 怎么用

**看体检。** 绿色没事。黄色是「能用，但值得知道」——安全软件这一项只要火绒的拦截库在 24 小时内被写过就会变黄，那正是「有东西被拦了」留下的痕迹。红色是真问题，标题里直接点名：`1 个插件没加载起来：dsh-xxx`。

**生成诊断包。** 点按钮，等两到十秒，结果卡会给出 zip 路径、大小、耗时，以及里面有多少进程 / 端口 / 插件 / 日志。里面的 `summary.md` 可以直接在页面上展开看。

**打开文件夹** 会在资源管理器里打开报告目录。只允许打开诊断目录内的路径，别的会被接口拒掉。

## 输入输出的细致条件

### 九项体检各看什么

| 项目 | 输入 | 什么时候不正常 |
| --- | --- | --- |
| 进程树 | `Get-CimInstance Win32_Process`，筛出应用自己那棵树 | 读不到进程列表→异常；宿主进程的父进程不存在或不是应用 exe→注意；否则正常并给出进程数 |
| 监听端口 | 对应用相关 PID 跑 `Get-NetTCPConnection -State Listen`（失败退回 `netstat -ano`） | 一个端口都没有→注意（界面会连不上） |
| 插件 | `pluginManager.listPlugins()` | 有 `fiberPhase: failed` 或 `diagnostic` 非空→异常；有 `pending`/`loading`→注意 |
| 日志 | `host.log`、`plugin.log`、插件管理器日志的尾部 | 尾部命中错误特征（`error|failed|exception|fatal|refused|拒绝访问|失败|异常`）→注意；本插件自己的日志刻意排除 |
| 环境变量 | `DSH_HOME`、`DSH_PROFILE_DIR`、`DSH_INSTALL_DIR`、`DSH_NODE_EXECUTABLE`、`DSH_WEB_URL` 与平台/架构/内核 | 缺 `DSH_HOME`→异常；读不到 DSH 版本号→注意 |
| 安全软件 | `SecurityCenter2.AntiVirusProduct`、已知杀软服务名、卸载表、火绒自己的文件 | 火绒拦截库 24 小时内变过→注意；一个都检测不到→注意 |
| 磁盘 | 对数据目录 `statfs` | 可用 <0.5 GB→异常；<2 GB→注意 |
| 自检 | 写一个 `.write-probe` 再删；问 PowerShell 主版本号 | 目录不可写或 PowerShell 不可用→异常 |
| 诊断包 | `reports/` 目录 | 还没有过→跳过；否则正常并给最新一份的时间 |

`GET /checks` 还返回 `stats`（`ok/warn/fail/skip` 各自的条数）。`checks[]` 里每一项是 `{ id, label, status, summary, detail }`。

### HTTP 接口

前缀 `/api/dsh-doctor`。路由按 `exact` 注册，只占自己那几个确定路径；插件被停用或热替换时这些注册会被逐个撤销。

请求必须同源，否则 `403`。响应都是 JSON，带 `cache-control: no-store`。

| 方法 | 路径 | 请求体 | 成功返回 |
| --- | --- | --- | --- |
| GET | `/status` | — | `{ ok, app, config, client, dataDir, reportsDir, reports[], lastReport }` |
| GET / POST | `/checks` | — | `{ ok, at, stats, checks[] }` —— `at` 是 ISO 8601（UTC），页面按本地时间显示 |
| GET | `/config` | — | `{ ok, config }` |
| POST | `/config` | 部分配置对象 | `{ ok, config }` —— 合并进**当前配置**，不是合并进默认值 |
| POST | `/snapshot` | — | `{ ok, app, processCount, processes[≤30], ports[], pluginCount, bundleCount, pluginProblems[], takenAt }` |
| POST | `/report` | — | `{ ok, id, zip, dir, bytes, tookMs, counts{processes,ports,plugins,logs}, summary, pruned, error }` |
| POST | `/open` | `{ "path": "<目录>" }` | `{ ok, opened }` |

所有 POST 的请求体规则：

- 必须是 JSON **对象**。空体 → `400 没有请求体`；`[]`、`"x"`、`null` → `400 设置必须是 JSON 对象`（`/open` 报的是 `缺少 path`）。
- 不是合法 JSON → `400 请求体不是合法 JSON`。
- 超过 2 MB → `413 请求体超过 2 MB 上限`。连接不会掐断，客户端能读到原因。
- 已知路由上用错方法 → `405`，并带 `allow` 头说明这个路由接受什么。

其它失败：`/report` 打不出 zip 时回 `500`（`error` 说明原因）；`/open` 路径不存在回 `404 路径不存在：…`、是文件回 `400 不是目录：…`、在 `%LOCALAPPDATA%\dsh-doctor` 之外回 `400 只允许打开诊断目录内的路径`；未定义的路由回 `404 未知接口`。

`POST /report` 在宿主里串行执行：两份并发生成会排队，不会互相把对方刚建好的目录删掉。

### 配置字段

存在 `%LOCALAPPDATA%\dsh-doctor\config.json`。补丁里每个字段都可省略，未知键忽略。

| 字段 | 类型 | 默认 | 含义 |
| --- | --- | --- | --- |
| `include.processes` | 布尔 | `true` | 收集进程树 |
| `include.ports` | 布尔 | `true` | 收集监听端口 |
| `include.plugins` | 布尔 | `true` | 收集插件清单 |
| `include.logs` | 布尔 | `true` | 收集日志尾部 |
| `include.environment` | 布尔 | `true` | 收集环境变量与系统信息 |
| `include.huorong` | 布尔 | `true` | 记录火绒相关文件（存在性、大小、时间） |
| `logLines` | 数字 | `200` | 每个日志取多少行（20–2000） |
| `keep` | 数字 | `10` | 保留几份诊断包，从新到旧（1–50） |
| `redactUser` | 布尔 | `true` | 写进报告文件时替换用户名与主目录路径 |

### 一个诊断包里有什么

`reports/dsh-doctor-YYYYMMDD-HHMMSS/` 目录，以及旁边的同名 `….zip`：

| 文件 | 内容 |
| --- | --- |
| `report.json` | 下面所有内容合成一份 |
| `summary.md` | 给人读的摘要：进程树、端口、插件状态、日志尾部、环境 |
| `processes.json` | PID、父 PID、名字、启动时间、命令行（截断到 400 字） |
| `ports.json` | 协议、本地地址、端口、所属 PID |
| `plugins.json` | 每个插件：id、名称、版本、是否启用、运行时阶段、诊断信息 |
| `logs/*.txt` | 每个存在的日志的最后 `logLines` 行 |
| `environment.json` | 选定的 `DSH_*` 变量、平台、架构、内核、Node 版本 |
| `huorong.json` | 火绒安装/数据文件是否存在、大小、时间——**不含数据库内容** |

同一秒内生成两份时，第二份目录带 `-2`、`-3` 后缀，不会互相覆盖。超过 `keep` 时，最旧的目录和 zip 一起删掉。

## 边界

- 进程、端口、安全软件三项只在 Windows 上有内容。其它平台上这几项返回空或 `ok: false`，页面和其余功能照常。
- 包里含命令行、Profile 路径、环境变量。给外人之前先看一眼 `summary.md`；不认识对方就把「替换用户名」留着。
- 它只报问题，不修问题。没有「一键修复」按钮是故意的。
- 杀软检测是按名字在三个来源里匹配。既不注册、服务名又怪、卸载表里也没有的套件会被漏掉。

## 许可

MIT，见 [LICENSE](LICENSE)。
