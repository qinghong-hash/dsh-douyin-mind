#!/usr/bin/env node
// 命令行发布工具（带配额、内容禁区、发布锁、发布后隔离）
//
// 用法：
//   node tools/publish-draft.mjs --file "C:\path\video.mp4" --title "标题"            # 只存草稿
//   node tools/publish-draft.mjs --file ... --title ... --publish                     # 真发出去（公开）
//
// 规矩（主人定的）：
//   · 公开；一天最多两条；违法违规/色情一律不发
//   · 发布期间拿发布锁，评论线让路
//   · 发布后 60 分钟内不回这条作品的评论（拿不到作品 ID 就整体暂停评论一小时）

import { homedir } from 'node:os'
import { join } from 'node:path'
import { publishDraft } from '../lib/publish.mjs'
import { createPublishGate } from '../lib/publish-gate.mjs'
import { createCommentChannel } from '../lib/comment-channel.mjs'

const argv = process.argv.slice(2)
const argOf = (k, d = '') => { const i = argv.indexOf(k); return i >= 0 ? (argv[i + 1] ?? '') : d }
const file = argOf('--file')
const title = argOf('--title')
const text = argOf('--text', title)
const publish = argv.includes('--publish')

const home = process.env.DOUYIN_HOME || join(homedir(), '.dsh', 'douyin-duty')
const log = (m) => process.stderr.write(`[publish] ${m}\n`)
const out = (o, code = 0) => { console.log(JSON.stringify(o, null, 1)); process.exit(code) }

if (!file) out({ ok: false, error: '缺 --file <本地视频路径>' }, 1)

const gate = createPublishGate({ home })
const channel = createCommentChannel({ home, engineDir: '', log: () => {}, warn: () => {} })

const verdict = gate.check({ title, text })
if (!verdict.ok) out({ ok: false, blocked: true, error: verdict.reason, quota: gate.status() }, 1)
log(`闸门通过：今天已用 ${verdict.today}/${verdict.limit}`)

let releasing = false
const release = () => { if (releasing) { channel.setPublishing(false); releasing = false } }

try {
  if (publish) { channel.setPublishing(true); releasing = true; log('拿了发布锁，评论线让路') }

  const r = await publishDraft({ file, title, publish, log })

  if (r.ok && publish) {
    const q = gate.bump()
    log(`已发布，今天第 ${q.count} 条`)

    // 尽量拿到刚发的作品 ID；拿不到就整体隔离（更保守）
    let id = ''
    try {
      const { newestWorkId } = await import('../lib/publish.mjs')
      if (typeof newestWorkId === 'function') id = await newestWorkId(log)
    } catch { /* 老版本没有这个函数就跳过 */ }
    if (id) { channel.quarantineWork(id); log(`隔离作品 ${id}，60 分钟内不回它的评论`) }
    else { channel.quarantineWork('*'); log('没拿到作品 ID，整体隔离 60 分钟（这期间不回任何评论）') }
  }

  release()
  out({ ...r, quota: gate.status() }, r.ok ? 0 : 1)
} catch (error) {
  release()
  out({ ok: false, error: String(error?.message || error) }, 1)
}
