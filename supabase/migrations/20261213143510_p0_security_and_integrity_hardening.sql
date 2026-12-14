-- =========================================================================
--  P0 Security & Data Integrity Hardening
--
--  Addresses:
--   1. Drop unused/legacy functions (_tx_current_profile, fn_initial_stock_entry)
--   2. Harden _tx_restore_source and revoke direct EXECUTE from PUBLIC/anon/authenticated
--   3. Fix SQL NULL 3-valued logic bypass on all transfer SECURITY DEFINER RPCs
--   4. Remove permissive direct write RLS on operational tables; require RPCs
--   5. Convert cashier mutation RPCs (fn_record_sale, fn_void_sale, fn_record_disposal)
--      to SECURITY DEFINER with strict active-user & outlet/owner checks
--   6. Whitelist allowed deduction movement types in fn_deduct_stock_fifo and
--      revoke direct client EXECUTE
--   7. Require is_super_admin() and FOR UPDATE row locks in production/entry RPCs
--   8. Enable security_invoker = true on v_stock_per_location
--   9. Fix transfer_loss double-deduction in fn_inventory_matrix, add sale_void &
--      transfer_loss in fn_inventory_matrix_cell, and fix cross-day void in fn_eod_report
--  10. Revoke default PUBLIC/anon EXECUTE across all public functions and grant
--      authenticated EXECUTE explicitly on intended RPCs & RLS helpers
-- =========================================================================

-- ---------- 1. Drop unused / legacy functions ----------------------------
drop function if exists public._tx_current_profile();
drop function if exists public.fn_initial_stock_entry(uuid, uuid, numeric, timestamptz, timestamptz, text);

