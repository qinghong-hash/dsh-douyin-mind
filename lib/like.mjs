// 真浏览器点个赞：打开视频页 → 点 data-e2e="video-player-digg" → 用 class 变化确认
//
// 用 dsh-douyin-scroll 自带的无头 Chrome（后台跑，桌面不弹窗）。
// 实测：抖音点赞后按钮的 class 会多一个状态类，所以「class 变了」就是点上了。

const CHROME = 'file:///C:/Users/1/.dsh/profiles/desktop/node_modules/dsh-douyin-scroll/lib/chrome.mjs'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const readDigg = `(() => {
  const el = document.querySelector('[data-e2e="video-player-digg"]')
  if (!el) return { found: false }
  const cls = String(el.className || '')
  const text = (el.innerText || el.textContent || '').trim().slice(0, 12)
  // 已经点过的：class 里会带状态类（不同版本名字不一样，这里做一个宽松判断）
  const liked = /active|liked|selected|checked|Fw5w6T_O/i.test(cls)
  return { found: true, cls, text, liked }
})()`

export async function likeVideo({ awemeId, url, log = () => {} }) {
  const pageUrl = String(url || (awemeId ? `https://www.douyin.com/video/${awemeId}` : ''))
  if (!pageUrl) return { ok: false, error: '没有视频地址' }

  const { openPage } = await import(CHROME)
  const page = await openPage({ url: pageUrl, isolated: true })
  try {
    await page.send('Page.navigate', { url: pageUrl })
    await sleep(7000)

    let before = await page.ev(readDigg)
    for (let i = 0; i < 4 && (!before || !before.found); i++) {
      await sleep(2500)
      before = await page.ev(readDigg)
    }
    if (!before || !before.found) return { ok: false, error: '页面上没找到点赞按钮', url: pageUrl }
    if (before.liked) {
      log('这条已经点过赞了')
      return { ok: true, already: true, url: pageUrl }
    }

    const clicked = await page.ev(`(() => {
      const el = document.querySelector('[data-e2e="video-player-digg"]')
      if (!el) return { ok: false }
      el.click()
      return { ok: true }
    })()`)
    await sleep(2500)

    let after = await page.ev(readDigg)
    const changed = Boolean(after && after.found && before && before.found
      && String(after.cls || '') !== String(before.cls || ''))

    return {
      ok: clicked?.ok === true && changed,
      verified: changed,
      before: { cls: before.cls, text: before.text },
      after: after ? { cls: after.cls, text: after.text } : null,
      url: pageUrl,
      ...(changed ? {} : { error: '点了但按钮状态没变（可能没登录，或者前端结构变了）' }),
    }
  } catch (error) {
    return { ok: false, error: String(error?.message || error) }
  } finally {
    try { await page.close() } catch { /* 忽略 */ }
  }
}
