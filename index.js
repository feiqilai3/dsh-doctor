/**
 * dsh-doctor —— 宿主半侧。
 *
 * 只做一件事：把排查一次问题需要的东西，一次性收集齐、打成一个 zip。
 * 这不是「日志查看器」，是「让下一次别再靠猜」。
 *
 * 收集项（可在设置页逐项开关）：
 *   - 进程树：应用自己那一批 `DeepSeek Harness.exe`，带父子关系与命令行
 *   - 端口：主进程 / 宿主进程 / 子进程上处于 Listen 的端口
 *   - 插件：pluginManager 的运行时条目（fiberPhase / diagnostic）与 bundle 清单
 *   - 日志：已知位置的日志尾部若干行
 *   - 环境：DSH_* 环境变量与系统信息（用户名可脱敏）
 *   - 火绒：安装/数据目录是否存在、applog.db 大小与时间（只记元数据，不复制数据库）
 *
 * 与浏览器半侧只走同源 HTTP（/api/dsh-doctor/*），不用 RPC：
 * 失败模式最少，也不需要 typert 代码生成。
 */

import { spawnSync } from 'node:child_process'
import {
  existsSync,
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { arch, homedir, release, tmpdir, type, userInfo } from 'node:os'
import path from 'node:path'

export const inject = ['webServer', 'pluginManager', 'clientModules']

const API_BASE = '/api/dsh-doctor'
const ROUTES = ['/status', '/config', '/snapshot', '/checks', '/report', '/open']
const PS_PATH = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
const APP_EXE_NAME = 'DeepSeek Harness.exe'
const MAX_BUFFER = 32 * 1024 * 1024

// ---------------------------------------------------------------------------
// 路径与配置
// ---------------------------------------------------------------------------

function dataDir() {
  const base = process.env.LOCALAPPDATA || path.join(homedir(), 'AppData', 'Local')
  return path.join(base, 'dsh-doctor')
}

function reportsDir() {
  return path.join(dataDir(), 'reports')
}

function configPath() {
  return path.join(dataDir(), 'config.json')
}

const DEFAULT_CONFIG = {
  include: {
    processes: true,
    ports: true,
    plugins: true,
    logs: true,
    environment: true,
    huorong: true,
  },
  logLines: 200,
  keep: 10,
  redactUser: true,
}

function ensureDir(dir) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
}

function loadConfig() {
  try {
    const raw = JSON.parse(readFileSync(configPath(), 'utf8'))
    return normalizeConfig(raw)
  } catch {
    return normalizeConfig(null)
  }
}

const INCLUDE_KEYS = ['processes', 'ports', 'plugins', 'logs', 'environment', 'huorong']

