// 发布前的「闸」：配额 + 内容禁区
//
// 主人定的规矩（2026-12-01）：
//   · 发布的作品一律公开
//   · 一天最多两条（跨天自动归零）
//   · 违法违规、色情之类的内容一律不发
//
// 这里只做判断，不碰浏览器。真正的发布在 lib/publish.mjs。

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const DEFAULT_BLOCK = [
  '色情', '裸', '露点', '约炮', '情色', '三级片',
  '赌博', '博彩', '六合彩', '网赌', '博彩平台',
  '毒品', '冰毒', '大麻', '吸毒', '制毒',
  '枪', '弹药', '爆炸物', '自制炸',
  '诈骗', '洗钱', '刷单', '博眼球刷单',
  '违法', '翻墙非法售卖', '代开发票', '办证',
  '恐怖', '暴恐', '血腥', '虐杀',
]

export function createPublishGate({ home = '', dailyLimit = 2, extraBlocked = [] } = {}) {
  const file = home ? join(home, 'state', 'publish-quota.json') : ''
  const blocked = [...DEFAULT_BLOCK, ...extraBlocked]

  // 用本地日期（UTC 会差一天，凌晨发完第二天还被算作前一天）\nconst today = () => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return ${d.getFullYear()}-- }

  function read() {
    if (!file || !existsSync(file)) return { day: today(), count: 0 }
    try {
      const j = JSON.parse(readFileSync(file, 'utf8'))
      if (j?.day !== today()) return { day: today(), count: 0 }
      return { day: j.day, count: Number(j.count) || 0 }
    } catch { return { day: today(), count: 0 } }
  }

  function write(v) {
    if (!file) return
    try {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, JSON.stringify(v, null, 1), 'utf8')
    } catch { /* 落盘失败不影响判断 */ }
  }

  /** 判断一条内容能不能发：返回 { ok, reason } */
  function check({ title = '', text = '' } = {}) {
    const blob = `${title}\n${text}`
    const hit = blocked.find((w) => blob.includes(w))
    if (hit) return { ok: false, reason: `内容命中禁区词「${hit}」，不发` }

    const q = read()
    if (q.count >= dailyLimit) {
      return { ok: false, reason: `今天的发布额度用完了（${q.count}/${dailyLimit}），明天再来` }
    }
    return { ok: true, today: q.count, limit: dailyLimit }
  }

  /** 真发出去之后记一笔 */
  function bump() {
    const q = read()
    const next = { day: q.day, count: q.count + 1 }
    write(next)
    return next
  }

  function status() {
    const q = read()
    return { day: q.day, used: q.count, limit: dailyLimit, left: Math.max(0, dailyLimit - q.count) }
  }

  return { check, bump, status, blockedWords: blocked }
}
