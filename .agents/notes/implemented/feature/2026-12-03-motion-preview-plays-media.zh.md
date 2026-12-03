# Agent Note：Motion 预览播放影片的音乐与画面

Status: implemented

[English](2026-12-03-motion-preview-plays-media.md) | 中文

## 问题

一位用户要求以《Dime donde estas》为配乐制作营销影片。智能体把歌曲复制到合成的 `assets/`，由 `<audio>` 片段引用，导出的 MP4 也带有它，但用户在 Motion 卡片和 Files 面板中什么都没听到，并报告影片“没有歌曲”。`<video>` 片段（例如从 Pexels 下载的素材）在预览中同样是空白。HyperFrames 的 `bundleToSingleHtml` 内联图片与字体，并有意让 `mp3`/`mp4`/`wav` 引用保持相对路径。播放器把打包结果作为 `srcdoc` 加载到不带 `allow-same-origin` 的沙箱 frame 中：相对 URL 按应用页面解析，请求来自不透明源，因此 Host 的 `SameSite=Strict` 账户 cookie 不会发送，任何需要认证的路由都无法提供该文件。

## 决定

- **打包携带媒体。** [`avn-motion`](../../../../packages/motion/motion/README.zh.md) 导出 `inlineMotionMedia(html, root, maxBytes)`：它把注释与原始文本元素之外每个 `<audio>`、`<video>`、`<source>` 起始标签的相对 `src` 替换为该文件字节的 `data:` URL。只有解析符号链接后仍位于合成文件夹内、且扩展名为音频或视频的文件才符合条件；远程、绝对与 `data:` URL 保持原样。
- **两个渲染器都嵌入，各有预算。** [`avn-motion-hyperframes`](../../../../packages/motion/motion-hyperframes/README.zh.md) 与 [`avn-motion-sandbox`](../../../../packages/motion/motion-sandbox/README.zh.md) 在 `bundle()` 中以新的 `bundleMediaMaxBytes`（默认 24 MiB）调用它。超出预算的文件保留其路径、被记录，并只在导出中播放。该默认值使 base64 文档低于附件存储默认 50 MB 的文件上限，因此 `show_motion` 为其他设备存储的副本仍能存下，并在那里同样播放音乐。
- **渲染路径不变。** 审计页面以及 `motion-sandbox` 通过管道送入 `render-motion` 的文档在打包时不含媒体：导出照旧从合成文件夹读取媒体，审计只测量布局。
- **技能把视频片段列入** `assets/` 存放的文件。

## 考虑过的替代方案

**由打包引用一个需认证的媒体路由**被否决：不透明源 frame 不发送账户 cookie，而且必须由 frame 自身的 `<video>` 加载文件，而不只是播放器在父页面中的音频副本。**认证之外的能力令牌路由**被否决：它为一个预览在 API 源上新增了未认证的入口。**由父页面创建的 blob URL**被否决：blob URL 绑定其源，而 frame 的源是不透明的。**提高 HyperFrames 每资源 2 MiB 的上限**不可行：其内联表按设计不含媒体类型。

## 影响

带 3 分钟歌曲的预览约增加 6 MB base64；达到预算上限的约增加 32 MB。预览路由与存储副本每次加载各付出一次该代价。媒体超出预算的影片在预览中无声播放，与此前所有影片相同。
