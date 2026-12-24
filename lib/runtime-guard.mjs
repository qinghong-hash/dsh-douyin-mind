// 运行环境守卫：专门盯「多开 / 没有 aurabot / 连不上宿主」这几种会让整条线空转的情况
//
// 为什么需要：2026-12-01 出现过两台 DSH 同时在跑，一台带 aurabot、一台不带；
// 抖音插件跑在不带 aurabot 的那台上，于是每条线都 fetch failed，日志刷屏还不干活。
//
// 三道保险：
//   ① 没有 aurabot ⇒ 所有业务线静默（别空转、别刷错），只保留巡检
//   ② 连不上宿主（fetch failed）⇒ 该线退避，连续失败越久等得越久，成功一次就清零
//   ③ 检测到多开 ⇒ 记录实例数；只在「带 aurabot 的那台」上干活，其它一律静默

import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const DEFAULTS = {
  checkEveryMs: 5 * 60_000,   // 多久巡检一次
  backoffBaseMs: 60_000,      // 第一次失败的等待
  backoffMaxMs: 30 * 60_000,  // 最长等待
}

export function createRuntimeGuard({ home = '', hasAurabot = () => true, log = () => {}, warn = () => {}, opts = {} } = {}) {
  const cfg = { ...DEFAULTS, ...opts }
  const file = home ? join(home, 'state', 'runtime-guard.json') : ''

  const st = {
    at: 0,
    aurabot: true,
    instances: 0,
    apiFails: 0,
    backoffUntil: 0,
    lastNote: '',
  }

  function readJson(f, d) { try { return JSON.parse(readFileSync(f, 'utf8')) } catch { return d } }
  function save() {
    if (!file) return
    try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(st, null, 1), 'utf8') } catch { /* 落盘失败不影响判断 */ }
  }
  function load() {
    if (!file || !existsSync(file)) return
    const j = readJson(file, null)
    if (j) for (const k of Object.keys(st)) if (j[k] !== undefined) st[k] = j[k]
  }
  load()

  /** 数一下本机有几个 DSH 宿主进程（同一个 profile 的多开就是问题根源） */
  function countInstances() {
    return new Promise((resolve) => {
      try {
        execFile('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command',
          "(Get-CimInstance Win32_Process -Filter \"Name='DSH NEXT.exe'\" | Where-Object { $_.CommandLine -like '*host.js*' }).Count"],
          { windowsHide: true, timeout: 15000 }, (err, stdout) => {
            if (err) return resolve(-1)
            const n = Number(String(stdout || '').trim())
            resolve(Number.isFinite(n) ? n : -1)
          })
      } catch { resolve(-1) }
    })
  }

  /** 巡检：更新 aurabot 可用性、实例数、退避状态 */
  async function probe() {
    st.at = Date.now()
    try { st.auraBot = Boolean(hasAurabot()) } catch { st.auraBot = false }
    st.instances = await countInstances()

    if (!st.auraBot) {
      st.lastNote = 'aurabot 不在（这台不是聊天宿主），业务线静默'
      warn(`[运行] ${st.lastNote}`)
    } else if (st.instances > 1) {
      st.lastNote = `检测到 ${st.instances} 个 DSH 宿主同时在跑，只认带 aurabot 的这一台`
      warn(`[运行] ${st.lastNote}`)
    } else {
      st.lastNote = '正常'
    }
    // 退避到期就清
    if (st.backoffUntil && Date.now() > st.backoffUntil) { st.backoffUntil = 0; st.apiFails = 0 }
    save()
    return status()
  }

  /** 业务线开工前的闸：能不能干活 */
  function canWork() {
    if (!st.auraBot) return { ok: false, reason: 'aurabot 不在，静默中' }
    if (st.backoffUntil && Date.now() < st.backoffUntil) {
      return { ok: false, reason: `宿主连不上，退避中（还要 ${Math.ceil((st.backoffUntil - Date.now()) / 1000)} 秒）` }
    }
    return { ok: true }
  }

  /** 连不上宿主时记一笔，越失败等越久 */
  function noteApiResult(ok) {
    if (ok) {
      if (st.apiFails) log('[运行] 宿主恢复可达')
      st.apiFails = 0
      st.backoffUntil = 0
      save()
      return
    }
    st.apiFails += 1
    const wait = Math.min(cfg.backoffMaxMs, cfg.backoffBaseMs * Math.pow(2, Math.min(6, st.apiFails - 1)))
    st.backoffUntil = Date.now() + wait
    warn(`[运行] 连不上宿主（第 ${st.apiFails} 次），退避 ${Math.round(wait / 1000)} 秒`)
    save()
  }

  function status() {
    return {
      aurabot: st.auraBot,
      instances: st.instances,
      apiFails: st.apiFails,
      backoffLeftSec: st.backoffUntil ? Math.max(0, Math.round((st.backoffUntil - Date.now()) / 1000)) : 0,
      note: st.lastNote,
      at: st.at,
    }
  }

  return { probe, canWork, noteApiResult, status, cfg }
}
