// 从零安装的模拟：按用户第一次装的顺序走一遍，把卡住的地方列出来
//
// 跑法：node test/install-sim.mjs
// 它做四件事：
//   1. 在临时目录装包（模拟 pnpm add tgz）
//   2. 在"没有抖音引擎"的情况下跑补丁器，看它怎么说话
//   3. 在"有引擎"的情况下跑补丁器，看有没有真的补上
//   4. 起一个假接口，让插件跑一轮，看它能不能发文字/发图

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import http from 'node:http'

const ROOT = process.env.TEMP || '.'
const SIM = join(ROOT, 'douyin-mind-install-sim')
const problems = []
const note = (m) => console.log('·', m)

function sh(cmd, args, opts = {}) {
  try {
    return { ok: true, out: execFileSync(cmd, args, { encoding: 'utf8', stdio: 'pipe', shell: /\.(cmd|bat)$/i.test(cmd), ...opts }) }
  } catch (error) {
    return { ok: false, out: String(error?.stdout || ''), err: String(error?.stderr || error?.message || '') }
  }
}

// 1) 装包
note('清空并新建模拟目录')
rmSync(SIM, { recursive: true, force: true })
mkdirSync(SIM, { recursive: true })
const PM = process.env.SIM_PM || 'npm'
sh(PM, PM.includes('pnpm') ? ['init'] : ['init', '-y'], { cwd: SIM })
const tgz = process.argv[2] || join(process.cwd(), 'dsh-douyin-mind-0.1.0.tgz')
const add = sh(PM, PM.includes('pnpm') ? ['add', tgz] : ['install', tgz, '--no-audit', '--no-fund'], { cwd: SIM })
if (!add.ok) problems.push('npm install 装不上：' + add.err.slice(0, 200))
else note('装包成功')

const pkgDir = join(SIM, 'node_modules', 'dsh-douyin-mind')
if (!existsSync(pkgDir)) problems.push('装完找不到 node_modules/dsh-douyin-mind')
const stickers = join(pkgDir, 'assets', 'stickers')
const stickerCount = existsSync(stickers) ? readdirSync(stickers).length : 0
note('自带表情数量：' + stickerCount)
if (!stickerCount) problems.push('包里没有自带表情')

// 2) 没有引擎时补丁器怎么说话
const noEngine = sh(process.execPath, [join(pkgDir, 'patcher', 'apply.mjs'), '--check'], {
  env: { ...process.env, DOUYIN_SCROLL_DIR: join(SIM, 'no-such-engine') },
})
if (!noEngine.out.includes('没找到')) problems.push('没装引擎时补丁器的提示不清楚：' + noEngine.out.slice(0, 120))
else note('没装引擎时提示清楚：会说找不到目录')

// 3) 有引擎时补丁器（这里只看它能不能跑，不动真实安装）
const realEngine = join(process.env.USERPROFILE || '', '.dsh', 'profiles', 'desktop', 'node_modules', 'dsh-douyin-scroll')
if (existsSync(realEngine)) {
  const patched = sh(process.execPath, [join(pkgDir, 'patcher', 'apply.mjs'), '--check'])
  if (!patched.out.includes('"ok": true')) problems.push('有引擎时补丁器检查失败：' + patched.out.slice(0, 200))
  else note('有引擎时补丁器正常（幂等，已应用的会跳过）')
} else {
  note('本机没有 dsh-douyin-scroll，跳过补丁实跑')
}

// 4) 假接口跑一轮
const sent = []
const server = http.createServer((req, res) => {
  const path = String(req.url || '').split('?')[0]
  const json = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)) }
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    const data = body ? JSON.parse(body) : {}
    if (path.endsWith('/config')) return json({ ok: true, config: { dmToId: 'P', dmTo: '测试', chatWatch: false } })
    if (path.endsWith('/chat/read')) return json({ ok: true, messages: [{ from: 'them', kind: 'text', text: '在吗' }] })
    if (path.endsWith('/chat/send')) { sent.push(data.image ? 'image' : 'text'); return json({ ok: true, sent: true }) }
    if (path.endsWith('/inbox')) return json({ ok: true, at: [], replies: [] })
    return json({ ok: true })
  })
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const port = server.address().port

const ctx = {
  logger: { info: () => {}, warn: (m) => { if (!/体检/.test(m)) problems.push('插件告警：' + m) } },
  get: (n) => (n === 'aurabot' ? { think: async () => '收到啦 <sticker:委屈>', use: () => null, on: () => () => {}, hub: {} } : null),
  on: () => {},
}
const mod = await import('file:///' + join(pkgDir, 'index.js').replace(/\\/g, '/'))
mod.apply(ctx, { enabled: true, pollSec: 2, cooldownSec: 0, proactive: false, commentEnabled: false, port, stickerDir: join(SIM, 'stickers') })
await new Promise((r) => setTimeout(r, 8000))
server.close()

note('模拟一轮的结果：' + JSON.stringify(sent))
if (!sent.includes('text')) problems.push('模拟里连文字都没发出去')

console.log('\n=== 跑不通 / 需要注意的地方 ===')
if (!problems.length) console.log('（没发现）')
for (const p of problems) console.log('· ' + p)
process.exit(0)
