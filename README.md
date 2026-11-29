# dsh-douyin-mind

让 AI 伴侣（Aurabot 里的「她」）活在你的抖音上。

**只包含已经跑通的能力。** 没跑通的（比如“她看你的图片/视频画面”）没有放进来。

---

## 它能做什么

| 能力 | 说明 | 状态 |
| --- | --- | --- |
| 私信自动接话 | 每 8 秒读一次私信，用她的人格回话，一句一句聊 | ✅ 已跑通 |
| 私信发表情包 | 她自己挑一张本地表情图发出去（`<sticker:情绪>` → 真图） | ✅ 已跑通 |
| 评论回复 | 先试“进楼回复”，翻不到就回到她那楼，再不行用真 @ 兜底 | ✅ 已跑通 |
| 视频下 @ 你 | 从最近挑中的视频里选一条，@ 你并说一句自己的感受 | ✅ 已跑通 |
| 给视频点赞 | 真浏览器点 `data-e2e="video-player-digg"`，用 class 变化确认 | ✅ 已跑通 |
| 主动找你 | 每隔 2.5~5 小时随机主动发一条（凌晨 1~8 点不发） | ✅ 已跑通 |
| 频率衰减 | 你 2/4/8 小时没说话，查看频率按 2/4/8 倍变懒，永不停 | ✅ 已跑通 |
| 自动维护 | 母维护器盯三条线的心跳，堵了自动重置 | ✅ 已跑通 |

**不包含**：评论带平台表情、评论区发图、她看你发的图片/视频画面 —— 这些还没跑通，所以没放进来。

---

## 装它之前要有两样东西

1. **dsh-douyin-scroll**（抖音引擎，负责登录、读私信、发评论、点赞）
2. **Aurabot**（提供她的人格和记忆）

本插件依赖 dsh-douyin-scroll 提供的本地接口，并需要给它打几个小补丁（补丁器会自动做，见下）。

---

## 安装

```bash
dsh plugin add dsh-douyin-mind
```

装完**先跑一次补丁器**（给抖音引擎补四个已跑通的能力）：

```bash
node node_modules/dsh-douyin-mind/patcher/apply.mjs
```

补丁器特点：

- 每条补丁都有唯一锚点，锚点对不上就跳过并说明，**不会乱改**
- 已经补过的自动跳过（幂等），重复跑不会叠
- 改之前备份成 `<文件>.bak-douyin-mind`
- 全部改完做语法检查（`node --check` / Python `ast.parse`），不过就**自动回滚**

看状态：

```bash
node node_modules/dsh-douyin-mind/patcher/apply.mjs --check
```

抖音引擎升级后补丁会被覆盖，重跑一次这个命令就行。

---

## 配置

`cordis.patch.yml` 里：

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | true | 总开关 |
| `peerId` / `peerName` | 空 | 跟谁聊；留空自动读抖音插件里的 `dmToId` / `dmTo` |
| `pollSec` | 8 | 私信多久读一次 |
| `cooldownSec` | 25 | 两次回复最小间隔 |
| `maxPerHour` | 20 | 每小时最多回几条私信 |
| `commentEnabled` | true | 评论回复开关 |
| `commentPollSec` | 30 | 评论多久看一次 |
| `priorityGapSec` | 20 | 叫你的人（@ 你、点你名）最短间隔 |
| `slowGapSec` | 120 | 陌生人评论最短间隔 |
| `commentMaxPerHour` | 6 | 每小时最多回几条评论 |
| `mentionEnabled` | true | 会不会在视频下 @ 你 |
| `mentionEveryMin` | 180 | 两次 @ 之间至少多少分钟 |
| `proactive` | true | 会不会主动找你 |
| `proactiveMinMin` / `proactiveMaxMin` | 150 / 300 | 主动间隔（分钟） |
| `quietFrom` / `quietTo` | 1 / 8 | 这个时间段不主动找你 |
| `stickerDir` | 空 | 表情包目录；留空默认 `D:\Dsh GO\抖音表情包库` |
| `imageEnabled` | **false** | 让她看图（**未跑通，别开**，开了会把会话卡死） |
| `port` | 0 | DSH 网页端口，0 = 自动探测 |

---

## 表情包

把图片（jpg/png/gif/webp）丢进 `stickerDir` 就行，她按情绪自己挑，**加完不用重启**。

文件名最好带情绪拼音，认得更准，例如：

```
weiqu.jpg   shengqi.jpg   haixiu.jpg   kaixin.jpg   wuyu.jpg   wenhao.jpg
ganfan.jpg  wanjian.jpg   shuijiao.jpg zaoshanghao.jpg
```

认不出的会回落到随机挑。她说话里带 `<sticker:委屈>` 时，就会发这一张出去。

---

## 自动维护（母维护器 + 子线）

| 线 | 多久没动静算堵 | 修复动作 |
| --- | --- | --- |
| 私信 | 4 分钟 | 强制释放忙锁 |
| 评论 | 7 分钟 | 重置评论线 |
| 浏览器 | 15 分钟 | 清掉后台浏览器，下次自动重开 |

维护器自己也会被维护：发现自检间隔异常（定时器被卡住）就重建定时器。

另外两处保险：

- 她那边"想一句话"最多等 **90 秒**，超时直接放弃这一轮
- 万一某轮卡死超过 **3 分钟**，强制放行，继续处理下一条

---

## 已知边界

- **评论区不能发图**，抖音限制；自定义表情包只能发私信
- **她看不到你发的图片/视频画面**（这条还在修，所以默认关着）
- 抖音前端改版后，点赞/进楼这些走页面的功能可能要重新对选择器
- 会自己发消息，**没有二次确认**——这是设计如此，嫌吵就把 `enabled` 关掉

---

## 目录

```
index.js              主逻辑（三条线 + 维护器）
lib/guard.mjs         母维护器
lib/like.mjs          点赞（真浏览器）
lib/video.mjs         视频抽帧（未启用，留给以后）
patcher/apply.mjs     给 dsh-douyin-scroll 打补丁
```

---

MIT

---

## 表情库（自带初始表情，自动建库）

装好第一次启动就会做三件事：

1. **自动建表情库目录**：找 DSH 安装位置（比如 `E:\Dsh GO`），在旁边建 `抖音表情包库`
2. **自带 24 张初始表情填进去**：没装任何表情插件也能直接用
3. **装了 dsh-meme 就自动接入**：把它的表情库并进来（同名不覆盖），之后直接可调用

目录选择顺序：

1. 配置里的 `stickerDir`
2. 环境变量 `DOUYIN_STICKER_DIR`
3. DSH 安装根目录下的 `抖音表情包库`
4. 兜底 `~/.dsh/douyin-mind/stickers`

想加表情：把图片丢进那个目录就行，**不用重启**。文件名带情绪拼音认得更准：

```
weiqu  shengqi  haixiu  kaixin  wuyu  wenhao  ganfan  shuijiao
```

她说话里出现 `<sticker:委屈>`，就会从库里挑一张委屈表情，发到抖音私信。
---

## 启动时的体检

每次启动会自己查一遍，日志里逐行打勾或打叉：

```
体检 ✓ 系统：Windows
体检 ✓ Aurabot：已接入，她会说话
体检 ✓ dsh-douyin-scroll：已安装
体检 ✓ 表情库：E:\Dsh GO\抖音表情包库
体检 ✗ Python：没有（补丁照打，但跳过 .py 语法检查）
```

哪项 ✗ 就说明缺什么、会有什么影响，不用自己猜。