# Agent Note：预览把应用指向入口页面的链接交给它自己的路由

Status: implemented

[English](2026-12-08-preview-leaves-an-apps-entry-links-to-its-router.md) | 中文

## Problem

在 Files 窗格中，构建出的应用在其路由离开入口页面后就不再导航。在 Zenwax 上，读者打开 Prices（`/prices`）后，Treatments（`/#treatments`）没有任何反应。`app-preview` 给每个框架内页面加入的页面脚本把链接的页面与 `location.pathname` 比较，而应用的路由已把它改为 `/prices`。`/#treatments` 指向 `/index.html`，于是脚本把它当成另一个页面，在应用的路由看到之前取消了点击，并请窗格打开 `index.html`，也就是已经打开的文件。

## Decision

- 页面脚本在文档加载时读取一次所显示的页面：其地址指向的文件；地址不指向页面文件时则为 `/index.html`，构建出的应用由其索引页面应答这类地址。
- 指向该页面的链接，无论以文件还是以文件夹地址指明，都留给页面自己：浏览器滚动到位置，或由应用的路由处理。指向站点其他 HTML 页面的链接仍交给窗格。

## Alternatives considered

**询问窗格打开的是哪个文件。** 窗格知道该文件，但点击必须在框架内同步决定；消息往返会晚于路由到达。

**地址不指向页面文件时放行所有链接。** 这样构建出的应用指向真正第二个页面（如 `/about.html`）的链接会在框架内加载，而窗格不会打开该文件。

## Consequences

- `tests/page-script.spec.ts` 覆盖了点击前路由已移动的情况，以及在应用路由处加载的文档。
- 用 History API 把地址改为另一个 `.html` 页面的普通站点，会把链接与其加载的文件比较，而不是与其移动到的地址比较。
