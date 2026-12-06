window.__ModuleLoader__.load({
  id: 'dsh-doctor',
  factory: function (require) {
    var module = { exports: {} }

    var React = require('react')
    var h = React.createElement
    var useState = React.useState
    var useEffect = React.useEffect
    var useCallback = React.useCallback
    var useRef = React.useRef

    var API = '/api/dsh-doctor'

    // ------------------------------------------------------------------
    // 文案：不依赖 Client locale 服务，按浏览器语言二选一
    // ------------------------------------------------------------------
    var ZH = {
      title: '诊断',
      lede: '打开就体检一遍：每项数据直接给结论，不正常的那项会写清楚哪里不对、错在哪一行。',
      checksTitle: '体检结果',
      recheck: '重新检查',
      checking: '检查中',
      checkedAt: '检查于',
      statTotal: '共',
      statOk: '正常',
      statWarn: '注意',
      statFail: '异常',
      statSkip: '跳过',
      statusTitle: '当前状态',
      dshVersion: 'DSH 版本',
      hostPid: '宿主进程',
      mainPid: '主进程',
      profile: 'Profile',
      dataDir: '数据目录',
      unknown: '未知',
      collectTitle: '收集内容',
      collectProcesses: '进程树',
      collectProcessesHint: '应用自己的进程与它们直接派生的子进程',
      collectPorts: '监听端口',
      collectPortsHint: '上述进程上处于 Listen 的端口',
      collectPlugins: '插件状态',
      collectPluginsHint: '运行时 fiber 阶段、禁用情况、加载失败原因',
      collectLogs: '日志尾部',
      collectLogsHint: '已知位置日志的最后若干行',
      collectEnvironment: '环境变量',
      collectEnvironmentHint: 'DSH_* 与系统信息',
      collectHuorong: '安全软件痕迹',
      collectHuorongHint: '火绒安装与数据文件是否存在（只记元数据）',
      logLines: '每个日志取多少行',
      keep: '保留最近几份报告',
      redactUser: '替换用户名与主目录路径',
      redactUserHint: '开启后报告里不会出现你的用户名和个人目录',
      saved: '已保存',
      actionTitle: '生成',
      reportButton: '生成诊断包',
      reportBusy: '正在收集…',
      snapshotButton: '只看当前状态',
      snapshotBusy: '读取中…',
      openButton: '打开文件夹',
      openNoTarget: '还没有可打开的目录，先生成一份诊断包',
      resultTitle: '上一份诊断',
      resultSize: '大小',
      resultTook: '耗时',
      resultCounts: '内容',
      reportsTitle: '最近的报告',
      reportsEmpty: '还没有生成过报告。',
      snapshotTitle: '即时快照',
      snapshotProcs: '进程',
      snapshotPorts: '监听端口',
      snapshotPlugins: '插件',
      snapshotProblems: '异常条目',
      snapshotNone: '没有异常条目',
      errorTitle: '出错了',
      retry: '重试',
      loadFailed: '读取状态失败',
    }

    var EN = {
      title: 'Diagnostics',
      lede: 'Opening this page runs the checks: every item states a verdict, and a failing one says exactly what is wrong.',
      checksTitle: 'Checks',
      recheck: 'Run again',
      checking: 'Checking',
      checkedAt: 'Checked',
      statTotal: 'Total',
      statOk: 'OK',
      statWarn: 'Warn',
      statFail: 'Fail',
      statSkip: 'Skip',
      statusTitle: 'Current state',
      dshVersion: 'DSH version',
      hostPid: 'Host process',
      mainPid: 'Main process',
      profile: 'Profile',
      dataDir: 'Data dir',
      unknown: 'unknown',
      collectTitle: 'What to collect',
      collectProcesses: 'Process tree',
      collectProcessesHint: 'The app processes and their direct children',
      collectPorts: 'Listening ports',
      collectPortsHint: 'Ports in Listen state owned by those processes',
      collectPlugins: 'Plugin state',
      collectPluginsHint: 'Fiber phase, disabled entries, load failures',
      collectLogs: 'Log tails',
      collectLogsHint: 'Last lines of the logs we know about',
      collectEnvironment: 'Environment',
      collectEnvironmentHint: 'DSH_* variables and system info',
      collectHuorong: 'Security software traces',
      collectHuorongHint: 'Whether Huorong files exist (metadata only)',
      logLines: 'Lines per log',
      keep: 'Reports to keep',
      redactUser: 'Replace user name and home path',
      redactUserHint: 'Keeps your user name and personal paths out of the report',
      saved: 'Saved',
      actionTitle: 'Generate',
      reportButton: 'Build diagnostic bundle',
      reportBusy: 'Collecting…',
      snapshotButton: 'Peek at current state',
      snapshotBusy: 'Reading…',
      openButton: 'Open folder',
      openNoTarget: 'Nothing to open yet — build a bundle first',
      resultTitle: 'Last bundle',
      resultSize: 'Size',
      resultTook: 'Took',
      resultCounts: 'Contents',
      reportsTitle: 'Recent reports',
      reportsEmpty: 'No report has been built yet.',
      snapshotTitle: 'Snapshot',
      snapshotProcs: 'Processes',
      snapshotPorts: 'Listening ports',
      snapshotPlugins: 'Plugins',
      snapshotProblems: 'Problems',
      snapshotNone: 'No problems',
      errorTitle: 'Something broke',
      retry: 'Retry',
      loadFailed: 'Failed to read status',
    }

    function pickText() {
      var nav = typeof navigator === 'object' && navigator ? navigator.language || '' : ''
      return /^zh/i.test(nav) ? ZH : EN
    }

    function pickLang() {
      var nav = typeof navigator === 'object' && navigator ? navigator.language || '' : ''
      return /^zh/i.test(nav) ? 'zh' : 'en'
    }

    var T = pickText()

    // ------------------------------------------------------------------
    // HTTP：只走同源相对路径
    // ------------------------------------------------------------------
    function readJson(res) {
      return res.text().then(function (text) {
        var data = null
        try {
          data = text ? JSON.parse(text) : null
        } catch (err) {
          throw new Error('响应不是合法 JSON')
        }
        if (!res.ok) {
          var message = data && data.error ? data.error : 'HTTP ' + res.status
          var error = new Error(message)
          error.status = res.status
          throw error
        }
        return data
      })
    }

    function apiGet(path) {
      return fetch(API + path, { cache: 'no-store' }).then(readJson)
    }

    /**
     * 插件刚重载的那一秒，Web 服务可能正在重建，fetch 会直接抛 TypeError('Failed to fetch')。
     * 这种失败不是「接口错了」，隔半秒再试一次就好 —— 以前它会让整页变成「读取状态失败」。
     */
    function withRetry(run, tries) {
      var left = tries === undefined ? 3 : tries
      return run().catch(function (err) {
        var message = err && err.message ? String(err.message) : String(err)
        var networkish = (err && err.name === 'TypeError') || /failed to fetch|network|fetch/i.test(message)
        if (!networkish || left <= 1) throw err
        return new Promise(function (resolve) {
          setTimeout(resolve, 500)
        }).then(function () {
          return withRetry(run, left - 1)
        })
      })
    }

    function apiPost(path, body) {
      return fetch(API + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body === undefined ? {} : body),
      }).then(readJson)
    }

    // ------------------------------------------------------------------
    // 小工具
    // ------------------------------------------------------------------
    function formatBytes(bytes) {
      var n = Number(bytes) || 0
      if (n < 1024) return n + ' B'
      if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
      return (n / (1024 * 1024)).toFixed(2) + ' MB'
    }

    function formatTime(iso) {
      if (!iso) return ''
      var d = new Date(iso)
      if (isNaN(d.getTime())) return String(iso)
      var pad = function (v) {
        return v < 10 ? '0' + v : String(v)
      }
      return (
        d.getFullYear() +
        '-' +
        pad(d.getMonth() + 1) +
        '-' +
        pad(d.getDate()) +
        ' ' +
        pad(d.getHours()) +
        ':' +
        pad(d.getMinutes()) +
        ':' +
        pad(d.getSeconds())
      )
    }

    function Field(props) {
      return h(
        'div',
        { className: 'dd-field' },
        h('span', { className: 'dd-field-label' }, props.label),
        h('span', { className: 'dd-field-value', title: props.raw || undefined }, props.value),
      )
    }

    var VERDICT = {
      ok: { zh: '正常', en: 'OK' },
      warn: { zh: '注意', en: 'WARN' },
      fail: { zh: '异常', en: 'FAIL' },
      skip: { zh: '跳过', en: 'SKIP' },
    }

    function verdictText(key) {
      var entry = VERDICT[key]
      if (!entry) return key
      return pickLang() === 'zh' ? entry.zh : entry.en
    }

    /**
     * 体检卡：一张表，每行一条结论 ——「正常」就一行字，不正常就把原因和证据摊开。
     * 这是给不想读 zip 的人看的：点开某一项才看到原始数据。
     */
    function ChecksCard(props) {
      var data = props.data
      var stats = (data && data.stats) || {}
      var total = (stats.ok || 0) + (stats.warn || 0) + (stats.fail || 0) + (stats.skip || 0)

      var header = h(
        'div',
        { className: 'dd-checks-head' },
        h('h3', { className: 'dd-card-title' }, T.checksTitle),
        h(
          'button',
          {
            className: 'dd-btn dd-btn-ghost',
            type: 'button',
            disabled: props.busy,
            onClick: props.onRefresh,
          },
          props.busy ? T.checking : T.recheck,
        ),
      )

      if (props.error) {
        return h(
          'section',
          { className: 'dd-card' },
          header,
          h('div', { className: 'dd-error' }, h('strong', null, T.errorTitle + '：'), ' ' + props.error),
        )
      }

      if (!data) {
        return h(
          'section',
          { className: 'dd-card' },
          header,
          h('p', { className: 'dd-lede' }, T.checking + '…'),
        )
      }

      var rows = (data.checks || []).map(function (check) {
        var open = props.opened && props.opened[check.id]
        var canOpen = !!check.detail
        return h(
          'div',
          { className: 'dd-checkitem' + (open ? ' is-open' : ''), key: check.id, 'data-status': check.status },
          h(
            'button',
            {
              className: 'dd-checkitem-head',
              type: 'button',
              disabled: !canOpen,
              onClick: function () {
                if (canOpen) props.toggle(check.id)
              },
            },
            h('span', { className: 'dd-dot', 'data-status': check.status }),
            h(
              'span',
              { className: 'dd-checkitem-body' },
              h('span', { className: 'dd-checkitem-title' }, check.label),
              h('span', { className: 'dd-checkitem-summary' }, check.summary),
            ),
            h('span', { className: 'dd-verdict', 'data-status': check.status }, verdictText(check.status)),
            canOpen ? h('span', { className: 'dd-caret' }, open ? '▾' : '▸') : null,
          ),
          open && canOpen ? h('pre', { className: 'dd-detail' }, check.detail) : null,
        )
      })

      return h(
        'section',
        { className: 'dd-card' },
        header,
        h(
          'div',
          { className: 'dd-stats' },
          h('span', { className: 'dd-stat' }, T.statTotal + ' ' + total),
          stats.ok ? h('span', { className: 'dd-stat', 'data-status': 'ok' }, T.statOk + ' ' + stats.ok) : null,
          stats.warn
            ? h('span', { className: 'dd-stat', 'data-status': 'warn' }, T.statWarn + ' ' + stats.warn)
            : null,
          stats.fail
            ? h('span', { className: 'dd-stat', 'data-status': 'fail' }, T.statFail + ' ' + stats.fail)
            : null,
          stats.skip
            ? h('span', { className: 'dd-stat', 'data-status': 'skip' }, T.statSkip + ' ' + stats.skip)
            : null,
          h(
            'span',
            { className: 'dd-stats-at' },
            T.checkedAt + ' ' + formatTime(data.at),
          ),
        ),
        h('div', { className: 'dd-checkitems' }, rows),
      )
    }

    function CheckRow(props) {
      return h(
        'label',
        { className: 'dd-check' },
        h('input', {
          type: 'checkbox',
          checked: props.checked,
          disabled: props.disabled,
          onChange: function (event) {
            props.onChange(event.target.checked)
          },
        }),
        h(
          'span',
          { className: 'dd-check-body' },
          h('span', { className: 'dd-check-title' }, props.title),
          h('span', { className: 'dd-check-hint' }, props.hint),
        ),
      )
    }

    /**
     * 数字行：编辑时保留用户输入的原文，失焦或回车才提交。
     * 之前是「每按一个键就 Number() 再回写 props」，想输 500 会先被钳成 20，
     * 光标跟着跳，最后变成 2050 再被钳成 2000——输入框会自己跟人打架。
     */
    function NumberRow(props) {
      var [text, setText] = useState(String(props.value))
      var [editing, setEditing] = useState(false)

      useEffect(
        function () {
          if (!editing) setText(String(props.value))
        },
        [props.value, editing],
      )

      function commit() {
        setEditing(false)
        var trimmed = text.trim()
        var n = Number(trimmed)
        if (trimmed === '' || !isFinite(n)) {
          setText(String(props.value))
          return
        }
        var clamped = Math.min(props.max, Math.max(props.min, Math.round(n)))
        setText(String(clamped))
        if (clamped !== props.value) props.onChange(clamped)
      }

      return h(
        'div',
        { className: 'dd-numrow' },
        h(
          'div',
          { className: 'dd-numrow-text' },
          h('span', { className: 'dd-check-title' }, props.title),
          h('span', { className: 'dd-check-hint' }, props.hint),
        ),
        h('input', {
          className: 'dd-input',
          type: 'number',
          min: props.min,
          max: props.max,
          value: text,
          disabled: props.disabled,
          onFocus: function () {
            setEditing(true)
          },
          onChange: function (event) {
            setText(event.target.value)
          },
          onBlur: commit,
          onKeyDown: function (event) {
            if (event.key === 'Enter') event.currentTarget.blur()
            if (event.key === 'Escape') {
              setText(String(props.value))
              setEditing(false)
              event.currentTarget.blur()
            }
          },
        }),
      )
    }

    // ------------------------------------------------------------------
    // 设置页主体
    // ------------------------------------------------------------------
    function DoctorSection() {
      var [status, setStatus] = useState(null)
      var [config, setConfig] = useState(null)
      var [loadError, setLoadError] = useState(null)
      var [error, setError] = useState(null)
      var [savedAt, setSavedAt] = useState(0)
      var [report, setReport] = useState(null)
      var [reportBusy, setReportBusy] = useState(false)
      var [snapshot, setSnapshot] = useState(null)
      var [snapshotBusy, setSnapshotBusy] = useState(false)
      var [checks, setChecks] = useState(null)
      var [checksBusy, setChecksBusy] = useState(false)
      var [checksError, setChecksError] = useState(null)
      var [opened, setOpened] = useState({})
      var [opening, setOpening] = useState(false)
      var aliveRef = useRef(true)

      useEffect(function () {
        aliveRef.current = true
        return function () {
          aliveRef.current = false
        }
      }, [])

      var refresh = useCallback(function () {
        setLoadError(null)
        return withRetry(function () {
          return apiGet('/status')
        })
          .then(function (data) {
            if (!aliveRef.current) return
            setStatus(data)
            setConfig(data.config || null)
            setReport(function (prev) {
              if (prev && prev.ok) return prev
              var last = data.lastReport
              if (!last) return prev
              return {
                ok: true,
                zip: last.zip,
                dir: last.dir,
                bytes: last.bytes,
                tookMs: null,
                counts: null,
                summary: null,
                fromHistory: true,
                name: last.name,
                mtime: last.mtime,
              }
            })
          })
          .catch(function (err) {
            if (aliveRef.current) setLoadError(String(err && err.message ? err.message : err))
          })
      }, [])

      useEffect(function () {
        refresh()
      }, [refresh])

      // 「已保存」只亮两秒：之前它一旦出现就永远挂在那里，下一次改动看不出来有没有生效。
      useEffect(
        function () {
          if (!savedAt) return undefined
          var timer = setTimeout(function () {
            setSavedAt(0)
          }, 2000)
          return function () {
            clearTimeout(timer)
          }
        },
        [savedAt],
      )

      var saveConfig = useCallback(function (next) {
        setConfig(next)
        apiPost('/config', { config: next })
          .then(function (data) {
            if (!aliveRef.current) return
            if (data && data.config) setConfig(data.config)
            setSavedAt(Date.now())
            setError(null)
          })
          .catch(function (err) {
            if (!aliveRef.current) return
            setError(String(err && err.message ? err.message : err))
          })
      }, [])

      var patchInclude = useCallback(
        function (key, value) {
          if (!config) return
          var include = Object.assign({}, config.include, {})
          include[key] = value
          saveConfig(Object.assign({}, config, { include: include }))
        },
        [config, saveConfig],
      )

      var runReport = useCallback(function () {
        setReportBusy(true)
        setError(null)
        apiPost('/report', {})
          .then(function (data) {
            if (!aliveRef.current) return
            setReport(data)
            return refresh()
          })
          .catch(function (err) {
            if (aliveRef.current) setError(String(err && err.message ? err.message : err))
          })
          .then(function () {
            if (aliveRef.current) setReportBusy(false)
          })
      }, [refresh])

      var runSnapshot = useCallback(function () {
        setSnapshotBusy(true)
        setError(null)
        apiPost('/snapshot', {})
          .then(function (data) {
            if (aliveRef.current) setSnapshot(data)
          })
          .catch(function (err) {
            if (aliveRef.current) setError(String(err && err.message ? err.message : err))
          })
          .then(function () {
            if (aliveRef.current) setSnapshotBusy(false)
          })
      }, [])

      var loadChecks = useCallback(function () {
        setChecksBusy(true)
        setChecksError(null)
        return withRetry(function () {
          return apiGet('/checks')
        })
          .then(function (data) {
            if (!aliveRef.current) return
            setChecks(data)
          })
          .catch(function (err) {
            if (aliveRef.current) setChecksError(String(err && err.message ? err.message : err))
          })
          .then(function () {
            if (aliveRef.current) setChecksBusy(false)
          })
      }, [])

      useEffect(function () {
        loadChecks()
      }, [loadChecks])

      var openFolder = useCallback(
        function (target) {
          // 一定要带路径：服务端现在把「没有 path」当成 400，
          // 以前它会在背后偷偷改成 reports 目录，看着成功、打开的不是你要的地方。
          var dir = target || (status && status.reportsDir) || ''
          if (!dir) {
            setError(T.openNoTarget)
            return
          }
          setOpening(true)
          setError(null)
          apiPost('/open', { path: dir })
            .catch(function (err) {
              if (aliveRef.current) setError(String(err && err.message ? err.message : err))
            })
            .then(function () {
              if (aliveRef.current) setOpening(false)
            })
        },
        [status],
      )

      if (loadError) {
        return h(
          'div',
          { className: 'dd-root' },
          h('h2', { className: 'dd-title' }, T.title),
          h(
            'div',
            { className: 'dd-error' },
            h('strong', null, T.errorTitle + '：'),
            ' ' + T.loadFailed + '（' + loadError + '）',
          ),
          h(
            'button',
            { className: 'dd-btn', type: 'button', onClick: refresh },
            T.retry,
          ),
        )
      }

      if (!status || !config) {
        return h(
          'div',
          { className: 'dd-root' },
          h('h2', { className: 'dd-title' }, T.title),
          h('p', { className: 'dd-lede' }, '…'),
        )
      }

      var app = status.app || {}
      var inc = config.include || {}
      var counts = report && report.counts ? report.counts : null

      return h(
        'div',
        { className: 'dd-root' },
        h('h2', { className: 'dd-title' }, T.title),
        h('p', { className: 'dd-lede' }, T.lede),

        // 体检：每项一条结论
        h(ChecksCard, {
          data: checks,
          busy: checksBusy,
          error: checksError,
          onRefresh: loadChecks,
          opened: opened,
          toggle: function (id) {
            setOpened(function (prev) {
              var next = Object.assign({}, prev)
              next[id] = !next[id]
              return next
            })
          },
        }),

        // 收集内容
        h(
          'section',
          { className: 'dd-card' },
          h('h3', { className: 'dd-card-title' }, T.collectTitle),
          h(CheckRow, {
            title: T.collectProcesses,
            hint: T.collectProcessesHint,
            checked: inc.processes === true,
            onChange: function (v) {
              patchInclude('processes', v)
            },
          }),
          h(CheckRow, {
            title: T.collectPorts,
            hint: T.collectPortsHint,
            checked: inc.ports === true,
            onChange: function (v) {
              patchInclude('ports', v)
            },
          }),
          h(CheckRow, {
            title: T.collectPlugins,
            hint: T.collectPluginsHint,
            checked: inc.plugins === true,
            onChange: function (v) {
              patchInclude('plugins', v)
            },
          }),
          h(CheckRow, {
            title: T.collectLogs,
            hint: T.collectLogsHint,
            checked: inc.logs === true,
            onChange: function (v) {
              patchInclude('logs', v)
            },
          }),
          h(CheckRow, {
            title: T.collectEnvironment,
            hint: T.collectEnvironmentHint,
            checked: inc.environment === true,
            onChange: function (v) {
              patchInclude('environment', v)
            },
          }),
          h(CheckRow, {
            title: T.collectHuorong,
            hint: T.collectHuorongHint,
            checked: inc.huorong === true,
            onChange: function (v) {
              patchInclude('huorong', v)
            },
          }),
          h('div', { className: 'dd-divider' }),
          h(NumberRow, {
            title: T.logLines,
            hint: '20 – 2000',
            min: 20,
            max: 2000,
            value: config.logLines,
            onChange: function (v) {
              saveConfig(Object.assign({}, config, { logLines: v }))
            },
          }),
          h(NumberRow, {
            title: T.keep,
            hint: '1 – 50',
            min: 1,
            max: 50,
            value: config.keep,
            onChange: function (v) {
              saveConfig(Object.assign({}, config, { keep: v }))
            },
          }),
          h(CheckRow, {
            title: T.redactUser,
            hint: T.redactUserHint,
            checked: config.redactUser === true,
            onChange: function (v) {
              saveConfig(Object.assign({}, config, { redactUser: v }))
            },
          }),
          savedAt
            ? h('span', { className: 'dd-saved' }, T.saved)
            : null,
        ),

        // 生成
        h(
          'section',
          { className: 'dd-card' },
          h('h3', { className: 'dd-card-title' }, T.actionTitle),
          h(
            'div',
            { className: 'dd-actions' },
            h(
              'button',
              {
                className: 'dd-btn dd-btn-primary',
                type: 'button',
                disabled: reportBusy,
                onClick: runReport,
              },
              reportBusy ? T.reportBusy : T.reportButton,
            ),
            h(
              'button',
              { className: 'dd-btn', type: 'button', disabled: snapshotBusy, onClick: runSnapshot },
              snapshotBusy ? T.snapshotBusy : T.snapshotButton,
            ),
            h(
              'button',
              {
                className: 'dd-btn dd-btn-ghost',
                type: 'button',
                disabled: opening,
                onClick: function () {
                  openFolder(null)
                },
              },
              T.openButton,
            ),
          ),

          error
            ? h('div', { className: 'dd-error' }, h('strong', null, T.errorTitle + '：'), ' ' + error)
            : null,

          report
            ? h(
                'div',
                { className: 'dd-result' },
                h('div', { className: 'dd-result-title' }, T.resultTitle),
                h(Field, {
                  label: 'zip',
                  value: report.zip || '—',
                  raw: report.zip,
                }),
                h(Field, {
                  label: T.resultSize,
                  value: formatBytes(report.bytes),
                }),
                report.tookMs
                  ? h(Field, { label: T.resultTook, value: String(report.tookMs) + ' ms' })
                  : null,
                counts
                  ? h(Field, {
                      label: T.resultCounts,
                      value:
                        '进程 ' +
                        counts.processes +
                        ' / 端口 ' +
                        counts.ports +
                        ' / 插件 ' +
                        counts.plugins +
                        ' / 日志 ' +
                        counts.logs,
                    })
                  : null,
                report.mtime
                  ? h(Field, { label: T.reportsTitle, value: formatTime(report.mtime) })
                  : null,
                report.summary
                  ? h(
                      'details',
                      { className: 'dd-details' },
                      h('summary', null, 'summary.md'),
                      h('pre', { className: 'dd-pre' }, report.summary),
                    )
                  : null,
              )
            : null,
        ),

        // 即时快照
        snapshot
          ? h(
              'section',
              { className: 'dd-card' },
              h('h3', { className: 'dd-card-title' }, T.snapshotTitle),
              h(
                'div',
                { className: 'dd-grid' },
                h(Field, { label: T.snapshotProcs, value: String(snapshot.processCount) }),
                h(Field, { label: T.snapshotPlugins, value: String(snapshot.pluginCount) + ' / bundle ' + String(snapshot.bundleCount) }),
                h(Field, {
                  label: T.snapshotPorts,
                  value: (snapshot.ports || [])
                    .map(function (p) {
                      return (p.address || p.LocalAddress || '') + ':' + (p.port || p.LocalPort)
                    })
                    .join('  ') || '—',
                }),
              ),
              h(
                'div',
                { className: 'dd-problems' },
                (snapshot.pluginProblems || []).length === 0
                  ? h('span', { className: 'dd-ok' }, T.snapshotNone)
                  : snapshot.pluginProblems.map(function (p) {
                      return h(
                        'div',
                        { className: 'dd-problem' },
                        h('span', { className: 'dd-badge' }, p.fiberPhase || '?'),
                        h('span', null, p.moduleName + (p.diagnostic ? '：' + p.diagnostic : '')),
                      )
                    }),
              ),
            )
          : null,

        // 历史
        h(
          'section',
          { className: 'dd-card' },
          h('h3', { className: 'dd-card-title' }, T.reportsTitle),
          (status.reports || []).length === 0
            ? h('p', { className: 'dd-lede' }, T.reportsEmpty)
            : (status.reports || []).map(function (item) {
                return h(
                  'div',
                  { className: 'dd-row', key: item.name },
                  h('span', { className: 'dd-row-name' }, item.name),
                  h('span', { className: 'dd-row-meta' }, formatBytes(item.bytes) + ' · ' + formatTime(item.mtime)),
                  h(
                    'button',
                    {
                      className: 'dd-link',
                      type: 'button',
                      onClick: function () {
                        openFolder(item.dir)
                      },
                    },
                    T.openButton,
                  ),
                )
              }),
        ),
      )
    }

    // ------------------------------------------------------------------
    // 边界：设置页崩了也要能看见原因
    // ------------------------------------------------------------------
    class DoctorErrorBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }

      componentDidCatch(error) {
        this.setState({ error: error })
      }

      render() {
        if (this.state && this.state.error) {
        return h(
          'div',
          { className: 'dd-root' },
          h('h2', { className: 'dd-title' }, T.title),
          h(
            'div',
            { className: 'dd-error' },
            h('strong', null, T.errorTitle + '：'),
            ' ' + String(this.state.error && this.state.error.message ? this.state.error.message : this.state.error),
          ),
          h(
            'button',
            {
              className: 'dd-btn',
              type: 'button',
              onClick: function () {
                this.setState({ error: null })
              }.bind(this),
            },
            T.retry,
          ),
        )
      }
        return this.props.children
      }
    }

    // ------------------------------------------------------------------
    // 样式
    // ------------------------------------------------------------------
    var CSS = [
      '.dd-root{--dd-fg:var(--dsw-alias-label-primary,#1f1c18);--dd-fg2:var(--dsw-alias-label-secondary,#5c5650);',
      '--dd-fg3:var(--dsw-alias-label-tertiary,#8b8379);--dd-bg:var(--dsw-alias-bg-layer-1,#fff);',
      '--dd-bg2:var(--dsw-alias-bg-layer-2,#f7f4ef);--dd-border:var(--dsw-alias-border-l1,#e7e1d8);',
      '--dd-border2:var(--dsw-alias-border-l2,#d5cdc1);--dd-hover:var(--dsw-alias-interactive-bg-hover,#efe9e1);',
      '--dd-brand:var(--dsw-alias-brand-primary,#c96442);--dd-brand-fg:var(--dsw-alias-label-primary-foreground,#fff);',
      '--dd-ok:var(--dsw-alias-state-success-primary,#3f8f5f);--dd-err:var(--dsw-alias-state-error-primary,#c0392b);',
      '--dd-warn:var(--dsw-alias-state-warn-primary,#c98a1f);',
      'font-family:var(--dsw-font-family-sans,system-ui,-apple-system,"Segoe UI",sans-serif);color:var(--dd-fg);',
      'display:flex;flex-direction:column;gap:16px;max-width:760px;padding:4px 2px 20px;}',
      '.dd-title{font-size:17px;font-weight:600;margin:0;}',
      '.dd-lede{font-size:13px;line-height:1.6;color:var(--dd-fg2);margin:-6px 0 0;}',
      '.dd-card{border:1px solid var(--dd-border);border-radius:12px;background:var(--dd-bg);padding:14px 16px;',
      'display:flex;flex-direction:column;gap:10px;}',
      '.dd-card-title{font-size:13px;font-weight:600;margin:0;color:var(--dd-fg2);letter-spacing:.02em;}',
      '.dd-grid{display:flex;flex-direction:column;gap:6px;}',
      '.dd-field{display:flex;gap:10px;font-size:12.5px;line-height:1.5;align-items:baseline;}',
      '.dd-field-label{flex:0 0 92px;color:var(--dd-fg3);}',
      '.dd-field-value{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;',
      'font-family:var(--dsw-font-family-mono,ui-monospace,Consolas,monospace);font-size:12px;}',
      '.dd-check{display:flex;gap:10px;align-items:flex-start;cursor:pointer;padding:3px 4px;border-radius:8px;}',
      '.dd-check:hover{background:var(--dd-hover);}',
      '.dd-check input{margin-top:3px;accent-color:var(--dd-brand);}',
      '.dd-check-body{display:flex;flex-direction:column;gap:2px;min-width:0;}',
      '.dd-check-title{font-size:13px;}',
      '.dd-check-hint{font-size:11.5px;color:var(--dd-fg3);line-height:1.45;}',
      '.dd-divider{height:1px;background:var(--dd-border);margin:2px 0;}',
      '.dd-numrow{display:flex;gap:12px;align-items:center;justify-content:space-between;padding:2px 4px;}',
      '.dd-numrow-text{display:flex;flex-direction:column;gap:2px;}',
      '.dd-input{width:88px;padding:5px 8px;border:1px solid var(--dd-border2);border-radius:8px;',
      'background:var(--dd-bg);color:var(--dd-fg);font-size:13px;text-align:right;}',
      '.dd-saved{font-size:11.5px;color:var(--dd-ok);}',
      '.dd-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center;}',
      '.dd-btn{appearance:none;border:1px solid var(--dd-border2);background:var(--dd-bg);color:var(--dd-fg);',
      'font-size:13px;padding:7px 14px;border-radius:9px;cursor:pointer;font-family:inherit;}',
      '.dd-btn:hover:not(:disabled){background:var(--dd-hover);}',
      '.dd-btn:disabled{opacity:.55;cursor:default;}',
      '.dd-btn-primary{background:var(--dd-brand);border-color:var(--dd-brand);color:var(--dd-brand-fg);}',
      '.dd-btn-primary:hover:not(:disabled){filter:brightness(1.06);background:var(--dd-brand);}',
      '.dd-btn-ghost{border-color:transparent;color:var(--dd-fg2);}',
      '.dd-error{border:1px solid var(--dd-err);border-radius:10px;padding:9px 12px;font-size:12.5px;',
      'color:var(--dd-err);background:color-mix(in srgb,var(--dd-err) 8%,transparent);line-height:1.5;}',
      '.dd-result{border:1px dashed var(--dd-border2);border-radius:10px;padding:10px 12px;display:flex;',
      'flex-direction:column;gap:6px;}',
      '.dd-result-title{font-size:12px;font-weight:600;color:var(--dd-fg2);}',
      '.dd-details{font-size:12px;}',
      '.dd-details summary{cursor:pointer;color:var(--dd-fg3);}',
      '.dd-pre{margin:8px 0 0;padding:10px;max-height:260px;overflow:auto;border-radius:8px;background:var(--dd-bg2);',
      'font-family:var(--dsw-font-family-mono,ui-monospace,Consolas,monospace);font-size:11.5px;line-height:1.5;',
      'white-space:pre-wrap;word-break:break-word;}',
      '.dd-checks-head{display:flex;align-items:center;justify-content:space-between;gap:10px;}',
      '.dd-checks-head .dd-btn{padding:4px 10px;font-size:12px;}',
      '.dd-stats{display:flex;flex-wrap:wrap;gap:8px;align-items:center;font-size:11.5px;color:var(--dd-fg3);}',
      '.dd-stat{padding:2px 8px;border-radius:999px;border:1px solid var(--dd-border);}',
      '.dd-stat[data-status="ok"]{color:var(--dd-ok);border-color:color-mix(in srgb,var(--dd-ok) 40%,var(--dd-border));}',
      '.dd-stat[data-status="warn"]{color:var(--dd-warn);border-color:color-mix(in srgb,var(--dd-warn) 45%,var(--dd-border));}',
      '.dd-stat[data-status="fail"]{color:var(--dd-err);border-color:color-mix(in srgb,var(--dd-err) 45%,var(--dd-border));}',
      '.dd-stats-at{margin-left:auto;font-family:var(--dsw-font-family-mono,ui-monospace,Consolas,monospace);}',
      '.dd-checkitems{display:flex;flex-direction:column;gap:2px;}',
      '.dd-checkitem{border-radius:9px;border:1px solid transparent;}',
      '.dd-checkitem:hover{background:var(--dd-hover);}',
      '.dd-checkitem.is-open{border-color:var(--dd-border);background:var(--dd-bg2);}',
      '.dd-checkitem-head{display:flex;gap:10px;align-items:flex-start;width:100%;text-align:left;',
      'background:transparent;border:0;padding:8px 8px;border-radius:9px;cursor:pointer;font-family:inherit;color:inherit;}',
      '.dd-checkitem-head:disabled{cursor:default;}',
      '.dd-dot{flex:0 0 8px;width:8px;height:8px;border-radius:50%;margin-top:6px;background:var(--dd-fg3);}',
      '.dd-dot[data-status="ok"]{background:var(--dd-ok);}',
      '.dd-dot[data-status="warn"]{background:var(--dd-warn);}',
      '.dd-dot[data-status="fail"]{background:var(--dd-err);}',
      '.dd-dot[data-status="skip"]{background:var(--dd-border2);}',
      '.dd-checkitem-body{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 auto;}',
      '.dd-checkitem-title{font-size:13px;font-weight:600;}',
      '.dd-checkitem-summary{font-size:12px;line-height:1.5;color:var(--dd-fg2);word-break:break-word;}',
      '.dd-checkitem[data-status="fail"] .dd-checkitem-summary{color:var(--dd-err);}',
      '.dd-checkitem[data-status="warn"] .dd-checkitem-summary{color:var(--dd-warn);}',
      '.dd-verdict{flex:0 0 auto;font-size:11px;padding:2px 7px;border-radius:999px;border:1px solid var(--dd-border);',
      'color:var(--dd-fg3);white-space:nowrap;margin-top:1px;}',
      '.dd-verdict[data-status="ok"]{color:var(--dd-ok);}',
      '.dd-verdict[data-status="warn"]{color:var(--dd-warn);}',
      '.dd-verdict[data-status="fail"]{color:var(--dd-err);}',
      '.dd-caret{flex:0 0 auto;color:var(--dd-fg3);font-size:11px;margin-top:3px;}',
      '.dd-detail{margin:0 8px 8px 26px;padding:9px 10px;max-height:240px;overflow:auto;border-radius:8px;',
      'background:var(--dd-bg);border:1px solid var(--dd-border);',
      'font-family:var(--dsw-font-family-mono,ui-monospace,Consolas,monospace);font-size:11.5px;line-height:1.5;',
      'white-space:pre-wrap;word-break:break-word;}',
      '.dd-row{display:flex;gap:10px;align-items:center;font-size:12.5px;padding:4px 2px;}',
      '.dd-row-name{flex:0 0 auto;font-family:var(--dsw-font-family-mono,ui-monospace,Consolas,monospace);}',
      '.dd-row-meta{flex:1 1 auto;color:var(--dd-fg3);font-size:11.5px;}',
      '.dd-link{appearance:none;border:none;background:none;color:var(--dd-brand);font-size:12px;',
      'cursor:pointer;padding:0;font-family:inherit;}',
      '.dd-link:hover{text-decoration:underline;}',
      '.dd-problems{display:flex;flex-direction:column;gap:6px;}',
      '.dd-problem{display:flex;gap:8px;align-items:baseline;font-size:12px;line-height:1.5;}',
      '.dd-badge{flex:0 0 auto;font-size:10.5px;padding:1px 6px;border-radius:999px;background:var(--dd-warn);',
      'color:#fff;text-transform:uppercase;letter-spacing:.03em;}',
      '.dd-ok{font-size:12px;color:var(--dd-ok);}',
      '@supports not (color:var(--dsw-alias-label-primary)){.dd-root{--dd-fg:#1f1c18;--dd-fg2:#5c5650;',
      '--dd-fg3:#8b8379;--dd-bg:#fff;--dd-bg2:#f7f4ef;--dd-border:#e7e1d8;--dd-border2:#d5cdc1;',
      '--dd-hover:#efe9e1;--dd-brand:#c96442;--dd-brand-fg:#fff;}}',
    ].join('')

    function apply(ctx) {
      ctx.effect(
        function () {
          var style = document.createElement('style')
          style.id = 'dsh-doctor-styles'
          style.textContent = CSS
          document.head.appendChild(style)
          return function () {
            var node = document.getElementById('dsh-doctor-styles')
            if (node) node.remove()
            else style.remove()
          }
        },
        'dsh-doctor: styles',
      )

      ctx.slots.inject('settings.section', function () {
        return ctx.slots.register(
          {
            name: 'settings.section',
            id: 'dsh-doctor',
            order: 47,
            label: function () {
              return pickText().title
            },
          },
          function (props) {
            return h(DoctorErrorBoundary, null, h(DoctorSection, props || {}))
          },
        )
      })
    }

    module.exports = {
      name: 'dsh-doctor',
      inject: ['slots'],
      apply: apply,
    }

    return module.exports
  },
})
