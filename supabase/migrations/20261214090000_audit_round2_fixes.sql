-- =========================================================================
--  Audit Round 2 Fixes:
--   1. Case-insensitive unique indexes on locations(code) & products(sku)
--   2. True FEFO (expires_at asc nulls last) + block/skip expired in sales
--   3. Prevent cashier backdating on sale/opname/disposal & one_way transfer
--   4. Deterministic batch lock ordering (anti-deadlock 40P01)
--   5. Prevent phantom stock on voided-production sale voids
--   6. Preserve transfer.created_at in fn_update_transfer_items
--   7. Require active destination location on fn_confirm_transfer & active
--      product on fn_record_stock_opname
--   8. Validate expires_at > produced_at on fn_initial_stock_entry_batch
--   9. Forecast: exclude batches expiring between v_shift_start and now()
--      and exclude expired in-transit source batches
--  10. EOD: sort_order ordering + historical cross-day void balance
--  11. Tighten RLS on app_settings & production_forecast_baselines
-- =========================================================================

-- ---------- 1. Case-insensitive unique constraints on code & sku ---------
create unique index if not exists idx_locations_code_ci
  on public.locations (lower(code));

create unique index if not exists idx_products_sku_ci
  on public.products (lower(sku));

-- ---------- 2. True FEFO + expired-batch guard in fn_deduct_stock_fifo ---
create or replace function public.fn_deduct_stock_fifo(
  p_product_id     uuid,
  p_location_id    uuid,
  p_quantity       numeric,
  p_movement_type  stock_movement_type,
  p_batch_id       uuid default null,
  p_reference_type text default null,
  p_reference_id   uuid default null,
  p_occurred_at    timestamptz default now(),
  p_notes          text default null
) returns setof public.stock_deduction_line
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_remaining    numeric := p_quantity;
  v_user         uuid := auth.uid();
  v_take         numeric;
  v_batch        record;
  v_movement     uuid;
  v_total        numeric;
  v_occurred_at  timestamptz := coalesce(p_occurred_at, now());
  v_is_sale      boolean := (p_movement_type = 'sale_out');
begin
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'Kuantitas harus > 0';
  end if;
  if p_quantity <> floor(p_quantity) then
    raise exception 'Kuantitas harus bilangan bulat';
  end if;
  if p_movement_type not in (
    'sale_out',
    'expired_out',
    'damage_out',
    'compliment_out',
    'tester_out',
    'adjustment_out'
  ) then
    raise exception 'Movement type % tidak diizinkan untuk pemotongan stok', p_movement_type;
  end if;

  select coalesce(sum(remaining_qty), 0) into v_total
    from public.stock_batches
    where product_id  = p_product_id
      and location_id = p_location_id
      and remaining_qty > 0
      and (not v_is_sale or expires_at is null or expires_at > v_occurred_at);

  if v_total < p_quantity then
    if v_is_sale then
      raise exception 'Stok layak jual tidak cukup. Tersedia (belum expired): %, diminta: %', v_total, p_quantity;
    end if;
    raise exception 'Stok tidak cukup. Tersedia: %, diminta: %', v_total, p_quantity;
  end if;

  if p_batch_id is not null then
    select * into v_batch
      from public.stock_batches
      where id = p_batch_id
        and product_id = p_product_id
        and location_id = p_location_id
      for update;

    if v_batch.id is null then
      raise exception 'Batch tidak ditemukan untuk produk/lokasi tersebut';
    end if;
    if v_is_sale and v_batch.expires_at is not null and v_batch.expires_at <= v_occurred_at then
      raise exception 'Batch sudah kedaluwarsa dan tidak dapat dijual';
    end if;
    if v_batch.remaining_qty < p_quantity then
      raise exception 'Batch hanya tersisa % unit', v_batch.remaining_qty;
    end if;

    update public.stock_batches
      set remaining_qty = remaining_qty - p_quantity
      where id = v_batch.id;

    insert into public.stock_movements (
      batch_id, product_id, location_id, movement_type, quantity,
      occurred_at, reference_type, reference_id, notes, created_by
    ) values (
      v_batch.id, p_product_id, p_location_id, p_movement_type, p_quantity,
      v_occurred_at, p_reference_type, p_reference_id, p_notes, v_user
    )
    returning id into v_movement;

    return next (v_batch.id, p_quantity, v_movement)::public.stock_deduction_line;
    return;
  end if;

  for v_batch in
    select id, remaining_qty
      from public.stock_batches
      where product_id  = p_product_id
        and location_id = p_location_id
        and remaining_qty > 0
        and (not v_is_sale or expires_at is null or expires_at > v_occurred_at)
      order by expires_at asc nulls last, produced_at asc, created_at asc, id asc
      for update
  loop
    exit when v_remaining <= 0;

    v_take := least(v_remaining, v_batch.remaining_qty);

    update public.stock_batches
      set remaining_qty = remaining_qty - v_take
      where id = v_batch.id;

    insert into public.stock_movements (
      batch_id, product_id, location_id, movement_type, quantity,
      occurred_at, reference_type, reference_id, notes, created_by
    ) values (
      v_batch.id, p_product_id, p_location_id, p_movement_type, v_take,
      v_occurred_at, p_reference_type, p_reference_id, p_notes, v_user
    )
    returning id into v_movement;

    v_remaining := v_remaining - v_take;
    return next (v_batch.id, v_take, v_movement)::public.stock_deduction_line;
  end loop;

  if v_remaining > 0 then
    if v_is_sale then
      raise exception 'Stok layak jual tidak cukup setelah FEFO scan (sisa %)', v_remaining;
    end if;
    raise exception 'Stok tidak cukup setelah FEFO scan (sisa %)', v_remaining;
  end if;

  return;
end;
$$;