/** 客户端传错类型时用它报警，处理器据此回答 400 而不是 500。 */
class BadRequest extends Error {
  constructor(message, status) {
    super(message)
    this.status = status || 400
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 用 patch 覆盖 base，缺的键保持 base 的值。
 * 之前这里直接以 DEFAULT_CONFIG 为底：只要有人只发一个字段，
 * 其余开关就被悄悄重置成默认值——静悄悄地改掉用户的设置。
 */
function normalizeConfig(patch, base) {
  const current = base || DEFAULT_CONFIG
  if (patch !== undefined && patch !== null && !isPlainObject(patch)) {
    throw new BadRequest('设置必须是 JSON 对象')
  }
  const src = patch || {}

  if (src.include !== undefined) {
    if (!isPlainObject(src.include)) throw new BadRequest('include 必须是对象')
    for (const key of INCLUDE_KEYS) {
      if (key in src.include && typeof src.include[key] !== 'boolean') {
        throw new BadRequest('include.' + key + ' 必须是 true 或 false')
      }
    }
  }
  for (const key of ['logLines', 'keep']) {
    if (src[key] !== undefined && (typeof src[key] !== 'number' || !Number.isFinite(src[key]))) {
      throw new BadRequest(key + ' 必须是数字')
    }
  }
  if (src.redactUser !== undefined && typeof src.redactUser !== 'boolean') {
    throw new BadRequest('redactUser 必须是 true 或 false')
  }

  const inc = isPlainObject(src.include) ? src.include : {}
  const clamp = (value, lo, hi, fallback) => {
    if (value === undefined) return fallback
    const n = Math.round(value)
    if (!Number.isFinite(n)) return fallback
    return Math.min(hi, Math.max(lo, n))
  }

  const include = {}
  for (const key of INCLUDE_KEYS) {
    include[key] = typeof inc[key] === 'boolean' ? inc[key] : current.include[key]
  }

  return {
    include,
    logLines: clamp(src.logLines, 20, 2000, current.logLines),
    keep: clamp(src.keep, 1, 50, current.keep),
    redactUser: typeof src.redactUser === 'boolean' ? src.redactUser : current.redactUser,
  }
}

function saveConfig(patch) {
  ensureDir(dataDir())
  const cfg = normalizeConfig(patch, loadConfig())
  writeFileSync(configPath(), JSON.stringify(cfg, null, 2), 'utf8')
  return cfg
}

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

function pad2(n) {
  return n < 10 ? '0' + String(n) : String(n)
}

function stamp(now) {
  const d = now instanceof Date ? now : new Date()
  return (
    String(d.getFullYear()) +
    pad2(d.getMonth() + 1) +
    pad2(d.getDate()) +
    '-' +
    pad2(d.getHours()) +
    pad2(d.getMinutes()) +
    pad2(d.getSeconds())
  )
}

function psQuote(value) {
  return "'" + String(value).replace(/'/g, "''") + "'"
}

/** 跑一段 PowerShell：编码成 -EncodedCommand，避开引号/换行的一切转义问题。 */
function runPs(script, timeoutMs) {
  const wrapped =
    '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8\n' +
    '$ProgressPreference="SilentlyContinue"\n' +
    '$ErrorActionPreference="SilentlyContinue"\n' +
    script
  const encoded = Buffer.from(wrapped, 'utf16le').toString('base64')
  const res = spawnSync(
    PS_PATH,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    {
      encoding: 'utf8',
      windowsHide: true,
      timeout: typeof timeoutMs === 'number' ? timeoutMs : 30000,
      maxBuffer: MAX_BUFFER,
    },
  )
  return {
    ok: res.status === 0,
    status: res.status,
    stdout: (res.stdout || '').trim(),
    stderr: (res.stderr || '').trim(),
  }
}

function redact(value, cfg) {
  if (!cfg.redactUser) return value
  let out = String(value)
  const home = homedir()
  if (home) out = out.split(home).join('%USERPROFILE%')
  try {
    const name = userInfo().username
    if (name && name.length > 2) out = out.split(name).join('%USER%')
  } catch {
    /* 拿不到用户名就算了 */
  }
  return out
}

function profileDir() {
  const direct = process.env.DSH_PROFILE_DIR
  if (typeof direct === 'string' && direct !== '' && existsSync(direct)) return direct
  const home = process.env.DSH_HOME
  if (typeof home === 'string' && home !== '') {
    const name = process.env.DSH_PROFILE || 'desktop'
    const guess = path.join(home, 'profiles', name)
    if (existsSync(guess)) return guess
    const root = path.join(home, 'profiles')
    try {
      const first = readdirSync(root, { withFileTypes: true }).find((d) => d.isDirectory())
      if (first) return path.join(root, first.name)
    } catch {
      /* 没有 profiles 目录 */
    }
  }
  return null
}

function appVersion() {
  const candidates = []
  const installDir = process.env.DSH_INSTALL_DIR
  if (installDir) {
    candidates.push(path.join(installDir, 'package.json'))
    // ...\app.asar\dsh\node_modules\@deepseek-ai\dsh -> ...\app.asar
    candidates.push(path.join(path.resolve(installDir, '..', '..', '..', '..'), 'package.json'))
    candidates.push(path.join(path.resolve(installDir, '..', '..', '..', '..', '..'), 'package.json'))
  }
  const exe = process.env.DSH_NODE_EXECUTABLE || process.execPath
  if (exe) {
    candidates.push(path.join(path.dirname(exe), 'resources', 'app.asar', 'package.json'))
    candidates.push(path.join(path.dirname(exe), 'resources', 'app', 'package.json'))
  }
  let fallback = null
  for (const file of candidates) {
    try {
      const pkg = JSON.parse(readFileSync(file, 'utf8'))
      if (typeof pkg.version !== 'string') continue
      if (typeof pkg.name === 'string' && /dsh-desktop/.test(pkg.name)) return pkg.version
      if (fallback === null) fallback = pkg.version
    } catch {
      /* 试下一个 */
    }
  }
  return fallback
}

function appInfo() {
  const exe = process.env.DSH_NODE_EXECUTABLE || process.execPath
  const profile = profileDir()
  return {
    dshVersion: appVersion(),
    hostPid: process.pid,
    mainPid: process.ppid,
    exe,
    exeName: path.basename(exe),
    profileDir: profile,
    home: process.env.DSH_HOME || null,
    platform: process.platform,
    arch: arch(),
    osRelease: release(),
  }
}

// ---------------------------------------------------------------------------
// 收集器
// ---------------------------------------------------------------------------

function collectProcesses(cfg) {
  // 一次取全表，然后只保留「从主进程往下」「从宿主往上」能走到的那些，
  // 比按进程名硬筛干净得多：无关的 WmiPrvSE / conhost 不会混进来。
  const script = [
    '$rows = Get-CimInstance Win32_Process | ForEach-Object {',
    '  $cmd = $_.CommandLine',
    '  if ($null -eq $cmd) { $cmd = "" }',
    '  $cmd = ($cmd -replace "\\s+", " ")',
    '  if ($cmd.Length -gt 400) { $cmd = $cmd.Substring(0, 400) + "…" }',
    '  [pscustomobject]@{',
    '    pid = [int]$_.ProcessId',
    '    ppid = [int]$_.ParentProcessId',
    '    name = [string]$_.Name',
    '    started = if ($_.CreationDate) { $_.CreationDate.ToString("s") } else { "" }',
    '    cmd = [string]$cmd',
    '  }',
    '}',
    '$rows | ConvertTo-Json -Depth 4',
  ].join('\n')
  const res = runPs(script, 30000)
  if (!res.ok || res.stdout === '') return { ok: false, error: res.stderr || 'no output', rows: [] }
  let all
  try {
    const parsed = JSON.parse(res.stdout)
    all = Array.isArray(parsed) ? parsed : [parsed]
  } catch (err) {
    return { ok: false, error: 'unparsable JSON: ' + String(err), rows: [] }
  }

  const byPid = new Map()
  const children = new Map()
  for (const row of all) {
    byPid.set(row.pid, row)
    if (!children.has(row.ppid)) children.set(row.ppid, [])
    children.get(row.ppid).push(row.pid)
  }

  const keep = new Set()
  // 往上：宿主 -> 主进程 -> 一直到非应用进程为止
  let cursor = process.pid
  let guard = 0
  while (cursor && guard < 16) {
    const row = byPid.get(cursor)
    if (!row) break
    keep.add(cursor)
    if (!/^DeepSeek Harness\.exe$/i.test(row.name)) break
    cursor = row.ppid
    guard += 1
  }
  // 往下：主进程的整棵子树（最多 4 层，避免把系统里别的树拖进来）
  const queue = [process.ppid]
  let depth = 0
  while (queue.length > 0 && depth < 4) {
    const level = queue.length
    for (let i = 0; i < level; i += 1) {
      const pid = queue.shift()
      keep.add(pid)
      for (const child of children.get(pid) || []) queue.push(child)
    }
    depth += 1
  }

  const rows = Array.from(keep)
    .map((pid) => byPid.get(pid))
    .filter(Boolean)
    .map((r) => ({
      pid: r.pid,
      ppid: r.ppid,
      name: r.name,
      started: r.started,
      cmd: redact(r.cmd || '', cfg),
    }))
    .sort((a, b) => a.pid - b.pid)

  return { ok: true, rows, total: all.length }
}

function collectPorts(pids) {
  const list = Array.from(new Set(pids.filter((p) => Number.isInteger(p) && p > 0)))
  if (list.length === 0) return { ok: true, rows: [] }
  const script = [
    '$pids = @(' + list.join(',') + ')',
    '$rows = Get-NetTCPConnection -State Listen | Where-Object { $pids -contains [int]$_.OwningProcess } |',
    '  Select-Object LocalAddress, LocalPort, OwningProcess',
    '$rows | ConvertTo-Json -Depth 3',
  ].join('\n')
  let res = runPs(script, 20000)
  if (!res.ok || res.stdout === '') {
    // Get-NetTCPConnection 不可用时退回 netstat
    const netstat = spawnSync('netstat', ['-ano'], { encoding: 'utf8', windowsHide: true, timeout: 20000 })
    const lines = String(netstat.stdout || '')
      .split(/\r?\n/)
      .filter((line) => /LISTENING/.test(line))
      .map((line) => line.trim().split(/\s+/))
      .filter((cols) => cols.length >= 5 && list.includes(Number(cols[4])))
      .map((cols) => ({
        LocalAddress: cols[1].replace(/:\d+$/, ''),
        LocalPort: Number((cols[1].match(/:(\d+)$/) || [])[1]),
        OwningProcess: Number(cols[4]),
      }))
    return { ok: true, rows: lines, fallback: 'netstat' }
  }
  try {
    const parsed = JSON.parse(res.stdout)
    const rows = Array.isArray(parsed) ? parsed : [parsed]
    return {
      ok: true,
      rows: rows.map((r) => ({
        address: r.LocalAddress,
        port: r.LocalPort,
        pid: r.OwningProcess,
      })),
    }
  } catch (err) {
    return { ok: false, error: 'unparsable JSON: ' + String(err), rows: [] }
  }
}

async function collectPlugins(ctx) {
  const manager = ctx.get ? ctx.get('pluginManager') : undefined
  if (!manager) return { ok: false, error: 'pluginManager service is not available', plugins: [], bundles: [] }
  const out = { ok: true, plugins: [], bundles: [] }
  try {
    const plugins = await manager.listPlugins()
    out.plugins = (Array.isArray(plugins) ? plugins : []).map((p) => ({
      entryId: String(p.entryId),
      moduleName: p.moduleName,
      enabled: p.enabled === true,
      fiberPhase: p.fiberPhase === undefined ? null : p.fiberPhase,
      diagnostic: p.diagnostic || null,
      title: typeof p.meta?.title === 'string' ? p.meta.title : p.meta?.title || null,
    }))
  } catch (err) {
    out.ok = false
    out.error = 'listPlugins failed: ' + String(err)
  }
  try {
    const bundles = await manager.listBundles()
    out.bundles = (Array.isArray(bundles) ? bundles : []).map((b) => ({
      name: b.name,
      version: b.version || null,
      enabled: b.enabled === true,
      installed: b.installed === true,
      official: b.official === true,
      availability: b.availability || null,
      rows: Array.isArray(b.rows) ? b.rows.length : 0,
    }))
  } catch (err) {
    out.bundleError = String(err)
  }
  return out
}

function logCandidates() {
  const list = []
  const local = process.env.LOCALAPPDATA || path.join(homedir(), 'AppData', 'Local')
  const profile = profileDir()
  list.push({ label: 'desktop-restart/plugin.log', file: path.join(local, 'dsh-desktop-restart', 'plugin.log') })
  list.push({ label: 'desktop-restart/restart.log', file: path.join(local, 'dsh-desktop-restart', 'restart.log') })
  list.push({ label: 'dsh-doctor/plugin.log', file: path.join(local, 'dsh-doctor', 'plugin.log') })
  if (profile) {
    const logsRoot = path.join(profile, '.plugin-manager', 'logs')
    try {
      const runs = readdirSync(logsRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => path.join(logsRoot, d.name))
        .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
        .slice(0, 3)
      for (const run of runs) {
        for (const name of ['pnpm.log', 'install.log']) {
          list.push({ label: 'plugin-manager/' + path.basename(run) + '/' + name, file: path.join(run, name) })
        }
      }
    } catch {
      /* 没有就是没有 */
    }
    list.push({ label: 'profile/cordis.patch.yml', file: path.join(profile, 'cordis.patch.yml'), lines: 400 })
  }
  list.push({ label: 'profile/package.json', file: profile ? path.join(profile, 'package.json') : '', lines: 400 })
  return list.filter((c) => c.file !== '')
}

const TAIL_WINDOW = 256 * 1024

function tailFile(file, lines) {
  try {
    const st = statSync(file)
    if (!st.isFile()) return { ok: false, error: 'not a file' }
    // 只读尾部一截：日志可以有几百 MB，整个 readFileSync 进来再切行会直接吃掉内存。
    const window = Math.min(st.size, TAIL_WINDOW)
    const start = st.size - window
    let raw = ''
    if (window > 0) {
      const fd = openSync(file, 'r')
      try {
        const buf = Buffer.alloc(window)
        readSync(fd, buf, 0, window, start)
        raw = buf.toString('utf8')
      } finally {
        closeSync(fd)
      }
    }
    // 截断窗口时第一行多半是半截，丢掉
    if (start > 0) {
      const nl = raw.indexOf('\n')
      raw = nl >= 0 ? raw.slice(nl + 1) : ''
    }
    const all = raw.split(/\r?\n/)
    const tail = all.slice(Math.max(0, all.length - lines))
    return {
      ok: true,
      bytes: st.size,
      mtime: new Date(st.mtimeMs).toISOString(),
      totalLines: start > 0 ? null : all.length,
      text: tail.join('\n'),
    }
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) }
  }
}

function collectLogs(cfg) {
  const out = []
  for (const cand of logCandidates()) {
    const limit = cand.lines || cfg.logLines
    const res = tailFile(cand.file, limit)
    out.push({
      label: cand.label,
      file: redact(cand.file, cfg),
      ok: res.ok,
      bytes: res.bytes || 0,
      mtime: res.mtime || null,
      totalLines: res.totalLines || 0,
      text: res.ok ? redact(res.text, cfg) : '',
      error: res.error || null,
    })
  }
  return out
}

function collectEnv(cfg) {
  const keep = Object.keys(process.env)
    .filter((k) => k.startsWith('DSH_') || k === 'APPDATA' || k === 'LOCALAPPDATA' || k === 'TEMP')
    .sort()
  const vars = {}
  for (const k of keep) {
    vars[k] = redact(process.env[k] === undefined ? '' : process.env[k], cfg)
  }
  let user = null
  try {
    user = {
      username: cfg.redactUser ? '%USER%' : userInfo().username,
      homedir: cfg.redactUser ? '%USERPROFILE%' : homedir(),
    }
  } catch {
    user = null
  }
  return {
    system: { platform: process.platform, arch: arch(), release: release(), type: type() },
    node: process.versions.node,
    electron: process.versions.electron || null,
    vars,
    user,
  }
}

// 火绒装在哪儿不固定（有人装在 D:），所以先问服务自己的 PathName，再退回标准位置。
// 这里不写死任何一台机器的盘符。
function huorongInstallRoots() {
  const roots = []
  const svc = runPs(
    'Get-CimInstance Win32_Service -Filter "Name=\'HipsDaemon\'" | Select-Object -ExpandProperty PathName',
    15000,
  )
  if (svc.ok) {
    for (const line of String(svc.stdout || '').split(/\r?\n/)) {
      const quoted = /^\s*"([^"]+\.exe)"/i.exec(line)
      const bare = /^\s*([A-Za-z]:\\[^\r\n]*?\.exe)/i.exec(line)
      const exe = quoted ? quoted[1] : bare ? bare[1] : ''
      if (!exe) continue
      const root = path.dirname(path.dirname(exe)) // …\Sysdiag\bin\x.exe → …\Sysdiag
      if (!roots.includes(root)) roots.push(root)
    }
  }
  for (const guess of [
    'C:\\Program Files\\Huorong\\Sysdiag',
    'C:\\Program Files (x86)\\Huorong\\Sysdiag',
    'C:\\Huorong\\Sysdiag',
  ]) {
    if (!roots.includes(guess)) roots.push(guess)
  }
  return roots
}

