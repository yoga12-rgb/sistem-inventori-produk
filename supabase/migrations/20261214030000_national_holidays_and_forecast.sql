-- =========================================================================
--  Production Demand Forecasting & National Holidays
--
--  Mendukung pemesanan produksi 2x sehari:
--    - Sesi Pagi  (07:00 WIB) -> jendela jual 07:00 - 15:00 WIB
--    - Sesi Sore  (15:00 WIB) -> jendela jual 15:00 - 07:00 WIB (hari +1)
--  serta klasifikasi hari Weekday / Weekend / Hari Libur Nasional.
-- =========================================================================

-- ---------- 1. Master Hari Libur Nasional --------------------------------
create table if not exists public.national_holidays (
  holiday_date date primary key,
  name         text not null check (length(trim(name)) >= 2),
  created_by   uuid references public.profiles(id) on delete set null,
  created_at   timestamptz not null default now()
);

alter table public.national_holidays enable row level security;

drop policy if exists "national_holidays_read_active" on public.national_holidays;
create policy "national_holidays_read_active"
  on public.national_holidays for select
  to authenticated
  using (public.is_active_user());

drop policy if exists "national_holidays_admin_write" on public.national_holidays;
create policy "national_holidays_admin_write"
  on public.national_holidays for all
  to authenticated
  using (public.is_super_admin())
  with check (public.is_super_admin());

-- Seed hari libur nasional Indonesia (2026 & 2027)
insert into public.national_holidays (holiday_date, name) values
  ('2026-01-01', 'Tahun Baru 2026 Masehi'),
  ('2026-01-16', 'Isra Mikraj Nabi Muhammad SAW'),
  ('2026-02-17', 'Tahun Baru Imlek 2577 Kongzili'),
  ('2026-03-19', 'Hari Suci Nyepi Tahun Baru Saka 1948'),
  ('2026-03-21', 'Hari Raya Idul Fitri 1447 H (Hari 1)'),
  ('2026-03-22', 'Hari Raya Idul Fitri 1447 H (Hari 2)'),
  ('2026-04-03', 'Wafat Yesus Kristus'),
  ('2026-04-05', 'Kebangkitan Yesus Kristus (Paskah)'),
  ('2026-05-01', 'Hari Buruh Internasional'),
  ('2026-05-14', 'Kenaikan Yesus Kristus'),
  ('2026-05-27', 'Hari Raya Idul Adha 1447 H'),
  ('2026-05-31', 'Hari Raya Waisak 2570 BE'),
  ('2026-06-01', 'Hari Lahir Pancasila'),
  ('2026-06-16', 'Tahun Baru Islam 1448 H'),
  ('2026-08-17', 'Hari Kemerdekaan Republik Indonesia'),
  ('2026-08-25', 'Maulid Nabi Muhammad SAW'),
  ('2026-12-25', 'Hari Raya Natal'),
  ('2027-01-01', 'Tahun Baru 2027 Masehi'),
  ('2027-01-05', 'Isra Mikraj Nabi Muhammad SAW'),
  ('2027-02-06', 'Tahun Baru Imlek 2578 Kongzili'),
  ('2027-03-08', 'Hari Suci Nyepi Tahun Baru Saka 1949'),
  ('2027-03-10', 'Hari Raya Idul Fitri 1448 H (Hari 1)'),
  ('2027-03-11', 'Hari Raya Idul Fitri 1448 H (Hari 2)'),
  ('2027-03-26', 'Wafat Yesus Kristus'),
  ('2027-03-28', 'Kebangkitan Yesus Kristus (Paskah)'),
  ('2027-05-01', 'Hari Buruh Internasional'),
  ('2027-05-06', 'Kenaikan Yesus Kristus'),
  ('2027-05-17', 'Hari Raya Idul Adha 1448 H'),
  ('2027-05-20', 'Hari Raya Waisak 2571 BE'),
  ('2027-06-01', 'Hari Lahir Pancasila'),
  ('2027-06-06', 'Tahun Baru Islam 1449 H'),
  ('2027-08-14', 'Maulid Nabi Muhammad SAW'),
  ('2027-08-17', 'Hari Kemerdekaan Republik Indonesia'),
  ('2027-12-25', 'Hari Raya Natal')
on conflict (holiday_date) do nothing;

-- ---------- 2. RPC Input Prediksi Produksi -----------------------------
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
  v_tz         text := 'Asia/Jakarta';
  v_start      timestamptz;
  v_end        timestamptz;
  v_sales      jsonb;
  v_dates      jsonb;
  v_stock      jsonb;
  v_in_transit jsonb;
  v_holidays   jsonb;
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
    v_start := (((p_target_date - p_lookback_days)::timestamp + interval '7 hours') at time zone v_tz);
    v_end   := ((p_target_date::timestamp) at time zone v_tz);
  else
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

  return jsonb_build_object(
    'sales_by_day', v_sales,
    'active_sale_dates', v_dates,
    'outlet_stock', v_stock,
    'in_transit', v_in_transit,
    'holidays', v_holidays
  );
end;
$$;

revoke all on function public.fn_production_forecast_inputs(date, text, integer) from public, anon;
grant execute on function public.fn_production_forecast_inputs(date, text, integer) to authenticated;
