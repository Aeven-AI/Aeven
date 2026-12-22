# Purchases in a phone app, through the App Store and Google Play

Apple and Google ask that digital goods in a phone app, such as a premium version, a subscription or credits, are bought through them; they keep 15 to 30 percent and pay the rest to the owner. For real things and services, such as an appointment or a delivery, use Stripe instead (`$SKILL/functions/payments.md`). Follow “Server functions” in `$SKILL/database/backend.md`.

Tell the person first: buying works only in the app from TestFlight, the App Store or Google Play, not in the preview, on a simulator or in the Android app Æven's cloud makes, and it needs the app in the store's own site once (**Launch app** in the app's options menu, or `phone_app` with action `launch`).

1. The app needs its identifier before anything can be sold. When `ios.bundleIdentifier` and `android.package` are not in `app.json` yet, have the person start a launch once, which writes them. Never change them later.
2. On the person's computer, run `npx expo install expo-iap` in the app's folder and add `"expo-iap"` to `plugins` in `app.json`. In Æven's cloud no package can be added: build the rest, and tell the person to open the conversation in Æven Desktop for this step.
3. Create the table. Only the function writes it.

   ```sql
   create table purchases (
     id text primary key,
     user_id uuid not null references auth.users (id) on delete cascade,
     store text not null check (store in ('apple', 'google')),
     product text not null,
     paid_until timestamptz,
     revoked boolean not null default false,
     test boolean not null default false,
     checked_at timestamptz not null default now(),
     created_at timestamptz not null default now()
   );
   create index on purchases (user_id);
   create index on purchases (store, checked_at);
   create policy "people see their own purchases" on purchases for select to authenticated using (auth.uid() = user_id);
   create policy "the owner sees every purchase" on purchases for select to authenticated using (auth.uid() = '<owner id>');
   -- Whether the person who asks has bought one of these and it still counts.
   create function has_bought(products text[]) returns boolean
     language sql stable set search_path = '' as $$
       select exists (select 1 from public.purchases p where p.user_id = auth.uid() and p.product = any (products)
         and not p.revoked and (p.paid_until is null or p.paid_until > now()))
     $$;
   ```

   Use `has_bought(array['premium_month'])` in the policies of what it opens, and `db.rpc('has_bought', { products: […] })` to choose what a screen shows. Hiding a button protects nothing.
4. Copy `$SKILL/functions/server.ts` and `store.ts` to `<folder>/functions/`, set `APP_ID` in `store.ts` to the app's identifier, then bundle and deploy `store`. Turn its timer on with `schedule_function`, cron `*/15 * * * *`: it asks Google again about purchases, as Google sends no report of its own here.
5. Copy `$SKILL/database/purchases.expo.ts` to `<folder>/src/lib/purchases.ts`. Start `listenToPurchases` once in `src/app/_layout.tsx` when somebody is signed in, and have it read `has_bought` again. The screen that sells shows `offers({ subscriptions: ['premium_month'] })` with the store's own name and price, never a price of your own, buys with `buy(offer, user.id)`, and has a button **Restore purchases** that calls `restore()`: Apple refuses an app without it. For a subscription, also show its length, that it renews until it is ended in the store, and links to the terms and the privacy text. Where `canBuy` is false, say that buying works in the app from the store.
   Credits that run out are products people buy again: pass `productId => productId.startsWith('credits_')` as `usedUp`, and count what was bought from `purchases`, each row once.

## What the person sets up

The stores change their screens, so read the store's current help page before you name a button, and guide the person one step at a time.

- **Both:** the paid apps agreement with a bank account and tax details. Only they can do this; nothing is sold before it.
- **App Store Connect:** the product, with the same id as in the app, such as `premium_month`, a price and a name; a subscription needs a group. Under the app's information, the address for *App Store Server Notifications*, version 2, for production and for the sandbox: the function's address with `/apple` behind it (`…/functions/v1/store/apple`). Renewals and refunds arrive there. No key is needed: Apple signs what it sends, and the function checks it.
- **Play Console:** upload the app once to the internal test track, then make the product or subscription with the same id. For checking purchases, a service account of Google Cloud with the *Google Play Android Developer API* turned on, invited in the Play Console with the permissions to see orders. Its JSON key goes in with `set_secret` as `GOOGLE_PLAY_KEY`; a new one can take a day before Google accepts it.

## Trying it

TestFlight and Google's license testers buy without real money, and renewals pass in minutes. These rows have `test` true; they count as bought, so the stores' reviewers can try the app. Leave them out of the owner's totals. Buy once on a phone, see the row in `purchases` and read `function_logs` before you say that it works. When a purchase is refused, the log names the reason, such as another `APP_ID`.

A purchase belongs to the first person who showed it: somebody who signs in with another account on the same phone does not get it, and is told to use the account they bought it with.
