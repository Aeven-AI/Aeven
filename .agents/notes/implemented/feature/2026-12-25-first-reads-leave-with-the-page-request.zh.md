# Agent Note：页面的首批读取随页面请求发出

Status: implemented

[English](2026-12-25-first-reads-leave-with-the-page-request.md) | 中文

## 问题

自[首批读取随文档发出](2026-12-24-first-reads-leave-with-the-document.zh.md)以来，托管 Web 客户端的已登录加载在文档到达后约 10 ms 发出最初的三个读取请求。文档本身约在 0.18 s 到达：Host 用 2 ms 渲染它，但它不保存在边缘节点，所以每次加载都要等待读者的边缘节点与 Host 之间的一次往返。读取请求不可能早于携带发送脚本的页面发出。

## 决定

Aeven Web 的 service worker 在页面请求发出时就看到它。[`early-reads.ts`](../../../../apps/web/src/early-reads.ts) 在那一刻发出保留的读取请求，并为页面将载入的窗口保留每个回答。页面的内联脚本仍在文档到达时发送自己的请求，现在带有 `x-aeven-early` 头标记；当路径、头与 body 都相同时，worker 用已在途的那个请求来回答被标记的请求，并把回答中的请求 id 改写为脚本的 id。Client 照旧从脚本取用回答，因此脚本之后的一切都没有变化。

worker 读不到页面的存储。[`early-worker.ts`](../../../../packages/client/ui-auth-aeven/src/client/early-worker.ts) 在每次访问绘制出首批数据后、以及每次 bearer 续期后，把可直接发送的请求连同 bearer 及其可发送的截止时间交给它。worker 把它们存在已保存登录账户 id 的 cache storage 中，并在页面告知另一个账户或登出时丢弃。请求编码仍在 [`early-requests.ts`](../../../../packages/client/ui-auth-aeven/src/client/early-requests.ts) 中；worker 把一个请求当作 id 前后的两段字符串处理。

一个回答只交给其页面请求所指明的窗口，只交一次，并且只在从页面请求算起不超过 `EARLY_FRESH_MS` 时交出。比这更慢的文档发送自己的请求。

## 考虑过的替代方案

**把文档保存在边缘节点**可以省去整个往返，但文档写有读者的国家与当前的插件版本，因此需要把国家移出文档，并在每次部署时清除边缘缓存；漏掉一次清除，就会提供一个指向已被新构建替换的文件的页面。**回答该窗口的每个匹配请求**（无论是否带标记）可能把页面请求时的回答交给之后的一次刷新。**用保留的文档回答页面请求**会显示 Host 在本次加载中没有发送过的页面。**让 worker 根据 bearer 与记录构建请求**会在第二个包中重复请求编码。

## 后果

bearer 现在也存在于该 origin 的 cache storage 中，与页面保存它的 `localStorage` 并列；两者都只有该 origin 的脚本可读，登出会清除两者。没有 service worker 的浏览器、没有为页面请求指明窗口的 worker，以及内联脚本原本就跳过的情形，都照旧开始。脚本没有取用回答的页面请求（例如标签页正在为某个 app 登录读者时发出的请求）让 Host 多承担一次保留的读取。在一个窗口还有未取用的回答期间（至多 `EARLY_FRESH_MS`），worker 会先读取它的每个 POST 请求再转发。
