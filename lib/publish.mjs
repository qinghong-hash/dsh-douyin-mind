// 抖音作品发布（草稿优先）：自己写的一套，不依赖别的插件
//
// 2026-12-01 实测流程：
//   上传页 → 把文件塞进 input[type=file] → 自动跳到 /content/post/video 编辑页
//   → CDP 真键盘填描述 → 点「发布」（或「暂存离开」存草稿）→ 成功后跳到 /content/manage
//
// 规矩（主人定的）：
//   · 默认只存草稿，公开那一下必须有人点头
//   · 发布期间要拿「发布锁」，让评论线让路
//   · 发布成功后把作品记进隔离名单，60 分钟内不回它下面的评论

import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const CHROME = 'file:///C:/Users/1/.dsh/profiles/desktop/node_modules/dsh-douyin-scroll/lib/chrome.mjs'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const UPLOAD_URL = 'https://creator.douyin.com/creator-micro/content/upload'

const SNAP = `(() => ({
  href: location.href,
  login: /扫码登录|立即登录/.test(document.body.innerText.slice(0, 800)),
  fileInput: document.querySelectorAll('input[type=file]').length,
  text: document.body.innerText.replace(/\\s+/g, ' ').slice(0, 200),
}))()`

async function setFile(page, filePath) {
  const { root } = await page.send('DOM.getDocument', { depth: -1, pierce: true })
  const { nodeId } = await page.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' })
  if (!nodeId) return { ok: false, error: '页面上没有文件输入框' }
  await page.send('DOM.setFileInputFiles', { nodeId, files: [filePath] })
  return { ok: true }
}

/** 把文字打进编辑页的描述框：先点一下聚焦，再用 CDP 真键盘输入（React 才认） */
async function typeIntoEditor(page, text) {
  const box = await page.ev(`(() => {
    const cands = [...document.querySelectorAll('textarea, [contenteditable="true"]')]
      .filter(e => { const r = e.getBoundingClientRect(); return r.width > 60 && r.height > 20 })
    if (!cands.length) return null
    const el = cands[0]
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  })()`)
  if (!box) return { ok: false, error: '没找到描述输入框' }
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', buttons: 1, clickCount: 1 })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', buttons: 0, clickCount: 1 })
  await sleep(400)
  await page.send('Input.insertText', { text })
  await sleep(600)
  const got = await page.ev(`(() => {
    const el = [...document.querySelectorAll('textarea, [contenteditable="true"]')].find(e => { const r = e.getBoundingClientRect(); return r.width > 60 && r.height > 20 })
    return el ? String(el.value ?? el.innerText ?? '').slice(0, 60) : ''
  })()`)
  return { ok: true, value: got }
}

/* ── 自己生成一条「心情短片」：纯色渐层 + 一句话，竖屏 6 秒 ── */
const MOOD_COLORS = {
  happy: ['0x1f6f8b', '0x99c9d6'],
  calm: ['0x2d3e50', '0x6b8fa3'],
  sad: ['0x2b2f4a', '0x5b6480'],
  angry: ['0x6b1f1f', '0xa5523b'],
  neutral: ['0x33414f', '0x7a8b99'],
}

