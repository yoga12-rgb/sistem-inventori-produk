-- =========================================================================
--  Baseline Historis Sep-Des 2026 (104 hari Google Sheets) & Urutan SKU Sheet
--
--  1. Tambah kolom `products.sort_order` + constraint non-negatif & indeks agar
--     urutan produk di POS, Stok, Opname, Matrix, Produksi, dan Laporan WA
--     sama persis dengan urutan baris pada Google Sheets kasir.
--  2. Isi `sort_order` 1..28 untuk seluruh SKU aktif.
--  3. Perbarui `production_forecast_baselines` dengan data gabungan Sep-Des
--     2026 (104 hari valid: 59 weekday Sen-Kam, 45 weekend Jum-Min).
--  4. Perbarui `fn_inventory_matrix` agar mengurutkan berdasarkan `p.sort_order`.
-- =========================================================================

alter table public.products
  add column if not exists sort_order integer not null default 999;

do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conname = 'products_sort_order_nonneg'
       and conrelid = 'public.products'::regclass
  ) then
    alter table public.products
      add constraint products_sort_order_nonneg check (sort_order >= 0);
  end if;
end
$$;

create index if not exists idx_products_sort_order
  on public.products (sort_order, name);

update public.products as p
   set sort_order = v.sort_order
  from (
    values
    ('SO', 1),
    ('SP', 2),
    ('AO', 3),
    ('AP', 4),
    ('SOM', 5),
    ('SPM', 6),
    ('AOM', 7),
    ('APM', 8),
    ('BK', 9),
    ('BC', 10),
    ('BD', 11),
    ('DS', 12),
    ('DSM', 13),
    ('ASO100', 14),
    ('ASP100', 15),
    ('AA100', 16),
    ('AAP100', 17),
    ('ASO200', 18),
    ('ASP200', 19),
    ('AA200', 20),
    ('AAP200', 21),
    ('SIS', 22),
    ('SIT', 23),
    ('BOX2', 24),
    ('BOX4', 25),
    ('BOX12', 26),
    ('B-AG', 27),
    ('B-AGM', 28)
  ) as v(sku, sort_order)
 where p.sku = v.sku;

insert into public.production_forecast_baselines (
  location_id, product_id, history_group, daily_avg, sample_days, source_label
)
select
  l.id,
  p.id,
  v.history_group,
  v.daily_avg,
  v.sample_days,
  'Sep-Des 2026'
