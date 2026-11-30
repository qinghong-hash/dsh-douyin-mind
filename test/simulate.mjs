// 模拟测试：不碰真抖音，用一个假接口把插件整条链路跑一遍
//
// 跑法：node test/simulate.mjs
// 它会在本地起一个假服务，假装是 dsh-douyin-scroll 的接口，
// 让插件以为"收到一条私信"，然后看它有没有：想话 → 发表情 → 发文字 → 记心跳。

import http from 'node:http'
import { pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const PLUGIN = join(HERE, '..', 'index.js')

// 别碰真环境：子维护器的状态/发送闸都写到这个临时目录里
process.env.DOUYIN_HOME = join(process.env.TEMP || '.', 'sim-douyin-home')
process.env.DOUYIN_SCROLL_DIR = process.env.DOUYIN_SCROLL_DIR || ''

const sent = []
const log = []
const commentLog = []

const server = http.createServer(async (req, res) => {
  const path = String(req.url || '').split('?')[0]
  const json = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)) }
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    const data = body ? JSON.parse(body) : {}
    log.push({ path, data })

    if (path === '/api/douyin-duty/config') return json({ ok: true, config: { dmToId: 'PEER', dmTo: '测试君', chatWatch: false } })
    if (path === '/api/douyin-duty/chat/read') {
      return json({
        ok: true,
        count: 1,
        messages: [{ from: 'them', kind: 'text', text: '在吗，今天好累', at: new Date().toISOString() }],
      })
    }
    if (path === '/api/douyin-duty/chat/send') {
      sent.push({ kind: data.image ? 'image' : 'text', text: data.text || '', image: data.image || '' })
      return json({ ok: true, sent: true })
    }
    // 评论：给一条「别人回了我」的，用来验证进楼链路
    if (path === '/api/douyin-duty/inbox') {
      return json({
        ok: true,
        at: [],
        replies: [{
          kind: '回复了我的评论', nickname: '路人甲', content: '这你也懂',
          aweme_id: '7000000000000000001', comment_id: '7000000000000000002',
          root_comment_id: '7000000000000000003', work_url: 'https://www.douyin.com/video/7000000000000000001',
          aweme_type: 0,
        }],
      })
    }
    if (path === '/api/douyin-duty/comment/reply') {
      commentLog.push({ kind: 'reply', data })
      // 模拟「网页里翻不到那一行」——新逻辑下不该再退化成真 @
      return json({ ok: false, sent: false, error: '翻页后仍没有找到目标评论 7000000000000000002；未发送' })
    }
    if (path === '/api/douyin-duty/comment/mention') {
      commentLog.push({ kind: 'mention', data })
      sent.push({ kind: 'comment', text: data.text || '', mention: data.mention_name || '' })
      return json({ ok: true, sent: true })
    }
    return json({ ok: true })
  })
})

await new Promise((r) => server.listen(0, '127.0.0.1', r))
const port = server.address().port
console.log('假服务端口:', port)

// 假的 aurabot：她说一句带表情标记的话，验证「标记 → 真表情图」这条路
const stubAurabot = {
  async think({ prompt }) {
    if (/评论/.test(prompt)) return '懂的还挺多[捂脸]'
    return '在的在的 累了就歇会儿 ||| 想先来张表情垫垫场 <sticker:委屈>'
  },
  use: () => null,
  on: () => () => {},
  hub: {},
}

const ctx = {
  logger: { info: (m) => console.log('[info]', m), warn: (m) => console.log('[warn]', m) },
  get: (name) => (name === 'aurabot' ? stubAurabot : null),
  on: () => {},
}

const mod = await import(pathToFileURL(PLUGIN).href)
mod.apply(ctx, {
  enabled: true,
  peerId: 'PEER',
  peerName: '测试君',
  pollSec: 3,
  cooldownSec: 0,
  maxPerHour: 5,
  commentEnabled: true,
  commentPollSec: 5,
  mentionEnabled: false,
  proactive: false,
  stickerDir: join(process.env.TEMP || '.', 'sim-stickers'),
  imageEnabled: false,
  port,
})

console.log('等插件跑两轮…')
await new Promise((r) => setTimeout(r, 26000))

console.log('\n=== 结果 ===')
console.log('发出的东西：')
for (const s of sent) console.log('  ', JSON.stringify(s))
console.log('接口调用：')
for (const l of log) console.log('  ', l.path, l.data.text ? `(text=${l.data.text.slice(0, 20)})` : '')
console.log('\n判定：')
const hasText = sent.some((s) => s.kind === 'text')
const hasSticker = sent.some((s) => s.kind === 'image')
const hasSep = sent.some((s) => s.text.includes('|||'))
console.log('  发文字:', hasText ? 'OK' : '❌')
console.log('  发表情图:', hasSticker ? 'OK' : '（表情库没有对应图，跳过属正常）')
console.log('  竖线残留:', hasSep ? '❌ 还有 |||' : 'OK 已清掉')

// —— 评论进楼链路 ——
const triedReply = commentLog.filter((c) => c.kind === 'reply')
const triedMention = commentLog.filter((c) => c.kind === 'mention')
const passedTargetText = triedReply.some((c) => String(c.data.target_text || '').length > 0)
console.log('  评论进楼: 尝试 ' + triedReply.length + ' 次', triedReply.length ? 'OK' : '❌ 压根没试')
console.log('  带目标正文兜底:', passedTargetText ? 'OK' : '❌ 没传 target_text')
console.log('  翻不到时不再发真@:', triedMention.length === 0 ? 'OK' : '❌ 又发了 ' + triedMention.length + ' 条真 @')

server.close()
process.exit(0)
