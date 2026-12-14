-- =========================================================================
--  Stock Opname & Minimum Stock Threshold
--
--  1. Tambah kolom `products.min_stock` (integer >= 0, default 0 = nonaktif)
--  2. Perbarui `v_stock_per_location` dengan `p.min_stock` di akhir SELECT
--     (tetap menjaga `security_invoker = true`)
--  3. Tambah tabel `stock_opnames` & `stock_opname_items` + RLS read-only
--  4. Tambah RPC atomik `fn_record_stock_opname` (SECURITY DEFINER)
-- =========================================================================

-- ---------- 1. Minimum stock on products ---------------------------------
alter table public.products
  add column if not exists min_stock integer not null default 0;

do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conrelid = 'public.products'::regclass
       and conname = 'products_min_stock_nonneg'
  ) then
    alter table public.products
      add constraint products_min_stock_nonneg
      check (min_stock >= 0);
  end if;
end;
$$;

-- ---------- 2. Append min_stock to v_stock_per_location ------------------
create or replace view public.v_stock_per_location
  with (security_invoker = true)
as
  select
    b.product_id,
    p.sku,
    p.name           as product_name,
    p.unit,
    p.is_perishable,
    b.location_id,
    l.code           as location_code,
    l.name           as location_name,
    sum(b.remaining_qty)              as total_qty,
    count(*) filter (where b.remaining_qty > 0) as active_batches,
    min(b.expires_at) filter (where b.expires_at is not null and b.remaining_qty > 0)
                                      as nearest_expiry,
    min(b.produced_at) filter (where b.remaining_qty > 0)
                                      as oldest_produced_at,
    p.category_id,
    c.name           as category_name,
    c.icon           as category_icon,
    c.color          as category_color,
    p.min_stock      as min_stock
  from public.stock_batches b
  join public.products  p on p.id = b.product_id
  join public.locations l on l.id = b.location_id
  left join public.product_categories c on c.id = p.category_id
  where b.remaining_qty > 0
  group by
    b.product_id, p.sku, p.name, p.unit, p.is_perishable,
    b.location_id, l.code, l.name,
    p.category_id, c.name, c.icon, c.color,
    p.min_stock;

comment on view public.v_stock_per_location is
  'Ringkasan stok aktif per produk+lokasi (termasuk kategori dan min_stock).';

grant select on public.v_stock_per_location to authenticated;

-- ---------- 3. Tables & RLS for Stock Opname -----------------------------
create table if not exists public.stock_opnames (
  id          uuid primary key default gen_random_uuid(),
  location_id uuid not null references public.locations(id) on delete restrict,
  occurred_at timestamptz not null default now(),
  notes       text,
  created_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now()
);

create table if not exists public.stock_opname_items (
  id           uuid primary key default gen_random_uuid(),
  opname_id    uuid not null references public.stock_opnames(id) on delete cascade,
  product_id   uuid not null references public.products(id) on delete restrict,
  system_qty   integer not null check (system_qty >= 0),
  physical_qty integer not null check (physical_qty >= 0),
  variance     integer not null check (variance = physical_qty - system_qty),
  notes        text,
  created_at   timestamptz not null default now(),
  constraint stock_opname_items_unique_product unique (opname_id, product_id)
);

create index if not exists idx_stock_opnames_loc_date
  on public.stock_opnames(location_id, occurred_at desc);

create index if not exists idx_stock_opname_items_opname
  on public.stock_opname_items(opname_id);

create index if not exists idx_stock_opname_items_product
  on public.stock_opname_items(product_id);

alter table public.stock_opnames enable row level security;
alter table public.stock_opname_items enable row level security;

drop policy if exists "stock_opnames_read_active" on public.stock_opnames;
create policy "stock_opnames_read_active"
  on public.stock_opnames for select
  to authenticated
  using (
    public.is_active_user()
    and (
      public.is_super_admin()
      or location_id = public.current_outlet_id()
    )
  );

drop policy if exists "stock_opname_items_read_active" on public.stock_opname_items;
create policy "stock_opname_items_read_active"
  on public.stock_opname_items for select
  to authenticated
  using (
    public.is_active_user()
    and exists (
      select 1
        from public.stock_opnames o
       where o.id = stock_opname_items.opname_id
         and (
           public.is_super_admin()
           or o.location_id = public.current_outlet_id()
         )
    )
  );