-- ---------- 3. fn_record_sale: anti-backdate cashier & anti-deadlock -----
create or replace function public.fn_record_sale(
  p_location_id  uuid,
  p_occurred_at  timestamptz,
  p_notes        text,
  p_items        jsonb
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user        uuid := auth.uid();
  v_role        user_role;
  v_user_outlet uuid;
  v_occurred_at timestamptz;
  v_sale_id     uuid;
  v_item        jsonb;
  v_qty         numeric;
  v_pid         uuid;
  v_override    uuid;
begin
  if v_user is null then
    raise exception 'Tidak terotentikasi';
  end if;
  select role, outlet_id into v_role, v_user_outlet
    from public.profiles
   where id = v_user
     and is_active = true;
  if not found or v_role is null then
    raise exception 'Profil tidak ditemukan atau tidak aktif';
  end if;
  if v_role is distinct from 'super_admin' and v_user_outlet is distinct from p_location_id then
    raise exception 'Anda hanya bisa mencatat penjualan di outlet sendiri';
  end if;
  if not exists (
    select 1 from public.locations where id = p_location_id and is_active = true
  ) then
    raise exception 'Lokasi tidak ditemukan atau tidak aktif';
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Minimal satu item';
  end if;

  v_occurred_at := case
    when v_role = 'super_admin' then coalesce(p_occurred_at, now())
    else now()
  end;

  -- Pre-lock all active batches for products in this sale in deterministic id order
  -- to prevent 40P01 deadlocks between concurrent manual and FEFO checkouts.
  perform 1
    from public.stock_batches
   where location_id = p_location_id
     and remaining_qty > 0
     and product_id in (
       select distinct (elem->>'product_id')::uuid
         from jsonb_array_elements(p_items) elem
        where nullif(elem->>'product_id', '') is not null
     )
   order by id
   for update;

  insert into public.sales (location_id, occurred_at, notes, created_by)
       values (p_location_id, v_occurred_at, p_notes, v_user)
    returning id into v_sale_id;

  for v_item in
    select elem
      from jsonb_array_elements(p_items) as elem
     order by elem->>'product_id', elem->>'override_batch_id' nulls last
  loop
    v_pid := (v_item->>'product_id')::uuid;
    v_qty := (v_item->>'quantity')::numeric;
    v_override := nullif((v_item->>'override_batch_id'), '')::uuid;

    if v_pid is null or v_qty is null or v_qty <= 0 then
      raise exception 'Item penjualan tidak valid';
    end if;
    if v_qty <> floor(v_qty) then
      raise exception 'Kuantitas penjualan harus bilangan bulat';
    end if;
    if v_qty < 1 then
      raise exception 'Kuantitas minimal 1';
    end if;
    if not exists (select 1 from public.products where id = v_pid and is_active = true) then
      raise exception 'Produk tidak ditemukan atau tidak aktif';
    end if;

    insert into public.sale_items (sale_id, product_id, quantity, override_batch_id)
    values (v_sale_id, v_pid, v_qty, v_override);

    perform public.fn_deduct_stock_fifo(
      p_product_id     => v_pid,
      p_location_id    => p_location_id,
      p_quantity       => v_qty,
      p_movement_type  => 'sale_out'::stock_movement_type,
      p_batch_id       => v_override,
      p_reference_type => 'sale',
      p_reference_id   => v_sale_id,
      p_occurred_at    => v_occurred_at,
      p_notes          => null
    );
  end loop;

  return v_sale_id;
end;
$$;

-- ---------- 4. fn_create_transfer: restrict one_way to super_admin & lock order
create or replace function public.fn_create_transfer(
  p_from_location_id uuid,
  p_to_location_id   uuid,
  p_mode             transfer_mode,
  p_notes            text,
  p_items            jsonb
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user        uuid := auth.uid();
  v_role        user_role;
  v_user_outlet uuid;
  v_now         timestamptz := now();
  v_today       date := (v_now at time zone 'Asia/Jakarta')::date;
  v_from_code   text;
  v_to_code     text;
  v_lock_key    bigint;
  v_seq         integer;
  v_code        text;
  v_transfer_id uuid;
  v_item        jsonb;
  v_batch       record;
  v_qty         numeric;
  v_dest_batch  uuid;
begin
  if v_user is null then
    raise exception 'Tidak terotentikasi';
  end if;
  select role, outlet_id into v_role, v_user_outlet
    from public.profiles
   where id = v_user
     and is_active = true;
  if not found or v_role is null then
    raise exception 'Profil tidak ditemukan atau tidak aktif';
  end if;

  if p_from_location_id is null or p_to_location_id is null then
    raise exception 'Lokasi asal dan tujuan wajib diisi';
  end if;
  if p_from_location_id = p_to_location_id then
    raise exception 'Lokasi asal dan tujuan harus berbeda';
  end if;
  if p_mode is null then
    raise exception 'Mode transfer wajib diisi';
  end if;
  if p_mode = 'one_way' and v_role is distinct from 'super_admin' then
    raise exception 'Hanya Super Admin yang dapat membuat transfer langsung (one-way)';
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Minimal satu item';
  end if;

  if v_role is distinct from 'super_admin' and v_user_outlet is distinct from p_from_location_id then
    raise exception 'Anda hanya bisa transfer dari outlet sendiri';
  end if;

  select code into v_from_code
    from public.locations
   where id = p_from_location_id and is_active = true;
  select code into v_to_code
    from public.locations
   where id = p_to_location_id and is_active = true;
  if v_from_code is null or v_to_code is null then
    raise exception 'Lokasi tidak ditemukan atau tidak aktif';
  end if;

  v_lock_key := hashtextextended(
    v_from_code || '>' || v_to_code || '>' || to_char(v_today, 'YYYYMMDD'),
    0
  );
  perform pg_advisory_xact_lock(v_lock_key);

  select count(*) + 1 into v_seq
    from public.transfers
   where from_location_id = p_from_location_id
     and to_location_id   = p_to_location_id
     and (created_at at time zone 'Asia/Jakarta')::date = v_today;

  v_code := 'TR-' || v_from_code || '-' || v_to_code || '-' ||
            v_seq::text || '-' || to_char(v_today, 'YYYY-MM-DD');

  insert into public.transfers (
    code, from_location_id, to_location_id, mode, status, notes,
    created_by, shipped_at, received_at
  ) values (
    v_code, p_from_location_id, p_to_location_id, p_mode,
    case when p_mode = 'one_way' then 'received'::transfer_status
         else 'pending'::transfer_status end,
    p_notes, v_user,
    case when p_mode = 'one_way' then v_now else null end,
    case when p_mode = 'one_way' then v_now else null end
  )
  returning id into v_transfer_id;

  -- Lock and deduct source batches in deterministic source_batch_id order
  for v_item in
    select elem
      from jsonb_array_elements(p_items) elem
     order by (elem->>'source_batch_id')::uuid
  loop
    v_qty := (v_item->>'quantity')::numeric;
    if v_qty is null or v_qty <= 0 then
      raise exception 'Kuantitas item tidak valid (harus > 0)';
    end if;
    if v_qty <> floor(v_qty) then
      raise exception 'Kuantitas transfer harus bilangan bulat';
    end if;
    if v_qty < 1 then
      raise exception 'Kuantitas minimal 1';
    end if;

    select * into v_batch
      from public.stock_batches
      where id = (v_item->>'source_batch_id')::uuid
      for update;

    if v_batch.id is null then
      raise exception 'Batch sumber tidak ditemukan';
    end if;
    if v_batch.location_id <> p_from_location_id then
      raise exception 'Batch tidak berada di lokasi asal';
    end if;
    if v_batch.remaining_qty < v_qty then
      raise exception 'Stok batch hanya % unit', v_batch.remaining_qty;
    end if;

    update public.stock_batches
       set remaining_qty = remaining_qty - v_qty
     where id = v_batch.id;

    insert into public.stock_movements (
      batch_id, product_id, location_id, movement_type, quantity,
      occurred_at, reference_type, reference_id, notes, created_by
    ) values (
      v_batch.id, v_batch.product_id, p_from_location_id,
      'transfer_out', v_qty, v_now, 'transfer', v_transfer_id,
      'Transfer ' || v_code, v_user
    );

    insert into public.transfer_items (
      transfer_id, source_batch_id, product_id, quantity, destination_batch_id
    ) values (
      v_transfer_id, v_batch.id, v_batch.product_id, v_qty, null
    );

    if p_mode = 'one_way' then
      insert into public.stock_batches (
        product_id, location_id, produced_at, expires_at,
        initial_qty, remaining_qty, source_batch_id, notes, created_by
      ) values (
        v_batch.product_id, p_to_location_id,
        v_batch.produced_at, v_batch.expires_at,
        v_qty, v_qty, v_batch.id,
        'Hasil transfer ' || v_code, v_user
      )
      returning id into v_dest_batch;

      insert into public.stock_movements (
        batch_id, product_id, location_id, movement_type, quantity,
        occurred_at, reference_type, reference_id, notes, created_by
      ) values (
        v_dest_batch, v_batch.product_id, p_to_location_id,
        'transfer_in', v_qty, v_now, 'transfer', v_transfer_id,
        'Transfer ' || v_code, v_user
      );

      update public.transfer_items
         set destination_batch_id = v_dest_batch,
             received_qty = v_qty
       where transfer_id = v_transfer_id
         and source_batch_id = v_batch.id
         and destination_batch_id is null;
    end if;
  end loop;

  return v_transfer_id;
end;
$$;

-- ---------- 5. fn_confirm_transfer: ensure destination location is active
create or replace function public.fn_confirm_transfer(
  p_transfer_id uuid,
  p_items       jsonb default null
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user        uuid := auth.uid();
  v_role        user_role;
  v_user_outlet uuid;
  v_t           record;
  v_item        record;
  v_src         record;
  v_dest        uuid;
  v_received    numeric;
  v_loss        numeric;
  v_reason      text;
  v_override    jsonb;
  v_item_id     uuid;
  v_item_qty    numeric;
  v_seen_ids    uuid[] := array[]::uuid[];
begin
  if v_user is null then raise exception 'Tidak terotentikasi'; end if;
  select role, outlet_id into v_role, v_user_outlet
    from public.profiles
   where id = v_user
     and is_active = true;
  if not found or v_role is null then
    raise exception 'Profil tidak ditemukan atau tidak aktif';
  end if;

  select * into v_t from public.transfers where id = p_transfer_id for update;
  if v_t.id is null then raise exception 'Transfer tidak ditemukan'; end if;
  if v_t.mode <> 'two_way' then
    raise exception 'Transfer one-way tidak perlu konfirmasi';
  end if;
  if v_t.status not in ('pending', 'in_transit') then
    raise exception 'Transfer sudah selesai atau dibatalkan';
  end if;
  if v_role is distinct from 'super_admin' and v_user_outlet is distinct from v_t.to_location_id then
    raise exception 'Hanya outlet penerima yang bisa konfirmasi';
  end if;
  if not exists (
    select 1 from public.locations where id = v_t.to_location_id and is_active = true
  ) then
    raise exception 'Lokasi tujuan tidak aktif; aktifkan lokasi atau batalkan transfer';
  end if;

  if p_items is not null and jsonb_typeof(p_items) <> 'array' then
    raise exception 'Format p_items harus array';
  end if;

  if p_items is not null and jsonb_array_length(p_items) > 0 then
    for v_override in select * from jsonb_array_elements(p_items)
    loop
      v_item_id := (v_override->>'item_id')::uuid;
      if v_item_id is null then
        raise exception 'item_id wajib di setiap entry p_items';
      end if;
      if v_item_id = any(v_seen_ids) then
        raise exception 'Duplikat item_id % pada p_items', v_item_id;
      end if;
      v_seen_ids := array_append(v_seen_ids, v_item_id);

      select quantity into v_item_qty
        from public.transfer_items
       where id = v_item_id
         and transfer_id = p_transfer_id;
      if v_item_qty is null then
        raise exception 'item_id % bukan milik transfer ini', v_item_id;
      end if;

      if v_override->>'received_qty' is null then
        raise exception 'received_qty wajib diisi untuk setiap entry p_items';
      end if;
      v_received := (v_override->>'received_qty')::numeric;
      if v_received < 0 then
        raise exception 'received_qty tidak boleh negatif';
      end if;
      if v_received <> floor(v_received) then
        raise exception 'received_qty harus bilangan bulat';
      end if;
      if v_received > v_item_qty then
        raise exception 'received_qty (%) melebihi quantity kirim (%)', v_received, v_item_qty;
      end if;
    end loop;
  end if;

  v_received := null;
  v_reason   := null;

  for v_item in
    select * from public.transfer_items
     where transfer_id = p_transfer_id
     order by id
  loop
    if v_item.destination_batch_id is not null then
      continue;
    end if;

    if p_items is not null then
      select (e->>'received_qty')::numeric, e->>'loss_reason'
        into v_received, v_reason
        from jsonb_array_elements(p_items) e
       where (e->>'item_id')::uuid = v_item.id
       limit 1;
    end if;

    if v_received is null then
      v_received := v_item.quantity;
      v_reason   := null;
    end if;

    v_loss := v_item.quantity - v_received;

    select * into v_src from public.stock_batches where id = v_item.source_batch_id;
    if v_src.id is null then
      raise exception 'Batch sumber pada item transfer tidak ditemukan';
    end if;

    if v_received > 0 then
      insert into public.stock_batches (
        product_id, location_id, produced_at, expires_at,
        initial_qty, remaining_qty, source_batch_id, notes, created_by
      ) values (
        v_item.product_id, v_t.to_location_id,
        v_src.produced_at, v_src.expires_at,
        v_received, v_received, v_src.id,
        'Hasil transfer ' || v_t.code, v_user
      )
      returning id into v_dest;

      insert into public.stock_movements (
        batch_id, product_id, location_id, movement_type, quantity,
        occurred_at, reference_type, reference_id, notes, created_by
      ) values (
        v_dest, v_item.product_id, v_t.to_location_id,
        'transfer_in', v_received, now(),
        'transfer', p_transfer_id,
        'Transfer ' || v_t.code, v_user
      );
    else
      v_dest := null;
    end if;

    if v_loss > 0 then
      insert into public.stock_movements (
        batch_id, product_id, location_id, movement_type, quantity,
        occurred_at, reference_type, reference_id, notes, created_by
      ) values (
        v_src.id, v_item.product_id, v_t.from_location_id,
        'transfer_loss', v_loss, now(),
        'transfer', p_transfer_id,
        coalesce(nullif(trim(v_reason), ''), 'Susut transit') || ' — Transfer ' || v_t.code,
        v_user
      );
    end if;

    update public.transfer_items
       set destination_batch_id = v_dest,
           received_qty = v_received,
           loss_reason  = nullif(trim(v_reason), '')
     where id = v_item.id;

    v_received := null;
    v_reason   := null;
  end loop;

  update public.transfers
     set status = 'received',
         received_at = now(),
         confirmed_by = v_user,
         shipped_at = coalesce(shipped_at, now())
   where id = p_transfer_id;
end;
$$;

-- ---------- 6. fn_update_transfer_items: preserve created_at & lock order
create or replace function public.fn_update_transfer_items(
  p_transfer_id uuid,
  p_items       jsonb
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user        uuid := auth.uid();
  v_role        user_role;
  v_user_outlet uuid;
  v_t           record;
  v_old         record;
  v_new         jsonb;
  v_src         record;
  v_qty         numeric;
begin
  if v_user is null then raise exception 'Tidak terotentikasi'; end if;
  select role, outlet_id into v_role, v_user_outlet
    from public.profiles
   where id = v_user
     and is_active = true;
  if not found or v_role is null then
    raise exception 'Profil tidak ditemukan atau tidak aktif';
  end if;

  select * into v_t from public.transfers where id = p_transfer_id for update;
  if v_t.id is null then raise exception 'Transfer tidak ditemukan'; end if;
  if v_t.status <> 'pending' then
    raise exception 'Hanya transfer berstatus pending yang dapat diedit';
  end if;
  if v_role is distinct from 'super_admin' and v_user_outlet is distinct from v_t.from_location_id then
    raise exception 'Hanya pengirim yang bisa mengedit transfer';
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Minimal satu item';
  end if;

  for v_old in
    select * from public.transfer_items
     where transfer_id = p_transfer_id
     order by source_batch_id, id
  loop
    if exists (
      select 1
        from public.stock_movements mv
       where mv.batch_id = v_old.source_batch_id
         and mv.reference_type = 'production_void'
    ) then
      raise exception 'Batch sumber sudah di-void; item transfer tidak dapat diubah';
    end if;

    update public.stock_batches
       set remaining_qty = remaining_qty + v_old.quantity
     where id = v_old.source_batch_id;
  end loop;

  delete from public.stock_movements
   where reference_type = 'transfer'
     and reference_id   = p_transfer_id
     and movement_type  = 'transfer_out';

  delete from public.transfer_items where transfer_id = p_transfer_id;

  for v_new in
    select elem
      from jsonb_array_elements(p_items) elem
     order by (elem->>'source_batch_id')::uuid
  loop
    v_qty := (v_new->>'quantity')::numeric;
    if v_qty is null or v_qty <= 0 or v_qty <> floor(v_qty) then
      raise exception 'Kuantitas item tidak valid (harus bilangan bulat ≥ 1)';
    end if;

    select * into v_src
      from public.stock_batches
      where id = (v_new->>'source_batch_id')::uuid
      for update;
    if v_src.id is null then
      raise exception 'Batch sumber tidak ditemukan';
    end if;
    if v_src.location_id <> v_t.from_location_id then
      raise exception 'Batch tidak berada di lokasi asal transfer';
    end if;
    if v_src.remaining_qty < v_qty then
      raise exception 'Stok batch hanya % unit', v_src.remaining_qty;
    end if;

    update public.stock_batches
       set remaining_qty = remaining_qty - v_qty
     where id = v_src.id;

    insert into public.stock_movements (
      batch_id, product_id, location_id, movement_type, quantity,
      occurred_at, reference_type, reference_id, notes, created_by
    ) values (
      v_src.id, v_src.product_id, v_t.from_location_id,
      'transfer_out', v_qty, v_t.created_at, 'transfer', p_transfer_id,
      'Edit transfer ' || v_t.code, v_user
    );

    insert into public.transfer_items (
      transfer_id, source_batch_id, product_id, quantity, destination_batch_id
    ) values (
      p_transfer_id, v_src.id, v_src.product_id, v_qty, null
    );
  end loop;
end;
$$;

-- ---------- 7. fn_void_sale: prevent phantom stock on voided batches ----
create or replace function public.fn_void_sale(
  p_sale_id  uuid,
  p_reason   text default null
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user            uuid := auth.uid();
  v_role            user_role;
  v_user_outlet     uuid;
  v_now             timestamptz := now();
  v_location_id     uuid;
  v_created_by      uuid;
  v_occurred_at     timestamptz;
  v_voided_at       timestamptz;
  v_mv              record;
  v_is_voided_batch boolean;
begin
  if v_user is null then
    raise exception 'Tidak ada session';
  end if;

  select role, outlet_id into v_role, v_user_outlet
    from public.profiles
   where id = v_user
     and is_active = true;
  if not found or v_role is null then
    raise exception 'Profil tidak ditemukan atau tidak aktif';
  end if;

  select location_id, created_by, occurred_at, voided_at
    into v_location_id, v_created_by, v_occurred_at, v_voided_at
    from public.sales
    where id = p_sale_id
    for update;

  if v_location_id is null then
    raise exception 'Transaksi tidak ditemukan';
  end if;

  if v_role is distinct from 'super_admin' then
    if v_created_by is distinct from v_user
       or v_location_id is distinct from v_user_outlet
       or (v_occurred_at at time zone 'Asia/Jakarta')::date
          <> (v_now at time zone 'Asia/Jakarta')::date
    then
      raise exception 'Tidak diizinkan membatalkan transaksi ini (bukan milik Anda atau bukan hari yang sama)';
    end if;
  end if;

  if v_voided_at is not null then
    return;
  end if;

  update public.sales
     set voided_at   = v_now,
         voided_by   = v_user,
         void_reason = nullif(trim(p_reason), '')
   where id = p_sale_id;

  for v_mv in
    select id, batch_id, product_id, location_id, quantity, occurred_at
      from public.stock_movements
     where reference_type = 'sale'
       and reference_id   = p_sale_id
       and movement_type  = 'sale_out'
     order by batch_id, id
  loop
    select exists (
      select 1
        from public.stock_movements mv
       where mv.batch_id = v_mv.batch_id
         and mv.reference_type = 'production_void'
    ) into v_is_voided_batch;

    if not v_is_voided_batch then
      update public.stock_batches
         set remaining_qty = remaining_qty + v_mv.quantity
       where id = v_mv.batch_id;
    end if;

    insert into public.stock_movements (
      batch_id, product_id, location_id, movement_type, quantity,
      occurred_at, reference_type, reference_id, notes, created_by
    ) values (
      v_mv.batch_id, v_mv.product_id, v_mv.location_id,
      'sale_void', v_mv.quantity,
      v_now, 'sale_void', p_sale_id,
      coalesce(nullif(trim(p_reason), ''), 'Pembatalan transaksi')
        || case when v_is_voided_batch then ' (batch sudah di-void, stok tidak dipulihkan)' else '' end,
      v_user
    );

    -- If batch was already production-voided, balance net stock in Matrix & EOD reports
    -- so remaining_qty (0) stays equal to cumulative movements (+sale_void -adjustment_out = 0).
    if v_is_voided_batch then
      insert into public.stock_movements (
        batch_id, product_id, location_id, movement_type, quantity,
        occurred_at, reference_type, reference_id, notes, created_by
      ) values (
        v_mv.batch_id, v_mv.product_id, v_mv.location_id,
        'adjustment_out', v_mv.quantity,
        v_now, 'production_void', p_sale_id,
        'Penyesuaian void penjualan pada batch produksi yang sudah di-void',
        v_user
      );
    end if;
  end loop;
end;
$$;

-- ---------- 8. fn_record_stock_opname: anti-backdate & active product ---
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
  v_now         timestamptz;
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

  v_now := case
    when v_role = 'super_admin' then coalesce(p_occurred_at, now())
    else now()
  end;

  if p_location_id is null or not exists (
    select 1 from public.locations where id = p_location_id and is_active = true
  ) then
    raise exception 'Lokasi tidak ditemukan atau tidak aktif';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Minimal satu produk harus diisi untuk stock opname';
  end if;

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

    if not exists (select 1 from public.products where id = v_pid and is_active = true) then
      raise exception 'Produk tidak ditemukan atau tidak aktif';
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

  for v_sorted in
    select
      (elem->>'product_id')::uuid as product_id,
      floor((elem->>'physical_qty')::numeric)::integer as physical_qty,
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

-- ---------- 9. fn_record_disposal: anti-backdate cashier ----------------
create or replace function public.fn_record_disposal(
  p_product_id     uuid,
  p_location_id    uuid,
  p_quantity       numeric,
  p_movement_type  stock_movement_type,
  p_batch_id       uuid default null,
  p_notes          text default null,
  p_occurred_at    timestamptz default now()
) returns numeric
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user        uuid := auth.uid();
  v_role        user_role;
  v_user_outlet uuid;
  v_occurred_at timestamptz;
  v_total       numeric := 0;
  v_line        public.stock_deduction_line;
begin
  if v_user is null then raise exception 'Tidak terotentikasi'; end if;
  select role, outlet_id into v_role, v_user_outlet
    from public.profiles
   where id = v_user
     and is_active = true;
  if not found or v_role is null then
    raise exception 'Profil tidak ditemukan atau tidak aktif';
  end if;
  if p_location_id is null or not exists (
    select 1 from public.locations where id = p_location_id and is_active = true
  ) then
    raise exception 'Lokasi tidak ditemukan atau tidak aktif';
  end if;
  if v_role is distinct from 'super_admin' and v_user_outlet is distinct from p_location_id then
    raise exception 'Anda hanya bisa mencatat di outlet sendiri';
  end if;
  if p_movement_type not in (
    'expired_out', 'damage_out', 'compliment_out', 'tester_out',
    'adjustment_out'
  ) then
    raise exception 'Movement type bukan disposal';
  end if;
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'Kuantitas harus > 0';
  end if;
  if p_quantity <> floor(p_quantity) then
    raise exception 'Kuantitas harus bilangan bulat';
  end if;

  v_occurred_at := case
    when v_role = 'super_admin' then coalesce(p_occurred_at, now())
    else now()
  end;

  for v_line in
    select * from public.fn_deduct_stock_fifo(
      p_product_id, p_location_id, p_quantity, p_movement_type, p_batch_id,
      'disposal', null, v_occurred_at, p_notes
    )
  loop
    v_total := v_total + v_line.quantity_taken;
  end loop;

  return v_total;
end;
$$;

-- ---------- 10. fn_initial_stock_entry_batch: expires_at > produced_at --
create or replace function public.fn_initial_stock_entry_batch(
  p_items jsonb
) returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_item        jsonb;
  v_index       integer := 0;
  v_count       integer := 0;
  v_location_id uuid;
  v_product_id  uuid;
  v_quantity    numeric;
  v_produced_at timestamptz;
  v_expires_at  timestamptz;
  v_notes       text;
  v_perishable  boolean;
  v_batch_id    uuid;
  v_user        uuid := auth.uid();
  v_effective_prod timestamptz;
begin
  if not public.is_super_admin() then
    raise exception 'Hanya Super Admin yang bisa mencatat stok awal';
  end if;

  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Minimal satu item';
  end if;

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    v_index := v_index + 1;

    v_location_id := (v_item->>'location_id')::uuid;
    v_product_id := (v_item->>'product_id')::uuid;
    v_quantity := (v_item->>'quantity')::numeric;
    v_produced_at := nullif(v_item->>'produced_at', '')::timestamptz;
    v_expires_at := nullif(v_item->>'expires_at', '')::timestamptz;
    v_notes := nullif(trim(coalesce(v_item->>'notes', '')), '');

    if v_quantity is null or v_quantity <= 0 then
      raise exception 'Item #%: kuantitas harus > 0', v_index;
    end if;
    if v_quantity <> floor(v_quantity) then
      raise exception 'Item #%: kuantitas harus bilangan bulat', v_index;
    end if;

    if not exists (
      select 1
        from public.locations
       where id = v_location_id
         and is_active = true
    ) then
      raise exception 'Item #%: lokasi tidak ditemukan atau tidak aktif', v_index;
    end if;

    select is_perishable
      into v_perishable
      from public.products
     where id = v_product_id
       and is_active = true;

    if v_perishable is null then
      raise exception 'Item #%: produk tidak ditemukan atau tidak aktif', v_index;
    end if;

    if v_perishable and v_produced_at is null then
      raise exception 'Item #%: tanggal produksi wajib untuk produk perishable', v_index;
    end if;

    v_effective_prod := coalesce(v_produced_at, now());
    if v_perishable and v_expires_at is not null and v_expires_at <= v_effective_prod then
      raise exception 'Item #%: tanggal expired harus setelah tanggal produksi', v_index;
    end if;

    insert into public.stock_batches (
      product_id, location_id, produced_at, expires_at,
      initial_qty, remaining_qty, notes, created_by
    ) values (
      v_product_id,
      v_location_id,
      v_effective_prod,
      case when v_perishable then v_expires_at else null end,
      v_quantity,
      v_quantity,
      v_notes,
      v_user
    )
    returning id into v_batch_id;

    insert into public.stock_movements (
      batch_id, product_id, location_id, movement_type, quantity,
      occurred_at, reference_type, reference_id, notes, created_by
    ) values (
      v_batch_id,
      v_product_id,
      v_location_id,
      'adjustment_in',
      v_quantity,
      v_effective_prod,
      'initial_stock',
      v_batch_id,
      v_notes,
      v_user
    );

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

-- ---------- 11. Forecast RPC: exclude currently-expired & expired OTW ----
create or replace function public.fn_production_forecast_inputs(
  p_target_date   date,
  p_shift         text,
  p_lookback_days integer default 56
) returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_tz            text := 'Asia/Jakarta';
  v_today         date := (now() at time zone v_tz)::date;
  v_shift_start   timestamptz;
  v_expiry_cutoff timestamptz;
  v_start         timestamptz;
  v_end           timestamptz;
  v_sales         jsonb;
  v_dates         jsonb;
  v_stock         jsonb;
  v_in_transit    jsonb;
  v_holidays      jsonb;
  v_baselines     jsonb;
begin
  if not public.is_super_admin() then
    raise exception 'Hanya Super Admin yang dapat melihat rencana produksi';
  end if;

  if p_target_date is null then
    raise exception 'Tanggal target wajib diisi';
  end if;

  if p_shift not in ('morning', 'afternoon') then
    raise exception 'Sesi harus morning atau afternoon';
  end if;

  if p_lookback_days is null or p_lookback_days < 7 or p_lookback_days > 180 then
    raise exception 'Lookback hari harus antara 7 dan 180';
  end if;

  if p_shift = 'morning' then
    v_shift_start := ((p_target_date::timestamp + interval '7 hours') at time zone v_tz);
    v_start := (((p_target_date - p_lookback_days)::timestamp + interval '7 hours') at time zone v_tz);
    v_end   := ((p_target_date::timestamp) at time zone v_tz);
  else
    v_shift_start := ((p_target_date::timestamp + interval '15 hours') at time zone v_tz);
    v_start := (((p_target_date - p_lookback_days)::timestamp + interval '15 hours') at time zone v_tz);
    v_end   := ((p_target_date::timestamp + interval '7 hours') at time zone v_tz);
  end if;

  -- On today's or future target date, batches that already expired before now()
  -- even within the active session are no longer sellable stock.
  v_expiry_cutoff := case
    when p_target_date >= v_today then greatest(now(), v_shift_start)
    else v_shift_start
  end;

  with valid_sales as (
    select
      m.location_id,
      m.product_id,
      m.quantity,
      (m.occurred_at at time zone v_tz) as ts_jkt
    from public.stock_movements m
    join public.sales s
      on s.id = m.reference_id
     and m.reference_type = 'sale'
    where m.movement_type = 'sale_out'
      and s.voided_at is null
      and m.occurred_at >= v_start
      and m.occurred_at < v_end
  ),
  bucketed as (
    select
      location_id,
      product_id,
      quantity,
      case
        when p_shift = 'morning' then ts_jkt::date
        when extract(hour from ts_jkt) >= 15 then ts_jkt::date
        else (ts_jkt::date - 1)
      end as shift_date
    from valid_sales
    where (
      (p_shift = 'morning' and extract(hour from ts_jkt) >= 7 and extract(hour from ts_jkt) < 15)
      or
      (p_shift = 'afternoon' and (extract(hour from ts_jkt) >= 15 or extract(hour from ts_jkt) < 7))
    )
  ),
  scoped as (
    select *
    from bucketed
    where shift_date between (p_target_date - p_lookback_days) and (p_target_date - 1)
      and (
        case
          when p_shift = 'morning' then ((shift_date::timestamp + interval '15 hours') at time zone v_tz)
          else (((shift_date + 1)::timestamp + interval '7 hours') at time zone v_tz)
        end
      ) <= now()
  )
  select
    coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'shift_date', to_char(shift_date, 'YYYY-MM-DD'),
            'location_id', location_id,
            'product_id', product_id,
            'qty', qty_sum
          )
        )
        from (
          select shift_date, location_id, product_id, sum(quantity) as qty_sum
          from scoped
          group by shift_date, location_id, product_id
        ) q
      ),
      '[]'::jsonb
    ),
    coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'shift_date', to_char(shift_date, 'YYYY-MM-DD'),
            'location_id', location_id
          )
        )
        from (
          select distinct shift_date, location_id
          from scoped
        ) d
      ),
      '[]'::jsonb
    )
  into v_sales, v_dates;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'location_id', location_id,
        'product_id', product_id,
        'qty', qty_sum
      )
    ),
    '[]'::jsonb
  )
  into v_stock
  from (
    select b.location_id, b.product_id, sum(b.remaining_qty) as qty_sum
    from public.stock_batches b
    where b.remaining_qty > 0
      and (b.expires_at is null or b.expires_at > v_expiry_cutoff)
    group by b.location_id, b.product_id
  ) sb;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'to_location_id', to_location_id,
        'product_id', product_id,
        'qty', qty_sum
      )
    ),
    '[]'::jsonb
  )
  into v_in_transit
  from (
    select t.to_location_id, ti.product_id, sum(ti.quantity) as qty_sum
    from public.transfers t
    join public.transfer_items ti on ti.transfer_id = t.id
    join public.stock_batches sb on sb.id = ti.source_batch_id
    where t.status in ('pending', 'in_transit')
      and (sb.expires_at is null or sb.expires_at > v_expiry_cutoff)
    group by t.to_location_id, ti.product_id
  ) tr;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'holiday_date', to_char(holiday_date, 'YYYY-MM-DD'),
        'name', name
      )
      order by holiday_date asc
    ),
    '[]'::jsonb
  )
  into v_holidays
  from public.national_holidays;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'location_id', location_id,
        'product_id', product_id,
        'history_group', history_group,
        'daily_avg', daily_avg,
        'sample_days', sample_days
      )
    ),
    '[]'::jsonb
  )
  into v_baselines
  from public.production_forecast_baselines;

  return jsonb_build_object(
    'sales_by_day', v_sales,
    'active_sale_dates', v_dates,
    'outlet_stock', v_stock,
    'in_transit', v_in_transit,
    'holidays', v_holidays,
    'baselines', v_baselines
  );
