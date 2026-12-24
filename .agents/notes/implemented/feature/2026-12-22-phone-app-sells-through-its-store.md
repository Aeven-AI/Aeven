# Agent Note: The phone app sells through its own store

Status: implemented

English | [中文](2026-12-22-phone-app-sells-through-its-store.zh.md)

## Problem

The native phone app showed plans and credit but could sell neither. Apple and Google require digital goods in an app to be sold through their own billing, and both keep a part of the price.

## Decision

The phone app sells plans and credit only through Apple In-App Purchase and Google Play Billing. `mobile/src/native/store.ts` announces the store as `window.avnStore`, and [`ui-account-aeven`](../../../../packages/client/ui-account-aeven/README.md) shows the products of `GET /api/cloud/store/products` at the prices the store itself reports. Plans are weekly: `io.aeven.plan.pro.weekly`, `io.aeven.plan.heavy.weekly` and `io.aeven.plan.superheavy.weekly`. Credit is `io.aeven.credits.5`, `io.aeven.credits.20` and `io.aeven.credits.50`. The store's prices are higher than the web's by the store's part, and the dialog before payment names that part.

The Aeven API reads every purchase from the store before it grants anything, and records it once. The app finishes a purchase only after the grant, so an interrupted one is handed over again when the app connects to the store or returns to the foreground. The purchase carries a token derived from the Aeven account, which ties it to the reader who bought it.

A plan is changed where it was bought. An account holds one paid plan, whoever sold it.

## Alternatives considered

**A link to the web checkout from the app** is allowed in some regions under changing conditions and store fees. It was rejected: one refused review stops every release of the app.

**Granting a purchase from what the app reports** was rejected, because a changed app could report a purchase that was never paid.

**Monthly plans at the web's price** were rejected: the store's part would come out of the plan's allowance.

## Consequences

The six products have to exist in App Store Connect and Google Play, and the API needs both stores' keys, before anything is on sale. Until then the API lists no products and the page offers nothing to buy. The displayed part of the price is the configured fee; Apple's lower fee applies only after the company joins the App Store Small Business Program.
