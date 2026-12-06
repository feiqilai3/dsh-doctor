# dsh-doctor

**English** · [简体中文](README.zh-CN.md)

A DSH plugin that checks the installation the moment you open its settings page, and bundles the raw data into one zip when you need to hand it to someone.

Nine checks, each with a verdict: one line when it is fine, the exact reason and the offending log line when it is not.

## What it does

Settings → Diagnostics.

- **Checks** — process tree, listening ports, plugins, logs, environment, security software, disk, self-test, previous bundles. Each row states a verdict (`正常` / `注意` / `异常` / `跳过`) and expands to the raw data it was derived from. **Run again** re-runs all nine.
- **What to collect** — six toggles, how many log lines per log, how many bundles to keep, whether to redact your user name and home path.
- **Build diagnostic bundle** — writes a timestamped folder plus a zip beside it in `%LOCALAPPDATA%\dsh-doctor\reports\`.
- **Recent bundles** — list with size and local time, and a button that opens the folder.

It reads. It never writes to your config, never kills a process, never deletes a log. The only things it creates are its own report files.

## Install

Requirements: DSH desktop with the plugin manager (the built-in `plugin_manager` tool), on Windows for the process/port/security checks. No build step — the package is plain ESM and ships no dependencies.

1. Put the package directory somewhere stable, e.g. `%USERPROFILE%\plugins\dsh-doctor`. Install it from a copy, not from a temp folder: DSH links the directory into the profile, so removing the folder later breaks the plugin.
2. Install it through the host, with the absolute path:

   ```
   plugin_manager(action: "install_bundle", target: "%USERPROFILE%\\plugins\\dsh-doctor")
   ```

   Equivalent GUI route: 插件 → 安装 → 本地目录.
3. It is enabled by default after install. Open 设置 → 诊断; the entry sits next to the other plugin pages.
4. Updating: replace the files, then re-apply the plugin so the new host code is loaded:

   ```
   plugin_manager(action: "set_bundle", target: "dsh-doctor", enabled: false)
   plugin_manager(action: "set_bundle", target: "dsh-doctor", enabled: true)
   ```

   Client code is reloaded by the page; host code is not, so the toggle above matters.

## Using it

**Reading the checks.** Green means nothing to do. Amber means "works, but something is worth knowing" — the security row turns amber whenever Huorong's interception database was written in the last 24 hours, because that is exactly the trace left by a blocked action. Red means a real problem, and the summary names it: `1 个插件没加载起来：dsh-xxx`.

**Building a bundle.** Press the button, wait two to ten seconds, and the result card shows the zip path, size, how long it took, and how many processes/ports/plugins/logs went in. The `summary.md` inside can be expanded right there.

**Opening the folder** opens the reports directory in Explorer. Only paths inside the data directory can be opened — the endpoint refuses anything else.

## Inputs and outputs, precisely

### What each check looks at

| Check | Input | Verdict |
| --- | --- | --- |
| 进程树 Process tree | `Get-CimInstance Win32_Process` filtered to the app's own tree | red if the process list cannot be read; amber if the host's parent process is missing or is not the app executable; green otherwise, with the process count |
| 监听端口 Listening ports | `Get-NetTCPConnection -State Listen` for the app's PIDs (falls back to `netstat -ano`) | amber when zero ports are found — the window cannot connect if nothing listens |
| 插件 Plugins | `pluginManager.listPlugins()` | red if any entry has `fiberPhase: failed` or a non-empty `diagnostic`; amber if any entry is `pending`/`loading`; green otherwise |
| 日志 Logs | Tails of `host.log`, `plugin.log` and the plugin manager logs | amber when the tail matches an error pattern (`error|failed|exception|fatal|refused|拒绝访问|失败|异常`); this plugin's own log is excluded on purpose |
| 环境变量 Environment | `DSH_HOME`, `DSH_PROFILE_DIR`, `DSH_INSTALL_DIR`, `DSH_NODE_EXECUTABLE`, `DSH_WEB_URL`, plus platform/arch/kernel | red when `DSH_HOME` is missing; amber when the DSH version cannot be read; green otherwise |
| 安全软件 Security | `SecurityCenter2.AntiVirusProduct`, known AV service names, the uninstall registry, and Huorong's own files | amber when Huorong's interception database changed in the last 24 hours, or when nothing at all is detected; green otherwise |
| 磁盘 Disk | `statfs` on the data directory | red under 0.5 GB free, amber under 2 GB |
| 自检 Self-test | Writes and deletes `.write-probe`; asks PowerShell for its major version | red when the directory is not writable or PowerShell is unavailable |
| 诊断包 Bundles | `reports/` directory | skipped when no bundle exists yet; green with the newest timestamp otherwise |

`GET /checks` also returns `stats` (`ok/warn/fail/skip` totals). Each `checks[]` entry is `{ id, label, status, summary, detail }`.

### HTTP endpoints

Base path `/api/dsh-doctor`. Routes are registered as `exact`, so nothing else under that prefix is intercepted, and every route is disposed when the plugin is disabled or replaced.

Requests must be same-origin (the page's own origin); anything else gets `403`. Responses are JSON with `cache-control: no-store`.

| Method | Path | Body | Success |
| --- | --- | --- | --- |
| GET | `/status` | — | `{ ok, app, config, client, dataDir, reportsDir, reports[], lastReport }` |
| GET / POST | `/checks` | — | `{ ok, at, stats, checks[] }` — `at` is ISO 8601 (UTC); the page renders it in local time |
| GET | `/config` | — | `{ ok, config }` |
| POST | `/config` | partial config object | `{ ok, config }` — merged into the current config, not into the defaults |
| POST | `/snapshot` | — | `{ ok, app, processCount, processes[≤30], ports[], pluginCount, bundleCount, pluginProblems[], takenAt }` |
| POST | `/report` | — | `{ ok, id, zip, dir, bytes, tookMs, counts{processes,ports,plugins,logs}, summary, pruned, error }` |
| POST | `/open` | `{ "path": "<directory>" }` | `{ ok, opened }` |

Body rules for every POST:

- The body must be a JSON **object**. Empty body → `400 没有请求体`; `[]`, `"x"`, `null` → `400 设置必须是 JSON 对象` (`/open` reports `缺少 path` instead).
- Invalid JSON → `400 请求体不是合法 JSON`.
- Larger than 2 MB → `413 请求体超过 2 MB 上限`. The connection stays open so the client can read the reason.
- A wrong method on a known route → `405` with an `allow` header listing what the route accepts.

Other failure modes: `/report` returns `500` when the zip could not be written (`error` says why); `/open` returns `404 路径不存在：…` for a missing path, `400 不是目录：…` for a file, and `400 只允许打开诊断目录内的路径` for anything outside `%LOCALAPPDATA%\dsh-doctor`; an unnamed route returns `404 未知接口`.

`POST /report` is serialised inside the host: two concurrent builds queue instead of pruning each other's folders.

### Config fields

Stored in `%LOCALAPPDATA%\dsh-doctor\config.json`; every field is optional in a patch, and unknown keys are ignored.

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `include.processes` | boolean | `true` | Collect the process tree |
| `include.ports` | boolean | `true` | Collect listening ports |
| `include.plugins` | boolean | `true` | Collect plugin inventory |
| `include.logs` | boolean | `true` | Collect log tails |
| `include.environment` | boolean | `true` | Collect environment and system info |
| `include.huorong` | boolean | `true` | Record Huorong's files (existence, size, mtime) |
| `logLines` | number | `200` | Lines per log (20–2000) |
| `keep` | number | `10` | Bundles to keep, newest first (1–50) |
| `redactUser` | boolean | `true` | Replace the user name and home path in the written report files |

### What a bundle contains

`reports/dsh-doctor-YYYYMMDD-HHMMSS/` plus `….zip` next to it:

| File | Contents |
| --- | --- |
| `report.json` | Everything below, in one document |
| `summary.md` | Human-readable digest: process tree, ports, plugin state, log tails, environment |
| `processes.json` | PID, parent PID, name, start time, command line (truncated to 400 characters) |
| `ports.json` | Protocol, local address, port, owning PID |
| `plugins.json` | Every plugin: id, name, version, enabled, runtime phase, diagnostic |
| `logs/*.txt` | The last `logLines` lines of each log that exists |
| `environment.json` | Selected `DSH_*` variables, platform, arch, kernel, Node version |
| `huorong.json` | Whether Huorong's install and data files exist, with size and mtime — never the database contents |

Two bundles created within the same second get `-2`, `-3` suffixes instead of overwriting each other. When `keep` is exceeded, the oldest folder and zip are removed.

## Limits worth knowing

- Windows-only for processes, ports and security software. On other platforms those checks come back empty or `ok: false`; the page and the rest still work.
- The bundle contains command lines, profile paths and environment variables. Look at `summary.md` before handing it to someone, and leave `redactUser` on if you do not know the recipient.
- It reports problems; it does not fix them. There is no repair button on purpose.
- Antivirus detection is name-based across three sources. A suite that registers nowhere, runs under an unusual service name and leaves no uninstall entry will be missed.

## License

MIT — see [LICENSE](LICENSE).