-- ---------- 4. Atomic Stock Opname RPC -----------------------------------
create or replace function public.fn_record_stock_opname(
  p_location_id  uuid,
  p_items        jsonb,
  p_notes        text default null,
  p_occurred_at  timestamptz default now()
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user        uuid := auth.uid();
  v_role        user_role;
  v_user_outlet uuid;
  v_now         timestamptz := coalesce(p_occurred_at, now());
  v_opname_id   uuid;
  v_item        jsonb;
  v_pid         uuid;
  v_phys_num    numeric;
  v_phys        integer;
  v_system_qty  integer;
  v_variance    integer;
  v_item_note   text;
  v_batch_id    uuid;
  v_seen_pids   uuid[] := array[]::uuid[];
  v_sorted      record;
begin
  if v_user is null then
    raise exception 'Tidak terotentikasi';
  end if;

  select role, outlet_id
    into v_role, v_user_outlet
    from public.profiles
   where id = v_user
     and is_active = true;

  if not found or v_role is null then
    raise exception 'Profil tidak ditemukan atau tidak aktif';
  end if;

  if v_role is distinct from 'super_admin' and v_user_outlet is distinct from p_location_id then
    raise exception 'Tidak punya hak mencatat stock opname untuk lokasi ini';
  end if;

  if p_location_id is null or not exists (
    select 1 from public.locations where id = p_location_id and is_active = true
  ) then
    raise exception 'Lokasi tidak ditemukan atau tidak aktif';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Minimal satu produk harus diisi untuk stock opname';
  end if;

  -- Validasi semua item terlebih dahulu sebelum mutasi apa pun.
  for v_item in select * from jsonb_array_elements(p_items)
  loop
    begin
      v_pid := nullif(trim(coalesce(v_item->>'product_id', '')), '')::uuid;
    exception when others then
      raise exception 'product_id tidak valid';
    end;

    if v_pid is null then
      raise exception 'product_id wajib diisi pada setiap item';
    end if;

    if v_pid = any(v_seen_pids) then
      raise exception 'Produk duplikat dalam satu stock opname tidak diizinkan';
    end if;
    v_seen_pids := array_append(v_seen_pids, v_pid);

    if not exists (select 1 from public.products where id = v_pid) then
      raise exception 'Produk tidak ditemukan';
    end if;

    begin
      v_phys_num := nullif(trim(coalesce(v_item->>'physical_qty', '')), '')::numeric;
    exception when others then
      raise exception 'Stok fisik harus berupa angka';
    end;

    if v_phys_num is null or v_phys_num < 0 then
      raise exception 'Stok fisik tidak boleh kosong atau negatif';
    end if;
    if v_phys_num <> floor(v_phys_num) then
      raise exception 'Stok fisik harus bilangan bulat';
    end if;
  end loop;

  -- Lock deterministik semua batch aktif di lokasi & daftar produk terkait.
  perform 1
    from public.stock_batches
   where location_id = p_location_id
     and product_id = any(v_seen_pids)
     and remaining_qty > 0
   order by product_id, id
   for update;

  insert into public.stock_opnames (
    location_id, occurred_at, notes, created_by
  ) values (
    p_location_id, v_now, nullif(trim(coalesce(p_notes, '')), ''), v_user
  )
  returning id into v_opname_id;

  -- Proses berurutan berdasarkan product_id untuk menghindari deadlock.
  for v_sorted in
    select
      (elem->>'product_id')::uuid as product_id,
      (elem->>'physical_qty')::integer as physical_qty,
      nullif(trim(coalesce(elem->>'notes', '')), '') as item_notes
    from jsonb_array_elements(p_items) as elem
    order by (elem->>'product_id')::uuid
  loop
    v_pid := v_sorted.product_id;
    v_phys := v_sorted.physical_qty;

    select coalesce(sum(remaining_qty), 0)::integer
      into v_system_qty
      from public.stock_batches
     where product_id = v_pid
       and location_id = p_location_id
       and remaining_qty > 0;

    v_variance := v_phys - v_system_qty;

    v_item_note := coalesce(
      v_sorted.item_notes,
      nullif(trim(coalesce(p_notes, '')), ''),
      'Stock Opname (' || v_system_qty || ' -> ' || v_phys || ')'
    );

    insert into public.stock_opname_items (
      opname_id, product_id, system_qty, physical_qty, variance, notes
    ) values (
      v_opname_id, v_pid, v_system_qty, v_phys, v_variance, v_sorted.item_notes
    );

    if v_variance > 0 then
      insert into public.stock_batches (
        product_id, location_id, produced_at, expires_at,
        initial_qty, remaining_qty, notes, created_by
      ) values (
        v_pid, p_location_id, v_now, null,
        v_variance, v_variance, v_item_note, v_user
      )
      returning id into v_batch_id;

      insert into public.stock_movements (
        batch_id, product_id, location_id, movement_type, quantity,
        occurred_at, reference_type, reference_id, notes, created_by
      ) values (
        v_batch_id, v_pid, p_location_id, 'adjustment_in'::stock_movement_type,
        v_variance, v_now, 'stock_opname', v_opname_id, v_item_note, v_user
      );
    elsif v_variance < 0 then
      perform public.fn_deduct_stock_fifo(
        p_product_id     => v_pid,
        p_location_id    => p_location_id,
        p_quantity       => abs(v_variance),
        p_movement_type  => 'adjustment_out'::stock_movement_type,
        p_batch_id       => null,
        p_reference_type => 'stock_opname',
        p_reference_id   => v_opname_id,
        p_occurred_at    => v_now,
        p_notes          => v_item_note
      );
    end if;
  end loop;

  return v_opname_id;
end;
$$;

revoke all on function public.fn_record_stock_opname(uuid, jsonb, text, timestamptz) from public, anon;
grant execute on function public.fn_record_stock_opname(uuid, jsonb, text, timestamptz) to authenticated;
