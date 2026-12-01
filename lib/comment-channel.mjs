// 子维护器：专门看住「评论进楼回复 + 真 @」这条通道
//
// 为什么单独搞一条：这条通道是唯一要「浏览器页面 + 本地发送闸 + 补丁」三样同时对的东西，
// 任何一样坏掉，表现都是同一个 —— 回出来的全是顶层真 @。母维护器（guard.mjs）只会看心跳，
// 看不出「心跳正常但每条都降级」，所以这里补一层会看因果的自检 + 修复。
//
// 三道保险（任何一道触发都只走修，不静默带病继续跑）：
//   保险一 · 补丁体检：引擎里三处关键补丁（失败不占闸 / 真 @ 路由 / 翻页深度）少一处，
//            自动跑 patcher/apply.mjs（它自带备份 + 语法检查 + 失败回滚）
//   保险二 · 闸体检：send-gate.json 里的时间戳在未来、或冷却窗口早该过去却还卡着 → 清闸；
//            一小时内连撞两次 403 → 直接熔断（只读）一段时间，别越撞越久
//   保险三 · 熔断与回滚：连续失败到阈值 → 通道转只读，状态落盘；恢复时先小流量试发，
//            试发成功才放开，失败就继续关着
//
// 状态落盘：<home>/state/comment-channel.json（重启后继承熔断/计数，不会一重启就忘）

import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, readdirSync, statSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { execFileSync } from 'node:child_process'

const DEFAULTS = {
  fuseMisses: 6,             // 连续失败多少次关通道
  fuseMs: 30 * 60_000,       // 关多久
  probeEveryMs: 5 * 60_000,  // 多久体检一次
  blockPerHour: 2,           // 一小时内撞几次 403 就熔断
  blockFuseMs: 40 * 60_000,  // 撞限流后关多久
}

/** 引擎里必须存在的补丁标记 —— 少一个就说明补丁被覆盖/升级冲掉了 */
const PATCH_MARKERS = [
  { id: 'gate-only-on-success', file: 'index.js', marker: "if (res.ok && res.cid) markSent(stateDir, 'api')" },
  { id: 'mention-route', file: 'index.js', marker: "path === '/api/douyin-duty/comment/mention'" },
  { id: 'scroll-depth', file: 'lib/comment-publish-ui.mjs', marker: 'attempt < 34' },
]

