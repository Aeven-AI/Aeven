# Agent Note：封面之外的模板图片从托管 Web 应用加载

Status: implemented

[English](2026-12-08-template-pictures-beyond-covers-load-from-the-hosted-web-app.md) | 中文

## Problem

Inspiration 画廊把每个模板的全部图片都放在 Web 资源里：36 个演示模板各二十张幻灯片图片，40 个简历模板各一到四张页面图片，约 12 MB。桌面安装包携带全部图片，每个幻灯片模板增加约 280 KB，因此 200 个模板的画廊会增加约 56 MB 图片，而读者只有打开卡片后才会看到它们。

## Decision

模板的封面（第一张图片）保留在每个部署的 Web 资源中，因此卡片网格无需网络即可绘制。其余图片从部署指定的源获取。

`@aeven/client-ui-imagine` 的 Host 一侧接受 `templatePicturesUrl`（不带路径的源），并以 `__AVN_IMAGINE__` 写入所提供的页面。浏览器一侧在 `templatePictureUrl` 中构造每个模板图片的 URL：封面或未声明源时使用页面自身的资源，否则使用该源。桌面 overlay 把该源设为托管 Web 应用 `https://chat.aeven.io`，可用 `AEVEN_TEMPLATE_PICTURES_URL` 覆盖。Web 与托管组合不设置它。

`@aeven/web-frontend` 的 `files` 排除 `dist/slide-templates/` 与 `dist/cv-templates/` 下编号大于 `01` 的 `slide-NN.webp` 和 `page-NN.webp`。桌面包集合从该包的 tarball 安装，因此安装包只含封面。托管 Host 从仓库检出目录运行，其 `dist/` 是完整构建，因此继续提供全部图片。

## Alternatives considered

**仓库之外的专用静态位置。** 这也能把图片移出 git，但需要在生产环境新增上传步骤和服务器路由。配置指定的是一个源，因此日后迁移只需改一个值并删除这些文件夹。

**从云端下载模板及其技能。** 新模板无需发版即可到达桌面应用，但画廊与内置技能需要统一版本、缓存和离线回退。模板列表与设计系统体积小，继续随应用打包。

**在桌面种子存储中裁剪图片。** 种子裁剪规则只适用于第三方包；第一方包按其发布内容原样交付。

## Consequences

托管 Web 应用必须继续从包含全部图片的构建运行：从已发布的 `@aeven/web-frontend` 包安装的托管部署只提供封面，需要自己的 `templatePicturesUrl`。桌面构建只有在托管 Web 应用部署了某个模板之后才显示该模板的其余图片。离线时，桌面弹窗显示封面，其余图片为空。仓库仍保存全部图片。

## Verification

在 `apps/web` 中运行 `pnpm pack --dry-run` 列出 36 个 `slide-01.webp` 和 40 个 `page-01.webp`，没有其他模板图片。构建后的 Host 一侧接受 `https://chat.aeven.io`，拒绝带路径或不带协议的源，配置时推送 `__AVN_IMAGINE__` 行，未配置时不订阅任何事件。`https://chat.aeven.io/slide-templates/dark-pills/slide-02.webp` 和 `https://chat.aeven.io/cv-templates/black/page-02.webp` 返回 200 与 `image/webp`。