function collectHuorong() {
  const dataRoots = ['C:\\ProgramData\\Huorong\\Sysdiag']
  const targets = []
  for (const root of huorongInstallRoots()) {
    targets.push(path.join(root, 'bin', 'HipsDaemon.exe'))
  }
  for (const root of dataRoots) {
    targets.push(path.join(root, 'applog.db'))
    targets.push(path.join(root, 'config.db'))
  }
  return targets.map((file) => {
    try {
      const st = statSync(file)
      return { path: file, exists: true, bytes: st.size, mtime: new Date(st.mtimeMs).toISOString() }
    } catch {
      return { path: file, exists: false }
    }
  })
}

// ---------------------------------------------------------------------------
// 安全软件：SecurityCenter2 + 已知服务名 + 卸载表，三个来源互补
// 火绒不往 SecurityCenter2 注册，只查那一处会漏掉它；只查火绒又会漏掉别的。
// ---------------------------------------------------------------------------

const AV_HINTS =
  '火绒|Huorong|360|奇虎|QQPCMgr|腾讯电脑管家|Kaspersky|卡巴斯基|ESET|NOD32|Avast|Avira|小红伞|Bitdefender|McAfee|Norton|诺顿|Symantec|Trend|Sophos|Dr\\.?Web|江民|Jiangmin|金山|毒霸|Baidu|百度杀毒|Rising|瑞星|Windows Defender'

function decodeAvState(state) {
  const hex = Number(state) || 0
  // 0x1000 位在主流实现里代表「实时防护开启」
  return { hex, realtime: (hex & 0x1000) !== 0 }
}

