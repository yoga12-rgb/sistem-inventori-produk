-- =========================================================================
--  Audit Bugfixes: Integritas Batch Void, Prediksi Akurat, Laporan EOD
--  Historis, Drilldown Matrix Konsisten, & Opname/Disposal Hardening
-- =========================================================================

-- ---------- 1. Forecast RPC: abaikan batch expired & sesi berjalan -------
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
  v_tz          text := 'Asia/Jakarta';
  v_shift_start timestamptz;
  v_start       timestamptz;
  v_end         timestamptz;
  v_sales       jsonb;
  v_dates       jsonb;
  v_stock       jsonb;
  v_in_transit  jsonb;
  v_holidays    jsonb;
  v_baselines   jsonb;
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
      and (b.expires_at is null or b.expires_at > v_shift_start)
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
    where t.status in ('pending', 'in_transit')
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

revoke all on function public.fn_production_forecast_inputs(date, text, integer) from public, anon;
grant execute on function public.fn_production_forecast_inputs(date, text, integer) to authenticated;

-- ---------- 2. Matrix cell drilldown 'in' cocok dengan kolom UI -----------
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
    when 'in'              then v_types := array['production_in','entry_in','adjustment_in']::stock_movement_type[];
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

grant execute on function public.fn_inventory_matrix_cell(uuid, uuid, date, text) to authenticated;

-- ---------- 3. Laporan EOD historis: hitung stok pada akhir hari p_date --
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

  if p_date >= v_today then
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
         and m.occurred_at < v_end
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
      select ba.product_id, p.sku, p.name, p.unit,
             ba.batch_date,
             sum(ba.qty) as qty
        from batch_as_of ba
        join public.products p on p.id = ba.product_id
       group by ba.product_id, p.sku, p.name, p.unit, ba.batch_date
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
  end if;

  return jsonb_build_object(
    'sold', v_sold,
    'disposal', v_disposal,
    'stock_now', v_stock
  );
end;
$$;

-- ---------- 4. Cegah kebangkitan batch produksi yang sudah di-void -------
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

  if exists (
    select 1
      from public.stock_movements mv
     where mv.batch_id = p_batch_id
       and mv.reference_type = 'production_void'
  ) then
    raise exception 'Batch produksi sudah dibatalkan sebelumnya';
  end if;

  if exists (
    select 1
      from public.transfer_items ti
      join public.transfers t on t.id = ti.transfer_id
     where ti.source_batch_id = p_batch_id
       and t.status in ('pending', 'in_transit')
  ) then
    raise exception 'Batch masih memiliki transfer pending atau in-transit — batalkan transfer terlebih dahulu';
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
    if exists (
      select 1
        from public.stock_movements mv
       where mv.batch_id = v_src.id
         and mv.reference_type = 'production_void'
    ) then
      raise exception 'Batch sumber sudah di-void; stok tidak dapat dipulihkan';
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

revoke all on function public._tx_restore_source(uuid, text, uuid) from public, anon, authenticated;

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
  end loop;
end;
$$;

-- ---------- 5. Opname string "5.0", disposal active-location & Realtime --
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

alter table public.transfers replica identity full;
