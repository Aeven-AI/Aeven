# Payments and subscriptions with Stripe

The money goes straight to the owner's own Stripe account; Æven takes nothing and sees no card. People pay on Stripe's page, so the app never handles a card number. Follow “Server functions” in `$SKILL/database/backend.md`.

1. Have the person open `dashboard.stripe.com`, and copy the *Secret key* of the test mode (it starts with `sk_test_`) from “Developers” and “API keys”. Store it with `set_secret` as `STRIPE_SECRET_KEY`. It is the only value needed. Everything below works with it without real money: card `4242 4242 4242 4242`, any later date, any code.
2. Create the tables. Nobody but the function writes payments: there is a policy to read them, and none to write them.

   ```sql
   create table products (
     id text primary key check (id ~ '^[A-Za-z0-9_-]{1,64}$'),
     name text not null,
     price_cents integer not null check (price_cents >= 50),
     currency text not null default 'eur' check (currency ~ '^[a-z]{3}$'),
     every text check (every in ('month', 'year')),
     active boolean not null default true
   );
   create table payments (
     id text primary key,
     user_id uuid references auth.users (id) on delete set null,
     email text,
     name text,
     amount_cents integer not null,
     refunded_cents integer not null default 0,
     currency text not null,
     items jsonb not null default '[]',
     payment_intent text,
     created_at timestamptz not null default now()
   );
   create index on payments (payment_intent);
   create table subscriptions (
     id text primary key,
     user_id uuid not null references auth.users (id) on delete cascade,
     customer text not null,
     status text not null,
     ends boolean not null default false,
     paid_until timestamptz not null,
     updated_at timestamptz not null default now()
   );
   create policy "everyone sees what is for sale" on products for select to anon, authenticated using (active);
   create policy "the owner manages products" on products for all to authenticated using (auth.uid() = '<owner id>') with check (auth.uid() = '<owner id>');
   create policy "people see their own payments, the owner all" on payments for select to authenticated using (user_id = auth.uid() or auth.uid() = '<owner id>');
   create policy "people see their own subscription, the owner all" on subscriptions for select to authenticated using (user_id = auth.uid() or auth.uid() = '<owner id>');
   ```

   Prices are in cents. `every` is null for something paid once, and `month` or `year` for a subscription; one payment holds one kind.
3. Copy `$SKILL/functions/server.ts` and `stripe.ts` to `<folder>/functions/`, bundle and deploy `stripe` under exactly that name, then open its address with `/setup` after it once. It tells Stripe where to report payments and answers `{"ready":true,"test":true}`.
4. In the app, a buy button calls `db.functions.invoke('stripe/checkout', { body: { items: [{ id, quantity }], back: '/thanks' } })` and goes to `data.url`. The page the person comes back to gets `?payment=paid` or `canceled`, which anyone can type: show an order as paid, and open what was bought, only when its row is in `payments`, which arrives within seconds. `select aeven.enable_live('payments');` lets the page wait for it. A subscription counts while its `status` is `active` or `trialing`; check that in a policy or a server function, not only on the page.
5. Give a subscriber a button that calls `stripe/portal` and goes to `data.url`, where they change their card or end it; the person saves the portal's settings once in Stripe, under “Settings” and “Billing”. Give the owner a screen of payments with a refund button that calls `stripe/refund` with `{ payment: id }`, after a question whether they are sure.
6. For a mail about each payment to the buyer and the owner, use `aeven.enable_mail` on `payments` with `email_column => 'email'`.
7. Pay once yourself on Stripe's test page or have the person do it, and check that the row arrives. To go live, the person activates their Stripe account and gives the live key (`sk_live_`): store it under the same name and open `/setup` again. Test payments stay in the table; delete them with the person's word.

In a phone app, open the payment page with `openBrowserAsync` from `expo-web-browser` and read the row when it closes. Apple and Google let an app sell services and goods used outside it, such as a haircut, this way. Digital goods used inside the app, such as a premium version, must go through their own stores, which Æven cannot set up yet: say so before you build it.