// Get-Service 的 Status 序列化成数字（4=Running），翻成人话
function zhServiceStatus(status) {
  const text = String(status === null || status === undefined ? '' : status).trim()
  if (text === '4' || /^running$/i.test(text)) return '运行中'
  if (text === '1' || /^stopped$/i.test(text)) return '已停止'
  return text
}

function collectSecurity() {
  const vendors = []
  const errors = []
  // 同一个杀软可能被三个来源各命中一次：重复的合并信息，而不是丢掉后到的那些字段
  const byKey = new Map()
  const addVendor = (name, extra) => {
    const key = String(name || '').toLowerCase()
    if (!key) return
    const found = byKey.get(key)
    if (found) {
      for (const [k, v] of Object.entries(extra || {})) {
        if (v === null || v === undefined || v === '') continue
        if (found[k] === null || found[k] === undefined || found[k] === '') found[k] = v
        else if (k === 'source' && found.source !== v) found.source += '+' + v
      }
      return
    }
    const entry = Object.assign({ name: String(name), source: 'unknown' }, extra || {})
    byKey.set(key, entry)
    vendors.push(entry)
  }

  // 1) 安全中心（Windows Defender 与多数商业杀软在这里，火绒不在）
  const sc = runPs(
    [
      '$p = Get-CimInstance -Namespace "root/SecurityCenter2" -ClassName AntiVirusProduct -ErrorAction SilentlyContinue',
      'if ($p) { $p | Select-Object displayName, productState, pathToSignedProductExe | ConvertTo-Json -Depth 3 }',
    ].join('\n'),
    20000,
  )
  if (!sc.ok) errors.push('SecurityCenter2: ' + (sc.stderr || sc.error || 'no output'))
  else if (sc.stdout.trim() !== '') {
    try {
      const parsed = JSON.parse(sc.stdout)
      for (const row of Array.isArray(parsed) ? parsed : [parsed]) {
        const state = decodeAvState(row.productState)
        addVendor(row.displayName, {
          source: 'SecurityCenter2',
          realtime: state.realtime,
          state: '0x' + state.hex.toString(16).toUpperCase(),
          exe: row.pathToSignedProductExe || null,
        })
      }
    } catch (err) {
      errors.push('SecurityCenter2 解析失败: ' + String(err))
    }
  }

  // 2) 已知服务名：火绒的 HipsDaemon 就在这里
  const svc = runPs(
    [
      '$rows = Get-Service | Where-Object { $_.Name -match "Hips|360|QQPCMgr|Kaspersky|avp|Symantec|McAfee|ESET|Nod32|Bitdefender|Sophos|Trend|DrWeb|Jiangmin|Rising|Huorong" } |',
      '  Select-Object Name, @{ name = "Status"; expression = { [string]$_.Status } }, DisplayName',
      'if ($rows) { $rows | ConvertTo-Json -Depth 3 }',
    ].join('\n'),
    20000,
  )
  if (!svc.ok) errors.push('服务查询: ' + (svc.stderr || svc.error || 'no output'))
  else if (svc.stdout.trim() !== '') {
    try {
      const parsed = JSON.parse(svc.stdout)
      for (const row of Array.isArray(parsed) ? parsed : [parsed]) {
        const display = String(row.DisplayName || '')
        // 服务名往往叫 HipsDaemon，真正能读的名字在 DisplayName 里
        if (/HipsDaemon/i.test(row.Name)) {
          addVendor('火绒', { source: 'service', service: row.Name, serviceStatus: row.Status, realtime: null })
        } else {
          addVendor(display || row.Name, {
            source: 'service',
            service: row.Name,
            serviceStatus: row.Status,
            realtime: null,
          })
        }
      }
    } catch (err) {
      errors.push('服务列表解析失败: ' + String(err))
    }
  }

  // 3) 卸载表：服务没跑起来（装过、没开）也能认出来
  const reg = runPs(
    [
      '$keys = @("HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*",',
      '  "HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*")',
      '$rows = Get-ItemProperty $keys -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match "' +
        AV_HINTS +
        '" } |',
      '  Select-Object DisplayName, DisplayVersion, InstallLocation',
      'if ($rows) { $rows | ConvertTo-Json -Depth 3 }',
    ].join('\n'),
    20000,
  )
  if (!reg.ok) errors.push('卸载表查询: ' + (reg.stderr || reg.error || 'no output'))
  else if (reg.stdout.trim() !== '') {
    try {
      const parsed = JSON.parse(reg.stdout)
      for (const row of Array.isArray(parsed) ? parsed : [parsed]) {
        const name = String(row.DisplayName || '').trim()
        addVendor(/Huorong|火绒/i.test(name) ? '火绒' : name, {
          source: 'registry',
          version: row.DisplayVersion || null,
          realtime: null,
        })
      }
    } catch (err) {
      errors.push('卸载表解析失败: ' + String(err))
    }
  }

  return { vendors, huorong: collectHuorong(), errors }
}

// ---------------------------------------------------------------------------
// 体检：把「收集到的一堆数据」翻译成「这条正常 / 这条为什么不对」
// ---------------------------------------------------------------------------

const ERRORISH = /(^|[\s\[(])(error|failed|failure|exception|fatal|cannot|refused|拒绝访问|失败|异常)([\s\]:,.!)]|$)/i

// ISO 转本地时间。报告 mtime 都是 UTC，直接把字符串切 19 位给用户看会差 8 小时。
function localStamp(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return String(iso)
  return d.toLocaleString('sv-SE').replace('T', ' ')
}

