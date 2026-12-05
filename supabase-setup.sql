-- Clash Store catalogue and admin access.
-- Run this in Supabase Dashboard > SQL Editor after creating a project.

create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  category text not null check (category in ('watches', 'shoes', 'earbuds')),
  price numeric(10,2) not null check (price >= 0),
  original_price numeric(10,2) check (original_price is null or original_price >= 0),
  discount integer check (discount is null or discount between 0 and 100),
  images text[] not null default '{}',
  description text not null default '',
  sizes text[] not null default '{}',
  variants text[] not null default '{}',
  available boolean not null default true,
  featured boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.store_admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);

-- Checkout orders. Customer details are private and are written only by the Edge Functions.
create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  gateway_order_id text not null unique,
  product_id uuid references public.products(id) on delete set null,
  product_name text not null,
  product_category text not null,
  unit_price numeric(10,2) not null check (unit_price >= 0),
  quantity smallint not null check (quantity between 1 and 10),
  selected_option text not null default '',
  total_amount numeric(10,2) not null check (total_amount >= 0),
  payable_amount numeric(10,2) not null check (payable_amount >= 0),
  received_amount numeric(10,2) check (received_amount is null or received_amount >= 0),
  customer_name text not null,
  customer_phone text not null,
  address_line1 text not null,
  address_line2 text not null default '',
  city text not null,
  state text not null,
  postal_code text not null,
  status text not null default 'pending' check (status in ('pending', 'paid', 'review', 'failed', 'expired')),
  payment_reference text,
  paid_at timestamptz,
  email_sent_at timestamptz,
  created_at timestamptz not null default now()
);

-- Short-window order throttling stores a one-way hash, not a customer's raw IP address.
create table if not exists public.checkout_rate_limits (
  ip_hash text primary key,
  window_started_at timestamptz not null default now(),
  request_count integer not null default 1 check (request_count > 0)
);

alter table public.checkout_rate_limits enable row level security;
revoke all on table public.checkout_rate_limits from anon, authenticated;

create or replace function public.allow_checkout_attempt(p_ip_hash text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  allowed boolean;
begin
  insert into public.checkout_rate_limits (ip_hash, window_started_at, request_count)
  values (p_ip_hash, now(), 1)
  on conflict (ip_hash) do update
    set request_count = case
          when checkout_rate_limits.window_started_at < now() - interval '10 minutes' then 1
          else checkout_rate_limits.request_count + 1
        end,
        window_started_at = case
          when checkout_rate_limits.window_started_at < now() - interval '10 minutes' then now()
          else checkout_rate_limits.window_started_at
        end
  returning request_count <= 10 into allowed;
  return allowed;
end;
$$;
revoke all on function public.allow_checkout_attempt(text) from public, anon, authenticated;
grant execute on function public.allow_checkout_attempt(text) to service_role;

alter table public.products enable row level security;
alter table public.store_admins enable row level security;
alter table public.orders enable row level security;

revoke all on table public.products from anon, authenticated;
grant select on table public.products to anon, authenticated;
grant insert, update, delete on table public.products to authenticated;

revoke all on table public.orders from anon, authenticated;
grant select on table public.orders to authenticated;

revoke all on table public.store_admins from anon, authenticated;
grant select on table public.store_admins to authenticated;

drop policy if exists "Anyone can read the product catalogue" on public.products;
create policy "Anyone can read the product catalogue"
  on public.products for select to anon, authenticated
  using (true);

drop policy if exists "Store admins can add products" on public.products;
create policy "Store admins can add products"
  on public.products for insert to authenticated
  with check (
    exists (
      select 1 from public.store_admins
      where user_id = (select auth.uid())
    )
  );

drop policy if exists "Store admins can edit products" on public.products;
create policy "Store admins can edit products"
  on public.products for update to authenticated
  using (
    exists (
      select 1 from public.store_admins
      where user_id = (select auth.uid())
    )
  )
  with check (
    exists (
      select 1 from public.store_admins
      where user_id = (select auth.uid())
    )
  );

drop policy if exists "Store admins can remove products" on public.products;
create policy "Store admins can remove products"
  on public.products for delete to authenticated
  using (
    exists (
      select 1 from public.store_admins
      where user_id = (select auth.uid())
    )
  );

drop policy if exists "Users can check their own store admin access" on public.store_admins;
create policy "Users can check their own store admin access"
  on public.store_admins for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "Store admins can read orders" on public.orders;
create policy "Store admins can read orders"
  on public.orders for select to authenticated
  using (
    exists (
      select 1 from public.store_admins
      where user_id = (select auth.uid())
    )
  );

-- Public product photos. Only users in store_admins may upload, change, or delete files.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'product-images',
  'product-images',
  true,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Anyone can view product images" on storage.objects;
create policy "Anyone can view product images"
  on storage.objects for select to public
  using (bucket_id = 'product-images');

drop policy if exists "Store admins can upload product images" on storage.objects;
create policy "Store admins can upload product images"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'product-images'
    and exists (
      select 1 from public.store_admins
      where user_id = (select auth.uid())
    )
  );

drop policy if exists "Store admins can edit product images" on storage.objects;
create policy "Store admins can edit product images"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'product-images'
    and exists (
      select 1 from public.store_admins
      where user_id = (select auth.uid())
    )
  )
  with check (
    bucket_id = 'product-images'
    and exists (
      select 1 from public.store_admins
      where user_id = (select auth.uid())
    )
  );

drop policy if exists "Store admins can delete product images" on storage.objects;
create policy "Store admins can delete product images"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'product-images'
    and exists (
      select 1 from public.store_admins
      where user_id = (select auth.uid())
    )
  );

-- After creating your sign-in account under Authentication > Users,
-- replace the email below and run this separately to grant your account admin access:
-- insert into public.store_admins (user_id)
-- select id from auth.users where lower(email) = lower('YOUR_LOGIN_EMAIL')
-- on conflict do nothing;
