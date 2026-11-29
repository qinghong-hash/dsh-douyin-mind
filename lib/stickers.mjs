// 表情库：自己带一套初始表情；装好后自动建目录；如果本机装了 dsh-meme，就把它的表情也接进来
//
// 目录选择顺序：
//   1. 配置里写了 stickerDir 就用它
//   2. 环境变量 DOUYIN_STICKER_DIR
//   3. DSH 安装位置旁边的「抖音表情包库」
//   4. 兜底：<用户目录>/.dsh/douyin-mind/stickers

import { existsSync, mkdirSync, readdirSync, copyFileSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { homedir } from 'node:os'

const IMG = /\.(png|jpe?g|gif|webp)$/i

function dshRootGuess() {
  try {
    let dir = dirname(process.execPath)
    for (let i = 0; i < 12; i++) {
      const name = dir.split(/[\\/]/).pop() || ''
      // 优先找 DSH 的安装根目录（比如 E:\Dsh GO）
      if (/^dsh\s*go$/i.test(name)) return dir
      const up = dirname(dir)
      if (up === dir) break
      dir = up
    }
    // 退一步：找 DSH NEXT 这种目录，就用它的上一层
    dir = dirname(process.execPath)
    for (let i = 0; i < 12; i++) {
      const name = dir.split(/[\\/]/).pop() || ''
      if (/^dsh/i.test(name) && existsSync(join(dir, 'resources')) ) return dirname(dir)
      const up = dirname(dir)
      if (up === dir) break
      dir = up
    }
    return ''
  } catch {
    return ''
  }
}

export function resolveStickerDir(configured = '') {
  const own = String(configured || '').trim()
  if (own) return own
  const env = String(process.env.DOUYIN_STICKER_DIR || '').trim()
  if (env) return env
  const root = dshRootGuess()
  if (root) return join(root, '抖音表情包库')
  return join(homedir(), '.dsh', 'douyin-mind', 'stickers')
}

/** 本机装没装 dsh-meme、它的表情在哪 */
export function findMemeLib() {
  const guesses = [
    join(homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', 'dsh-meme', 'memes'),
    join(process.env.APPDATA || '', 'dsh', 'node_modules', 'dsh-meme', 'memes'),
  ]
  for (const g of guesses) if (g && existsSync(g)) return g
  return ''
}

function listImages(dir) {
  try {
    return readdirSync(dir).filter((n) => IMG.test(n))
  } catch {
    return []
  }
}

/** 把一个目录里的图片补进目标目录（不覆盖同名） */
function mergeInto(fromDir, toDir) {
  let added = 0
  for (const name of listImages(fromDir)) {
    const dst = join(toDir, name)
    if (existsSync(dst)) continue
    try {
      copyFileSync(join(fromDir, name), dst)
      added++
    } catch { /* 单个失败跳过 */ }
  }
  return added
}

/**
 * 准备表情库：
 *   · 目录不存在就建
 *   · 空库就用插件自带的初始表情填满
 *   · 装了 dsh-meme 且库里没有它的图，就把它们接进来
 */
export function prepareStickerLib({ configured = '', bundledDir = '', log = () => {}, warn = () => {} } = {}) {
  const dir = resolveStickerDir(configured)
  try {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  } catch (error) {
    warn(`建表情库目录失败：${error?.message || error}`)
    return { dir, seeded: 0, merged: 0, source: '' }
  }

  let seeded = 0
  const have = listImages(dir).length
  if (have === 0 && bundledDir && existsSync(bundledDir)) {
    seeded = mergeInto(bundledDir, dir)
    if (seeded) log(`表情库是空的，已用自带的 ${seeded} 张填上：${dir}`)
  }

  let merged = 0
  let source = ''
  const meme = findMemeLib()
  if (meme) {
    source = meme
    merged = mergeInto(meme, dir)
    if (merged) log(`检测到 dsh-meme，已把它的 ${merged} 张表情接进表情库`)
  }

  const total = listImages(dir).length
  log(`表情库就绪：${total} 张（${dir}）${merged ? '，本次从 dsh-meme 接进来 ' + merged + ' 张' : ''}`)
  return { dir, seeded, merged, source, total }
}

/** 按情绪/名字挑一张 */
const PINYIN = {
  开心: ['kaixin', 'deyi', 'bixin', 'haixing'],
  委屈: ['weiqu', 'buyao', 'kuku', 'qiurao'],
  生气: ['shengqi', 'nu'],
  害羞: ['haixiu', 'bixin'],
  无语: ['wuyu', 'hehe'],
  疑惑: ['yiwen', 'wenhao', 'wenti'],
  吃饭: ['ganfan', 'chifan'],
  早晚安: ['wanan', 'zaoan', 'zaoshanghao'],
  累: ['jiaban', 'tangping', 'shuijiao'],
}

export function pickStickerFrom(dir, name = '') {
  const files = listImages(dir)
  if (!files.length) return ''
  const key = String(name || '').trim()
  const want = []
  for (const [emotion, words] of Object.entries(PINYIN)) {
    if (key === emotion || key.includes(emotion)) want.push(...words)
  }
  for (const w of want) {
    const hit = files.find((f) => f.toLowerCase().includes(w))
    if (hit) return join(dir, hit)
  }
  if (key) {
    const direct = files.find((f) => f.toLowerCase().includes(key.toLowerCase()))
    if (direct) return join(dir, direct)
  }
  return ''
}