async function runChecks(ctx, cfg) {
  const checks = []
  const add = (id, label, status, summary, detail) =>
    checks.push({
      id,
      label,
      status,
      summary: String(summary === undefined || summary === null ? '' : summary),
      detail: detail ? String(detail).slice(0, 8000) : null,
    })

  const app = appInfo()
  const procs = collectProcesses(cfg)
  const rows = procs.ok ? procs.rows : []
  const byPid = new Map(rows.map((r) => [r.pid, r]))
  const nameOf = (pid) => {
    const row = byPid.get(pid)
    return row ? row.name : 'pid ' + pid
  }

  // 1. 进程树
  if (!procs.ok) {
    add(
      'processes',
      '进程树',
      'fail',
      '拿不到进程列表：' + (procs.error || '原因不明'),
      'Get-CimInstance 没回话。常见原因：安全软件拦了 PowerShell、PowerShell 被策略禁用、或这台机器不是 Windows。',
    )
  } else {
    const detail = rows.map((r) => `${r.pid}\t${r.name}\t父 ${r.ppid}\t${r.started}`).join('\n')
    const mainRow = byPid.get(process.ppid)
    if (!mainRow) {
      add(
        'processes',
        '进程树',
        'warn',
        '没找到主进程 ' + process.ppid + '（可能刚重启或权限不足）',
        detail,
      )
    } else if (!new RegExp('^' + APP_EXE_NAME.replace(/\./g, '\\.') + '$', 'i').test(mainRow.name)) {
      add(
        'processes',
        '进程树',
        'warn',
        '主进程 ' + mainRow.pid + ' 不是 ' + APP_EXE_NAME + '，而是 ' + mainRow.name,
        detail,
      )
    } else {
      add(
        'processes',
        '进程树',
        'ok',
        '宿主 ' + process.pid + ' · 主进程 ' + mainRow.pid + ' · 共 ' + rows.length + ' 个进程',
        detail,
      )
    }
  }

  // 2. 端口
  const ports = collectPorts(rows.map((r) => r.pid))
  if (!ports.ok) {
    add('ports', '监听端口', 'fail', '读不到端口：' + (ports.error || '原因不明'), null)
  } else if (ports.rows.length === 0) {
    add(
      'ports',
      '监听端口',
      'warn',
      '一个监听端口都没有 —— 界面会连不上，通常说明 Web 服务没起来',
      '检查方法：设置 → 通用设置 里确认 Web 服务是开着的；或者应用刚启动还没就绪，过几秒刷新。',
    )
  } else {
    const detail = ports.rows
      .map((p) => `${p.address}:${p.port}\t← ${nameOf(p.pid)} (${p.pid})`)
      .join('\n')
    add(
      'ports',
      '监听端口',
      'ok',
      ports.rows.length + ' 个端口：' + ports.rows.map((p) => p.port).join('、'),
      detail,
    )
  }

  // 3. 插件
  const pluginCheck = await collectPlugins(ctx)
  const pluginList = pluginCheck.plugins || []
  if (!pluginCheck.ok && pluginList.length === 0) {
    add(
      'plugins',
      '插件',
      'warn',
      '读不到插件清单：' + (pluginCheck.error || 'pluginManager 不可用'),
      '这张表由宿主里的 pluginManager 提供；它不可用时，插件列表、加载状态都拿不到。',
    )
  } else {
    const bad = pluginList.filter(
      (p) => p.fiberPhase === 'failed' || (p.diagnostic !== null && p.diagnostic !== undefined && p.diagnostic !== ''),
    )
    const disabled = pluginList.filter((p) => p.enabled === false)
    const pending = pluginList.filter((p) => p.fiberPhase === 'pending' || p.fiberPhase === 'loading')
    const detail =
      pluginList
        .filter((p) => bad.includes(p) || p.enabled === false || pending.includes(p))
        .map(
          (p) =>
            `${p.entryId}\t${p.enabled ? '启用' : '停用'}\t${p.fiberPhase || '-'}\t${p.diagnostic || ''}`,
        )
        .join('\n') || '没有失败、没有待加载、没有停用的条目。'
    if (bad.length > 0) {
      add(
        'plugins',
        '插件',
        'fail',
        bad.length + ' 个插件没加载起来：' + bad.map((p) => p.entryId).slice(0, 4).join('、'),
        detail,
      )
    } else if (pluginList.length === 0) {
      add('plugins', '插件', 'warn', '一个插件都没有 —— 这个不太正常', detail)
    } else {
      add(
        'plugins',
        '插件',
        pending.length > 0 ? 'warn' : 'ok',
        pluginList.length +
          ' 个插件，' +
          (pending.length > 0 ? pending.length + ' 个还在加载' : '没有加载失败') +
          '（' +
          disabled.length +
          ' 个停用）',
        detail,
      )
    }
  }

  // 4. 日志
  const logs = collectLogs(cfg)
  const present = logs.filter((l) => l.ok)
  if (present.length === 0) {
    add(
      'logs',
      '日志',
      'warn',
      '一个日志文件都没找到',
      logs.map((l) => `${l.label}\t${l.file}\t${l.ok ? '存在' : l.error || '不存在'}`).join('\n'),
    )
  } else {
    const offenders = []
    for (const log of present) {
      // 自己的 plugin.log 记的是「过去发生过什么」，扫描它只会把早就修掉的老错误一直亮着
      if (/^dsh-doctor\//.test(log.label)) continue
      const lines = String(log.text || '').split(/\r?\n/)
      const hits = lines.filter((line) => ERRORISH.test(line)).slice(-3)
      if (hits.length > 0) offenders.push({ log, hits })
    }
    const detail =
      logs
        .map(
          (l) =>
            `${l.label}\t${l.ok ? (l.bytes + ' B') : '缺失'}\t${l.ok ? l.mtime : l.error || ''}`,
        )
        .join('\n') +
      (offenders.length > 0
        ? '\n\n可疑行：\n' +
          offenders
            .map((o) => '[' + o.log.label + ']\n' + o.hits.join('\n'))
            .join('\n\n')
        : '')
    if (offenders.length > 0) {
      const first = offenders[0]
      add(
        'logs',
        '日志',
        'warn',
        offenders.length +
          ' 个日志里有错误行（最新一条来自 ' +
          first.log.label +
          '：' +
          first.hits[first.hits.length - 1].trim().slice(0, 90) +
          '）',
        detail,
      )
    } else {
      add('logs', '日志', 'ok', present.length + ' 个日志都在，最近 ' + cfg.logLines + ' 行里没有错误行', detail)
    }
  }

  // 5. 环境变量：DSH_HOME 是我们真正依赖的；另外两个缺了能推出来，就不算病
  const required = ['DSH_HOME']
  const optional = ['DSH_PROFILE_DIR', 'DSH_INSTALL_DIR']
  const missing = required.filter((k) => !process.env[k])
  const fallback = optional.filter((k) => !process.env[k])
  const envDetail =
    required
      .concat(optional)
      .map((k) => `${k}=${redact(process.env[k] || '', cfg) || '(未设置)'}`)
      .join('\n') +
    '\n\nProfile: ' +
    (app.profileDir || '(解析不出)') +
    '\n版本: ' +
    (app.dshVersion || '(读不到 package.json)') +
    (fallback.length > 0 ? '\n（' + fallback.join('、') + ' 没设置，已用 DSH_HOME / 应用目录推算）' : '')
  if (missing.length > 0) {
    add(
      'env',
      '环境变量',
      'warn',
      '缺 ' + missing.join('、') + ' —— 找不到 Profile 目录，日志和插件清单会少',
      envDetail,
    )
  } else if (!app.profileDir) {
    add('env', '环境变量', 'fail', '解析不出 Profile 目录', envDetail)
  } else if (!app.dshVersion) {
    add('env', '环境变量', 'warn', '环境变量齐全，但读不到 DSH 版本号', envDetail)
  } else {
    add('env', '环境变量', 'ok', 'DSH ' + app.dshVersion + ' · Profile ' + app.profileDir, envDetail)
  }

  // 6. 安全软件：所有杀软，不只火绒
  const sec = collectSecurity()
  const huorong = sec.huorong
  const vendors = sec.vendors
  const applog = huorong.find((f) => /applog\.db$/i.test(f.path) && f.exists)
  const securityDetail = [
    vendors.length === 0
      ? '安全中心、服务、卸载表都没有匹配到杀毒软件。'
      : vendors
          .map((v) => {
            const bits = [v.name]
            if (v.source) bits.push('来源 ' + v.source)
            if (v.state) bits.push('状态 ' + v.state)
            if (v.service) bits.push('服务 ' + v.service, zhServiceStatus(v.serviceStatus))
            if (v.version) bits.push('版本 ' + v.version)
            if (v.realtime === true) bits.push('实时防护 开')
            if (v.realtime === false) bits.push('实时防护 关')
            return bits.join('\t')
          })
          .join('\n'),
    '',
    '怎么查的：安全中心（SecurityCenter2）、已知服务名、卸载表，三处互补 —— 火绒不往安全中心注册，只能靠后两处认出来。',
    vendors.some((v) => v.realtime === false) && vendors.length > 1
      ? '实时防护显示「关」的那个，一般是被另一个杀软接管了，Windows 会自己让位。'
      : '',
    '',
    '火绒相关文件：',
    huorong
      .map((f) => `${f.exists ? '有' : '没有'}\t${f.path}${f.exists ? '\t' + f.bytes + ' B\t' + f.mtime : ''}`)
      .join('\n'),
    sec.errors.length > 0 ? '\n查询失败：\n' + sec.errors.join('\n') : '',
  ].join('\n')

  const iface = vendors.map((v) => {
    const tag =
      v.realtime === true ? '实时防护开' : v.serviceStatus ? zhServiceStatus(v.serviceStatus) : ''
    return tag ? v.name + '（' + tag + '）' : v.name
  })

  if (vendors.length === 0) {
    add(
      'security',
      '安全软件',
      'warn',
      sec.errors.length > 0
        ? '读不到安全软件列表：' + sec.errors[0]
        : '一个杀毒软件都没检测到 —— 安全中心、服务、卸载表都是空的',
      securityDetail,
    )
  } else if (applog) {
    const ageHours = (Date.now() - new Date(applog.mtime).getTime()) / 3600000
    if (ageHours < 24) {
      add(
        'security',
        '安全软件',
        'warn',
        '检测到 ' +
          vendors.length +
          ' 个：' +
          iface.join('、') +
          ' —— 火绒拦截记录' +
          (ageHours < 1 ? '刚刚' : ' ' + ageHours.toFixed(1) + ' 小时前') +
          '更新过',
        securityDetail +
          '\n\n有拦截就会写这个库。如果你刚遇到「拒绝访问」「点了没反应」，先去火绒的安全日志里找同一时间的那条拦截。',
      )
    } else {
      add(
        'security',
        '安全软件',
        'ok',
        '检测到 ' +
          vendors.length +
          ' 个：' +
          iface.join('、') +
          ' · 最近 24 小时没有新的火绒拦截（上次写入 ' +
          Math.floor(ageHours / 24) +
          ' 天前）',
        securityDetail,
      )
    }
  } else {
    add(
      'security',
      '安全软件',
      'ok',
      '检测到 ' + vendors.length + ' 个：' + iface.join('、'),
      securityDetail,
    )
  }

  // 7. 磁盘
  try {
    const fsStat = statfsSync(dataDir())
    const freeGb = (fsStat.bavail * fsStat.bsize) / 1024 / 1024 / 1024
    if (freeGb < 0.5) {
      add(
        'disk',
        '磁盘空间',
        'fail',
        '数据目录所在的盘只剩 ' + freeGb.toFixed(2) + ' GB，诊断包可能写不出来',
        dataDir(),
      )
    } else if (freeGb < 2) {
      add('disk', '磁盘空间', 'warn', '只剩 ' + freeGb.toFixed(2) + ' GB 可用', dataDir())
    } else {
      add('disk', '磁盘空间', 'ok', '可用 ' + freeGb.toFixed(1) + ' GB', dataDir())
    }
  } catch (err) {
    add('disk', '磁盘空间', 'warn', '读不到磁盘信息：' + String(err && err.message ? err.message : err), dataDir())
  }

  // 8. 自检：数据目录可写 + PowerShell 能跑
  let selfOk = true
  const selfNotes = []
  try {
    const probe = path.join(dataDir(), '.write-probe')
    writeFileSync(probe, String(Date.now()), 'utf8')
    rmSync(probe, { force: true })
    selfNotes.push('数据目录可写')
  } catch (err) {
    selfOk = false
    selfNotes.push('数据目录写不进去：' + String(err && err.message ? err.message : err))
  }
  const ps = runPs('$PSVersionTable.PSVersion.Major', 15000)
  if (ps.ok && ps.stdout.trim() !== '') {
    selfNotes.push('PowerShell ' + ps.stdout.trim() + ' 可用')
  } else {
    selfOk = false
    selfNotes.push('PowerShell 调不起来：' + (ps.stderr || ps.error || '没有输出').toString().slice(0, 200))
  }
  add(
    'self',
    '自检',
    selfOk ? 'ok' : 'fail',
    selfOk ? selfNotes.join(' · ') : selfNotes[selfNotes.length - 1],
    selfNotes.join('\n') + '\n数据目录: ' + dataDir() + '\nPowerShell: ' + PS_PATH,
  )

  // 9. 报告历史
  const reports = listReports()
  if (reports.length === 0) {
    add('reports', '诊断包', 'skip', '还没生成过诊断包', reportsDir())
  } else {
    add(
      'reports',
      '诊断包',
      'ok',
      '一共有 ' + reports.length + ' 份，最新一份 ' + localStamp(reports[0].mtime),
      reports
        .map((r) => `${r.name}\t${Math.round(r.bytes / 1024)} KB\t${localStamp(r.mtime)}`)
        .join('\n'),
    )
  }

  const stats = { ok: 0, warn: 0, fail: 0, skip: 0 }
  for (const check of checks) stats[check.status] = (stats[check.status] || 0) + 1

  return { ok: true, at: new Date().toISOString(), stats, checks }
}

// ---------------------------------------------------------------------------
// 报告
// ---------------------------------------------------------------------------

function buildSummary(report) {
  const lines = []
  const a = report.app
  lines.push('# dsh-doctor 诊断报告')
  lines.push('')
  lines.push('- 生成时间：' + report.generatedAt)
  lines.push('- DSH 版本：' + (a.dshVersion || '未知'))
  lines.push('- 平台：' + a.platform + ' / ' + a.arch + ' / ' + a.osRelease)
  lines.push('- 宿主进程：' + a.hostPid + '（Electron 主进程 ' + a.mainPid + '）')
  lines.push('- 可执行文件：' + a.exeName)
  lines.push('- Profile：' + (a.profileDir || '（未知）'))
  lines.push('')

  const procs = report.processes
  lines.push('## 进程')
  if (!procs || !procs.ok) {
    lines.push('收集失败：' + (procs && procs.error ? procs.error : '未知原因'))
  } else {
    lines.push('共 ' + procs.rows.length + ' 条（含应用自身进程与它们直接派生的子进程）')
    for (const row of procs.rows.slice(0, 40)) {
      lines.push('- ' + row.pid + ' ← ' + row.ppid + '  ' + row.name + '  ' + row.started)
    }
    if (procs.rows.length > 40) lines.push('- …（详见 processes.json）')
  }
  lines.push('')

  const ports = report.ports
  lines.push('## 端口')
  if (!ports || !ports.ok || ports.rows.length === 0) {
    lines.push('没有监听中的端口，或收集失败。')
  } else {
    for (const row of ports.rows) {
      const addr = row.address !== undefined ? row.address : row.LocalAddress
      const port = row.port !== undefined ? row.port : row.LocalPort
      const pid = row.pid !== undefined ? row.pid : row.OwningProcess
      lines.push('- ' + addr + ':' + port + '  pid ' + pid)
    }
  }
  lines.push('')

  const plugins = report.plugins
  lines.push('## 插件')
  if (!plugins || !plugins.ok) {
    lines.push('收集失败：' + (plugins && plugins.error ? plugins.error : '未知原因'))
  } else {
    const bad = plugins.plugins.filter((p) => p.fiberPhase === 'failed' || p.fiberPhase === 'pending')
    lines.push('- 运行时条目 ' + plugins.plugins.length + ' 个，bundle ' + plugins.bundles.length + ' 个')
    lines.push('- 状态异常 ' + bad.length + ' 个')
    for (const p of bad) {
      lines.push('  - [' + (p.fiberPhase || '?') + '] ' + p.moduleName + (p.diagnostic ? '：' + p.diagnostic : ''))
    }
    const disabled = plugins.plugins.filter((p) => p.enabled !== true).length
    lines.push('- 已禁用 ' + disabled + ' 个')
  }
  lines.push('')

  lines.push('## 日志')
  const foundLogs = report.logs.filter((l) => l.ok)
  for (const log of foundLogs) {
    lines.push('- ' + log.label + '：' + log.bytes + ' 字节，' + log.totalLines + ' 行')
  }
  const missingLogs = report.logs.length - foundLogs.length
  if (missingLogs > 0) lines.push('- 另有 ' + missingLogs + ' 个候选位置不存在（未列入）')
  if (foundLogs.length === 0) lines.push('- 没有找到任何日志')
  lines.push('')

  if (report.huorong) {
    lines.push('## 安全软件痕迹')
    for (const item of report.huorong) {
      lines.push('- ' + item.path + '：' + (item.exists ? item.bytes + ' 字节' : '不存在'))
    }
    lines.push('')
  }

  lines.push('## 说明')
  lines.push('本报告由 dsh-doctor 收集，只包含元数据与日志尾部。')
  lines.push('生成时已按设置' + (report.config.redactUser ? '替换' : '保留') + '用户名与主目录路径。')
  return lines.join('\n')
}

const reportQueue = { tail: Promise.resolve() }

function enqueueReport(task) {
  const run = reportQueue.tail.then(task, task)
  // 队列自己不能因为一次失败就断掉
  reportQueue.tail = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

function pruneReports(keep) {
  const dir = reportsDir()
  if (!existsSync(dir)) return []
  const entries = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory())
  const sorted = entries
    .map((d) => ({ name: d.name, full: path.join(dir, d.name), mtime: statSync(path.join(dir, d.name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)
  const removed = []
  for (const entry of sorted.slice(keep)) {
    try {
      rmSync(entry.full, { recursive: true, force: true })
      const zip = entry.full + '.zip'
      if (existsSync(zip)) rmSync(zip, { force: true })
      removed.push(entry.name)
    } catch {
      /* 删不掉就留着 */
    }
  }
  return removed
}

function insideRoot(root, target) {
  if (target === root) return true
  const rel = path.relative(root, target)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

async function buildReport(ctx, cfg) {
  const started = Date.now()
  const now = new Date()
  const reports = reportsDir()
  // 目录名只到秒：同一秒里连点两次会撞名，写到同一个目录里把前一份盖掉。
  let id = 'dsh-doctor-' + stamp(now)
  let dir = path.join(reports, id)
  for (let n = 2; existsSync(dir); n += 1) {
    id = 'dsh-doctor-' + stamp(now) + '-' + n
    dir = path.join(reports, id)
  }
  ensureDir(dir)

  const app = appInfo()
  const report = {
    id,
    generatedAt: now.toISOString(),
    app,
    config: cfg,
    processes: null,
    ports: null,
    plugins: null,
    logs: [],
    environment: null,
    huorong: [],
  }

  if (cfg.include.processes) {
    report.processes = collectProcesses(cfg)
    writeFileSync(path.join(dir, 'processes.json'), JSON.stringify(report.processes, null, 2), 'utf8')
  }
  if (cfg.include.ports) {
    const pids = [app.hostPid, app.mainPid]
    if (report.processes && report.processes.rows) for (const row of report.processes.rows) pids.push(row.pid)
    report.ports = collectPorts(pids)
    writeFileSync(path.join(dir, 'ports.json'), JSON.stringify(report.ports, null, 2), 'utf8')
  }
  if (cfg.include.plugins) {
    report.plugins = await collectPlugins(ctx)
    writeFileSync(path.join(dir, 'plugins.json'), JSON.stringify(report.plugins, null, 2), 'utf8')
  }
  if (cfg.include.logs) {
    report.logs = collectLogs(cfg)
    const logDir = path.join(dir, 'logs')
    ensureDir(logDir)
    for (const log of report.logs) {
      if (!log.ok) continue
      const safe = log.label.replace(/[\\/:*?"<>|]/g, '_')
      writeFileSync(path.join(logDir, safe + '.txt'), log.text, 'utf8')
    }
  }
  if (cfg.include.environment) {
    report.environment = collectEnv(cfg)
    writeFileSync(path.join(dir, 'environment.json'), JSON.stringify(report.environment, null, 2), 'utf8')
  }
  if (cfg.include.huorong) {
    report.huorong = collectHuorong()
    writeFileSync(path.join(dir, 'huorong.json'), JSON.stringify(report.huorong, null, 2), 'utf8')
  }

  const summary = buildSummary(report)
  writeFileSync(path.join(dir, 'summary.md'), summary, 'utf8')
  writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2), 'utf8')

  const zip = dir + '.zip'
  const pack = runPs(
    'Compress-Archive -Path ' + psQuote(path.join(dir, '*')) + ' -DestinationPath ' + psQuote(zip) + ' -Force',
    60000,
  )

  const removed = pruneReports(cfg.keep)
  const bytes = existsSync(zip) ? statSync(zip).size : 0

  return {
    ok: pack.ok && bytes > 0,
    id,
    zip,
    dir,
    bytes,
    tookMs: Date.now() - started,
    counts: {
      processes: report.processes && report.processes.rows ? report.processes.rows.length : 0,
      ports: report.ports && report.ports.rows ? report.ports.rows.length : 0,
      plugins: report.plugins && report.plugins.plugins ? report.plugins.plugins.length : 0,
      logs: report.logs.filter((l) => l.ok).length,
    },
    summary,
    pruned: removed,
    error: pack.ok ? null : pack.stderr || 'zip 未能生成',
  }
}

function listReports() {
  const dir = reportsDir()
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const full = path.join(dir, d.name)
      const zip = full + '.zip'
      const st = statSync(full)
      return {
        name: d.name,
        dir: full,
        zip: existsSync(zip) ? zip : null,
        bytes: existsSync(zip) ? statSync(zip).size : 0,
        mtime: new Date(st.mtimeMs).toISOString(),
      }
    })
    .sort((a, b) => (a.mtime < b.mtime ? 1 : -1))
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  })
  res.end(text)
}

function sameOrigin(req) {
  const origin = req.headers.origin
  if (typeof origin !== 'string' || origin === '') return true
  try {
    const host = req.headers.host
    return typeof host === 'string' && new URL(origin).host === host
  } catch {
    return false
  }
}

const BODY_LIMIT = 2 * 1024 * 1024

/**
 * 读请求体。超过上限不再 destroy 连接——那样客户端只会看到连接被重置，
 * 拿不到原因——而是把剩下的字节吞掉，回一个 413。
 */
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let overflow = false
    req.on('data', (chunk) => {
      if (overflow) return
      size += chunk.length
      if (size > BODY_LIMIT) {
        overflow = true
        chunks.length = 0
        reject(new BadRequest('请求体超过 ' + Math.round(BODY_LIMIT / 1024 / 1024) + ' MB 上限', 413))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (overflow) return
      const text = Buffer.concat(chunks).toString('utf8')
      if (text.trim() === '') return resolve(undefined)
      try {
        resolve(JSON.parse(text))
      } catch {
        reject(new BadRequest('请求体不是合法 JSON', 400))
      }
    })
    req.on('error', reject)
  })
}

