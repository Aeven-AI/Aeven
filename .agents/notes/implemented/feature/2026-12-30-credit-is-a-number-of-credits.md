# Agent Note: Credit is a number of credits

Status: implemented

English | [中文](2026-12-30-credit-is-a-number-of-credits.zh.md)

## Problem

Credit was shown in US dollars, next to prices in dollars. In the phone app the two differ: a store's price includes the store's part, so `$5` of credit costs more than `$5`.

## Decision

One US dollar of credit is one credit. The Account page, the mails and the gateway's refusal text show credit as `5 credits`, with no currency. What a person pays, such as a plan's or a store's price, a fee, VAT and a total, stays money in the currency it is charged in. The wallet and the API keep counting in micros of a US dollar.

## Alternatives considered

**A rate other than one credit to a dollar** was rejected: existing balances and the store products' ids name dollar amounts, and a second scale would need converting everywhere.

## Consequences

On the web the price of added credit is first stated on Stripe's page. The products in the stores are named `5 Credits`, `20 Credits` and `50 Credits`.