from (
  values
    ('PML', 'AA100', 'weekday', 0.166, 59),
    ('PML', 'AA100', 'weekend_or_holiday', 0.095, 45),
    ('PML', 'AA200', 'weekday', 0.046, 59),
    ('PML', 'AA200', 'weekend_or_holiday', 0.171, 45),
    ('PML', 'AAP100', 'weekday', 0.047, 59),
    ('PML', 'AAP100', 'weekend_or_holiday', 0.062, 45),
    ('PML', 'AAP200', 'weekday', 0.172, 59),
    ('PML', 'AAP200', 'weekend_or_holiday', 0.079, 45),
    ('PML', 'AO', 'weekday', 1.418, 59),
    ('PML', 'AO', 'weekend_or_holiday', 1.859, 45),
    ('PML', 'AOM', 'weekday', 1.725, 59),
    ('PML', 'AOM', 'weekend_or_holiday', 2.951, 45),
    ('PML', 'AP', 'weekday', 0.970, 59),
    ('PML', 'AP', 'weekend_or_holiday', 1.497, 45),
    ('PML', 'APM', 'weekday', 1.329, 59),
    ('PML', 'APM', 'weekend_or_holiday', 1.901, 45),
    ('PML', 'ASO100', 'weekday', 0.287, 59),
    ('PML', 'ASO100', 'weekend_or_holiday', 0.573, 45),
    ('PML', 'ASO200', 'weekday', 0.443, 59),
    ('PML', 'ASO200', 'weekend_or_holiday', 0.612, 45),
    ('PML', 'ASP100', 'weekday', 0.058, 59),
    ('PML', 'ASP100', 'weekend_or_holiday', 0.148, 45),
    ('PML', 'ASP200', 'weekday', 0.137, 59),
    ('PML', 'ASP200', 'weekend_or_holiday', 0.063, 45),
    ('PML', 'BC', 'weekday', 2.861, 59),
    ('PML', 'BC', 'weekend_or_holiday', 4.611, 45),
    ('PML', 'BD', 'weekday', 0.878, 59),
    ('PML', 'BD', 'weekend_or_holiday', 1.304, 45),
    ('PML', 'BK', 'weekday', 2.714, 59),
    ('PML', 'BK', 'weekend_or_holiday', 4.635, 45),
    ('PML', 'BOX12', 'weekday', 0.032, 59),
    ('PML', 'BOX12', 'weekend_or_holiday', 0.092, 45),
    ('PML', 'BOX2', 'weekday', 0.165, 59),
    ('PML', 'BOX2', 'weekend_or_holiday', 0.418, 45),
    ('PML', 'BOX4', 'weekday', 0.116, 59),
    ('PML', 'BOX4', 'weekend_or_holiday', 0.403, 45),
    ('PML', 'DS', 'weekday', 0.907, 59),
    ('PML', 'DS', 'weekend_or_holiday', 1.099, 45),
    ('PML', 'DSM', 'weekday', 1.411, 59),
    ('PML', 'DSM', 'weekend_or_holiday', 1.914, 45),
    ('PML', 'SIS', 'weekday', 0.084, 59),
    ('PML', 'SIS', 'weekend_or_holiday', 0.115, 45),
    ('PML', 'SIT', 'weekday', 0.141, 59),
    ('PML', 'SIT', 'weekend_or_holiday', 0.129, 45),
    ('PML', 'SO', 'weekday', 6.073, 59),
    ('PML', 'SO', 'weekend_or_holiday', 10.678, 45),
    ('PML', 'SOM', 'weekday', 3.856, 59),
    ('PML', 'SOM', 'weekend_or_holiday', 5.847, 45),
    ('PML', 'SP', 'weekday', 3.267, 59),
    ('PML', 'SP', 'weekend_or_holiday', 4.706, 45),
    ('PML', 'SPM', 'weekday', 2.580, 59),
    ('PML', 'SPM', 'weekend_or_holiday', 4.952, 45),
    ('DGO', 'AA100', 'weekday', 0.025, 59),
    ('DGO', 'AA100', 'weekend_or_holiday', 0.012, 45),
    ('DGO', 'AA200', 'weekday', 0.017, 59),
    ('DGO', 'AA200', 'weekend_or_holiday', 0.046, 45),
    ('DGO', 'AAP100', 'weekday', 0.066, 59),
    ('DGO', 'AAP100', 'weekend_or_holiday', 0.129, 45),
    ('DGO', 'AAP200', 'weekday', 0.005, 59),
    ('DGO', 'AAP200', 'weekend_or_holiday', 0.050, 45),
    ('DGO', 'AO', 'weekday', 0.824, 59),
    ('DGO', 'AO', 'weekend_or_holiday', 1.222, 45),
    ('DGO', 'AOM', 'weekday', 0.824, 59),
    ('DGO', 'AOM', 'weekend_or_holiday', 1.650, 45),
    ('DGO', 'AP', 'weekday', 0.531, 59),
    ('DGO', 'AP', 'weekend_or_holiday', 0.645, 45),
    ('DGO', 'APM', 'weekday', 0.296, 59),
    ('DGO', 'APM', 'weekend_or_holiday', 1.231, 45),
    ('DGO', 'ASO100', 'weekday', 0.047, 59),
    ('DGO', 'ASO100', 'weekend_or_holiday', 0.180, 45),
    ('DGO', 'ASO200', 'weekday', 0.226, 59),
    ('DGO', 'ASO200', 'weekend_or_holiday', 0.264, 45),
    ('DGO', 'ASP100', 'weekend_or_holiday', 0.014, 45),
    ('DGO', 'ASP200', 'weekend_or_holiday', 0.032, 45),
    ('DGO', 'BC', 'weekday', 1.190, 59),
    ('DGO', 'BC', 'weekend_or_holiday', 2.541, 45),
    ('DGO', 'BD', 'weekday', 0.255, 59),
    ('DGO', 'BD', 'weekend_or_holiday', 1.170, 45),
    ('DGO', 'BK', 'weekday', 0.817, 59),
    ('DGO', 'BK', 'weekend_or_holiday', 2.763, 45),
    ('DGO', 'BOX2', 'weekday', 0.080, 59),
    ('DGO', 'BOX2', 'weekend_or_holiday', 0.093, 45),
    ('DGO', 'BOX4', 'weekday', 0.009, 59),
    ('DGO', 'BOX4', 'weekend_or_holiday', 0.017, 45),
    ('DGO', 'DS', 'weekday', 0.289, 59),
    ('DGO', 'DS', 'weekend_or_holiday', 0.601, 45),
    ('DGO', 'DSM', 'weekday', 0.726, 59),
    ('DGO', 'DSM', 'weekend_or_holiday', 0.796, 45),
    ('DGO', 'SIS', 'weekday', 0.017, 59),
    ('DGO', 'SIS', 'weekend_or_holiday', 0.007, 45),
    ('DGO', 'SIT', 'weekday', 0.022, 59),
    ('DGO', 'SIT', 'weekend_or_holiday', 0.076, 45),
    ('DGO', 'SO', 'weekday', 3.303, 59),
    ('DGO', 'SO', 'weekend_or_holiday', 6.589, 45),
    ('DGO', 'SOM', 'weekday', 1.682, 59),
    ('DGO', 'SOM', 'weekend_or_holiday', 3.566, 45),
    ('DGO', 'SP', 'weekday', 1.525, 59),
    ('DGO', 'SP', 'weekend_or_holiday', 2.936, 45),
    ('DGO', 'SPM', 'weekday', 1.472, 59),
    ('DGO', 'SPM', 'weekend_or_holiday', 1.992, 45),
    ('PJJ', 'AA100', 'weekday', 0.082, 59),
    ('PJJ', 'AA100', 'weekend_or_holiday', 0.099, 45),
    ('PJJ', 'AA200', 'weekday', 0.066, 59),
    ('PJJ', 'AA200', 'weekend_or_holiday', 0.012, 45),
    ('PJJ', 'AAP100', 'weekday', 0.025, 59),
    ('PJJ', 'AAP100', 'weekend_or_holiday', 0.190, 45),
    ('PJJ', 'AAP200', 'weekday', 0.007, 59),
    ('PJJ', 'AAP200', 'weekend_or_holiday', 0.086, 45),
    ('PJJ', 'AO', 'weekday', 0.897, 59),
    ('PJJ', 'AO', 'weekend_or_holiday', 1.239, 45),
    ('PJJ', 'AOM', 'weekday', 1.451, 59),
    ('PJJ', 'AOM', 'weekend_or_holiday', 1.437, 45),
    ('PJJ', 'AP', 'weekday', 0.746, 59),
    ('PJJ', 'AP', 'weekend_or_holiday', 0.689, 45),
    ('PJJ', 'APM', 'weekday', 0.769, 59),
    ('PJJ', 'APM', 'weekend_or_holiday', 1.205, 45),
    ('PJJ', 'ASO100', 'weekday', 0.168, 59),
    ('PJJ', 'ASO100', 'weekend_or_holiday', 0.142, 45),
    ('PJJ', 'ASO200', 'weekday', 0.256, 59),
    ('PJJ', 'ASO200', 'weekend_or_holiday', 0.405, 45),
    ('PJJ', 'ASP100', 'weekday', 0.022, 59),
    ('PJJ', 'ASP100', 'weekend_or_holiday', 0.024, 45),
    ('PJJ', 'ASP200', 'weekday', 0.192, 59),
    ('PJJ', 'ASP200', 'weekend_or_holiday', 0.027, 45),
    ('PJJ', 'BC', 'weekday', 1.831, 59),
    ('PJJ', 'BC', 'weekend_or_holiday', 3.352, 45),
    ('PJJ', 'BD', 'weekday', 0.407, 59),
    ('PJJ', 'BD', 'weekend_or_holiday', 1.084, 45),
    ('PJJ', 'BK', 'weekday', 1.736, 59),
    ('PJJ', 'BK', 'weekend_or_holiday', 3.744, 45),
    ('PJJ', 'BOX12', 'weekday', 0.035, 59),
    ('PJJ', 'BOX2', 'weekday', 0.006, 59),
    ('PJJ', 'BOX2', 'weekend_or_holiday', 0.150, 45),
    ('PJJ', 'BOX4', 'weekday', 0.068, 59),
    ('PJJ', 'BOX4', 'weekend_or_holiday', 0.017, 45),
    ('PJJ', 'DS', 'weekday', 0.462, 59),
    ('PJJ', 'DS', 'weekend_or_holiday', 0.622, 45),
    ('PJJ', 'DSM', 'weekday', 0.510, 59),
    ('PJJ', 'DSM', 'weekend_or_holiday', 0.932, 45),
    ('PJJ', 'SIS', 'weekday', 0.113, 59),
    ('PJJ', 'SIS', 'weekend_or_holiday', 0.159, 45),
    ('PJJ', 'SIT', 'weekday', 0.106, 59),
    ('PJJ', 'SIT', 'weekend_or_holiday', 0.087, 45),
    ('PJJ', 'SO', 'weekday', 3.109, 59),
    ('PJJ', 'SO', 'weekend_or_holiday', 5.484, 45),
    ('PJJ', 'SOM', 'weekday', 2.363, 59),
    ('PJJ', 'SOM', 'weekend_or_holiday', 3.288, 45),
    ('PJJ', 'SP', 'weekday', 2.114, 59),
    ('PJJ', 'SP', 'weekend_or_holiday', 3.167, 45),
    ('PJJ', 'SPM', 'weekday', 1.535, 59),
    ('PJJ', 'SPM', 'weekend_or_holiday', 2.771, 45),
    ('SWG', 'AA100', 'weekday', 0.094, 59),
    ('SWG', 'AA100', 'weekend_or_holiday', 0.089, 45),
    ('SWG', 'AA200', 'weekday', 0.017, 59),
    ('SWG', 'AA200', 'weekend_or_holiday', 0.115, 45),
    ('SWG', 'AAP100', 'weekday', 0.188, 59),
    ('SWG', 'AAP100', 'weekend_or_holiday', 0.203, 45),
    ('SWG', 'AAP200', 'weekday', 0.064, 59),
    ('SWG', 'AAP200', 'weekend_or_holiday', 0.156, 45),
    ('SWG', 'AO', 'weekday', 1.773, 59),
    ('SWG', 'AO', 'weekend_or_holiday', 2.324, 45),
    ('SWG', 'AOM', 'weekday', 2.250, 59),
    ('SWG', 'AOM', 'weekend_or_holiday', 3.622, 45),
    ('SWG', 'AP', 'weekday', 1.254, 59),
    ('SWG', 'AP', 'weekend_or_holiday', 1.887, 45),
    ('SWG', 'APM', 'weekday', 1.436, 59),
    ('SWG', 'APM', 'weekend_or_holiday', 2.479, 45),
    ('SWG', 'ASO100', 'weekday', 0.358, 59),
    ('SWG', 'ASO100', 'weekend_or_holiday', 0.382, 45),
    ('SWG', 'ASO200', 'weekday', 0.111, 59),
    ('SWG', 'ASO200', 'weekend_or_holiday', 0.652, 45),
    ('SWG', 'ASP100', 'weekday', 0.130, 59),
    ('SWG', 'ASP100', 'weekend_or_holiday', 0.217, 45),
    ('SWG', 'ASP200', 'weekday', 0.164, 59),
    ('SWG', 'ASP200', 'weekend_or_holiday', 0.176, 45),
    ('SWG', 'BC', 'weekday', 2.525, 59),
    ('SWG', 'BC', 'weekend_or_holiday', 4.704, 45),
    ('SWG', 'BD', 'weekday', 1.003, 59),
    ('SWG', 'BD', 'weekend_or_holiday', 1.424, 45),
    ('SWG', 'BK', 'weekday', 2.970, 59),
    ('SWG', 'BK', 'weekend_or_holiday', 4.862, 45),
    ('SWG', 'BOX12', 'weekend_or_holiday', 0.013, 45),
    ('SWG', 'BOX2', 'weekday', 0.020, 59),
    ('SWG', 'BOX4', 'weekday', 0.124, 59),
    ('SWG', 'BOX4', 'weekend_or_holiday', 0.169, 45),
    ('SWG', 'DS', 'weekday', 0.909, 59),
    ('SWG', 'DS', 'weekend_or_holiday', 1.205, 45),
    ('SWG', 'DSM', 'weekday', 1.255, 59),
    ('SWG', 'DSM', 'weekend_or_holiday', 1.590, 45),
    ('SWG', 'SIS', 'weekday', 0.103, 59),
    ('SWG', 'SIS', 'weekend_or_holiday', 0.003, 45),
    ('SWG', 'SIT', 'weekend_or_holiday', 0.230, 45),
    ('SWG', 'SO', 'weekday', 7.408, 59),
    ('SWG', 'SO', 'weekend_or_holiday', 12.459, 45),
    ('SWG', 'SOM', 'weekday', 5.793, 59),
    ('SWG', 'SOM', 'weekend_or_holiday', 8.840, 45),
    ('SWG', 'SP', 'weekday', 5.239, 59),
    ('SWG', 'SP', 'weekend_or_holiday', 5.881, 45),
    ('SWG', 'SPM', 'weekday', 4.147, 59),
    ('SWG', 'SPM', 'weekend_or_holiday', 6.516, 45),
    ('JBG', 'AA100', 'weekday', 0.078, 59),
    ('JBG', 'AA100', 'weekend_or_holiday', 0.210, 45),
    ('JBG', 'AA200', 'weekday', 0.179, 59),
    ('JBG', 'AA200', 'weekend_or_holiday', 0.155, 45),
    ('JBG', 'AAP100', 'weekday', 0.341, 59),
    ('JBG', 'AAP100', 'weekend_or_holiday', 0.129, 45),
    ('JBG', 'AAP200', 'weekday', 0.134, 59),
    ('JBG', 'AAP200', 'weekend_or_holiday', 0.061, 45),
    ('JBG', 'AO', 'weekday', 1.411, 59),
    ('JBG', 'AO', 'weekend_or_holiday', 2.608, 45),
    ('JBG', 'AOM', 'weekday', 1.686, 59),
    ('JBG', 'AOM', 'weekend_or_holiday', 3.082, 45),
    ('JBG', 'AP', 'weekday', 1.041, 59),
    ('JBG', 'AP', 'weekend_or_holiday', 0.990, 45),
    ('JBG', 'APM', 'weekday', 1.375, 59),
    ('JBG', 'APM', 'weekend_or_holiday', 1.736, 45),
    ('JBG', 'ASO100', 'weekday', 0.393, 59),
    ('JBG', 'ASO100', 'weekend_or_holiday', 0.916, 45),
    ('JBG', 'ASO200', 'weekday', 0.485, 59),
    ('JBG', 'ASO200', 'weekend_or_holiday', 0.669, 45),
    ('JBG', 'ASP100', 'weekday', 0.055, 59),
    ('JBG', 'ASP100', 'weekend_or_holiday', 0.137, 45),
    ('JBG', 'ASP200', 'weekday', 0.260, 59),
    ('JBG', 'ASP200', 'weekend_or_holiday', 0.095, 45),
    ('JBG', 'BC', 'weekday', 2.155, 59),
    ('JBG', 'BC', 'weekend_or_holiday', 4.540, 45),
    ('JBG', 'BD', 'weekday', 1.032, 59),
    ('JBG', 'BD', 'weekend_or_holiday', 1.196, 45),
    ('JBG', 'BK', 'weekday', 2.439, 59),
    ('JBG', 'BK', 'weekend_or_holiday', 4.963, 45),
    ('JBG', 'BOX12', 'weekday', 0.075, 59),
    ('JBG', 'BOX12', 'weekend_or_holiday', 0.083, 45),
    ('JBG', 'BOX2', 'weekday', 0.105, 59),
    ('JBG', 'BOX2', 'weekend_or_holiday', 0.206, 45),
    ('JBG', 'BOX4', 'weekday', 0.105, 59),
    ('JBG', 'BOX4', 'weekend_or_holiday', 0.232, 45),
    ('JBG', 'DS', 'weekday', 0.722, 59),
    ('JBG', 'DS', 'weekend_or_holiday', 1.547, 45),
    ('JBG', 'DSM', 'weekday', 1.253, 59),
    ('JBG', 'DSM', 'weekend_or_holiday', 1.162, 45),
    ('JBG', 'SIS', 'weekday', 0.025, 59),
    ('JBG', 'SIS', 'weekend_or_holiday', 0.073, 45),
    ('JBG', 'SIT', 'weekday', 0.037, 59),
    ('JBG', 'SIT', 'weekend_or_holiday', 0.191, 45),
    ('JBG', 'SO', 'weekday', 6.590, 59),
    ('JBG', 'SO', 'weekend_or_holiday', 10.391, 45),
    ('JBG', 'SOM', 'weekday', 4.754, 59),
    ('JBG', 'SOM', 'weekend_or_holiday', 8.233, 45),
    ('JBG', 'SP', 'weekday', 4.791, 59),
    ('JBG', 'SP', 'weekend_or_holiday', 6.084, 45),
    ('JBG', 'SPM', 'weekday', 3.842, 59),
    ('JBG', 'SPM', 'weekend_or_holiday', 4.754, 45),
    ('CLD', 'AA100', 'weekday', 0.219, 59),
    ('CLD', 'AA100', 'weekend_or_holiday', 0.056, 45),
    ('CLD', 'AA200', 'weekday', 0.039, 59),
    ('CLD', 'AA200', 'weekend_or_holiday', 0.057, 45),
    ('CLD', 'AAP100', 'weekday', 0.121, 59),
    ('CLD', 'AAP100', 'weekend_or_holiday', 0.011, 45),
    ('CLD', 'AAP200', 'weekday', 0.041, 59),
    ('CLD', 'AAP200', 'weekend_or_holiday', 0.070, 45),
    ('CLD', 'AO', 'weekday', 1.316, 59),
    ('CLD', 'AO', 'weekend_or_holiday', 1.494, 45),
    ('CLD', 'AOM', 'weekday', 1.692, 59),
    ('CLD', 'AOM', 'weekend_or_holiday', 2.351, 45),
    ('CLD', 'AP', 'weekday', 0.949, 59),
    ('CLD', 'AP', 'weekend_or_holiday', 1.406, 45),
    ('CLD', 'APM', 'weekday', 1.307, 59),
    ('CLD', 'APM', 'weekend_or_holiday', 2.725, 45),
    ('CLD', 'ASO100', 'weekday', 0.388, 59),
    ('CLD', 'ASO100', 'weekend_or_holiday', 0.886, 45),
    ('CLD', 'ASO200', 'weekday', 0.267, 59),
    ('CLD', 'ASO200', 'weekend_or_holiday', 0.229, 45),
    ('CLD', 'ASP100', 'weekday', 0.124, 59),
    ('CLD', 'ASP100', 'weekend_or_holiday', 0.172, 45),
    ('CLD', 'ASP200', 'weekday', 0.093, 59),
    ('CLD', 'ASP200', 'weekend_or_holiday', 0.308, 45),
    ('CLD', 'BC', 'weekday', 2.187, 59),
    ('CLD', 'BC', 'weekend_or_holiday', 3.931, 45),
    ('CLD', 'BD', 'weekday', 0.720, 59),
    ('CLD', 'BD', 'weekend_or_holiday', 1.036, 45),
    ('CLD', 'BK', 'weekday', 2.268, 59),
    ('CLD', 'BK', 'weekend_or_holiday', 3.900, 45),
    ('CLD', 'BOX12', 'weekday', 0.053, 59),
    ('CLD', 'BOX12', 'weekend_or_holiday', 0.251, 45),
    ('CLD', 'BOX2', 'weekday', 0.150, 59),
    ('CLD', 'BOX2', 'weekend_or_holiday', 0.080, 45),
    ('CLD', 'BOX4', 'weekday', 0.132, 59),
    ('CLD', 'BOX4', 'weekend_or_holiday', 0.093, 45),
    ('CLD', 'DS', 'weekday', 0.740, 59),
    ('CLD', 'DS', 'weekend_or_holiday', 1.089, 45),
    ('CLD', 'DSM', 'weekday', 0.957, 59),
    ('CLD', 'DSM', 'weekend_or_holiday', 1.551, 45),
    ('CLD', 'SIS', 'weekday', 0.042, 59),
    ('CLD', 'SIS', 'weekend_or_holiday', 0.027, 45),
    ('CLD', 'SIT', 'weekday', 0.108, 59),
    ('CLD', 'SIT', 'weekend_or_holiday', 0.028, 45),
    ('CLD', 'SO', 'weekday', 6.352, 59),
    ('CLD', 'SO', 'weekend_or_holiday', 10.400, 45),
    ('CLD', 'SOM', 'weekday', 3.936, 59),
    ('CLD', 'SOM', 'weekend_or_holiday', 5.948, 45),
    ('CLD', 'SP', 'weekday', 3.877, 59),
    ('CLD', 'SP', 'weekend_or_holiday', 6.139, 45),
    ('CLD', 'SPM', 'weekday', 3.080, 59),
    ('CLD', 'SPM', 'weekend_or_holiday', 3.903, 45),
    ('CPT', 'AA100', 'weekday', 0.141, 59),
    ('CPT', 'AA100', 'weekend_or_holiday', 0.213, 45),
    ('CPT', 'AA200', 'weekday', 0.006, 59),
    ('CPT', 'AA200', 'weekend_or_holiday', 0.126, 45),
    ('CPT', 'AAP100', 'weekday', 0.020, 59),
    ('CPT', 'AAP100', 'weekend_or_holiday', 0.015, 45),
    ('CPT', 'AAP200', 'weekday', 0.099, 59),
    ('CPT', 'AAP200', 'weekend_or_holiday', 0.051, 45),
    ('CPT', 'AO', 'weekday', 1.195, 59),
    ('CPT', 'AO', 'weekend_or_holiday', 2.099, 45),
    ('CPT', 'AOM', 'weekday', 1.736, 59),
    ('CPT', 'AOM', 'weekend_or_holiday', 2.103, 45),
    ('CPT', 'AP', 'weekday', 0.613, 59),
    ('CPT', 'AP', 'weekend_or_holiday', 1.214, 45),
    ('CPT', 'APM', 'weekday', 1.128, 59),
    ('CPT', 'APM', 'weekend_or_holiday', 2.057, 45),
    ('CPT', 'ASO100', 'weekday', 0.174, 59),
    ('CPT', 'ASO100', 'weekend_or_holiday', 0.446, 45),
    ('CPT', 'ASO200', 'weekday', 0.370, 59),
    ('CPT', 'ASO200', 'weekend_or_holiday', 0.276, 45),
    ('CPT', 'ASP100', 'weekday', 0.225, 59),
    ('CPT', 'ASP100', 'weekend_or_holiday', 0.165, 45),
    ('CPT', 'ASP200', 'weekday', 0.018, 59),
    ('CPT', 'ASP200', 'weekend_or_holiday', 0.124, 45),
    ('CPT', 'BC', 'weekday', 2.613, 59),
    ('CPT', 'BC', 'weekend_or_holiday', 3.877, 45),
    ('CPT', 'BD', 'weekday', 0.831, 59),
    ('CPT', 'BD', 'weekend_or_holiday', 0.996, 45),
    ('CPT', 'BK', 'weekday', 1.876, 59),
    ('CPT', 'BK', 'weekend_or_holiday', 3.143, 45),
    ('CPT', 'BOX12', 'weekday', 0.025, 59),
    ('CPT', 'BOX2', 'weekday', 0.047, 59),
    ('CPT', 'BOX2', 'weekend_or_holiday', 0.053, 45),
    ('CPT', 'BOX4', 'weekday', 0.026, 59),
    ('CPT', 'BOX4', 'weekend_or_holiday', 0.048, 45),
    ('CPT', 'DS', 'weekday', 0.739, 59),
    ('CPT', 'DS', 'weekend_or_holiday', 1.143, 45),
    ('CPT', 'DSM', 'weekday', 0.911, 59),
    ('CPT', 'DSM', 'weekend_or_holiday', 1.361, 45),
    ('CPT', 'SIS', 'weekday', 0.002, 59),
    ('CPT', 'SIS', 'weekend_or_holiday', 0.076, 45),
    ('CPT', 'SIT', 'weekday', 0.035, 59),
    ('CPT', 'SIT', 'weekend_or_holiday', 0.093, 45),
    ('CPT', 'SO', 'weekday', 4.873, 59),
    ('CPT', 'SO', 'weekend_or_holiday', 9.571, 45),
    ('CPT', 'SOM', 'weekday', 3.765, 59),
    ('CPT', 'SOM', 'weekend_or_holiday', 5.800, 45),
    ('CPT', 'SP', 'weekday', 3.315, 59),
    ('CPT', 'SP', 'weekend_or_holiday', 4.242, 45),
    ('CPT', 'SPM', 'weekday', 3.110, 59),
    ('CPT', 'SPM', 'weekend_or_holiday', 3.998, 45),
    ('PHL', 'AA100', 'weekday', 0.075, 59),
    ('PHL', 'AA100', 'weekend_or_holiday', 0.238, 45),
    ('PHL', 'AA200', 'weekday', 0.021, 59),
    ('PHL', 'AA200', 'weekend_or_holiday', 0.003, 45),
    ('PHL', 'AAP100', 'weekday', 0.086, 59),
    ('PHL', 'AAP100', 'weekend_or_holiday', 0.123, 45),
    ('PHL', 'AAP200', 'weekday', 0.054, 59),
    ('PHL', 'AAP200', 'weekend_or_holiday', 0.097, 45),
    ('PHL', 'AO', 'weekday', 1.139, 59),
    ('PHL', 'AO', 'weekend_or_holiday', 1.603, 45),
    ('PHL', 'AOM', 'weekday', 1.571, 59),
    ('PHL', 'AOM', 'weekend_or_holiday', 1.958, 45),
    ('PHL', 'AP', 'weekday', 0.963, 59),
    ('PHL', 'AP', 'weekend_or_holiday', 1.106, 45),
    ('PHL', 'APM', 'weekday', 1.187, 59),
    ('PHL', 'APM', 'weekend_or_holiday', 1.394, 45),
    ('PHL', 'ASO100', 'weekday', 0.433, 59),
    ('PHL', 'ASO100', 'weekend_or_holiday', 0.404, 45),
    ('PHL', 'ASO200', 'weekday', 0.234, 59),
    ('PHL', 'ASO200', 'weekend_or_holiday', 0.229, 45),
    ('PHL', 'ASP100', 'weekday', 0.112, 59),
    ('PHL', 'ASP100', 'weekend_or_holiday', 0.015, 45),
    ('PHL', 'ASP200', 'weekday', 0.088, 59),
    ('PHL', 'ASP200', 'weekend_or_holiday', 0.031, 45),
    ('PHL', 'BC', 'weekday', 2.668, 59),
    ('PHL', 'BC', 'weekend_or_holiday', 4.745, 45),
    ('PHL', 'BD', 'weekday', 0.753, 59),
    ('PHL', 'BD', 'weekend_or_holiday', 1.355, 45),
    ('PHL', 'BK', 'weekday', 2.411, 59),
    ('PHL', 'BK', 'weekend_or_holiday', 4.119, 45),
    ('PHL', 'BOX12', 'weekday', 0.034, 59),
    ('PHL', 'BOX12', 'weekend_or_holiday', 0.013, 45),
    ('PHL', 'BOX2', 'weekday', 0.084, 59),
    ('PHL', 'BOX2', 'weekend_or_holiday', 0.151, 45),
    ('PHL', 'BOX4', 'weekday', 0.046, 59),
    ('PHL', 'BOX4', 'weekend_or_holiday', 0.034, 45),
    ('PHL', 'DS', 'weekday', 0.674, 59),
    ('PHL', 'DS', 'weekend_or_holiday', 0.739, 45),
    ('PHL', 'DSM', 'weekday', 1.018, 59),
    ('PHL', 'DSM', 'weekend_or_holiday', 1.338, 45),
    ('PHL', 'SIS', 'weekday', 0.045, 59),
    ('PHL', 'SIS', 'weekend_or_holiday', 0.049, 45),
    ('PHL', 'SIT', 'weekday', 0.033, 59),
    ('PHL', 'SIT', 'weekend_or_holiday', 0.078, 45),
    ('PHL', 'SO', 'weekday', 5.486, 59),
    ('PHL', 'SO', 'weekend_or_holiday', 6.905, 45),
    ('PHL', 'SOM', 'weekday', 4.100, 59),
    ('PHL', 'SOM', 'weekend_or_holiday', 5.213, 45),
    ('PHL', 'SP', 'weekday', 3.473, 59),
    ('PHL', 'SP', 'weekend_or_holiday', 3.984, 45),
    ('PHL', 'SPM', 'weekday', 2.762, 59),
    ('PHL', 'SPM', 'weekend_or_holiday', 3.751, 45)
) as v(loc_code, sku, history_group, daily_avg, sample_days)
join public.locations l on l.code = v.loc_code
join public.products  p on p.sku  = v.sku
on conflict (location_id, product_id, history_group) do update
  set daily_avg    = excluded.daily_avg,
      sample_days  = excluded.sample_days,
      source_label = excluded.source_label;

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
   order by p.sort_order, coalesce(pc.sort, 999999), p.name, l.code;
end;
$$;

grant execute on function public.fn_inventory_matrix(date, uuid) to authenticated;

comment on column public.products.sort_order is
  'Urutan tampilan SKU sesuai urutan daftar produk Google Sheets kasir.';