function pluginLog(line) {
  try {
    ensureDir(dataDir())
    const file = path.join(dataDir(), 'plugin.log')
    const at = new Date().toISOString()
    const line2 = '[' + at + '] ' + line + '\n'
    let existing = ''
    try {
      // 同样只读尾部：这个文件会一直追加，读全量只为截 400 行不值当
      const tail = tailFile(file, 400)
      existing = tail.ok ? tail.text : ''
      if (existing && !existing.endsWith('\n')) existing += '\n'
    } catch {
      existing = ''
    }
    writeFileSync(file, existing + line2, 'utf8')
  } catch {
    /* 记日志失败不该影响主流程 */
  }
}

/**
 * Whether the browser half is actually in the composed client graph.
 * A settings page that never reaches the shell looks exactly like a page that
 * throws, so report the registration state instead of guessing.
 */
function clientState(modules) {
  const attempt = (id) => {
    try {
      const file = modules.clientPath(id)
      return { registered: Boolean(file), file: file ? path.basename(file) : null }
    } catch (err) {
      return { registered: false, file: null, error: String(err && err.message ? err.message : err) }
    }
  }
  try {
    const self = attempt('dsh-doctor')
    let inGraph = null
    try {
      const graph = modules.graph()
      const text = JSON.stringify(graph)
      inGraph = text.includes('dsh-doctor')
    } catch (err) {
      inGraph = null
    }
    return { service: true, self, inGraph }
  } catch (err) {
    return {
      service: false,
      self: { registered: false, file: null },
      error: String(err && err.message ? err.message : err),
    }
  }
}

