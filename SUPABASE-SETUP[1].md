# Connect Clash Store to Supabase

The storefront reads public product details from Supabase. The admin page uses Supabase Auth, and only a user listed in `store_admins` can add, edit, or delete products.

## 1. Create the database tables

1. Create a Supabase project.
2. Open **SQL Editor → New query**.
3. Open `supabase-setup.sql`, copy all of its contents into the query, and click **Run**.

This creates the product catalogue and the row-level security rules. Customers can read the catalogue; they cannot change it.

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

Open your published site and add `/admin.html` to its address. Sign in with the admin email and password, then fill out the product form. Add a public image URL if you have one; the panel currently accepts image links rather than uploading image files. Product names, categories, prices, sizes, variants, availability, and featured status are stored in Supabase and shown on the storefront.

If the panel says the account is not on the admin list, repeat step 2 and confirm the email matches the Supabase Auth user exactly.
