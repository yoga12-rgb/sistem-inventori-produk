-- =========================================================================
--  P2 Database Hardening & Domain Constraints
--
--  Addresses:
--   1. Set explicit `search_path = public` on trigger functions
--   2. Add domain CHECK constraints on products & transfer_items
--   3. Harden fn_confirm_transfer (reject duplicate item_id, null received_qty,
--      and received_qty > quantity upfront)
--   4. Deterministic item locking order in fn_record_sale
--   5. Prevent resurrecting voided production batches in fn_update_production_qty
--   6. Explicit integer validation in fn_initial_stock_entry_batch
-- =========================================================================

-- ---------- 1. Harden trigger functions with explicit search_path --------
create or replace function public.tg_set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create or replace function public.tg_batch_set_expiry()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_is_perishable boolean;
  v_shelf_hours   integer;
begin
  select is_perishable, default_shelf_life_hours
    into v_is_perishable, v_shelf_hours
    from public.products
    where id = new.product_id;

  if v_is_perishable and new.expires_at is null and v_shelf_hours is not null then
    new.expires_at := new.produced_at + make_interval(hours => v_shelf_hours);
  elsif not v_is_perishable then
    new.expires_at := null;
  end if;

  return new;
end;
$$;

-- ---------- 2. Idempotent domain CHECK constraints -----------------------
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.products'::regclass
       and conname = 'products_expiry_warning_nonneg'
  ) then
    alter table public.products
      add constraint products_expiry_warning_nonneg
      check (expiry_warning_hours >= 0);
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.products'::regclass
       and conname = 'products_expiry_discount_range'
  ) then
    alter table public.products
      add constraint products_expiry_discount_range
      check (expiry_discount_percent >= 0 and expiry_discount_percent <= 100);
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.transfer_items'::regclass
       and conname = 'transfer_items_received_qty_int'
  ) then
    alter table public.transfer_items
      add constraint transfer_items_received_qty_int
      check (received_qty is null or received_qty = floor(received_qty));
  end if;
end;
$$;

-- ---------- 3. Harden fn_confirm_transfer --------------------------------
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

-- ---------- 4. Deterministic item locking order in fn_record_sale --------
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

  insert into public.sales (location_id, occurred_at, notes, created_by)
       values (p_location_id, coalesce(p_occurred_at, now()), p_notes, v_user)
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
      p_occurred_at    => coalesce(p_occurred_at, now()),
      p_notes          => null
    );
  end loop;

  return v_sale_id;
end;
$$;

-- ---------- 5. Prevent editing voided batches in fn_update_production_qty
create or replace function public.fn_update_production_qty(
  p_batch_id   uuid,
  p_new_qty    numeric,
  p_reason     text default null
) returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_old_qty        numeric;
  v_remaining      numeric;
  v_used_qty       numeric;
  v_diff           numeric;
  v_product_id     uuid;
  v_location_id    uuid;
  v_user           uuid := auth.uid();
  v_movement_type  stock_movement_type;
begin
  if not public.is_super_admin() then
    raise exception 'Hanya Super Admin yang bisa mengubah qty produksi';
  end if;

  if p_new_qty is null or p_new_qty <= 0 then
    raise exception 'Kuantitas baru harus > 0';
  end if;
  if p_new_qty <> floor(p_new_qty) then
    raise exception 'Kuantitas harus bilangan bulat';
  end if;

  select initial_qty, remaining_qty, product_id, location_id
    into v_old_qty, v_remaining, v_product_id, v_location_id
    from public.stock_batches
    where id = p_batch_id
    for update;

  if v_old_qty is null then
    raise exception 'Batch tidak ditemukan';
  end if;

  if exists (
    select 1
      from public.stock_movements
     where reference_type = 'production_void'
       and reference_id = p_batch_id
  ) then
    raise exception 'Batch yang sudah di-void tidak dapat diubah';
  end if;

  v_used_qty := v_old_qty - v_remaining;

  if p_new_qty < v_used_qty then
    raise exception 'Qty baru (%) tidak boleh kurang dari qty yang sudah terpakai (%)', p_new_qty, v_used_qty;
  end if;

  v_diff := p_new_qty - v_old_qty;
  if v_diff > 0 then
    v_movement_type := 'adjustment_in'::stock_movement_type;
  else
    v_movement_type := 'adjustment_out'::stock_movement_type;
  end if;

  update public.stock_batches
    set initial_qty = p_new_qty,
        remaining_qty = remaining_qty + v_diff,
        notes = case when p_reason is not null then p_reason else notes end
    where id = p_batch_id;

  if v_diff <> 0 then
    insert into public.stock_movements (
      batch_id, product_id, location_id, movement_type, quantity,
      occurred_at, reference_type, reference_id, notes, created_by
    ) values (
      p_batch_id, v_product_id, v_location_id, v_movement_type, abs(v_diff),
      now(), 'production_edit', p_batch_id,
      case when p_reason is not null then p_reason
           else format(
             'Penyesuaian qty produksi: %s -> %s',
             to_char(v_old_qty, 'FM999999999999990'),
             to_char(p_new_qty, 'FM999999999999990')
           )
      end,
      v_user
    );
  end if;
end;
$$;

-- ---------- 6. Explicit integer qty check in fn_initial_stock_entry_batch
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

    insert into public.stock_batches (
      product_id, location_id, produced_at, expires_at,
      initial_qty, remaining_qty, notes, created_by
    ) values (
      v_product_id,
      v_location_id,
      coalesce(v_produced_at, now()),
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
      coalesce(v_produced_at, now()),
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

-- ---------- 7. Grants hygiene --------------------------------------------
revoke execute on function public.tg_set_updated_at() from public, anon;
revoke execute on function public.tg_batch_set_expiry() from public, anon;
revoke execute on function public.fn_confirm_transfer(uuid, jsonb) from public, anon;
revoke execute on function public.fn_record_sale(uuid, timestamptz, text, jsonb) from public, anon;
revoke execute on function public.fn_update_production_qty(uuid, numeric, text) from public, anon;
revoke execute on function public.fn_initial_stock_entry_batch(jsonb) from public, anon;

grant execute on function public.fn_confirm_transfer(uuid, jsonb) to authenticated;
grant execute on function public.fn_record_sale(uuid, timestamptz, text, jsonb) to authenticated;
grant execute on function public.fn_update_production_qty(uuid, numeric, text) to authenticated;
grant execute on function public.fn_initial_stock_entry_batch(jsonb) to authenticated;
