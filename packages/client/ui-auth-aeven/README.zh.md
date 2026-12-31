---
description: "AVN web 客户端的 Aeven 登录、注册、OAuth 结果与命名界面，以及 boot kernel 在插件图存在之前调用的会话恢复、bearer 刷新与已认证传输辅助函数。"
kind: "package-library"
---

# @aeven/client-ui-auth-aeven

[English](README.md) | 中文

## 概述

`avn-client-ui-auth-aeven` 为 AVN web 壳提供 Aeven 认证界面：它恢复既有的 Aeven 会话，在没有会话时展示登录、注册与 OAuth 结果界面，对 Aeven 尚未持有名字的读者询问该如何称呼，并在之后把 Aeven bearer 附加到每次 AVN RPC 调用上。web boot kernel 在任何插件运行之前直接调用它，因此读者要么到达已认证的应用，要么到达登录界面，绝不会停在半启动状态。在 Aeven 客户端中开始的会话在此可被理解，反之亦然，因为两者使用相同的存储键与相同的 `appBearers` 结构。本包中没有任何面向模型的内容。

新用户设置姓名后直接进入应用；双重验证在账号设置中开启。已启用双重验证的账号在密码或社交登录后需要输入身份验证器验证码或恢复码。待完成的登录挑战仅保存在内存中，五分钟后过期。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与推迟事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时使用它

这是一个库而非插件：认证 gate 在插件图存在之前运行，因此它的代码无法经由投递插件的模块系统抵达。它被静态链接进 [`avn-client-web`](../web/README.zh.md)，那是它唯一的调用方。当你要改动 web 壳的启动序列时使用它；仅需知道谁已登录的功能应改为读取已声明的读者，而不是导入本包，因为插件 bundle 无法触及它。

### 入口点

boot kernel 以会话恢复为闸门，在无人登录时把容器交给界面：

```text
import { restoreSession, mountAuthScreen, requireSignIn, installAuthenticatedTransport } from '@aeven/client-ui-auth-aeven'

const result = await restoreSession()
if (result.state === 'authenticated') installAuthenticatedTransport()
else if (result.state === 'unnamed') mountNameScreen(container, location.pathname)
else if (result.state === 'unauthenticated') { requireSignIn(location.pathname); mountAuthScreen(container, location.pathname) }
```

`restoreSession` 回答 `authenticated`、`unnamed`、`unauthenticated` 或 `disabled`。`unnamed` 表示会话已恢复，但其 profile 中没有任何已选择的名字：命名界面占据页面，直到读者给出名字，由 API 记录在该账号上。`disabled` 表示所服务的页面中未配置 Aeven API，此时壳的启动与不存在任何 authority 时相同。成功会把读者声明在页面上，插件 bundle 随后据此读取。该读者也携带账户自身的图片操作：`setImage` 以 multipart 把读者选择的文件发送到 `/upload-avatar`，并以存储后的图片重新声明读者；`removeImage` 通过 `/delete-avatar` 清除它，并重新声明一个没有图片的读者。两者都携带 bearer，且图片记录在账号上，因此下次加载与其它客户端都会绘制它。

Aeven 无法抵达时，`restoreSession` 会用它所保留的最近一份 profile 回答 `authenticated`，而不是把读者登出。Host 用自己持有的签名密钥副本来校验有效期一年的 refresh cookie，因此在 Aeven 不可用期间仍能识别读者，应用也能继续抵达读者自行配置的模型与 OAuth 提供方。只有 Aeven 明确拒绝该凭据，或读者登出，才会结束会话。

### 界面成功后做什么

