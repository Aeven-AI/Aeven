# Agent Note：手机应用通过自己的商店销售

Status: implemented

[English](2026-12-22-phone-app-sells-through-its-store.md) | 中文

## 问题

原生手机应用显示方案和额度，但两者都无法销售。Apple 和 Google 要求应用内的数字商品通过它们自己的计费系统销售，并且两者都会收取价格的一部分。

## 决策

手机应用只通过 Apple In-App Purchase 和 Google Play Billing 销售方案和额度。`mobile/src/native/store.ts` 以 `window.avnStore` 宣告商店，[`ui-account-aeven`](../../../../packages/client/ui-account-aeven/README.zh.md) 以商店自己报告的价格显示 `GET /api/cloud/store/products` 中的产品。方案按周计费：`io.aeven.plan.pro.weekly`、`io.aeven.plan.heavy.weekly` 和 `io.aeven.plan.superheavy.weekly`。额度为 `io.aeven.credits.5`、`io.aeven.credits.20` 和 `io.aeven.credits.50`。商店的价格比网页高出商店收取的部分，付款前的对话框会说明这一部分。

Aeven API 在发放任何内容之前都会从商店读取每一笔购买，并且只记录一次。应用只在发放之后才完结购买，因此中断的购买会在应用连接商店或回到前台时再次提交。购买带有由 Aeven 账户派生的令牌，把它与购买的读者关联起来。

方案在购买的地方更改。一个账户只持有一个付费方案，无论由谁销售。

## 考虑过的替代方案

**从应用链接到网页结账**在部分地区可行，但条件和商店费用不断变化。该方案被否决：一次审核被拒就会阻止应用的所有发布。

**根据应用报告的内容发放购买**被否决，因为被修改的应用可能报告从未付款的购买。

**按网页价格销售月度方案**被否决：商店收取的部分会从方案的额度中扣除。

## 影响

六个产品必须先在 App Store Connect 和 Google Play 中创建，API 也需要两个商店的密钥，之后才能销售。在此之前，API 不列出任何产品，页面也不提供购买。显示的价格部分是配置的费用；只有在公司加入 App Store Small Business Program 之后，Apple 的较低费率才适用。
