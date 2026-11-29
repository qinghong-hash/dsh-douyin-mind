// 维护器（母）：看住每条处理线的心跳，堵了就自己拉一把手
//
// 分工：
//   母维护器（本文件）：只做调度、检测、重启子线，不碰业务细节
//   子线：dm（私信）、comment（评论）、mention（真 @）、proactive（主动找）、media（抽帧/封面）
//   每个子线每次跑完都调 beat('dm')；母维护器按各自超时判断"堵了"
//
// 自己也有人管：guard 每拍写一次自检心跳，如果两次自检间隔异常，会重建定时器。

export function createGuard({ log = () => {}, warn = () => {}, lanes = {}, checkIntervalMs = 20000 } = {}) {
  const state = new Map() // name → { lastBeat, timeoutMs, recover, stuckSince, recoveries }
  let timer = null
  let lastSelfCheck = 0
  let selfStalls = 0
  let stopped = false

  for (const [name, cfg] of Object.entries(lanes)) {
    state.set(name, {
      timeoutMs: Number(cfg.timeoutMs) || 120000,
      recover: typeof cfg.recover === 'function' ? cfg.recover : null,
      lastBeat: Date.now(),
      stuckSince: 0,
      recoveries: 0,
      name,
    })
  }

  /** 子线每跑完一次就报一次心跳 */
  function beat(name) {
    const s = state.get(name)
    if (!s) return
    s.lastBeat = Date.now()
    s.stuckSince = 0
  }

  async function checkOnce() {
    const now = Date.now()
    for (const s of state.values()) {
      const idle = now - s.lastBeat
      if (idle <= s.timeoutMs) continue
      if (!s.stuckSince) {
        s.stuckSince = now
        warn(`[维护] ${s.name} 线 ${Math.round(idle / 1000)}s 没动静，准备修复`)
        continue
      }
      // 连续两个周期都没好 → 执行恢复
      if (now - s.stuckSince < Math.min(s.timeoutMs, 60000)) continue
      s.stuckSince = now
      s.recoveries += 1
      try {
        log(`[维护] 修复 ${s.name} 线（第 ${s.recoveries} 次）`)
        if (s.recover) await s.recover()
        s.lastBeat = Date.now()
      } catch (error) {
        warn(`[维护] ${s.name} 修复失败：${error?.message || error}`)
      }
    }
    // 自检：维护器自己有没有卡（定时器被饿死时这里会异常）
    const gap = now - (lastSelfCheck || now)
    if (lastSelfCheck && gap > checkIntervalMs * 4) {
      selfStalls += 1
      warn(`[维护] 自检间隔异常 ${Math.round(gap / 1000)}s（第 ${selfStalls} 次），重建定时器`)
      restartTimer()
    }
    lastSelfCheck = now
  }

  function restartTimer() {
    if (timer) clearInterval(timer)
    timer = setInterval(() => { checkOnce().catch((e) => warn('[维护] 检查出错：' + (e?.message || e))) }, checkIntervalMs)
    timer?.unref?.()
  }

  function start() {
    if (stopped) return
    lastSelfCheck = Date.now()
    for (const s of state.values()) s.lastBeat = Date.now()
    restartTimer()
    log(`[维护] 已启动，盯着 ${state.size} 条线：${[...state.keys()].join('、')}（每 ${Math.round(checkIntervalMs / 1000)}s 巡检）`)
  }

  function stop() {
    stopped = true
    if (timer) clearInterval(timer)
    timer = null
  }

  function status() {
    const now = Date.now()
    return [...state.values()].map((s) => ({
      line: s.name,
      idleSec: Math.round((now - s.lastBeat) / 1000),
      timeoutSec: Math.round(s.timeoutMs / 1000),
      recovering: Boolean(s.stuckSince),
      recoveries: s.recoveries,
    }))
  }

  return { beat, start, stop, status, checkOnce }
}
