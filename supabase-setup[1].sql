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

alter table public.products enable row level security;
alter table public.store_admins enable row level security;

revoke all on table public.products from anon, authenticated;
grant select on table public.products to anon, authenticated;
grant insert, update, delete on table public.products to authenticated;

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

-- After creating your sign-in account under Authentication > Users,
-- replace the email below and run this separately to grant your account admin access:
-- insert into public.store_admins (user_id)
-- select id from auth.users where lower(email) = lower('YOUR_LOGIN_EMAIL')
-- on conflict do nothing;