-- ---------- 2. Harden _tx_restore_source ---------------------------------
create or replace function public._tx_restore_source(
  p_transfer_id uuid,
  p_label       text,
  p_user        uuid
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_t     record;
  v_item  record;
  v_src   record;
begin
  select * into v_t
    from public.transfers
   where id = p_transfer_id
     for update;
  if v_t.id is null then
    raise exception 'Transfer tidak ditemukan';
  end if;
  if v_t.status not in ('pending', 'in_transit') then
    raise exception 'Transfer tidak dalam status pending/in-transit';
  end if;

  for v_item in
    select * from public.transfer_items
     where transfer_id = p_transfer_id
     order by source_batch_id, id
  loop
    select * into v_src
      from public.stock_batches
     where id = v_item.source_batch_id
       for update;
    if v_src.id is null then
      raise exception 'Batch sumber sudah tidak ada — tidak dapat dipulihkan';
    end if;
    if v_src.remaining_qty + v_item.quantity > v_src.initial_qty then
      raise exception 'Pengembalian melebihi initial_qty batch sumber';
    end if;

    update public.stock_batches
       set remaining_qty = remaining_qty + v_item.quantity
     where id = v_src.id;

    insert into public.stock_movements (
      batch_id, product_id, location_id, movement_type, quantity,
      occurred_at, reference_type, reference_id, notes, created_by
    ) values (
      v_src.id, v_item.product_id, v_t.from_location_id,
      'adjustment_in', v_item.quantity, now(),
      'transfer', p_transfer_id,
      p_label || ' ' || v_t.code, p_user
    );
  end loop;
end;
$$;

-- ---------- 3. Fix active-profile & NULL-safe guards in Transfer RPCs ----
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

  for v_item in select * from jsonb_array_elements(p_items)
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

create or replace function public.fn_ship_transfer(p_transfer_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user        uuid := auth.uid();
  v_role        user_role;
  v_user_outlet uuid;
  v_t           record;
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
    raise exception 'Hanya transfer two-way yang menggunakan tahap pengiriman';
  end if;
  if v_t.status <> 'pending' then
    raise exception 'Transfer tidak dalam status pending';
  end if;
  if v_role is distinct from 'super_admin' and v_user_outlet is distinct from v_t.from_location_id then
    raise exception 'Hanya pengirim yang bisa menandai dikirim';
  end if;

  update public.transfers
     set status = 'in_transit', shipped_at = now()
   where id = p_transfer_id;
end;
$$;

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
  v_ids         uuid[];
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
    select array_agg(id) into v_ids
      from public.transfer_items
     where transfer_id = p_transfer_id;

    for v_override in select * from jsonb_array_elements(p_items)
    loop
      if (v_override->>'item_id')::uuid is null then
        raise exception 'item_id wajib di setiap entry p_items';
      end if;
      if not (v_override->>'item_id')::uuid = any(v_ids) then
        raise exception 'item_id % bukan milik transfer ini', v_override->>'item_id';
      end if;
      v_received := coalesce((v_override->>'received_qty')::numeric, 0);
      if v_received < 0 then
        raise exception 'received_qty tidak boleh negatif';
      end if;
      if v_received <> floor(v_received) then
        raise exception 'received_qty harus bilangan bulat';
      end if;
    end loop;
  end if;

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

create or replace function public.fn_cancel_transfer(p_transfer_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user        uuid := auth.uid();
  v_role        user_role;
  v_user_outlet uuid;
  v_t           record;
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
  if v_t.status not in ('pending', 'in_transit') then
    raise exception 'Hanya transfer pending/in-transit yang bisa dibatalkan';
  end if;
  if v_role is distinct from 'super_admin' and v_user_outlet is distinct from v_t.from_location_id then
    raise exception 'Hanya pengirim yang bisa membatalkan';
  end if;

  perform public._tx_restore_source(p_transfer_id, 'Pembatalan transfer', v_user);

  update public.transfers
     set status = 'cancelled'
   where id = p_transfer_id;
end;
$$;

create or replace function public.fn_reject_transfer(
  p_transfer_id uuid,
  p_reason      text default null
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
    raise exception 'Transfer one-way tidak dapat ditolak';
  end if;
  if v_t.status not in ('pending', 'in_transit') then
    raise exception 'Transfer sudah selesai atau dibatalkan';
  end if;
  if v_role is distinct from 'super_admin' and v_user_outlet is distinct from v_t.to_location_id then
    raise exception 'Hanya outlet penerima yang bisa menolak';
  end if;

  perform public._tx_restore_source(p_transfer_id, 'Penolakan transfer', v_user);

  update public.transfers
     set status = 'rejected',
         notes = coalesce(notes, '') ||
                 case when p_reason is not null and p_reason <> ''
                      then E'\nAlasan tolak: ' || p_reason
                      else '' end,
         confirmed_by = v_user
   where id = p_transfer_id;
end;
$$;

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
  v_src         record;
  v_new         jsonb;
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
    update public.stock_batches
       set remaining_qty = remaining_qty + v_old.quantity
     where id = v_old.source_batch_id;
  end loop;

  delete from public.stock_movements
   where reference_type = 'transfer'
     and reference_id   = p_transfer_id
     and movement_type  = 'transfer_out';

  delete from public.transfer_items where transfer_id = p_transfer_id;

  for v_new in select * from jsonb_array_elements(p_items)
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
      'transfer_out', v_qty, now(), 'transfer', p_transfer_id,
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

-- ---------- 4. Tighten direct-write RLS on operational tables ----------
drop policy if exists "transfers_insert_from_owned" on public.transfers;
drop policy if exists "transfers_update_participant" on public.transfers;
drop policy if exists "transfers_admin_write" on public.transfers;
create policy "transfers_admin_write"
  on public.transfers for all
  to authenticated
  using (public.is_super_admin())
  with check (public.is_super_admin());

drop policy if exists "transfer_items_write_via_transfer" on public.transfer_items;
drop policy if exists "transfer_items_admin_write" on public.transfer_items;
create policy "transfer_items_admin_write"
  on public.transfer_items for all
  to authenticated
  using (public.is_super_admin())
  with check (public.is_super_admin());

drop policy if exists "batches_write_owner_or_admin" on public.stock_batches;
drop policy if exists "batches_admin_write" on public.stock_batches;
create policy "batches_admin_write"
  on public.stock_batches for all
  to authenticated
  using (public.is_super_admin())
  with check (public.is_super_admin());

drop policy if exists "movements_write_owner_or_admin" on public.stock_movements;
drop policy if exists "movements_admin_write" on public.stock_movements;
create policy "movements_admin_write"
  on public.stock_movements for insert
  to authenticated
  with check (public.is_super_admin());

drop policy if exists "sales_write_owner_or_admin" on public.sales;
drop policy if exists "sales_insert_owner_or_admin" on public.sales;
drop policy if exists "sales_void_owner_or_admin" on public.sales;
drop policy if exists "sales_admin_write" on public.sales;
create policy "sales_admin_write"
  on public.sales for all
  to authenticated
  using (public.is_super_admin())
  with check (public.is_super_admin());

drop policy if exists "sale_items_write_owner_or_admin" on public.sale_items;
drop policy if exists "sale_items_insert_via_sale" on public.sale_items;
drop policy if exists "sale_items_admin_write" on public.sale_items;
create policy "sale_items_admin_write"
  on public.sale_items for all
  to authenticated
  using (public.is_super_admin())
  with check (public.is_super_admin());

-- ---------- 5. Harden fn_deduct_stock_fifo & cashier SECURITY DEFINER RPCs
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
  v_remaining numeric := p_quantity;
  v_user      uuid := auth.uid();
  v_take      numeric;
  v_batch     record;
  v_movement  uuid;
  v_total     numeric;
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
      and remaining_qty > 0;

  if v_total < p_quantity then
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
      p_occurred_at, p_reference_type, p_reference_id, p_notes, v_user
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
      order by produced_at asc, created_at asc, id asc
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
      p_occurred_at, p_reference_type, p_reference_id, p_notes, v_user
    )
    returning id into v_movement;

    v_remaining := v_remaining - v_take;
    return next (v_batch.id, v_take, v_movement)::public.stock_deduction_line;
  end loop;

  if v_remaining > 0 then
    raise exception 'Stok tidak cukup setelah FIFO scan (sisa %)', v_remaining;
  end if;

  return;
end;
$$;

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

  for v_item in select * from jsonb_array_elements(p_items)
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

create or replace function public.fn_void_sale(
  p_sale_id  uuid,
  p_reason   text default null
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user        uuid := auth.uid();
  v_role        user_role;
  v_user_outlet uuid;
  v_now         timestamptz := now();
  v_location_id uuid;
  v_created_by  uuid;
  v_occurred_at timestamptz;
  v_voided_at   timestamptz;
  v_mv          record;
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
    update public.stock_batches
       set remaining_qty = remaining_qty + v_mv.quantity
     where id = v_mv.batch_id;

    insert into public.stock_movements (
      batch_id, product_id, location_id, movement_type, quantity,
      occurred_at, reference_type, reference_id, notes, created_by
    ) values (
      v_mv.batch_id, v_mv.product_id, v_mv.location_id,
      'sale_void', v_mv.quantity,
      v_now, 'sale_void', p_sale_id,
      coalesce(nullif(trim(p_reason), ''), 'Pembatalan transaksi'),
      v_user
    );
  end loop;
end;
$$;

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

  for v_line in
    select * from public.fn_deduct_stock_fifo(
      p_product_id, p_location_id, p_quantity, p_movement_type, p_batch_id,
      'disposal', null, coalesce(p_occurred_at, now()), p_notes
    )
  loop
    v_total := v_total + v_line.quantity_taken;
  end loop;

  return v_total;
end;
$$;

-- ---------- 6. Harden Super-Admin production/entry RPCs + FOR UPDATE -----
create or replace function public.fn_record_production(
  p_product_id   uuid,
  p_location_id  uuid,
  p_quantity     numeric,
  p_produced_at  timestamptz default now(),
  p_expires_at   timestamptz default null,
  p_notes        text default null
) returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_loc_type   location_type;
  v_perishable boolean;
  v_batch_id   uuid;
  v_user       uuid := auth.uid();
begin
  if not public.is_super_admin() then
    raise exception 'Hanya Super Admin yang bisa mencatat produksi';
  end if;
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'Kuantitas harus > 0';
  end if;
  if p_quantity <> floor(p_quantity) then
    raise exception 'Kuantitas harus bilangan bulat';
  end if;
  if p_quantity < 1 then
    raise exception 'Kuantitas minimal 1';
  end if;

  select type into v_loc_type
    from public.locations
   where id = p_location_id and is_active = true;
  if v_loc_type is null then
    raise exception 'Lokasi tidak ditemukan atau tidak aktif';
  end if;
  if v_loc_type <> 'central_kitchen' then
    raise exception 'Produksi hanya diperbolehkan di Central Pastry';
  end if;

  select is_perishable into v_perishable
    from public.products
   where id = p_product_id and is_active = true;
  if v_perishable is null then
    raise exception 'Produk tidak ditemukan atau tidak aktif';
  end if;

  insert into public.stock_batches (
    product_id, location_id, produced_at, expires_at,
    initial_qty, remaining_qty, notes, created_by
  ) values (
    p_product_id, p_location_id, coalesce(p_produced_at, now()),
    case when v_perishable then p_expires_at else null end,
    p_quantity, p_quantity, p_notes, v_user
  )
  returning id into v_batch_id;

  insert into public.stock_movements (
    batch_id, product_id, location_id, movement_type, quantity,
    occurred_at, reference_type, reference_id, notes, created_by
  ) values (
    v_batch_id, p_product_id, p_location_id, 'production_in', p_quantity,
    coalesce(p_produced_at, now()), 'production', v_batch_id, p_notes, v_user
  );

  return v_batch_id;
end;
$$;

create or replace function public.fn_record_production_batch(
  p_location_id  uuid,
  p_produced_at  timestamptz,
  p_items        jsonb
) returns uuid[]
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_loc_type   location_type;
  v_user       uuid := auth.uid();
  v_item       jsonb;
  v_pid        uuid;
  v_qty        numeric;
  v_expires    timestamptz;
  v_perishable boolean;
  v_shelf      integer;
  v_batch_id   uuid;
  v_ids        uuid[] := array[]::uuid[];
  v_produced   timestamptz;
begin
  if not public.is_super_admin() then
    raise exception 'Hanya Super Admin yang bisa mencatat produksi';
  end if;

  select type into v_loc_type
    from public.locations
   where id = p_location_id and is_active = true;
  if v_loc_type is null then
    raise exception 'Lokasi tidak ditemukan atau tidak aktif';
  end if;
  if v_loc_type <> 'central_kitchen' then
    raise exception 'Produksi hanya diperbolehkan di Central Pastry';
  end if;

  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Minimal satu item';
  end if;

  v_produced := coalesce(p_produced_at, now());

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    v_pid := (v_item->>'product_id')::uuid;
    v_qty := (v_item->>'quantity')::numeric;
    v_expires := nullif((v_item->>'expires_at'), '')::timestamptz;

    if v_pid is null then
      raise exception 'Produk tidak boleh kosong';
    end if;
    if v_qty is null or v_qty <= 0 then
      raise exception 'Kuantitas harus > 0';
    end if;
    if v_qty <> floor(v_qty) then
      raise exception 'Kuantitas harus bilangan bulat';
    end if;
    if v_qty < 1 then
      raise exception 'Kuantitas minimal 1';
    end if;

    select is_perishable, default_shelf_life_hours
      into v_perishable, v_shelf
      from public.products
      where id = v_pid and is_active = true;

    if v_perishable is null then
      raise exception 'Produk tidak ditemukan atau tidak aktif';
    end if;

    if v_perishable and v_expires is null and v_shelf is not null then
      v_expires := v_produced + make_interval(hours => v_shelf);
    elsif not v_perishable then
      v_expires := null;
    end if;

    insert into public.stock_batches (
      product_id, location_id, produced_at, expires_at,
      initial_qty, remaining_qty, created_by
    ) values (
      v_pid, p_location_id, v_produced,
      case when v_perishable then v_expires else null end,
      v_qty, v_qty, v_user
    )
    returning id into v_batch_id;

    insert into public.stock_movements (
      batch_id, product_id, location_id, movement_type, quantity,
      occurred_at, reference_type, reference_id, created_by
    ) values (
      v_batch_id, v_pid, p_location_id, 'production_in', v_qty,
      v_produced, 'production', v_batch_id, v_user
    );

    v_ids := array_append(v_ids, v_batch_id);
  end loop;

  return v_ids;
end;
$$;

create or replace function public.fn_record_stock_entry(
  p_product_id   uuid,
  p_location_id  uuid,
  p_quantity     numeric,
  p_entered_at   timestamptz default now(),
  p_notes        text default null
) returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_perishable boolean;
  v_batch_id   uuid;
  v_user       uuid := auth.uid();
begin
  if not public.is_super_admin() then
    raise exception 'Hanya Super Admin yang bisa mencatat stok masuk';
  end if;
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'Kuantitas harus > 0';
  end if;
  if p_quantity <> floor(p_quantity) then
    raise exception 'Kuantitas harus bilangan bulat';
  end if;
  if p_quantity < 1 then
    raise exception 'Kuantitas minimal 1';
  end if;

  if not exists (
    select 1 from public.locations where id = p_location_id and is_active = true
  ) then
    raise exception 'Lokasi tidak ditemukan atau tidak aktif';
  end if;

  select is_perishable into v_perishable
    from public.products
   where id = p_product_id and is_active = true;
  if v_perishable is null then
    raise exception 'Produk tidak ditemukan atau tidak aktif';
  end if;
  if v_perishable then
    raise exception 'Untuk produk perishable, gunakan fn_record_production';
  end if;

  insert into public.stock_batches (
    product_id, location_id, produced_at, expires_at,
    initial_qty, remaining_qty, notes, created_by
  ) values (
    p_product_id, p_location_id, coalesce(p_entered_at, now()), null,
    p_quantity, p_quantity, p_notes, v_user
  )
  returning id into v_batch_id;

  insert into public.stock_movements (
    batch_id, product_id, location_id, movement_type, quantity,
    occurred_at, reference_type, reference_id, notes, created_by
  ) values (
    v_batch_id, p_product_id, p_location_id, 'entry_in', p_quantity,
    coalesce(p_entered_at, now()), 'entry', v_batch_id, p_notes, v_user
  );

  return v_batch_id;
end;
$$;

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

create or replace function public.fn_void_production(
  p_batch_id   uuid,
  p_reason     text default null
) returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_remaining    numeric;
  v_product_id   uuid;
  v_location_id  uuid;
  v_user         uuid := auth.uid();
begin
  if not public.is_super_admin() then
    raise exception 'Hanya Super Admin yang bisa menghapus produksi';
  end if;

  select remaining_qty, product_id, location_id
    into v_remaining, v_product_id, v_location_id
    from public.stock_batches
    where id = p_batch_id
    for update;

  if v_remaining is null then
    raise exception 'Batch tidak ditemukan';
  end if;

  if v_remaining <= 0 then
    raise exception 'Batch sudah habis';
  end if;

  update public.stock_batches
    set remaining_qty = 0,
        notes = case when p_reason is not null then p_reason else notes end
    where id = p_batch_id;

  insert into public.stock_movements (
    batch_id, product_id, location_id, movement_type, quantity,
    occurred_at, reference_type, reference_id, notes, created_by
  ) values (
    p_batch_id, v_product_id, v_location_id, 'adjustment_out'::stock_movement_type, v_remaining,
    now(), 'production_void', p_batch_id,
    coalesce(p_reason, 'Produksi dihapus / dibatalkan'),
    v_user
  );
end;
$$;

-- ---------- 7. Enforce RLS on v_stock_per_location ----------------------
alter view public.v_stock_per_location set (security_invoker = true);
revoke all on public.v_stock_per_location from anon, public;
grant select on public.v_stock_per_location to authenticated;

-- ---------- 8. Fix Matrix & EOD reporting accuracy -----------------------
create or replace function public.fn_inventory_matrix(
  p_date         date,
  p_location_id  uuid default null
) returns setof public.inventory_matrix_row
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_tz    text := 'Asia/Jakarta';
  v_start timestamptz;
  v_end   timestamptz;
begin
  v_start := (p_date::timestamp        at time zone v_tz);
  v_end   := ((p_date + 1)::timestamp  at time zone v_tz);

  return query
  with day_movs as (
    select m.product_id, m.location_id, m.movement_type, m.quantity
      from public.stock_movements m
     where m.occurred_at >= v_start
       and m.occurred_at <  v_end
       and (p_location_id is null or m.location_id = p_location_id)
  ),
  before_movs as (
    select m.product_id, m.location_id,
           sum(case
                 when m.movement_type in (
                   'production_in','entry_in','transfer_in','adjustment_in',
                   'sale_void'
                 ) then m.quantity
                 when m.movement_type in (
                   'sale_out','expired_out','damage_out','compliment_out',
                   'tester_out','adjustment_out','transfer_out'
                 ) then -m.quantity
                 else 0
               end) as net_before
      from public.stock_movements m
     where m.occurred_at < v_start
       and (p_location_id is null or m.location_id = p_location_id)
     group by m.product_id, m.location_id
  ),
  agg_day as (
    select
      product_id, location_id,
      coalesce(sum(case when movement_type='production_in'  then quantity end), 0) as produced_in,
      coalesce(sum(case when movement_type='entry_in'       then quantity end), 0) as entered_in,
      coalesce(sum(case when movement_type='transfer_in'    then quantity end), 0) as transfer_in,
      coalesce(sum(case when movement_type='transfer_out'   then quantity end), 0) as transfer_out,
      coalesce(sum(case when movement_type='transfer_loss'  then quantity end), 0) as transfer_loss,
      coalesce(sum(case when movement_type='sale_out'       then quantity end), 0)
        - coalesce(sum(case when movement_type='sale_void'  then quantity end), 0) as sold,
      coalesce(sum(case when movement_type='expired_out'    then quantity end), 0) as expired_out,
      coalesce(sum(case when movement_type='damage_out'     then quantity end), 0) as damage_out,
      coalesce(sum(case when movement_type='compliment_out' then quantity end), 0) as compliment_out,
      coalesce(sum(case when movement_type='tester_out'     then quantity end), 0) as tester_out,
      coalesce(sum(case when movement_type='adjustment_in'  then quantity end), 0) as adjustment_in,
      coalesce(sum(case when movement_type='adjustment_out' then quantity end), 0) as adjustment_out
    from day_movs
    group by product_id, location_id
  ),
  combined as (
    select coalesce(d.product_id,  b.product_id)  as product_id,
           coalesce(d.location_id, b.location_id) as location_id,
           coalesce(b.net_before, 0)              as opening,
           coalesce(d.produced_in, 0)             as produced_in,
           coalesce(d.entered_in, 0)              as entered_in,
           coalesce(d.transfer_in, 0)             as transfer_in,
           coalesce(d.transfer_out, 0)            as transfer_out,
           coalesce(d.transfer_loss, 0)           as transfer_loss,
           coalesce(d.sold, 0)                    as sold,
           coalesce(d.expired_out, 0)             as expired_out,
           coalesce(d.damage_out, 0)              as damage_out,
           coalesce(d.compliment_out, 0)          as compliment_out,
           coalesce(d.tester_out, 0)              as tester_out,
           coalesce(d.adjustment_in, 0)           as adjustment_in,
           coalesce(d.adjustment_out, 0)          as adjustment_out
      from agg_day d
      full outer join before_movs b
        on d.product_id = b.product_id
       and d.location_id = b.location_id
  )
  select c.product_id,
         p.sku, p.name, p.unit, p.is_perishable,
         c.location_id, l.code, l.name,
         c.opening,
         c.produced_in, c.entered_in,
         c.transfer_in, c.transfer_out,
         c.sold,
         c.expired_out, c.damage_out,
         c.adjustment_in, c.adjustment_out,
         (c.opening
          + c.produced_in + c.entered_in
          + c.transfer_in + c.adjustment_in
          - c.transfer_out - c.sold
          - c.expired_out - c.damage_out
          - c.compliment_out - c.tester_out
          - c.adjustment_out) as closing,
         c.compliment_out,
         c.tester_out,
         c.transfer_loss
    from combined c
    join public.products  p on p.id = c.product_id
    join public.locations l on l.id = c.location_id
    left join public.product_categories pc on pc.id = p.category_id
   where not (
        c.opening = 0
    and c.produced_in = 0 and c.entered_in = 0
    and c.transfer_in = 0 and c.transfer_out = 0
    and c.transfer_loss = 0
    and c.sold = 0
    and c.expired_out = 0 and c.damage_out = 0
    and c.compliment_out = 0 and c.tester_out = 0
    and c.adjustment_in = 0 and c.adjustment_out = 0
   )
   order by coalesce(pc.sort, 999999), p.name, l.code;
end;
$$;

create or replace function public.fn_inventory_matrix_cell(
  p_product_id   uuid,
  p_location_id  uuid,
  p_date         date,
  p_kind         text
) returns table (
  movement_id    uuid,
  occurred_at    timestamptz,
  movement_type  stock_movement_type,
  quantity       numeric,
  batch_id       uuid,
  produced_at    timestamptz,
  reference_type text,
  reference_id   uuid,
  notes          text,
  actor_name     text
)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_tz    text := 'Asia/Jakarta';
  v_start timestamptz := (p_date::timestamp at time zone v_tz);
  v_end   timestamptz := ((p_date + 1)::timestamp at time zone v_tz);
  v_types stock_movement_type[];
begin
  case lower(p_kind)
    when 'produced'        then v_types := array['production_in']::stock_movement_type[];
    when 'entered'         then v_types := array['entry_in']::stock_movement_type[];
    when 'transfer_in'     then v_types := array['transfer_in']::stock_movement_type[];
    when 'transfer_out'    then v_types := array['transfer_out']::stock_movement_type[];
    when 'transfer_loss'   then v_types := array['transfer_loss']::stock_movement_type[];
    when 'sold'            then v_types := array['sale_out','sale_void']::stock_movement_type[];
    when 'expired'         then v_types := array['expired_out']::stock_movement_type[];
    when 'damage'          then v_types := array['damage_out']::stock_movement_type[];
    when 'compliment'      then v_types := array['compliment_out']::stock_movement_type[];
    when 'tester'          then v_types := array['tester_out']::stock_movement_type[];
    when 'adjustment_in'   then v_types := array['adjustment_in']::stock_movement_type[];
    when 'adjustment_out'  then v_types := array['adjustment_out']::stock_movement_type[];
    when 'in'              then v_types := array['production_in','entry_in','transfer_in','adjustment_in','sale_void']::stock_movement_type[];
    when 'out'             then v_types := array['sale_out','transfer_out','expired_out','damage_out','compliment_out','tester_out','adjustment_out']::stock_movement_type[];
    else
      raise exception 'Kind tidak dikenal: %', p_kind;
  end case;

  return query
  select m.id, m.occurred_at, m.movement_type, m.quantity,
         b.id, b.produced_at,
         m.reference_type, m.reference_id, m.notes,
         pr.full_name
    from public.stock_movements m
    left join public.stock_batches b on b.id = m.batch_id
    left join public.profiles      pr on pr.id = m.created_by
   where m.product_id  = p_product_id
     and m.location_id = p_location_id
     and m.occurred_at >= v_start
     and m.occurred_at <  v_end
     and m.movement_type = any(v_types)
   order by m.occurred_at desc;
end;
$$;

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
  v_start    timestamptz;
  v_end      timestamptz;
  v_sold     jsonb;
  v_stock    jsonb;
  v_disposal jsonb;
begin
  v_start := (p_date::timestamp at time zone v_tz);
  v_end   := ((p_date + 1)::timestamp at time zone v_tz);

  -- Penjualan: hitung hanya sale_out yang header sales-nya belum di-void
  -- sehingga void lintas-hari tidak memotong penjualan hari lain.
  select coalesce(jsonb_agg(j order by j->>'name'), '[]'::jsonb)
    into v_sold
  from (
    select jsonb_build_object(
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
     group by m.product_id, p.sku, p.name, p.unit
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
           coalesce(jsonb_agg(j order by j->>'name'), '[]'::jsonb) as items
      from (
        select case m.movement_type
                 when 'expired_out'    then 'expired'
                 when 'damage_out'     then 'damage'
                 when 'compliment_out' then 'compliment'
                 when 'tester_out'     then 'tester'
                 when 'adjustment_out' then 'adjustment'
               end as category,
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
         group by m.movement_type, m.product_id, p.sku, p.name, p.unit
      ) per_movement
     group by category
  ) per_cat;

  with batch_dates as (
    select b.product_id, p.sku, p.name, p.unit,
           (b.produced_at at time zone v_tz)::date as batch_date,
           sum(b.remaining_qty) as qty
      from public.stock_batches b
      join public.products p on p.id = b.product_id
     where b.location_id = p_location_id
       and b.remaining_qty > 0
     group by b.product_id, p.sku, p.name, p.unit, batch_date
  ),
  per_product as (
    select product_id, sku, name, unit,
           sum(qty) as total,
           jsonb_agg(
             jsonb_build_object('date', batch_date, 'qty', qty)
             order by batch_date desc
           ) as batches
      from batch_dates
     group by product_id, sku, name, unit
  )
  select coalesce(jsonb_agg(
           jsonb_build_object(
             'product_id', product_id,
             'sku',  sku,
             'name', name,
             'unit', unit,
             'total', total,
             'batches', batches
           ) order by name
         ), '[]'::jsonb)
    into v_stock
  from per_product;

  return jsonb_build_object(
    'sold', v_sold,
    'disposal', v_disposal,
    'stock_now', v_stock
  );
end;
$$;

-- ---------- 9. Lock down EXECUTE grants on all public functions ----------
do $$
declare
  fn record;
begin
  for fn in
    select p.oid::regprocedure as sig
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.prokind = 'f'
  loop
    execute format('revoke execute on function %s from public, anon', fn.sig);
  end loop;
end;
$$;

revoke all on function public._tx_restore_source(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.fn_deduct_stock_fifo(uuid, uuid, numeric, stock_movement_type, uuid, text, uuid, timestamptz, text) from public, anon, authenticated;

grant execute on function public.is_active_user() to authenticated;
grant execute on function public.current_role() to authenticated;
grant execute on function public.current_outlet_id() to authenticated;
grant execute on function public.is_super_admin() to authenticated;
grant execute on function public.fn_record_production(uuid, uuid, numeric, timestamptz, timestamptz, text) to authenticated;
grant execute on function public.fn_record_production_batch(uuid, timestamptz, jsonb) to authenticated;
grant execute on function public.fn_record_stock_entry(uuid, uuid, numeric, timestamptz, text) to authenticated;
grant execute on function public.fn_update_production_qty(uuid, numeric, text) to authenticated;
grant execute on function public.fn_void_production(uuid, text) to authenticated;
grant execute on function public.fn_initial_stock_entry_batch(jsonb) to authenticated;
grant execute on function public.fn_record_sale(uuid, timestamptz, text, jsonb) to authenticated;
grant execute on function public.fn_void_sale(uuid, text) to authenticated;
grant execute on function public.fn_record_disposal(uuid, uuid, numeric, stock_movement_type, uuid, text, timestamptz) to authenticated;
grant execute on function public.fn_create_transfer(uuid, uuid, transfer_mode, text, jsonb) to authenticated;
grant execute on function public.fn_ship_transfer(uuid) to authenticated;
grant execute on function public.fn_confirm_transfer(uuid, jsonb) to authenticated;
grant execute on function public.fn_cancel_transfer(uuid) to authenticated;
grant execute on function public.fn_reject_transfer(uuid, text) to authenticated;
grant execute on function public.fn_update_transfer_items(uuid, jsonb) to authenticated;
grant execute on function public.fn_eod_report(uuid, date) to authenticated;
grant execute on function public.fn_inventory_matrix(date, uuid) to authenticated;
grant execute on function public.fn_inventory_matrix_cell(uuid, uuid, date, text) to authenticated;