end;
$$;

-- ---------- 12. EOD Report: sort_order + historical cross-day void balance
create or replace function public.fn_eod_report(
  p_location_id uuid,
  p_date        date
) returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_tz       text := 'Asia/Jakarta';
  v_today    date := (now() at time zone v_tz)::date;
  v_start    timestamptz;
  v_end      timestamptz;
  v_sold     jsonb;
  v_stock    jsonb;
  v_disposal jsonb;
begin
  v_start := (p_date::timestamp at time zone v_tz);
  v_end   := ((p_date + 1)::timestamp at time zone v_tz);

  select coalesce(jsonb_agg(j order by sort_ord asc, prod_name asc), '[]'::jsonb)
    into v_sold
  from (
    select p.sort_order as sort_ord,
           p.name as prod_name,
           jsonb_build_object(
             'product_id', m.product_id,
             'sku',  p.sku,
             'name', p.name,
             'unit', p.unit,
             'quantity', sum(m.quantity)
           ) as j
      from public.stock_movements m
      join public.products p on p.id = m.product_id
      join public.sales    s on s.id = m.reference_id
                            and m.reference_type = 'sale'
     where m.location_id = p_location_id
       and m.movement_type = 'sale_out'
       and s.voided_at is null
       and m.occurred_at >= v_start
       and m.occurred_at <  v_end
     group by m.product_id, p.sku, p.name, p.unit, p.sort_order
     having sum(m.quantity) > 0
  ) s;

  select coalesce(
           jsonb_object_agg(category, items)
             filter (where items is not null),
           '{}'::jsonb
         )
    into v_disposal
  from (
    select category,
           coalesce(jsonb_agg(j order by sort_ord asc, prod_name asc), '[]'::jsonb) as items
      from (
        select case m.movement_type
                 when 'expired_out'    then 'expired'
                 when 'damage_out'     then 'damage'
                 when 'compliment_out' then 'compliment'
                 when 'tester_out'     then 'tester'
                 when 'adjustment_out' then 'adjustment'
               end as category,
               p.sort_order as sort_ord,
               p.name as prod_name,
               jsonb_build_object(
                 'product_id', m.product_id,
                 'sku',  p.sku,
                 'name', p.name,
                 'unit', p.unit,
                 'quantity', sum(m.quantity)
               ) as j
          from public.stock_movements m
          join public.products p on p.id = m.product_id
         where m.location_id = p_location_id
           and m.movement_type in (
             'expired_out','damage_out','compliment_out',
             'tester_out','adjustment_out'
           )
           and m.occurred_at >= v_start
           and m.occurred_at <  v_end
         group by m.movement_type, m.product_id, p.sku, p.name, p.unit, p.sort_order
      ) per_movement
     group by category
  ) per_cat;

  if p_date >= v_today then
    with batch_dates as (
      select b.product_id, p.sku, p.name, p.unit, p.sort_order,
             (b.produced_at at time zone v_tz)::date as batch_date,
             sum(b.remaining_qty) as qty
        from public.stock_batches b
        join public.products p on p.id = b.product_id
       where b.location_id = p_location_id
         and b.remaining_qty > 0
       group by b.product_id, p.sku, p.name, p.unit, p.sort_order, batch_date
    ),
    per_product as (
      select product_id, sku, name, unit, sort_order,
             sum(qty) as total,
             jsonb_agg(
               jsonb_build_object('date', batch_date, 'qty', qty)
               order by batch_date desc
             ) as batches
        from batch_dates
       group by product_id, sku, name, unit, sort_order
    )
    select coalesce(jsonb_agg(
             jsonb_build_object(
               'product_id', product_id,
               'sku',  sku,
               'name', name,
               'unit', unit,
               'total', total,
               'batches', batches
             ) order by sort_order asc, name asc
           ), '[]'::jsonb)
      into v_stock
    from per_product;
  else
    with batch_as_of as (
      select m.batch_id,
             m.product_id,
             coalesce(
               (b.produced_at at time zone v_tz)::date,
               (min(m.occurred_at) at time zone v_tz)::date
             ) as batch_date,
             sum(case
                   when m.movement_type in (
                     'production_in','entry_in','transfer_in','adjustment_in','sale_void'
                   ) then m.quantity
                   when m.movement_type in (
                     'sale_out','expired_out','damage_out','compliment_out',
                     'tester_out','adjustment_out','transfer_out'
                   ) then -m.quantity
                   else 0
                 end) as qty
        from public.stock_movements m
        left join public.stock_batches b on b.id = m.batch_id
       where m.location_id = p_location_id
         and (
           m.occurred_at < v_end
           or (
             m.reference_type in ('sale_void', 'production_void')
             and exists (
               select 1
                 from public.sales s
                where s.id = m.reference_id
                  and s.occurred_at < v_end
             )
           )
         )
       group by m.batch_id, m.product_id, b.produced_at
      having sum(case
                   when m.movement_type in (
                     'production_in','entry_in','transfer_in','adjustment_in','sale_void'
                   ) then m.quantity
                   when m.movement_type in (
                     'sale_out','expired_out','damage_out','compliment_out',
                     'tester_out','adjustment_out','transfer_out'
                   ) then -m.quantity
                   else 0
                 end) > 0
    ),
    batch_dates as (
      select ba.product_id, p.sku, p.name, p.unit, p.sort_order,
             ba.batch_date,
             sum(ba.qty) as qty
        from batch_as_of ba
        join public.products p on p.id = ba.product_id
       group by ba.product_id, p.sku, p.name, p.unit, p.sort_order, ba.batch_date
    ),
    per_product as (
      select product_id, sku, name, unit, sort_order,
             sum(qty) as total,
             jsonb_agg(
               jsonb_build_object('date', batch_date, 'qty', qty)
               order by batch_date desc
             ) as batches
        from batch_dates
       group by product_id, sku, name, unit, sort_order
    )
    select coalesce(jsonb_agg(
             jsonb_build_object(
               'product_id', product_id,
               'sku',  sku,
               'name', name,
               'unit', unit,
               'total', total,
               'batches', batches
             ) order by sort_order asc, name asc
           ), '[]'::jsonb)
      into v_stock
    from per_product;
  end if;

  return jsonb_build_object(
    'sold', v_sold,
    'disposal', v_disposal,
    'stock_now', v_stock
  );
