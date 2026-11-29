// 抽几帧看视频：浏览器打开视频页 → 读真实播放地址 → ffmpeg 抽 2/5/8 秒的帧
//
// 全在后台跑，帧图落在 E 盘临时区，看完即删。
// 用 dsh-douyin-scroll 自带的无头 Chrome（已登录的那个档案）。

import { execFile } from 'node:child_process'
import { readFileSync, rmSync, existsSync, mkdirSync } from 'node:fs'

const CHROME = 'file:///C:/Users/1/.dsh/profiles/desktop/node_modules/dsh-douyin-scroll/lib/chrome.mjs'
const MEDIA_DIR = 'E:\\Dsh Go\\抖音视频临时存放区'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function run(cmd, args, timeout = 30000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true }, (error, stdout, stderr) => {
      resolve({ ok: !error, error: error?.message || '', stderr: String(stderr || '') })
    })
  })
}

/** 打开视频页，读 <video> 的真实播放地址 */
export async function playUrlOf(awemeId) {
  const { openPage } = await import(CHROME)
  const target = `https://www.douyin.com/video/${awemeId}`
  const page = await openPage({ url: target, isolated: true })
  try {
    await page.send('Page.navigate', { url: target })
    for (let i = 0; i < 6; i++) {
      await sleep(2500)
      const info = await page.ev(`(() => {
        const v = [...document.querySelectorAll('video')].map((x) => ({ src: x.currentSrc || x.src || '', dur: x.duration || 0 }))
          .find((x) => x.src && x.src.startsWith('http'))
        return v || null
      })()`)
      if (info && info.src) return info
    }
    return null
  } finally {
    try { await page.close() } catch { /* 忽略 */ }
  }
}

/** 抽帧，返回 [{ data(base64), mediaType, at }] */
export async function framesOf({ awemeId, at = [2, 5, 8], log = () => {} }) {
  const play = await playUrlOf(awemeId)
  if (!play?.src) return { ok: false, error: '没拿到播放地址（页面可能没加载完或需要登录）', frames: [] }
  if (!existsSync(MEDIA_DIR)) mkdirSync(MEDIA_DIR, { recursive: true })

  const dur = Number(play.dur) || 0
  // 时长未知时也照样都试，抽不到的帧 ffmpeg 会失败跳过
  const times = dur ? at.filter((t) => t <= Math.max(1, dur - 0.3)) : at
  const frames = []
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
  // 抖音 CDN 会挑 Referer，不带就直接 403
  const headers = `Referer: https://www.douyin.com/\r\nUser-Agent: ${UA}\r\n`
  for (const t of times.length ? times : [1]) {
    const file = `${MEDIA_DIR}\\f-${awemeId}-${t}.jpg`
    const r = await run('ffmpeg', ['-v', 'error', '-headers', headers, '-ss', String(t), '-i', play.src, '-frames:v', '1', '-vf', 'scale=960:-2', '-y', file], 45000)
    try {
      if (r.ok && existsSync(file)) {
        const buf = readFileSync(file)
        if (buf.length > 1000) frames.push({ data: buf.toString('base64'), mediaType: 'image/jpeg', at: t })
      }
    } finally {
      try { rmSync(file, { force: true }) } catch { /* 忽略 */ }
    }
  }
  log(`抽到 ${frames.length} 帧（时长 ${dur ? dur.toFixed(1) + 's' : '未知'}）`)
  return { ok: frames.length > 0, frames, dur, error: frames.length ? '' : '抽帧失败' }
}
