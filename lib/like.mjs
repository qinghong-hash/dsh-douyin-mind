// 真浏览器给视频点赞
//
// 2026-12-01 改：网页版点赞按钮（data-e2e="video-player-digg"）在这套布局里是 0×0，
// 根本点不到（悬停、全屏都试过）。改成走页面自己的签名请求：
//   打开作品页 → 等 bdms 签名钩子就绪 → 在页面上下文里 POST commit/item/digg
// 页面签名是站点自己的 XHR 钩子加的，所以不需要自己算 a_bogus。

const CHROME = 'file:///C:/Users/1/.dsh/profiles/desktop/node_modules/dsh-douyin-scroll/lib/chrome.mjs'
const WORK = 'file:///C:/Users/1/.dsh/profiles/desktop/node_modules/dsh-douyin-scroll/lib/douyin-work.mjs'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function likeVideo({ awemeId, url, log = () => {} }) {
  const id = String(awemeId || '').replace(/\D/g, '')
  const pageUrl = String(url || (id ? `https://www.douyin.com/video/${id}` : ''))
  if (!id || !pageUrl) return { ok: false, error: '没有视频 ID' }

  const { openPage } = await import(CHROME)
  const { pageRequestSource } = await import(WORK)
  const page = await openPage({ url: pageUrl, isolated: true })
  try {
    await page.send('Page.navigate', { url: pageUrl })
    await sleep(6000)

    // 等页面的签名钩子就绪（没就绪就再等等，别急着发）
    let sdk = false
    for (let i = 0; i < 6 && !sdk; i++) {
      const r = await page.ev(`(() => ({ sdk: typeof window.bdms === 'object' && !XMLHttpRequest.prototype.open.toString().includes('[native code]') }))()`).catch(() => null)
      sdk = Boolean(r?.sdk)
      if (!sdk) await sleep(2000)
    }
    if (!sdk) return { ok: false, error: '页面签名没就绪（可能没登录或页面没加载完）', url: pageUrl }

    const api = '/aweme/v1/web/commit/item/digg/?device_platform=webapp&aid=6383&channel=channel_pc_web'
      + `&aweme_id=${id}&type=1`
    const res = await page.ev(`${pageRequestSource}('POST', ${JSON.stringify(api)}, '')`)
    let body = {}
    try { body = JSON.parse(String(res?.body || '{}')) } catch { /* 非 JSON */ }

    const ok = res?.status === 200 && body?.status_code === 0
    if (!ok) {
      return {
        ok: false, url: pageUrl, status: res?.status, status_code: body?.status_code ?? null,
        error: body?.status_msg || String(res?.body || '').slice(0, 160) || '点赞接口没返回成功',
      }
    }
    log(`点赞成功（is_digg=${body.is_digg}）`)
    return { ok: true, verified: true, url: pageUrl, is_digg: body.is_digg ?? null, status_code: body.status_code }
  } catch (error) {
    return { ok: false, error: String(error?.message || error) }
  } finally {
    try { await page.close() } catch { /* 忽略 */ }
  }
}