export function apply(ctx) {
  const modules = ctx.get('clientModules')
  // 每个路由允许的方法。以前用 `!isPost` 判断读路由，PUT/DELETE 会被当成 GET
  // 照常返回一份诊断数据；现在不认识的动词一律 405。
  const METHODS = {
    '/status': ['GET'],
    '/config': ['GET', 'POST'],
    '/snapshot': ['POST'],
    '/checks': ['GET', 'POST'],
    '/report': ['POST'],
    '/open': ['POST'],
  }

  const handle = async (req, res, route) => {
    if (!sameOrigin(req)) return sendJson(res, 403, { error: '跨源请求已拒绝' })
    const method = req.method || 'GET'
    const allowed = METHODS[route] || []
    if (!allowed.includes(method)) {
      res.setHeader('allow', allowed.join(', '))
      return sendJson(res, 405, { error: route + ' 只接受 ' + allowed.join(' / ') })
    }

    try {
      if (route === '/status') {
        const cfg = loadConfig()
        const reports = listReports()
        return sendJson(res, 200, {
          ok: true,
          app: appInfo(),
          config: cfg,
          client: clientState(modules),
          dataDir: dataDir(),
          reportsDir: reportsDir(),
          reports,
          lastReport: reports[0] || null,
        })
      }

      if (route === '/checks') {
        // 体检：八项结论，直接给设置页用，不落盘
        const result = await runChecks(ctx, loadConfig())
        pluginLog(
          'checks ok=' +
            result.stats.ok +
            ' warn=' +
            result.stats.warn +
            ' fail=' +
            result.stats.fail +
            ' skip=' +
            result.stats.skip,
        )
        return sendJson(res, 200, result)
      }

      if (route === '/config' && method === 'GET') {
        return sendJson(res, 200, { ok: true, config: loadConfig() })
      }

      if (route === '/config') {
        const body = await readBody(req)
        if (body === undefined || body === null) throw new BadRequest('没有请求体，设置没有变化')
        const patch = isPlainObject(body) && isPlainObject(body.config) ? body.config : body
        const cfg = saveConfig(patch)
        pluginLog('config updated: ' + JSON.stringify(cfg.include) + ' lines=' + cfg.logLines + ' keep=' + cfg.keep)
        return sendJson(res, 200, { ok: true, config: cfg })
      }

      if (route === '/snapshot') {
        const cfg = loadConfig()
        const app = appInfo()
        const processes = collectProcesses(cfg)
        const pids = [app.hostPid, app.mainPid].concat(processes.rows.map((r) => r.pid))
        const ports = collectPorts(pids)
        const plugins = await collectPlugins(ctx)
        const problems = plugins.plugins
          .filter((p) => p.fiberPhase === 'failed' || p.fiberPhase === 'pending')
          .map((p) => ({ moduleName: p.moduleName, fiberPhase: p.fiberPhase, diagnostic: p.diagnostic }))
        return sendJson(res, 200, {
          ok: true,
          app,
          processCount: processes.rows.length,
          processes: processes.rows.slice(0, 30),
          ports: ports.rows,
          pluginCount: plugins.plugins.length,
          bundleCount: plugins.bundles.length,
          pluginProblems: problems,
          takenAt: new Date().toISOString(),
        })
      }

      if (route === '/report') {
        const cfg = loadConfig()
        // 串行化：并发两份时 pruneReports(keep) 会互相把对方刚建好的目录删掉，
        // 结果是一份已经打好的 zip 被人删了还在返回路径。
        const result = await enqueueReport(() => buildReport(ctx, cfg))
        pluginLog(
          'report ' +
            result.id +
            ' ok=' +
            String(result.ok) +
            ' bytes=' +
            String(result.bytes) +
            ' took=' +
            String(result.tookMs) +
            'ms',
        )
        return sendJson(res, result.ok ? 200 : 500, result)
      }

      if (route === '/open') {
        const body = await readBody(req)
        const target = isPlainObject(body) && typeof body.path === 'string' ? body.path.trim() : ''
        if (target === '') throw new BadRequest('缺少 path')
        const resolved = path.resolve(target)
        if (!insideRoot(path.resolve(dataDir()), resolved)) {
          throw new BadRequest('只允许打开诊断目录内的路径')
        }
        if (!existsSync(resolved)) throw new BadRequest('路径不存在：' + resolved, 404)
        if (!statSync(resolved).isDirectory()) throw new BadRequest('不是目录：' + resolved)
        spawnSync('explorer.exe', [resolved], { windowsHide: false })
        return sendJson(res, 200, { ok: true, opened: resolved })
      }

      return sendJson(res, 404, { error: '未知接口' })
    } catch (err) {
      const status = err && Number.isInteger(err.status) ? err.status : 500
      if (status >= 500) {
        pluginLog('error on ' + route + ': ' + String(err && err.stack ? err.stack : err))
      }
      return sendJson(res, status, { error: String(err && err.message ? err.message : err) })
    }
  }

  // 路由挂在 ctx.effect 里：插件被停用或热替换时由 cordis 调 disposer，
  // 否则旧注册会残留，重新启用时报 duplicate route。
  // 用 exact 而不是 prefix：只占自己那几个确定路径，不吞掉同前缀的其它东西。
  ctx.effect(
    () => {
      const offs = ROUTES.map((sub) =>
        ctx.webServer.register({
          kind: 'exact',
          path: API_BASE + sub,
          handler: (req, res) => handle(req, res, sub),
        }),
      )
      return () => {
        for (const off of offs) {
          try {
            off()
          } catch {
            /* 已经丢了就算了 */
          }
        }
      }
    },
    'dsh-doctor: routes',
  )

  ensureDir(dataDir())
  ensureDir(reportsDir())
  pluginLog('applied, data dir = ' + dataDir())
}