end;
$$;

-- ---------- 13. Restrict app_settings & forecast baselines RLS to admin ---
drop policy if exists "app_settings_read_active" on public.app_settings;
drop policy if exists "app_settings_select" on public.app_settings;
create policy "app_settings_select"
  on public.app_settings for select
  to authenticated
  using (public.is_super_admin());

drop policy if exists "production_forecast_baselines_read_active" on public.production_forecast_baselines;
drop policy if exists "forecast_baselines_select" on public.production_forecast_baselines;
create policy "forecast_baselines_select"
  on public.production_forecast_baselines for select
  to authenticated
  using (public.is_super_admin());

-- ---------- 14. Grants hygiene -------------------------------------------
revoke all on function public.fn_deduct_stock_fifo(uuid, uuid, numeric, stock_movement_type, uuid, text, uuid, timestamptz, text) from public, anon;
revoke all on function public.fn_record_sale(uuid, timestamptz, text, jsonb) from public, anon;
revoke all on function public.fn_create_transfer(uuid, uuid, transfer_mode, text, jsonb) from public, anon;
revoke all on function public.fn_confirm_transfer(uuid, jsonb) from public, anon;
revoke all on function public.fn_update_transfer_items(uuid, jsonb) from public, anon;
revoke all on function public.fn_void_sale(uuid, text) from public, anon;
revoke all on function public.fn_record_stock_opname(uuid, jsonb, text, timestamptz) from public, anon;
revoke all on function public.fn_record_disposal(uuid, uuid, numeric, stock_movement_type, uuid, text, timestamptz) from public, anon;
revoke all on function public.fn_initial_stock_entry_batch(jsonb) from public, anon;
revoke all on function public.fn_production_forecast_inputs(date, text, integer) from public, anon;
revoke all on function public.fn_eod_report(uuid, date) from public, anon;

grant execute on function public.fn_deduct_stock_fifo(uuid, uuid, numeric, stock_movement_type, uuid, text, uuid, timestamptz, text) to authenticated;
grant execute on function public.fn_record_sale(uuid, timestamptz, text, jsonb) to authenticated;
grant execute on function public.fn_create_transfer(uuid, uuid, transfer_mode, text, jsonb) to authenticated;
grant execute on function public.fn_confirm_transfer(uuid, jsonb) to authenticated;
grant execute on function public.fn_update_transfer_items(uuid, jsonb) to authenticated;
grant execute on function public.fn_void_sale(uuid, text) to authenticated;
grant execute on function public.fn_record_stock_opname(uuid, jsonb, text, timestamptz) to authenticated;
grant execute on function public.fn_record_disposal(uuid, uuid, numeric, stock_movement_type, uuid, text, timestamptz) to authenticated;
grant execute on function public.fn_initial_stock_entry_batch(jsonb) to authenticated;
grant execute on function public.fn_production_forecast_inputs(date, text, integer) to authenticated;
grant execute on function public.fn_eod_report(uuid, date) to authenticated;
