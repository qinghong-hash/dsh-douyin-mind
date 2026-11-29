// dsh-douyin-mind 的补丁器：把「真 @」「发表情图」「视频标题/封面」「进楼翻页更深」这四个
// 已经跑通的能力，补进 dsh-douyin-scroll。
//
// 设计原则（跟小世界那个插件一个套路）：
//   · 每条规则都有唯一锚点；找不到锚点就跳过并说明，绝不乱改
//   · 已经补过的直接跳过（幂等），重复跑不会叠加
//   · 改之前备份成 <文件>.bak-douyin-mind
//   · 全部规则跑完做一次语法检查（node --check / py_compile），不过就回滚
//
// 用法：
//   node patcher/apply.mjs            执行补丁
//   node patcher/apply.mjs --dry      只看会改什么
//   node patcher/apply.mjs --check    只检查是否已应用

import { existsSync, readFileSync, writeFileSync, copyFileSync, unlinkSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const DRY = args.includes('--dry')
const CHECK_ONLY = args.includes('--check')

function findPluginDir() {
  const forced = String(process.env.DOUYIN_SCROLL_DIR || '').trim()
  if (forced) return existsSync(join(forced, 'package.json')) ? forced : ''
  const guesses = [
    join(process.env.USERPROFILE || '', '.dsh', 'profiles', 'desktop', 'node_modules', 'dsh-douyin-scroll'),
    join(process.env.HOME || '', '.dsh', 'profiles', 'desktop', 'node_modules', 'dsh-douyin-scroll'),
  ].filter(Boolean)
  for (const g of guesses) if (g && existsSync(join(g, 'package.json'))) return g
  return ''
}

const RULES = [
  {
    id: 'index.mention-route',
    file: 'index.js',
    desc: '加一条 /api/douyin-duty/comment/mention 路由（真 @ 用）',
    marker: "path === '/api/douyin-duty/comment/mention'",
    anchor: "    if (req.method === 'POST' && path === '/api/douyin-duty/comment/ai-reply') {",
    insert: `    // 追加：真 @（顶层评论），给外部调度用
    if (req.method === 'POST' && path === '/api/douyin-duty/comment/mention') {
      const body = await readBody(req)
      const result = await executeCommentReply({
        aweme_id: body?.aweme_id,
        text: body?.text,
        mode: 'ui',
        mention_name: body?.mention_name,
        confirm: body?.confirm === true,
      })
      return sendJson(res, 200, result)
    }

`,
    where: 'before',
  },
  {
    id: 'index.send-image',
    file: 'index.js',
    desc: 'chat/send 支持 image（发本地表情图）',
    marker: 'const image = String(body?.image || \'\').trim()',
    anchor: "      const argv = []\n      if (to) argv.push('--to', to)\n      if (toId) argv.push('--to-id', toId)\n      argv.push('--text', text)",
    replace: `      const image = String(body?.image || '').trim()
      const argv = []
      if (to) argv.push('--to', to)
      if (toId) argv.push('--to-id', toId)
      if (image) argv.push('--image', image)
      else argv.push('--text', text)`,
  },
  {
    id: 'index.send-image-guard',
    file: 'index.js',
    desc: '只发图片时不再报「正文是空的」',
    marker: "if (!text && !String(body?.image || '').trim())",
    anchor: "      const text = String(body?.text || '').trim()\n      if (!text) return sendJson(res, 200, { ok: false, error: '正文是空的' })",
    replace: "      const text = String(body?.text || '').trim()\n      if (!text && !String(body?.image || '').trim()) return sendJson(res, 200, { ok: false, error: '正文是空的' })",
  },
  {
    id: 'imhttp.card-extra',
    file: 'tools/im-http.py',
    desc: '分享卡片带出 item_id 和封面地址（用来认视频标题/封面）',
    marker: 'out["item_id"] = str(',
    anchor: '    if not text:\n        return {"text": "", "kind": "unsupported"} if include_nontext else None\n    return {"text": text[:200], "kind": kind}',
    replace: `    if not text:
        return {"text": "", "kind": "unsupported"} if include_nontext else None
    out = {"text": text[:200], "kind": kind}
    try:
        if kind == "card":
            _c = json.loads(content_raw)
            if _c.get("itemId"):
                out["item_id"] = str(_c.get("itemId"))
            _cover = _c.get("cover_url") or _c.get("content_thumb") or ""
            if isinstance(_cover, dict):
                _cover = (_cover.get("url_list") or [""])[0]
            if _cover:
                out["cover"] = str(_cover)[:400]
    except Exception:
        pass
    return out`,
  },
  {
    id: 'publish-ui.scroll-depth',
    file: 'lib/comment-publish-ui.mjs',
    desc: '进楼回复时翻页更深（16 次 → 34 次，滚动 700 → 900）',
    marker: 'attempt < 34',
    anchor: '  for (let attempt = 0; attempt < 16; attempt++) {',
    replace: '  for (let attempt = 0; attempt < 34; attempt++) {',
    extra: [
      {
        anchor: "await c.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...result.scroll, deltaX: 0, deltaY: 700 })",
        replace: "await c.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...result.scroll, deltaX: 0, deltaY: 900 })",
      },
    ],
  },
  {
    id: 'publish-ui.cap-70',
    file: 'lib/comment-publish-ui.mjs',
    desc: '最多翻到 70 条评论就停，别无限翻',
    marker: 'total_n',
    anchor: "    return {scroll:{x:Math.max(1,Math.min(innerWidth-2,r.x+r.width/2)),y:Math.min(innerHeight-100,Math.max(100,r.y+100))},visible_n:nodes.length};",
    replace: `    return {scroll:{x:Math.max(1,Math.min(innerWidth-2,r.x+r.width/2)),y:Math.min(innerHeight-100,Math.max(100,r.y+100))},visible_n:nodes.length,total_n:document.querySelectorAll('[data-e2e="comment-item"]').length};`,
    extra: [
      {
        anchor: '    if(result.visible_n===lastProbe?.visible_n)await scrollComments(c,-100)',
        replace: '    if (Number(result.total_n || 0) > 70) break\n    if(result.visible_n===lastProbe?.visible_n)await scrollComments(c,-100)',
      },
    ],
  },
]

function syntaxCheck(file, text) {
  try {
    if (file.endsWith('.py')) {
      writeFileSync(file, text, 'utf8')
      const candidates = [process.env.PYTHON, 'python', 'python3', 'py'].filter(Boolean)
      let ok = false
      let lastError = ''
      for (const bin of candidates) {
        try {
          execFileSync(bin, ['-c', `import ast;ast.parse(open(r'${file}',encoding='utf-8').read())`], { stdio: 'pipe' })
          ok = true
          break
        } catch (error) {
          lastError = String(error?.message || error)
        }
      }
      // 本机压根没有 python：跳过语法检查但保留改动，并在报告里说明
      if (!ok && /ENOENT|not recognized|不是内部或外部命令/i.test(lastError)) {
        return 'no-python'
      }
      if (!ok) return lastError.slice(0, 300)
    } else {
      writeFileSync(file, text, 'utf8')
      execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' })
    }
    return ''
  } catch (error) {
    return String(error?.stderr || error?.message || error).slice(0, 400)
  }
}

const dir = findPluginDir()
if (!dir) {
  console.log(JSON.stringify({ ok: false, error: '没找到 dsh-douyin-scroll 的安装目录（可设 DOUYIN_SCROLL_DIR 指定）' }, null, 1))
  process.exit(1)
}

const report = { ok: true, dir, applied: [], skipped: [], failed: [], dry: DRY, check: CHECK_ONLY }
const originals = new Map()

for (const rule of RULES) {
  const file = join(dir, rule.file)
  if (!existsSync(file)) {
    report.skipped.push({ id: rule.id, reason: '文件不存在' })
    continue
  }
  const before = originals.get(file) ?? readFileSync(file, 'utf8')
  originals.set(file, before)

  if (before.includes(rule.marker)) {
    report.skipped.push({ id: rule.id, reason: '已应用' })
    continue
  }
  if (!before.includes(rule.anchor)) {
    report.failed.push({ id: rule.id, reason: '锚点没找到（插件可能改版了）' })
    continue
  }
  if (CHECK_ONLY || DRY) {
    report.applied.push({ id: rule.id, reason: DRY ? '会应用' : '待应用' })
    continue
  }
  let after = before.replace(rule.anchor, rule.replace ?? (rule.where === 'before' ? rule.insert + rule.anchor : rule.anchor + rule.insert))
  for (const extra of rule.extra || []) {
    if (after.includes(extra.replace)) continue
    if (!after.includes(extra.anchor)) continue
    after = after.replace(extra.anchor, extra.replace)
  }
  writeFileSync(file, after, 'utf8')
  const bad = syntaxCheck(file, after)
  if (bad === 'no-python') {
    copyFileSync(file, file + '.bak-douyin-mind')
    report.applied.push({ id: rule.id, note: '本机没有 python，跳过了 py 语法检查' })
    continue
  }
  if (bad) {
    writeFileSync(file, before, 'utf8')
    report.failed.push({ id: rule.id, reason: '改完语法检查不过，已回滚：' + bad })
    continue
  }
  copyFileSync(file, file + '.bak-douyin-mind')
  report.applied.push({ id: rule.id })
}

report.ok = report.failed.length === 0
console.log(JSON.stringify(report, null, 2))