export function createCommentChannel({
  home = '',
  engineDir = '',
  applyPatch = null,          // async () => ({ ok, applied, failed })
  log = () => {},
  warn = () => {},
  opts = {},
} = {}) {
  const cfg = { ...DEFAULTS, ...opts }
  const stateFile = home ? join(home, 'state', 'comment-channel.json') : ''
  const gateFile = home ? join(home, 'send-gate.json') : ''

  const st = {
    open: true,              // false = 熔断中（只读）
    openUntil: 0,
    misses: 0,               // 连续失败
    repliesOk: 0,
    repliesFailed: 0,
    downgraded: 0,           // 降级成真 @ 的次数
    blocks: [],              // 403 时间戳
    lastProbeAt: 0,
    lastProbeOk: null,
    lastProbeIssues: [],
    lastRepairAt: 0,
    repairs: 0,
    lastBeat: Date.now(),
    probeMissInRow: 0,
    // 网页里翻不到、回不了的评论：{ id: 时间戳 }。落盘保存，重启不再反复试
    unreachable: {},
    // 刚发出去的作品：发布期间 + 之后 60 分钟内不去回它下面的评论
    quarantine: {},
  }

  function readJson(file, fallback) {
    try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return fallback }
  }
  function writeJson(file, value) {
    try {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, JSON.stringify(value, null, 1), 'utf8')
    } catch { /* 落盘失败不影响主流程 */ }
  }

  function load() {
    if (!stateFile || !existsSync(stateFile)) return
    const saved = readJson(stateFile, null)
    if (!saved) return
    for (const k of ['open', 'openUntil', 'misses', 'repliesOk', 'repliesFailed', 'downgraded', 'blocks', 'lastProbeOk', 'probeMissInRow', 'unreachable', 'quarantine']) {
      if (saved[k] !== undefined) st[k] = saved[k]
    }
    if (!Array.isArray(st.blocks)) st.blocks = []
    // 重启后如果熔断期已过，就别一直关着
    if (!st.open && st.openUntil && Date.now() > st.openUntil) { st.open = true; st.misses = 0; st.openUntil = 0 }
  }
  function save() { if (stateFile) writeJson(stateFile, st) }

  load()

  function beat() { st.lastBeat = Date.now() }

  /** 每次尝试完报一次结果：phase = thread | root | mention */
  function noteAttempt({ phase = 'thread', ok = false, deferred = false, rateLimited = false, error = '' } = {}) {
    st.lastBeat = Date.now()
    if (rateLimited) {
      st.blocks.push(Date.now())
      st.blocks = st.blocks.filter((t) => Date.now() - t < 3600_000)
      if (st.blocks.length >= cfg.blockPerHour) {
        st.open = false
        st.openUntil = Date.now() + cfg.blockFuseMs
        warn(`[通道] 一小时内撞了 ${st.blocks.length} 次 403，熔断 ${Math.round(cfg.blockFuseMs / 60000)} 分钟，只做只读`)
      }
      save()
      return
    }
    if (ok) {
      st.repliesOk += 1
      st.misses = 0
      if (phase === 'mention') {
        st.downgraded += 1
        // 真 @ 成功也说明通道半残（本该进楼的走了顶层）——连续降级同样记失败
        st.misses += 1
        if (st.misses >= cfg.fuseMisses) fuse('连续降级成真 @')
      }
      save()
      return
    }
    if (deferred) { save(); return }
    st.repliesFailed += 1
    st.misses += 1
    // 失败立刻把刚被占上的闸位抹掉，别让下一次补救被自己拦住
    cleanupGateAfterFailure(phase)
    if (st.misses >= cfg.fuseMisses) fuse(`连续 ${st.misses} 次没发出去（最后一次：${String(error).slice(0, 60)}）`)
    save()
  }

  function fuse(reason) {
    st.open = false
    st.openUntil = Date.now() + cfg.fuseMs
    warn(`[通道] 熔断 ${Math.round(cfg.fuseMs / 60000)} 分钟：${reason}`)
  }

  /** 通道现在能不能真的去发 */
  function canSend() {
    if (st.open) return { ok: true }
    if (Date.now() > st.openUntil) {
      st.open = true
      st.misses = 0
      st.openUntil = 0
      log('[通道] 熔断到期，恢复小流量试发')
      save()
      return { ok: true, trial: true }
    }
    return { ok: false, waitSec: Math.ceil((st.openUntil - Date.now()) / 1000), reason: '熔断中' }
  }

  /* ── 保险一：补丁体检 ───────────────────────────────────────── */
  function checkPatches() {
    if (!engineDir || !existsSync(engineDir)) return { ok: false, issues: ['找不到引擎安装目录'] }
    const issues = []
    for (const p of PATCH_MARKERS) {
      const file = join(engineDir, p.file)
      if (!existsSync(file)) { issues.push(`缺文件 ${p.file}`); continue }
      let text = ''
      try { text = readFileSync(file, 'utf8') } catch { issues.push(`读不了 ${p.file}`); continue }
      if (!text.includes(p.marker)) issues.push(`补丁丢了：${p.id}（${p.file}）`)
    }
    return { ok: issues.length === 0, issues }
  }

  /* ── 保险二：闸体检 ─────────────────────────────────────────── */
  function checkGate() {
    if (!gateFile || !existsSync(gateFile)) return { ok: true, issues: [] }
    const g = readJson(gateFile, null)
    if (!g) return { ok: false, issues: ['send-gate.json 读不出来（可能写坏了）'] }
    const now = Date.now()
    const issues = []
    const lastApi = Number(g.last_api) || 0
    const lastUi = Number(g.last_ui) || 0
    if (lastApi > now + 60_000) issues.push('last_api 在未来（时钟漂移），闸会永远关着')
    if (lastUi > now + 60_000) issues.push('last_ui 在未来（时钟漂移）')
    const blockedUntil = Number(g.blockedUntil) || 0
    if (blockedUntil && blockedUntil > now + 24 * 3600_000) issues.push('blockedUntil 离谱地远（超过一天）')
    return { ok: issues.length === 0, issues }
  }

  function clearGate() {
    if (!gateFile || !existsSync(gateFile)) return false
    try {
      copyFileSync(gateFile, gateFile + '.bak-mind')
      writeJson(gateFile, { clearAt: new Date().toISOString(), note: '子维护器清闸' })
      log('[通道] 已清发送闸（原文件备份 .bak-mind）')
      return true
    } catch { return false }
  }

  /**
   * 保险四（2026-11-30 追加）· 失败不留痕：
   * 一次 READ 都没成功，却把闸上的时间戳写进去了 —— 接下来 45 秒里所有补救都被自己拦住，
   * 表现就是「怎么弄都只能发真 @」。这里在失败后立刻把那一个刚写上的时间戳抹掉。
   */
  const MODE_KEY = { api: 'last_api', ui: 'last_ui' }
  function cleanupGateAfterFailure(phase = 'thread') {
    const mode = phase === 'mention' ? 'ui' : 'api'
    const key = MODE_KEY[mode]
    if (!gateFile || !existsSync(gateFile)) return false
    const g = readJson(gateFile, null)
    if (!g || !g[key]) return false
    const t = Number(g[key]) || 0
    // 只抹「刚刚那一下」写进去的，别抹掉真实成功发送留下的痕迹
    if (!t || Date.now() - t > 150_000) return false
    try {
      copyFileSync(gateFile, gateFile + '.bak-mind')
      delete g[key]
      writeJson(gateFile, g)
      log(`[通道] 失败不留痕：已抹掉 ${key}（不占闸）`)
      return true
    } catch { return false }
  }

  /** 顺手清掉僵死的发送状态机文件（只清 sending 超时的和残留 .lock；uncertain 一律不动，防重发） */
  function cleanupStaleSendLocks(maxAgeMs = 10 * 60_000) {
    if (!home) return 0
    const dir = join(home, 'comment-sends')
    if (!existsSync(dir)) return 0
    let cleaned = 0
    try {
      for (const name of readdirSync(dir)) {
        const file = join(dir, name)
        try {
          const age = Date.now() - statSync(file).mtimeMs
          if (age < maxAgeMs) continue
          if (name.endsWith('.lock')) { rmSync(file, { force: true }); cleaned++; continue }
          if (!name.endsWith('.json')) continue
          const rec = readJson(file, null)
          if (rec?.phase === 'sending') { rmSync(file, { force: true }); cleaned++ }
        } catch { /* 单个文件失败不影响其他 */ }
      }
    } catch { /* 目录读不了就算了 */ }
    if (cleaned) log(`[通道] 清掉 ${cleaned} 个僵死的发送状态文件`)
    return cleaned
  }

  /* ── 体检 + 修复（母维护器到点会调） ──────────────────────── */
  async function probe({ repair = true } = {}) {
    st.lastProbeAt = Date.now()
    cleanupStaleSendLocks()
    pruneUnreachable()
    pruneQuarantine()
    const issues = []
    const patches = checkPatches()
    if (!patches.ok) issues.push(...patches.issues.map((i) => `补丁：${i}`))
    const gate = checkGate()
    if (!gate.ok) issues.push(...gate.issues.map((i) => `闸：${i}`))
    st.lastProbeOk = issues.length === 0
    st.lastProbeIssues = issues
    if (issues.length) st.probeMissInRow += 1; else st.probeMissInRow = 0
    save()
    if (!issues.length) return { ok: true, issues }

    warn(`[通道] 体检出问题：${issues.join('；')}`)
    if (!repair) return { ok: false, issues }

    // 修：补丁丢了 → 重打补丁（patcher 自己有备份 + 语法检查 + 回滚）
    if (!checkPatches().ok && typeof applyPatch === 'function') {
      try {
        const r = await applyPatch()
        st.repairs += 1
        st.lastRepairAt = Date.now()
        save()
        if (r?.ok === false) warn(`[通道] 补丁器报了问题：${JSON.stringify(r?.failed || r).slice(0, 160)}`)
        else log('[通道] 补丁已重打')
      } catch (error) {
        warn(`[通道] 打补丁出错：${error?.message || error}`)
      }
    }
    // 修：闸状态坏了 → 清闸
    if (!checkGate().ok) clearGate()

    const after = []
    if (!checkPatches().ok) after.push('补丁仍未恢复')
    if (!checkGate().ok) after.push('闸状态仍异常')
    st.lastProbeOk = after.length === 0
    st.lastProbeIssues = after
    save()
    return { ok: after.length === 0, issues: after, repaired: true }
  }

  /* ── 翻不到的评论：记下来别再每轮硬试（维护器定期清理过期的） ── */
  const UNREACHABLE_TTL_MS = Number(cfg.unreachableTtlMs ?? 6 * 3600_000)

  function markUnreachable(id) {
    const key = String(id || '').trim()
    if (!key) return
    st.unreachable[key] = Date.now()
    save()
  }

  function isUnreachable(id) {
    const key = String(id || '').trim()
    if (!key) return false
    const at = Number(st.unreachable[key] || 0)
    if (!at) return false
    if (Date.now() - at > UNREACHABLE_TTL_MS) { delete st.unreachable[key]; save(); return false }
    return true
  }

  /** 维护器：清掉过期的、太多了就砍掉最老的一半 */
  function pruneUnreachable() {
    const now = Date.now()
    let changed = false
    for (const [k, at] of Object.entries(st.unreachable)) {
      if (!at || now - at > UNREACHABLE_TTL_MS) { delete st.unreachable[k]; changed = true }
    }
    const keys = Object.keys(st.unreachable)
    if (keys.length > 200) {
      keys.sort((a, b) => st.unreachable[a] - st.unreachable[b])
      for (const k of keys.slice(0, keys.length - 100)) { delete st.unreachable[k]; changed = true }
    }
    if (changed) save()
    return Object.keys(st.unreachable).length
  }


  /* ── 刚发布的作品：60 分钟内不碰它下面的评论，别在自己新作品里秒回显得反常 ── */
  const QUARANTINE_MS = Number(cfg.publishQuarantineMs ?? 60 * 60_000)

  function quarantineWork(awemeId) {
    const key = String(awemeId || '').trim()
    if (!key) return
    st.quarantine[key] = Date.now()
    save()
  }

  function isQuarantined(awemeId) {
    const key = String(awemeId || '').trim()
    const allAt = Number(st.quarantine['*'] || 0)
    if (allAt && Date.now() - allAt <= QUARANTINE_MS) return true
    if (!key) return false
    const at = Number(st.quarantine[key] || 0)
    if (!at) return false
    if (Date.now() - at > QUARANTINE_MS) { delete st.quarantine[key]; save(); return false }
    return true
  }

  function pruneQuarantine() {
    const now = Date.now()
    let changed = false
    for (const [k, at] of Object.entries(st.quarantine)) {
      if (!at || now - at > QUARANTINE_MS) { delete st.quarantine[k]; changed = true }
    }
    if (changed) save()
    return Object.keys(st.quarantine).length
  }


  /* ── 发布锁：发布期间让评论线整个让路（浏览器只有一个，别抢） ── */
  const PUBLISH_LOCK_MS = Number(cfg.publishLockMs ?? 15 * 60_000)

  function setPublishing(on) {
    st.publishingSince = on ? Date.now() : 0
    save()
  }

  function isPublishing() {
    const at = Number(st.publishingSince || 0)
    if (!at) return false
    if (Date.now() - at > PUBLISH_LOCK_MS) { st.publishingSince = 0; save(); return false }
    return true
  }

  function status() {
    return {
      open: st.open,
      openUntil: st.openUntil || 0,
      misses: st.misses,
      repliesOk: st.repliesOk,
      repliesFailed: st.repliesFailed,
      downgraded: st.downgraded,
      blocksLastHour: st.blocks.filter((t) => Date.now() - t < 3600_000).length,
      idleSec: Math.round((Date.now() - st.lastBeat) / 1000),
      lastProbeOk: st.lastProbeOk,
      lastProbeIssues: st.lastProbeIssues,
      repairs: st.repairs,
      unreachable: Object.keys(st.unreachable || {}).length,
      quarantined: Object.keys(st.quarantine || {}).length,
      publishing: isPublishing(),
    }
  }

  return { beat, noteAttempt, canSend, probe, status, fuse, clearGate, cleanupGateAfterFailure, cleanupStaleSendLocks, markUnreachable, isUnreachable, pruneUnreachable, quarantineWork, isQuarantined, pruneQuarantine, setPublishing, isPublishing, _state: st, cfg }
}
