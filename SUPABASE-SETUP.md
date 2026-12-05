# Connect Clash Store to Supabase

The storefront reads public product details from Supabase. The admin page uses Supabase Auth, and only a user listed in `store_admins` can add, edit, or delete products.

## 1. Create the database tables and photo bucket

1. Create a Supabase project.
2. Open **SQL Editor → New query**.
3. Open `supabase-setup.sql`, copy all of its contents into the query, and click **Run**.

This creates the product catalogue, the public `product-images` bucket, and the security rules. Customers can read products and photos; only your admin account can change products or upload photos. If you already ran an older version of this setup, run the updated file again to add the photo bucket and its rules. It keeps existing products and admin accounts.

## 2. Create your admin login

1. In Supabase, open **Authentication → Users** and add a user for your admin email and password. Do not share the password.
2. In `supabase-setup.sql`, copy the final commented `insert into public.store_admins...` statement into a new SQL Editor query.
3. Replace `YOUR_LOGIN_EMAIL` with the email you just added, remove the leading `--` from each line, and run the query.

The admin page has no public sign-up. Only this account gets product editing permission.

## 3. Add the browser connection

1. In the Supabase project, use the **Connect** dialog to find the Project URL and **Publishable key**.
2. Edit `assets/supabase-config.js` and paste those values into `url` and `publishableKey`.
3. Save and push the updated files to GitHub.

The publishable key is designed for browser code when row-level security is enabled. Never paste a **Secret key** or `service_role` key into this file or the website.

## 4. Add products

Open your published site and add `/admin.html` to its address. Sign in with the admin email and password, then fill out the product form. Choose a JPG, PNG, or WebP photo up to 5 MB, or paste a public image URL. Product names, categories, prices, photos, sizes, variants, availability, and featured status are stored in Supabase and shown on the storefront.

If the panel says the account is not on the admin list, repeat step 2 and confirm the email matches the Supabase Auth user exactly.

## 5. Turn on online orders and FamGateway

The storefront and admin page stay on GitHub Pages. Two Supabase Edge Functions handle order creation and FamGateway's signed payment notification. The FamGateway API key is read only by the server functions; never put it in `index.html`, `admin.html`, `assets/supabase-config.js`, or GitHub.

1. Upload the updated `index.html`, `admin.html`, `supabase-setup.sql`, and `SUPABASE-SETUP.md` to the repository root. Add the whole `supabase` folder, keeping its folders and filenames in place.
2. Run the updated `supabase-setup.sql` in **Supabase → SQL Editor**. This adds the private `orders` table and keeps your existing products, admins, and photos.
3. In Codespaces, open a terminal at the repository root and deploy the functions:

   ```text
   supabase login
   supabase link --project-ref kyfplmrykzqsnjwltlwl
   supabase functions deploy create-checkout
   supabase functions deploy famgateway-webhook
   ```

   If Codespaces says `supabase` is not found, install the Supabase CLI using the [official guide](https://supabase.com/docs/guides/cli/getting-started).

4. In Supabase, open **Edge Functions → Secrets** and have your dad add these values there:

   - `FAMGATEWAY_API_KEY` — from the FamGateway account
   - `STORE_ORIGIN` — `https://clashstore26-cyber.github.io`
   - `STORE_URL` — `https://clashstore26-cyber.github.io/clash-store/`
   - `ORDER_NOTIFICATION_EMAIL` — the email that should receive paid-order notices
   - `RESEND_API_KEY` — from the email-sending account
   - `EMAIL_FROM` — an address approved by that email-sending account

   Do not send these values in chat or commit them to GitHub. Resend needs an approved sender address before it can send real order emails.

5. In the FamGateway dashboard, set its webhook address to:

   `https://kyfplmrykzqsnjwltlwl.supabase.co/functions/v1/famgateway-webhook`

After GitHub Pages finishes updating, a customer can choose a product, add a delivery address, pay on FamGateway, and return to the store. A verified payment changes the order to **Paid**, shows it in the admin **Orders** list, and sends the order details to the notification email. If payment amount needs review, the order is marked **Review needed** instead of automatically paid.

The checkout total is the product price multiplied by quantity; no separate delivery fee is added by this setup.