界面通过离开认证界面来报告成功，而 boot gate 等待的正是这一点：它在读者已经身处的文档中启动应用，因此登录完成的读者不会被送进一次文档加载。例外是已经运行过应用的文档：它会在遮盖下重新加载（[会话结束时](../web/README.zh.md#when-the-session-ends)）。目标路径是读者最初请求的那一条（包括其查询字符串），记在 `authReferrer` 中；命名界面以相同方式报告成功，先通过 `/set-display-name` 保存名字，随后 gate 重新读取 profile，而不是相信读者已经完成。

`/apps/authorize` 是在 Aeven 中制作的应用网站把读者带去用 Aeven 账号登录的页面（`mountAppAuthorizeScreen`、`isAppAuthorizeRoute`）。读者为该应用本身登录或注册，与浏览器登录 Aeven 所用的账号无关：`app-session.ts` 把这次登录保存在标签页的 `sessionStorage` 中，其请求不带 cookie，页面返回应用时它就结束，因此浏览器的 Aeven 会话既不被使用也不被改变。读者登录后，gate 用此页面代替应用挂载。它从查询字符串读取 OAuth 2.0 请求，通过 `/api/app-sign-in/describe` 确认返回地址属于该应用，并在第一次时询问一次，说明应用名称以及应用会获得读者的名字和电子邮件；已经同意过的读者直接返回应用。继续会向 `/api/app-sign-in/authorize` 提交，并带着授权码和 `state` 前往返回地址；取消则带着 `error=access_denied` 离开。API 拒绝的请求显示一条提示，绝不前往其返回地址。`provider=google`、`x` 或 `apple` 指明读者在应用里按下的按钮：读者无需再按一次就前往该提供方（Google 会显示账号选择界面），每个 `state` 只有一次，因此从提供方退回时会显示所有登录方式（`takeAppProvider`）。采用 `window` 提供方流程的部署没有标签页自己的登录，使用浏览器的会话。

提供方登录遵循部署所声明的形式（[`oauthFlow`](../../identity/user-aeven/README.zh.md#provider-sign-in-flow)）。在 `redirect` 下，本文档前往提供方，提供方把它送回 `/oauth-result`，交换在那里进行。在 `window` 下，由一个独立窗口抵达提供方，在该窗口的落地点完成交换后关闭；本文档保持读者请求的页面不变，并通过读取会话把它接过来，因此应用的文档没有任何变化。网关把它的遮罩借给登录界面（`mountAuthScreen` 的 `cover`），从按下起即显示。被按下的提供方按钮显示进度，再次点击任一提供方即重新开始。未完成就返回的读者，在本文档失去焦点后又持续获得焦点 0.75 秒，或从未失去焦点达五秒时，会看到恢复原样、没有进行中提供方的表单；之后在另一个窗口完成登录仍会让其登录。在其他窗口完成的登录以 `elsewhere` 解析 `authenticated`，网关随后不经淡入直接显示遮罩。自行运行提供方登录的外壳（如在默认浏览器中登录的桌面应用）在会话建立后于 `window` 上派发 `aeven:provider-signed-in`，让本文档立即读取会话；登录未产生会话而结束时派发 `aeven:provider-sign-in-ended`，同样让表单恢复原样。在这样的外壳下，本文档等待期间不读取会话，只跟随这些报告。

在 `redirect` 下，X 以交接方式开始。在手机上，X 应用会接管 x.com，并在它偏好的浏览器里完成登录，而那个浏览器不持有本浏览器的会话；本文档则停留在原处。因此开始请求带上 `app=web` 以及按下按钮时生成的验证串的 SHA-256，本文档每秒向 Aeven 服务器的 `/oauth/desktop/claim` 询问一次，最多十分钟。X 应用在别处完成的登录会存放在那里留给本文档，本文档像处理重定向回来的登录一样经 `/oauth-result` 完成它；另一个浏览器停在服务器的已登录页面。提供方应用在前台期间遮罩一直保持；未完成就回来的读者会像在 `window` 下一样拿回表单，页面每次重新可见时也会立即询问一次，因此已完成的登录通常会在此之前到达。在本浏览器内完成的登录照旧重定向，等待随文档一起结束。

iPhone 或 iPad 的主屏幕网页应用（`navigator.standalone`）对每个提供方、在两种流程下都采用同样的等待，并改以 `app=desktop` 开始。在那里，其他来源的页面会在一个浮层中打开，之后的每个页面都留在浮层里，因此重定向回来的登录会让浮层登录，而应用仍停在登录界面。使用 `app=desktop` 时，服务器会把每个完成的登录都存放给本文档，并让浮层停在其已登录页面，由读者关闭。

部署声明了 `passkeyOAuthUrl` 时，登录界面提供通行密钥按钮；在两种流程下，该按钮都像打开提供方一样打开 Aeven 网站上的这个页面。注册界面不提供它，因为通行密钥只能登录在设置 → 同步中注册过它的账户。界面挂载时生成一次性的 X25519 密钥对和验证串，保存在会话存储中，并给通行密钥页面传入 `#key=…&vault=…&salt=…`，使登录读者的同一次提示同时计算通行密钥的 PRF，并把结果密封到该密钥后存放。已发布读者的 `takePasskeyUnlock` 把这对密钥交给设置 → 同步插件一次，插件用它解锁账户的同步数据；Web Crypto 不支持 X25519 的浏览器登录时不带该片段。片段在挂载时生成，因为 `window` 流程必须在按下按钮的过程中打开窗口。

### 从邀请登录

未登录的读者打开邀请邮件中的链接 `/invite/<offer id>` 时，登录界面会带上该邀请。`loadSignInInvitation` 在首次绘制前无需会话即可从 `/api/invitations/<offer id>` 读取邀请；随后，登录方式列表和邮箱步骤显示邀请人的头像或首字母、谁邀请读者加入什么，以及受邀地址，邮箱输入框也会预先填入该地址。没有账户的地址从注册开始。该链接会保留为登录后返回的页面，因此以任何方式登录后账户都会加入，读者进入后 `settleInvitationReturn` 会将其忘记。已被回复、已撤回或四秒内未读到的邀请只显示普通界面。已发布的读者对象带有用于读取邀请的 `invitation`，以及补全其他账户头像存储路径的 `pictureUrl`。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

本节讲该界面如何组装；可观察行为见[使用本包](#use-this-package)。

### 移植的界面配上外部供给的服务层

这些界面按原样从 Aeven 客户端移植过来，因此它们所依赖的 service 对象由此处的若干小型本地模块组装，而不是从标记中改写掉。这让两个客户端的登录行为保持一致，并把移植限制在一道 seam 上。React 仅为此目的被提前引入，因为这些界面必须先于通常提供 React 的 UI renderer 出现在屏幕上。

### 黑色半边上的徽记

界面的深色那一列带着 Aeven 官网自己的徽记与动效：`MarkBackdrop` 把官网的图层树渲染进 `.graphics-container`，并以相同数值让它动起来，因此两个界面看起来一致。入场与呼吸是 CSS 动画，浏览器运行它们时不重绘模糊图层；GSAP 只移动跟随指针的那点光。手机应用用自己的模块替换它（`mobile/src/native/MarkBackdrop.tsx`），在宽于 1024 点时画在表单旁边。样式写在 vendored 样式表里，限定在 auth 视图的选择器链下，任何规则都到不了页头自己的 `.auth-mark`。要求减少动效的读者看到的是静止的画面，没有任何东西在运行。数值来自官网，因此那边的动效改动要在这里同步。

### 页头的品牌链接与语言

部署声明了 `brandUrl` 时，页头的徽记会链接到该页面，例如托管应用上的 Aeven 官网；未声明时徽记不是链接。页头另一端有一个竖排省略号按钮，它的弹出层沿用账户菜单自己的标记与卡片。在 Android 和 iOS 上且不在已安装应用内时，它提供“安装应用”，另有“语言”，后者打开账户菜单所用的 ui-primitives 语言列表（像界面弹窗一样在首次使用时加载），以各语言自己的名称列出 English、中文 和 Español。选择保存在本浏览器存储的 `aeven.auth.locale` 下，只在这些界面上优先于浏览器语言；登录后的应用自行决定其语言。在宽屏的黑色面板上，该按钮是白色圆形配黑色图标；在表单占满整个宽度时（1024px 及以下），它与徽记一样是黑色圆形配白色图标。

### 安装到主屏幕

`services/install.ts` 在 Android 和 iOS 上从启动内核加载本包的那一刻起捕获 Chromium 的 `beforeinstallprompt`，并留给“安装”项使用；在其他设备上，该事件留给浏览器自己的安装界面。页头菜单显示该项，账户菜单则通过已发布读者的 `installOffer`/`installApp` 显示。在 Android 上，该项打开浏览器的安装对话框。iOS 不提供安装 API，因此在 iOS 上，以及在从未触发该事件的 Android 浏览器上，该项显示该平台的手动步骤：iOS 上是“分享”再“添加到主屏幕”，Android 上是浏览器菜单里的“安装应用”或“添加到主屏幕”。不在手机上，或已在安装后的应用内（`display-mode` 为 standalone、fullscreen 或 minimal-ui，或 iOS 的 `navigator.standalone`）时，不显示该项。

### 读回密码

`type="password"` 的输入框带一个可见性开关：Lucide 的 `eye` 与 `eye-off` 放在一个按钮里，在 `password` 与 `text` 之间切换，焦点留在输入框，标签取自词典（`field.showPassword` / `field.hidePassword`）。

### 两种凭据，两种传输

refresh token 是此处无法读取的 httpOnly cookie；由 API 把它换成新的 access token。每次已认证调用都经过 `currentBearer`，当持有的 token 未过期且指向正确用户时直接返回它，否则刷新。HTTP 以 `Authorization` 出示 bearer。浏览器无法在 WebSocket 升级上设置 header，因此 Remote stream socket 通过 `socketCredential` 钩子提供同一个 bearer；页面不持有 bearer 时该钩子会拒绝，而不是让 socket 回退到可能已被其他标签页替换的 refresh cookie。两者都通过 connection 插件本就读取的传输钩子安装，而不是让该插件了解 Aeven。

### 串行化的刷新

API 每次交换都会轮换 refresh token，拒绝被替换的旧 token，并在拒绝时清除两个 cookie。因此两次出示同一 cookie 的交换会结束会话。同一标签页内的调用方共享一次进行中的续期，同一 origin 各标签页之间的续期在 `aeven-session-refresh` Web Lock 下运行；持锁后会重新读取已存储的 token，从而采用另一个标签页刚完成的续期。纯 HTTP 部署没有 Web Locks，只在每个标签页内部串行化。

### 启动后的会话生命周期

`installAuthenticatedTransport` 还会在 access token 过期前不久续期，并在页面重新可见或网络恢复时再次续期；每次续期都会轮换有效期一年的 refresh token，因此打开的页面保持登录。Host 返回 401 时会续期 bearer 并重试该调用一次。当 API 以 400 或 401 拒绝续期，或另一个标签页的登出移除了已存储的 bearer 时，页面丢弃持有的 bearer，并通过 `onSessionEnded` 告知拥有该页面的那一方——也就是 boot kernel：它 dispose 客户端插件树并再次运行 gate，于是读者在**当前这份文档**里回到登录界面，而不是被送进新的一份。第二次安装传输时，会替换此前的 watcher 而不是叠加。传输失败或 5xx 不影响会话，稍后重试。在页面上发起的登出（`signOut`）会在请求 API 之前先让页面脱离会话：此后该文档不再续期 bearer、不再获取 `aeven-session-refresh` 锁，也不再运行 gate，因为调用方会自己加载下一份文档，而在加载期间持有该锁的续期会让新文档的 gate 一直等待这把锁。 `pageIsLeaving()` 告诉嵌入的外壳：文档已离开它的会话，即从这里的登出到下一次门禁运行之间；不靠浏览器绘制客户端的外壳用它在浏览器会重新加载页面的地方重新加载客户端。

Aeven 无法抵达期间，access token 会过期而没有续期能替换它，因此调用会在不带 `Authorization` header 的情况下发出，Host 仅凭 refresh cookie 完成认证。请求会继续成功，Aeven 恢复后的第一次续期就会恢复 bearer。在此期间重连的 Remote stream socket 会等待续期，因为单凭 cookie 无法证明它属于本页面的账号。

### 保留的 profile

每份 `/get-profile` 回答都保存在 `aevenProfile` 下，无法抵达 Aeven 的启动会据此恢复读者，因此账户菜单会显示读者的姓名与头像，而不是一个无名用户。读者选择的名字会写回该保留条目，因此下次加载不会再询问。登出会连同 bearer 一起丢弃它；无法解析的条目，或未指明任何人的条目，都按不存在处理，读者需要登录。

### 提前发出的请求

页面的 HTML 以内联脚本携带 [`src/client/early-requests.ts`](src/client/early-requests.ts)，它在应用代码加载完成之前运行。当浏览器持有一个客户端无需续期即可发送的 bearer 时，该脚本会重发该账户上次访问开头的读取请求，并把这些请求留在 `window.__AVN_EARLY__` 上。`installAuthenticatedTransport(earlyReads)` 把它们的回答作为 `early` transport hook 提供给连接，前提是这些请求以页面恢复的账户、凭页面持有的 bearer 发出；端点与 payload 相同的调用会直接取用该回答，而不再发送请求。被拒绝、失败或未匹配的提前请求，其调用照常发送。页面绘制出首批数据后，启动流程即关闭该 hook。

两次访问之间只保留请求，按账户 id 存于 `aevenEarlyReads`：端点、payload，以及依赖页面地址的读取所对应的路径。不保存任何回答，因此页面绘制的一切都是 Host 在本次加载中的回答。脚本只发送页面构建交给它的列表中的端点，并且在标签页为某个 app 登录读者期间不发送任何请求。登出会丢弃该账户保留的读取请求。

在 Aeven Web 的 service worker 控制页面时，同样的读取请求在页面被请求时就发出，早于其文档到达。[`src/client/early-worker.ts`](src/client/early-worker.ts) 在每次访问绘制出首批数据后、以及每次 bearer 续期后，把保留的读取请求连同 bearer 及其可发送的截止时间，以可直接发送的形式交给 worker；worker 把它们存在自己的 cache storage 中，并在页面告知另一个账户或登出时丢弃。内联脚本用 `x-aeven-early` 头标记自己的请求；当路径、头与 body 都相同时，worker 用它为该页面发出的那个请求来回答被标记的请求，并换成脚本的请求 id。没有 service worker 的浏览器、持有另一个 bearer 的 worker，或早于 worker 时限的回答，都让脚本的请求自己到达 Host。

### 跟随页面自身的 loopback 主机

当配置的 origin 与页面都是 loopback 时，配置的 `localhost` origin 会被改写为页面自身的主机名。对浏览器而言 `localhost` 与 `127.0.0.1` 是不同站点，因此 API 在其中一个下设置的 cookie 绝不会在另一个下被送回。配置为非 loopback 的主机是部署的刻意选择，不作改动。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | gate：`restoreSession`、`requireSignIn` 与 `installAuthenticatedTransport` |
| [`src/client/auth/mount.tsx`](src/client/auth/mount.tsx) | 挂载界面、跟随界面内导航，以及成功后的交接 |
| [`src/client/auth/com/MarkBackdrop.tsx`](src/client/auth/com/MarkBackdrop.tsx) | 黑色半边的徽记：入场与呼吸用 CSS，跟随指针与自行游走用 GSAP |
| [`src/client/auth/com/Input.tsx`](src/client/auth/com/Input.tsx) | 移植的输入框，包括密码可见性开关 |
| [`src/client/auth/views/NameCheck.tsx`](src/client/auth/views/NameCheck.tsx) | 命名界面：问候语、名字输入与 Continue |
| [`src/client/auth/services/tokens.ts`](src/client/auth/services/tokens.ts) | 持有的 bearer、可用性检查与串行化的刷新交换 |
| [`src/client/auth/services/watch.ts`](src/client/auth/services/watch.ts) | 后台续期，以及会话结束时前往登录界面 |
| [`src/client/auth/services/errors.ts`](src/client/auth/services/errors.ts) | `AevenApiError` 与会话拒绝的判定 |
| [`src/client/auth/services/api.ts`](src/client/auth/services/api.ts) | 界面调用的 Aeven 认证路由 |
| [`src/client/auth/services/config.ts`](src/client/auth/services/config.ts) | 读取注入的端点以及跟随 loopback 的规则 |
| [`src/client/auth/services/reader.ts`](src/client/auth/services/reader.ts) | 把恢复的读者声明在页面上供插件 bundle 使用 |
| [`src/client/locales.ts`](src/client/locales.ts) | `auth.aeven` 字典，以及界面据以读取文案的浏览器语言查找 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

当仅有该界面还不够时阅读这些：调用它的壳、校验它所建立内容的 authority，以及展示结果的菜单。

- [avn-client-web](../web/README.zh.md)——在插件图之前以本库为闸门的 boot kernel。
- [avn-identity-user-aeven](../../identity/user-aeven/README.zh.md)——校验凭据并声明本库所读端点的 Host authority。
- [avn-client-ui-account-aeven](../ui-account-aeven/README.zh.md)——读取本库所声明读者的账户菜单。
- [client 组映射](../README.zh.md)——本包所属的浏览器家族。

-----

<a id="model-experience"></a>
## 模型体验

None, as the authentication surface is browser-side UI and transport wiring that registers nothing model-facing.

#### KV Cache effect

无；本包既不组装也不发送提供方请求。

## 已知限制与推迟事项

<a id="known-limitations-and-deferred-work"></a>

以下是该界面的当前约束，不是任务积压。

- **会话结束后再次登录需要一次文档加载**——一份文档只启动一次应用，因此只有第一次登录会就地继续。
- **该界面只能依据浏览器选择语言**——显式的 locale 偏好保存在 Host 用户设置中，只有已登录的读者才有，因此登录界面无法遵循它。若读者所选语言与浏览器语言不同，登录界面会以浏览器语言显示。
- **存储失败会降级为无会话页面**——隐私模式与被拦截的站点数据会让 bearer 存储不可读，这会表现为没有会话。页面仍可工作；读者重新登录即可。
- **同一时间只支持一个 Aeven 账号**——页面会话是模块级单例，与移植界面的预期一致。

<a id="dev-note"></a>

<a id="开发备注"></a>

### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>

**Runtime invariant:** No companion is published. The library owns browser-local session state with no independently observable relationship; restore, refresh, and route matching are covered by the package's own tests.