export function renderMoodVideo({ text, mood = 'neutral', outDir, ffmpeg = 'ffmpeg' }) {
  const [c1, c2] = MOOD_COLORS[mood] || MOOD_COLORS.neutral
  mkdirSync(outDir, { recursive: true })
  const out = join(outDir, `mood-${Date.now()}.mp4`)
  const safe = String(text || '').replace(/[\\:']/g, '').slice(0, 20)
  const fontFile = 'C\\:/Windows/Fonts/msyh.ttc'
  const filter = [
    `drawtext=fontfile='${fontFile}':text='${safe}':fontcolor=white:fontsize=52:x=(w-tw)/2:y=(h-th)/2`,
    `drawtext=fontfile='${fontFile}':text='阿雨':fontcolor=white@0.75:fontsize=30:x=(w-tw)/2:y=h-260`,
  ].join(',')
  const args = [
    '-y',
    '-f', 'lavfi', '-i', `color=c=${c1}:s=1080x1920:d=6`,
    '-vf', `${filter},drawbox=x=0:y=ih/2-120:w=iw:h=240:color=${c2}@0.35:t=fill`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '25',
    '-movflags', '+faststart',
    out,
  ]
  const r = spawnSync(ffmpeg, args, { encoding: 'utf8' })
  if (r.status !== 0) return { ok: false, error: String(r.stderr || '').slice(-300) }
  return { ok: true, file: out }
}

export async function publishDraft({ file, title = '', publish = false, log = () => {} }) {
  if (!file) return { ok: false, error: '没有文件路径' }
  const { openPage } = await import(CHROME)
  const page = await openPage({ url: UPLOAD_URL, isolated: true })
  try {
    await page.send('Page.navigate', { url: UPLOAD_URL })

    // 上传页异步挂载：文件输入框要等十几秒
    let state = null
    for (let i = 0; i < 15; i++) {
      await sleep(3000)
      state = await page.ev(SNAP).catch(() => null)
      if (state?.login || state?.fileInput) break
    }
    if (state?.login) return { ok: false, error: '创作者中心没登录（要扫码）', url: state.href }
    if (!state?.fileInput) return { ok: false, error: '上传页没找到文件输入框', url: state?.href }

    const set = await setFile(page, file)
    if (!set.ok) return { ok: false, error: set.error }
    log('文件已塞进上传框，等编辑页…')

    let editorReady = false
    for (let i = 0; i < 40; i++) {
      await sleep(3000)
      const r = await page.ev(`(() => ({ href: location.href, text: document.body.innerText.slice(0, 500) }))()`).catch(() => null)
      if (r && /\/content\/post\//.test(r.href) && /作品描述|基础信息/.test(r.text)) { editorReady = true; break }
    }
    if (!editorReady) return { ok: false, error: '等不到编辑页（上传没完成或超时）' }

    if (title) {
      const typed = await typeIntoEditor(page, String(title).slice(0, 30))
      log(typed.ok ? `描述已填：${typed.value}` : `描述没填进去：${typed.error}`)
    }

    const wantPublish = publish === true
    const want = wantPublish ? '发布' : '暂存离开'   // 抖音把「存草稿」写成「暂存离开」
    const clicked = await page.ev(`(() => {
      const want = ${JSON.stringify(want)}
      const visible = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
      // 先按真实按钮找，再退到 role=button / span（span 容易点到装饰元素上）
      const tiers = [
        [...document.querySelectorAll('button')],
        [...document.querySelectorAll('div[role=button]')],
        [...document.querySelectorAll('span')],
      ]
      for (const tier of tiers) {
        const hit = tier.filter(e => (e.innerText || '').trim() === want).find(visible)
        if (hit) { hit.click(); return { ok: true, tag: hit.tagName } }
      }
      return { ok: false, texts: [...document.querySelectorAll('button')].map(b => (b.innerText||'').trim()).filter(Boolean).slice(0, 14) }
    })()`)
    if (!clicked?.ok) return { ok: false, error: `没找到「${want}」按钮`, buttons: clicked?.texts }
    log(`点了「${want}」（${clicked.tag || '?'}）`)

    // 等结果：跳走 / 出现「发布成功」 / 还停在编辑页
    let after = null
    let done = false
    for (let i = 0; i < 8; i++) {
      await sleep(1500)
      after = await page.ev(SNAP).catch(() => null)
      const t = String(after?.text || '')
      if (after?.href && !/\/content\/post\//.test(after.href)) { done = true; break }
      if (/发布成功|已发布|作品已提交|审核中/.test(t)) { done = true; break }
    }
    const pageText = String(after?.text || '')
    const stillEditing = /作品描述|基础信息/.test(pageText)

    if (wantPublish && !done && stillEditing) {
      return { ok: false, mode: 'published', error: '点了发布但页面还停在编辑页，可能被校验拦住了', url: after?.href, pageText: pageText.slice(0, 220) }
    }

    return {
      ok: true,
      mode: wantPublish ? 'published' : 'draft',
      verified: wantPublish ? done : true,
      file,
      title,
      url: after?.href,
      pageText: pageText.slice(0, 160),
    }
  } catch (error) {
    return { ok: false, error: String(error?.message || error) }
  } finally {
    try { await page.close() } catch { /* 忽略 */ }
  }
}
