# Agent Note：页面预览运行在自己的源上

Status: implemented

[English](2026-12-03-app-preview-on-its-own-origin.md) | 中文

## 问题

文件窗格渲染工作区 HTML 文件的方式，是把每个样式表、脚本、图片和模块内联进一个文档，再从 `blob:` 地址在一个只带 `allow-scripts` 沙箱的 iframe 中显示。这个 iframe 的源是不透明源（opaque origin）：页面没有 `localStorage`、cookie、service worker 或历史路由，其 `fetch`、`XMLHttpRequest` 和 `src` 赋值都被打补丁并通过 `postMessage` 中转，而且页面每个文件上限 8 MB、总计上限 32 MB。Aeven 构建的应用会在这里以在浏览器标签页中不会出现的方式出错。项目所有者要求预览从 `aeven.app` 上的真实地址加载，在创建者工作期间仅对其私有，作为发布该地址的第一步。

## 决策

新的 Host 插件 `@aeven/host-app-preview` 通过 `@aeven/host-webserver` 中新增的按主机名注册路由的位置（`registerHost`），把每个对话的工作区作为站点在其自己的源 `https://<name>.aeven.app` 上提供。站点的根目录就是工作区根目录，因此相对引用和以根开头的引用与内联预览赋予它们的含义相同。只有托管组合包挂载它，并受 `AVN_HOSTED_PREVIEW_ORIGIN` 控制。

访问不使用 cookie，因为另一个站点的 iframe 可能拿不到 cookie。已登录的应用从 `POST /api/app-preview` 获取一次性授权，该接口会检查对话是否属于调用方。站点的入口文档用授权换取凭据，并把凭据交给该站点源下的 service worker，由它在每个请求的请求头中携带凭据。没有有效凭据的请求对每个名称都得到同样的 `404`。因此地址不是秘密，对同一个对话保持不变，并保留页面的浏览器存储。

窗格先向 Host 请求站点，并以 `allow-same-origin` 将其嵌入 iframe；这是安全的，因为该站点与聊天不是同一个站点。在 Host 不提供站点、文件位于工作区之外或不在 Host 上，或浏览器拒绝 service worker 的情况下，窗格保留内联预览。

## 曾考虑的替代方案

- **每次打开使用一个秘密主机名，不用凭据。** 被项目所有者否决：复制出去的地址在有效期内任何人都能打开。它还会在每次打开时重置页面存储。
- **以分区 cookie 作为凭据。** 没有选作唯一的载体，因为 Safari 和 Brave 对另一站点 iframe 中 cookie 的处理未经验证。service worker 载体已在 Brave 中验证。
- **每个应用文件夹一个主机名。** 推迟到发布阶段。引用其文件夹之上文件的页面在以文件夹为根时会出错，而内联预览从工作区根目录解析以根开头的引用。
- **双标签名称，例如 `app.<id>.aeven.app`。** Cloudflare 的免费证书只覆盖 `aeven.app` 之下的一级标签。
- **Aeven API 数据库中的注册表。** 推迟到发布阶段，届时名称必须在各部署间唯一，且取消发布必须能在没有 Host 的情况下工作。单个托管 Host 只需要一个文件。

## 后果

`aeven.app` 现在与 `chat.aeven.app` 并列承载用户内容，而后者在同一个可注册域上以会话 cookie 提供聊天。预览页面可以设置一个能到达它的 `Domain=aeven.app` cookie。[分享计划](../../proposed/feature/2026-11-24-artifacts-sharing-and-apps.zh.md)已经确定了修复方式：`chat.aeven.app` 改为重定向，API 的会话 cookie 采用 `__Host-` 前缀，并把 `aeven.app` 提交到公共后缀列表（Public Suffix List）。这些属于部署和 API，而不属于本次变更，应在生产环境设置 `AVN_HOSTED_PREVIEW_ORIGIN` 之前落地。

部署需要把 `*.aeven.app` DNS 记录指向 Host 的代理，并配置一个代理 vhost，在转发该模式时保持其 `Host` 头不变。

所有者可以通过文件栏末尾的黑色“发布”按钮发布站点：Host 把页面所在的文件夹复制到每个站点各自的文件夹中，并在同一地址向所有人提供该副本，而所有者带凭据的请求仍通过站点的入口地址读取工作区。副本存在后按钮显示为“更新”，选项菜单可以复制公开链接或取消发布。注册表文件记录该副本；在单个托管 Host 提供这些站点期间不涉及数据库。

未实现：分享计划要求的提供前扫描和发布者限制、由代理静态提供并配合边缘缓存和按主机名清除缓存，以及邀请他人。在完成扫描和上述 cookie 变更之前，不应在生产环境启用发布。

## 验证

`tsc -b` 对 `@aeven/host-app-preview`、`@aeven/host-webserver` 和 `@aeven/client-ui-sidebar-files` 通过。一个本地 harness 在 `http://{name}.localhost:3977` 挂载了真实插件和 Web 服务器，文件服务使用桩实现。用 curl 验证：没有凭据的导航返回 `404` HTML，资源请求返回 `404` 文本，与未分配的名称相同；授权兑换一次后，第二次被拒绝；带凭据时页面被提供并附加了页面脚本，字节范围请求返回 `206`，文件夹返回重定向；编码后的 `..` 路径、另一个对话以及工作区之上的路径都被拒绝。在 Brave 中，通过另一个源的嵌入页面：iframe 请求了授权并报告 `ready`；样式表、图片、模块脚本和 `fetch` 均已加载；`localStorage` 在同一源上计入了第二次访问；点击链接报告 `navigate`；Host 重启后，陈旧凭据促成了新的授权，页面再次加载。在同一 harness 中验证发布：访客在发布前得到 `404`，发布后得到页面，且不带页面脚本；文件夹内的资源有响应，根路径重定向到页面，点文件和文件夹外的文件返回 `404`；另一个对话的发布被拒绝；编辑只在下一次发布后才对访客可见，且磁盘上只留下一份副本；取消发布使地址恢复为 `404` 并删除副本。在 Brave 中，所有者的 iframe 显示未发布的编辑，而在标签页中打开同一地址显示已发布的副本。托管组合、Safari 以及聊天中的窗格（包括“发布”按钮本身）都未经测试：托管 Host 不在开发用 Mac 上运行。
