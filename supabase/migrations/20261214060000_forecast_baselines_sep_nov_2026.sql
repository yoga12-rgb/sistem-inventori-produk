-- =========================================================================
--  Baseline Historis Sep-Nov 2026 (91 hari Google Sheets) & Porsi Shift
--
--  1. Tabel `production_forecast_baselines` menyimpan rata-rata berbobot
--     penjualan harian per (outlet x produk x grup hari):
--       - `weekday`            = Senin - Kamis
--       - `weekend_or_holiday` = Jumat - Minggu & Hari Libur Nasional
--  2. Seed idempoten dari rekap Sep-Nov 2026 (372 baris non-nol).
--  3. Tambah `morningSharePct` (default 50%) di `app_settings` untuk memecah
--     baseline harian ke Sesi Pagi (07:00) dan Sesi Sore (15:00).
--  4. Perbarui `fn_production_forecast_inputs` agar mengembalikan `baselines`.
-- =========================================================================

create table if not exists public.production_forecast_baselines (
  location_id   uuid not null references public.locations(id) on delete cascade,
  product_id    uuid not null references public.products(id) on delete cascade,
  history_group text not null check (history_group in ('weekday', 'weekend_or_holiday')),
  daily_avg     numeric(10,3) not null check (daily_avg >= 0),
  sample_days   integer not null default 0 check (sample_days >= 0),
  source_label  text not null default 'Sep-Nov 2026',
  updated_at    timestamptz not null default now(),
  primary key (location_id, product_id, history_group)
);

drop trigger if exists trg_forecast_baselines_updated on public.production_forecast_baselines;
create trigger trg_forecast_baselines_updated
  before update on public.production_forecast_baselines
  for each row execute function public.tg_set_updated_at();

alter table public.production_forecast_baselines enable row level security;

drop policy if exists "production_forecast_baselines_read_active" on public.production_forecast_baselines;
create policy "production_forecast_baselines_read_active"
  on public.production_forecast_baselines for select
  to authenticated
  using (public.is_active_user());

drop policy if exists "production_forecast_baselines_admin_write" on public.production_forecast_baselines;
create policy "production_forecast_baselines_admin_write"
  on public.production_forecast_baselines for all
  to authenticated
  using (public.is_super_admin())
  with check (public.is_super_admin());

insert into public.production_forecast_baselines (
  location_id, product_id, history_group, daily_avg, sample_days, source_label
)
select
  l.id,
  p.id,
  v.history_group,
  v.daily_avg,
  v.sample_days,
  'Sep-Nov 2026'
from (
  values
    ('PML', 'AA100', 'weekday', 0.250, 52),
    ('PML', 'AA100', 'weekend_or_holiday', 0.152, 39),
    ('PML', 'AA200', 'weekday', 0.069, 52),
    ('PML', 'AA200', 'weekend_or_holiday', 0.273, 39),
    ('PML', 'AO', 'weekday', 1.405, 52),
    ('PML', 'AO', 'weekend_or_holiday', 2.307, 39),
    ('PML', 'AOM', 'weekday', 1.759, 52),
    ('PML', 'AOM', 'weekend_or_holiday', 3.189, 39),
    ('PML', 'AP', 'weekday', 1.018, 52),
    ('PML', 'AP', 'weekend_or_holiday', 1.730, 39),
    ('PML', 'APM', 'weekday', 1.094, 52),
    ('PML', 'APM', 'weekend_or_holiday', 1.981, 39),
    ('PML', 'ASO100', 'weekday', 0.371, 52),
    ('PML', 'ASO100', 'weekend_or_holiday', 0.655, 39),
    ('PML', 'ASO200', 'weekday', 0.400, 52),
    ('PML', 'ASO200', 'weekend_or_holiday', 0.756, 39),
    ('PML', 'ASP100', 'weekday', 0.087, 52),
    ('PML', 'ASP100', 'weekend_or_holiday', 0.236, 39),
    ('PML', 'ASP200', 'weekday', 0.082, 52),
    ('PML', 'ASP200', 'weekend_or_holiday', 0.101, 39),
    ('PML', 'BC', 'weekday', 2.688, 52),
    ('PML', 'BC', 'weekend_or_holiday', 4.845, 39),
    ('PML', 'BD', 'weekday', 1.118, 52),
    ('PML', 'BD', 'weekend_or_holiday', 1.601, 39),
    ('PML', 'BK', 'weekday', 2.169, 52),
    ('PML', 'BK', 'weekend_or_holiday', 5.204, 39),
    ('PML', 'BOX12', 'weekday', 0.048, 52),
    ('PML', 'BOX12', 'weekend_or_holiday', 0.146, 39),
    ('PML', 'BOX2', 'weekday', 0.167, 52),
    ('PML', 'BOX2', 'weekend_or_holiday', 0.496, 39),
    ('PML', 'BOX4', 'weekday', 0.175, 52),
    ('PML', 'BOX4', 'weekend_or_holiday', 0.298, 39),
    ('PML', 'DS', 'weekday', 1.018, 52),
    ('PML', 'DS', 'weekend_or_holiday', 1.188, 39),
    ('PML', 'DSM', 'weekday', 1.359, 52),
    ('PML', 'DSM', 'weekend_or_holiday', 2.205, 39),
    ('PML', 'SIS', 'weekday', 0.065, 52),
    ('PML', 'SIS', 'weekend_or_holiday', 0.184, 39),
    ('PML', 'SIT', 'weekday', 0.075, 52),
    ('PML', 'SIT', 'weekend_or_holiday', 0.206, 39),
    ('PML', 'SO', 'weekday', 5.275, 52),
    ('PML', 'SO', 'weekend_or_holiday', 10.780, 39),
    ('PML', 'SOM', 'weekday', 3.315, 52),
    ('PML', 'SOM', 'weekend_or_holiday', 6.315, 39),
    ('PML', 'SP', 'weekday', 3.507, 52),
    ('PML', 'SP', 'weekend_or_holiday', 5.153, 39),
    ('PML', 'SPM', 'weekday', 3.142, 52),
    ('PML', 'SPM', 'weekend_or_holiday', 5.439, 39),
    ('DGO', 'AA100', 'weekday', 0.038, 52),
    ('DGO', 'AA100', 'weekend_or_holiday', 0.019, 39),
    ('DGO', 'AA200', 'weekday', 0.026, 52),
    ('DGO', 'AA200', 'weekend_or_holiday', 0.073, 39),
    ('DGO', 'AO', 'weekday', 1.010, 52),
    ('DGO', 'AO', 'weekend_or_holiday', 1.143, 39),
    ('DGO', 'AOM', 'weekday', 0.744, 52),
    ('DGO', 'AOM', 'weekend_or_holiday', 1.619, 39),
    ('DGO', 'AP', 'weekday', 0.597, 52),
    ('DGO', 'AP', 'weekend_or_holiday', 0.607, 39),
    ('DGO', 'APM', 'weekday', 0.364, 52),
    ('DGO', 'APM', 'weekend_or_holiday', 1.258, 39),
    ('DGO', 'ASO100', 'weekday', 0.070, 52),
    ('DGO', 'ASO100', 'weekend_or_holiday', 0.287, 39),
    ('DGO', 'ASO200', 'weekday', 0.257, 52),
    ('DGO', 'ASO200', 'weekend_or_holiday', 0.115, 39),
    ('DGO', 'ASP100', 'weekend_or_holiday', 0.022, 39),
    ('DGO', 'ASP200', 'weekend_or_holiday', 0.051, 39),
    ('DGO', 'BC', 'weekday', 1.047, 52),
    ('DGO', 'BC', 'weekend_or_holiday', 2.421, 39),
    ('DGO', 'BD', 'weekday', 0.309, 52),
    ('DGO', 'BD', 'weekend_or_holiday', 1.047, 39),
    ('DGO', 'BK', 'weekday', 1.007, 52),
    ('DGO', 'BK', 'weekend_or_holiday', 2.815, 39),
    ('DGO', 'BOX2', 'weekday', 0.121, 52),
    ('DGO', 'BOX2', 'weekend_or_holiday', 0.061, 39),
    ('DGO', 'BOX4', 'weekday', 0.013, 52),
    ('DGO', 'BOX4', 'weekend_or_holiday', 0.028, 39),
    ('DGO', 'DS', 'weekday', 0.279, 52),
    ('DGO', 'DS', 'weekend_or_holiday', 0.394, 39),
    ('DGO', 'DSM', 'weekday', 0.517, 52),
    ('DGO', 'DSM', 'weekend_or_holiday', 0.746, 39),
    ('DGO', 'SIS', 'weekday', 0.025, 52),
    ('DGO', 'SIS', 'weekend_or_holiday', 0.011, 39),
    ('DGO', 'SIT', 'weekday', 0.034, 52),
    ('DGO', 'SIT', 'weekend_or_holiday', 0.121, 39),
    ('DGO', 'SO', 'weekday', 3.692, 52),
    ('DGO', 'SO', 'weekend_or_holiday', 6.050, 39),
    ('DGO', 'SOM', 'weekday', 1.587, 52),
    ('DGO', 'SOM', 'weekend_or_holiday', 3.493, 39),
    ('DGO', 'SP', 'weekday', 1.375, 52),
    ('DGO', 'SP', 'weekend_or_holiday', 3.150, 39),
    ('DGO', 'SPM', 'weekday', 1.650, 52),
    ('DGO', 'SPM', 'weekend_or_holiday', 2.018, 39),
    ('PJJ', 'AA100', 'weekday', 0.123, 52),
    ('PJJ', 'AA100', 'weekend_or_holiday', 0.159, 39),
    ('PJJ', 'AA200', 'weekday', 0.099, 52),
    ('PJJ', 'AA200', 'weekend_or_holiday', 0.019, 39),
    ('PJJ', 'AO', 'weekday', 0.849, 52),
    ('PJJ', 'AO', 'weekend_or_holiday', 1.451, 39),
    ('PJJ', 'AOM', 'weekday', 1.378, 52),
    ('PJJ', 'AOM', 'weekend_or_holiday', 1.699, 39),
    ('PJJ', 'AP', 'weekday', 0.681, 52),
    ('PJJ', 'AP', 'weekend_or_holiday', 0.683, 39),
    ('PJJ', 'APM', 'weekday', 0.875, 52),
    ('PJJ', 'APM', 'weekend_or_holiday', 1.118, 39),
    ('PJJ', 'ASO100', 'weekday', 0.178, 52),
    ('PJJ', 'ASO100', 'weekend_or_holiday', 0.227, 39),
    ('PJJ', 'ASO200', 'weekday', 0.311, 52),
    ('PJJ', 'ASO200', 'weekend_or_holiday', 0.433, 39),
    ('PJJ', 'ASP100', 'weekday', 0.032, 52),
    ('PJJ', 'ASP100', 'weekend_or_holiday', 0.039, 39),
    ('PJJ', 'ASP200', 'weekday', 0.288, 52),
    ('PJJ', 'ASP200', 'weekend_or_holiday', 0.044, 39),
    ('PJJ', 'BC', 'weekday', 1.952, 52),
    ('PJJ', 'BC', 'weekend_or_holiday', 3.933, 39),
    ('PJJ', 'BD', 'weekday', 0.482, 52),
    ('PJJ', 'BD', 'weekend_or_holiday', 1.168, 39),
    ('PJJ', 'BK', 'weekday', 1.941, 52),
    ('PJJ', 'BK', 'weekend_or_holiday', 3.880, 39),
    ('PJJ', 'BOX12', 'weekday', 0.052, 52),
    ('PJJ', 'BOX2', 'weekday', 0.009, 52),
    ('PJJ', 'BOX2', 'weekend_or_holiday', 0.154, 39),
    ('PJJ', 'BOX4', 'weekday', 0.039, 52),
    ('PJJ', 'BOX4', 'weekend_or_holiday', 0.028, 39),
    ('PJJ', 'DS', 'weekday', 0.564, 52),
    ('PJJ', 'DS', 'weekend_or_holiday', 0.709, 39),
    ('PJJ', 'DSM', 'weekday', 0.558, 52),
    ('PJJ', 'DSM', 'weekend_or_holiday', 1.114, 39),
    ('PJJ', 'SIS', 'weekday', 0.107, 52),
    ('PJJ', 'SIS', 'weekend_or_holiday', 0.055, 39),
    ('PJJ', 'SIT', 'weekday', 0.159, 52),
    ('PJJ', 'SIT', 'weekend_or_holiday', 0.138, 39),
    ('PJJ', 'SO', 'weekday', 3.057, 52),
    ('PJJ', 'SO', 'weekend_or_holiday', 6.060, 39),
    ('PJJ', 'SOM', 'weekday', 2.506, 52),
    ('PJJ', 'SOM', 'weekend_or_holiday', 3.351, 39),
    ('PJJ', 'SP', 'weekday', 2.282, 52),
    ('PJJ', 'SP', 'weekend_or_holiday', 3.501, 39),
    ('PJJ', 'SPM', 'weekday', 1.847, 52),
    ('PJJ', 'SPM', 'weekend_or_holiday', 3.080, 39),
    ('SWG', 'AA100', 'weekday', 0.141, 52),
    ('SWG', 'AA100', 'weekend_or_holiday', 0.142, 39),
    ('SWG', 'AA200', 'weekday', 0.026, 52),
    ('SWG', 'AA200', 'weekend_or_holiday', 0.184, 39),
    ('SWG', 'AO', 'weekday', 1.944, 52),
    ('SWG', 'AO', 'weekend_or_holiday', 2.289, 39),
    ('SWG', 'AOM', 'weekday', 2.295, 52),
    ('SWG', 'AOM', 'weekend_or_holiday', 3.534, 39),
    ('SWG', 'AP', 'weekday', 1.524, 52),
    ('SWG', 'AP', 'weekend_or_holiday', 1.769, 39),
    ('SWG', 'APM', 'weekday', 1.441, 52),
    ('SWG', 'APM', 'weekend_or_holiday', 2.320, 39),
    ('SWG', 'ASO100', 'weekday', 0.538, 52),
    ('SWG', 'ASO100', 'weekend_or_holiday', 0.431, 39),
    ('SWG', 'ASO200', 'weekday', 0.167, 52),
    ('SWG', 'ASO200', 'weekend_or_holiday', 0.569, 39),
    ('SWG', 'ASP100', 'weekday', 0.195, 52),
    ('SWG', 'ASP100', 'weekend_or_holiday', 0.255, 39),
    ('SWG', 'ASP200', 'weekday', 0.246, 52),
    ('SWG', 'ASP200', 'weekend_or_holiday', 0.281, 39),
    ('SWG', 'BC', 'weekday', 2.334, 52),
    ('SWG', 'BC', 'weekend_or_holiday', 4.250, 39),
    ('SWG', 'BD', 'weekday', 0.655, 52),
    ('SWG', 'BD', 'weekend_or_holiday', 1.397, 39),
    ('SWG', 'BK', 'weekday', 2.651, 52),
    ('SWG', 'BK', 'weekend_or_holiday', 3.950, 39),
    ('SWG', 'BOX12', 'weekend_or_holiday', 0.021, 39),
    ('SWG', 'BOX2', 'weekday', 0.030, 52),
    ('SWG', 'BOX4', 'weekday', 0.032, 52),
    ('SWG', 'BOX4', 'weekend_or_holiday', 0.270, 39),
    ('SWG', 'DS', 'weekday', 1.085, 52),
    ('SWG', 'DS', 'weekend_or_holiday', 1.228, 39),
    ('SWG', 'DSM', 'weekday', 1.241, 52),
    ('SWG', 'DSM', 'weekend_or_holiday', 1.355, 39),
    ('SWG', 'SIS', 'weekday', 0.091, 52),
    ('SWG', 'SIS', 'weekend_or_holiday', 0.005, 39),
    ('SWG', 'SIT', 'weekend_or_holiday', 0.035, 39),
    ('SWG', 'SO', 'weekday', 7.204, 52),
    ('SWG', 'SO', 'weekend_or_holiday', 11.277, 39),
    ('SWG', 'SOM', 'weekday', 4.725, 52),
    ('SWG', 'SOM', 'weekend_or_holiday', 8.702, 39),
    ('SWG', 'SP', 'weekday', 5.486, 52),
    ('SWG', 'SP', 'weekend_or_holiday', 5.691, 39),
    ('SWG', 'SPM', 'weekday', 3.876, 52),
    ('SWG', 'SPM', 'weekend_or_holiday', 6.250, 39),
    ('JBG', 'AA100', 'weekday', 0.118, 52),
    ('JBG', 'AA100', 'weekend_or_holiday', 0.335, 39),
    ('JBG', 'AA200', 'weekday', 0.110, 52),
    ('JBG', 'AA200', 'weekend_or_holiday', 0.249, 39),
    ('JBG', 'AO', 'weekday', 1.554, 52),
    ('JBG', 'AO', 'weekend_or_holiday', 2.980, 39),
    ('JBG', 'AOM', 'weekday', 1.830, 52),
    ('JBG', 'AOM', 'weekend_or_holiday', 3.589, 39),
    ('JBG', 'AP', 'weekday', 1.134, 52),
    ('JBG', 'AP', 'weekend_or_holiday', 1.405, 39),
    ('JBG', 'APM', 'weekday', 1.022, 52),
    ('JBG', 'APM', 'weekend_or_holiday', 1.939, 39),
    ('JBG', 'ASO100', 'weekday', 0.448, 52),
    ('JBG', 'ASO100', 'weekend_or_holiday', 0.806, 39),
    ('JBG', 'ASO200', 'weekday', 0.408, 52),
    ('JBG', 'ASO200', 'weekend_or_holiday', 0.760, 39),
    ('JBG', 'ASP100', 'weekday', 0.084, 52),
    ('JBG', 'ASP100', 'weekend_or_holiday', 0.108, 39),
    ('JBG', 'ASP200', 'weekday', 0.232, 52),
    ('JBG', 'ASP200', 'weekend_or_holiday', 0.152, 39),
    ('JBG', 'BC', 'weekday', 1.849, 52),
    ('JBG', 'BC', 'weekend_or_holiday', 3.866, 39),
    ('JBG', 'BD', 'weekday', 0.986, 52),
    ('JBG', 'BD', 'weekend_or_holiday', 1.224, 39),
    ('JBG', 'BK', 'weekday', 2.864, 52),
    ('JBG', 'BK', 'weekend_or_holiday', 5.256, 39),
    ('JBG', 'BOX12', 'weekday', 0.031, 52),
    ('JBG', 'BOX12', 'weekend_or_holiday', 0.132, 39),
    ('JBG', 'BOX2', 'weekday', 0.158, 52),
    ('JBG', 'BOX2', 'weekend_or_holiday', 0.115, 39),
    ('JBG', 'BOX4', 'weekday', 0.157, 52),
    ('JBG', 'BOX4', 'weekend_or_holiday', 0.171, 39),
    ('JBG', 'DS', 'weekday', 0.798, 52),
    ('JBG', 'DS', 'weekend_or_holiday', 1.506, 39),
    ('JBG', 'DSM', 'weekday', 1.012, 52),
    ('JBG', 'DSM', 'weekend_or_holiday', 1.459, 39),
    ('JBG', 'SIS', 'weekday', 0.037, 52),
    ('JBG', 'SIS', 'weekend_or_holiday', 0.116, 39),
    ('JBG', 'SIT', 'weekday', 0.055, 52),
    ('JBG', 'SIT', 'weekend_or_holiday', 0.100, 39),
    ('JBG', 'SO', 'weekday', 6.572, 52),
    ('JBG', 'SO', 'weekend_or_holiday', 11.142, 39),
    ('JBG', 'SOM', 'weekday', 4.319, 52),
    ('JBG', 'SOM', 'weekend_or_holiday', 8.135, 39),
    ('JBG', 'SP', 'weekday', 5.193, 52),
    ('JBG', 'SP', 'weekend_or_holiday', 7.203, 39),
    ('JBG', 'SPM', 'weekday', 3.508, 52),
    ('JBG', 'SPM', 'weekend_or_holiday', 5.205, 39),
    ('CLD', 'AA100', 'weekday', 0.247, 52),
    ('CLD', 'AA100', 'weekend_or_holiday', 0.089, 39),
    ('CLD', 'AA200', 'weekday', 0.058, 52),
    ('CLD', 'AA200', 'weekend_or_holiday', 0.092, 39),
    ('CLD', 'AO', 'weekday', 1.405, 52),
    ('CLD', 'AO', 'weekend_or_holiday', 1.657, 39),
    ('CLD', 'AOM', 'weekday', 1.875, 52),
    ('CLD', 'AOM', 'weekend_or_holiday', 2.745, 39),
    ('CLD', 'AP', 'weekday', 0.915, 52),
    ('CLD', 'AP', 'weekend_or_holiday', 1.136, 39),
    ('CLD', 'APM', 'weekday', 1.552, 52),
    ('CLD', 'APM', 'weekend_or_holiday', 2.032, 39),
    ('CLD', 'ASO100', 'weekday', 0.427, 52),
    ('CLD', 'ASO100', 'weekend_or_holiday', 0.645, 39),
    ('CLD', 'ASO200', 'weekday', 0.192, 52),
    ('CLD', 'ASO200', 'weekend_or_holiday', 0.259, 39),
    ('CLD', 'ASP100', 'weekday', 0.187, 52),
    ('CLD', 'ASP100', 'weekend_or_holiday', 0.275, 39),
    ('CLD', 'ASP200', 'weekday', 0.140, 52),
    ('CLD', 'ASP200', 'weekend_or_holiday', 0.492, 39),
    ('CLD', 'BC', 'weekday', 1.366, 52),
    ('CLD', 'BC', 'weekend_or_holiday', 4.342, 39),
    ('CLD', 'BD', 'weekday', 0.720, 52),
    ('CLD', 'BD', 'weekend_or_holiday', 0.970, 39),
    ('CLD', 'BK', 'weekday', 2.145, 52),
    ('CLD', 'BK', 'weekend_or_holiday', 3.894, 39),
    ('CLD', 'BOX12', 'weekend_or_holiday', 0.088, 39),
    ('CLD', 'BOX2', 'weekday', 0.225, 52),
    ('CLD', 'BOX2', 'weekend_or_holiday', 0.127, 39),
    ('CLD', 'BOX4', 'weekday', 0.068, 52),
    ('CLD', 'BOX4', 'weekend_or_holiday', 0.149, 39),
    ('CLD', 'DS', 'weekday', 0.832, 52),
    ('CLD', 'DS', 'weekend_or_holiday', 1.257, 39),
    ('CLD', 'DSM', 'weekday', 1.007, 52),
    ('CLD', 'DSM', 'weekend_or_holiday', 1.839, 39),
    ('CLD', 'SIS', 'weekday', 0.064, 52),
    ('CLD', 'SIS', 'weekend_or_holiday', 0.044, 39),
    ('CLD', 'SIT', 'weekday', 0.096, 52),
    ('CLD', 'SIT', 'weekend_or_holiday', 0.045, 39),
    ('CLD', 'SO', 'weekday', 7.054, 52),
    ('CLD', 'SO', 'weekend_or_holiday', 11.466, 39),
    ('CLD', 'SOM', 'weekday', 4.269, 52),
    ('CLD', 'SOM', 'weekend_or_holiday', 5.517, 39),
    ('CLD', 'SP', 'weekday', 4.124, 52),
    ('CLD', 'SP', 'weekend_or_holiday', 6.513, 39),
    ('CLD', 'SPM', 'weekday', 2.964, 52),
    ('CLD', 'SPM', 'weekend_or_holiday', 4.708, 39),
    ('CPT', 'AA100', 'weekday', 0.133, 52),
    ('CPT', 'AA100', 'weekend_or_holiday', 0.116, 39),
    ('CPT', 'AA200', 'weekday', 0.009, 52),
    ('CPT', 'AA200', 'weekend_or_holiday', 0.091, 39),
    ('CPT', 'AO', 'weekday', 1.291, 52),
    ('CPT', 'AO', 'weekend_or_holiday', 1.874, 39),
    ('CPT', 'AOM', 'weekday', 1.581, 52),
    ('CPT', 'AOM', 'weekend_or_holiday', 2.038, 39),
    ('CPT', 'AP', 'weekday', 0.718, 52),
    ('CPT', 'AP', 'weekend_or_holiday', 1.225, 39),
    ('CPT', 'APM', 'weekday', 1.272, 52),
    ('CPT', 'APM', 'weekend_or_holiday', 1.699, 39),
    ('CPT', 'ASO100', 'weekday', 0.262, 52),
    ('CPT', 'ASO100', 'weekend_or_holiday', 0.488, 39),
    ('CPT', 'ASO200', 'weekday', 0.393, 52),
    ('CPT', 'ASO200', 'weekend_or_holiday', 0.440, 39),
    ('CPT', 'ASP100', 'weekday', 0.181, 52),
    ('CPT', 'ASP100', 'weekend_or_holiday', 0.046, 39),
    ('CPT', 'ASP200', 'weekday', 0.027, 52),
    ('CPT', 'ASP200', 'weekend_or_holiday', 0.087, 39),
    ('CPT', 'BC', 'weekday', 2.658, 52),
    ('CPT', 'BC', 'weekend_or_holiday', 3.985, 39),
    ('CPT', 'BD', 'weekday', 0.773, 52),
    ('CPT', 'BD', 'weekend_or_holiday', 0.986, 39),
    ('CPT', 'BK', 'weekday', 2.248, 52),
    ('CPT', 'BK', 'weekend_or_holiday', 3.086, 39),
    ('CPT', 'BOX12', 'weekday', 0.038, 52),
    ('CPT', 'BOX2', 'weekday', 0.071, 52),
    ('CPT', 'BOX2', 'weekend_or_holiday', 0.085, 39),
    ('CPT', 'BOX4', 'weekday', 0.038, 52),
    ('CPT', 'BOX4', 'weekend_or_holiday', 0.076, 39),
    ('CPT', 'DS', 'weekday', 0.733, 52),
    ('CPT', 'DS', 'weekend_or_holiday', 1.124, 39),
    ('CPT', 'DSM', 'weekday', 0.949, 52),
    ('CPT', 'DSM', 'weekend_or_holiday', 1.581, 39),
    ('CPT', 'SIS', 'weekend_or_holiday', 0.011, 39),
    ('CPT', 'SIT', 'weekday', 0.052, 52),
    ('CPT', 'SIT', 'weekend_or_holiday', 0.034, 39),
    ('CPT', 'SO', 'weekday', 4.987, 52),
    ('CPT', 'SO', 'weekend_or_holiday', 8.177, 39),
    ('CPT', 'SOM', 'weekday', 3.748, 52),
    ('CPT', 'SOM', 'weekend_or_holiday', 5.226, 39),
    ('CPT', 'SP', 'weekday', 3.105, 52),
    ('CPT', 'SP', 'weekend_or_holiday', 4.155, 39),
    ('CPT', 'SPM', 'weekday', 2.874, 52),
    ('CPT', 'SPM', 'weekend_or_holiday', 3.583, 39),
    ('PHL', 'AA100', 'weekday', 0.113, 52),
    ('PHL', 'AA100', 'weekend_or_holiday', 0.204, 39),
    ('PHL', 'AA200', 'weekday', 0.032, 52),
    ('PHL', 'AA200', 'weekend_or_holiday', 0.005, 39),
    ('PHL', 'AO', 'weekday', 1.196, 52),
    ('PHL', 'AO', 'weekend_or_holiday', 1.688, 39),
    ('PHL', 'AOM', 'weekday', 1.576, 52),
    ('PHL', 'AOM', 'weekend_or_holiday', 2.186, 39),
    ('PHL', 'AP', 'weekday', 0.999, 52),
    ('PHL', 'AP', 'weekend_or_holiday', 1.097, 39),
    ('PHL', 'APM', 'weekday', 1.204, 52),
    ('PHL', 'APM', 'weekend_or_holiday', 1.772, 39),
    ('PHL', 'ASO100', 'weekday', 0.389, 52),
    ('PHL', 'ASO100', 'weekend_or_holiday', 0.155, 39),
    ('PHL', 'ASO200', 'weekday', 0.154, 52),
    ('PHL', 'ASO200', 'weekend_or_holiday', 0.365, 39),
    ('PHL', 'ASP100', 'weekday', 0.169, 52),
    ('PHL', 'ASP100', 'weekend_or_holiday', 0.024, 39),
    ('PHL', 'ASP200', 'weekday', 0.132, 52),
    ('PHL', 'ASP200', 'weekend_or_holiday', 0.049, 39),
    ('PHL', 'BC', 'weekday', 2.841, 52),
    ('PHL', 'BC', 'weekend_or_holiday', 4.838, 39),
    ('PHL', 'BD', 'weekday', 0.912, 52),
    ('PHL', 'BD', 'weekend_or_holiday', 1.572, 39),
    ('PHL', 'BK', 'weekday', 2.972, 52),
    ('PHL', 'BK', 'weekend_or_holiday', 4.049, 39),
    ('PHL', 'BOX12', 'weekday', 0.051, 52),
    ('PHL', 'BOX12', 'weekend_or_holiday', 0.021, 39),
    ('PHL', 'BOX2', 'weekday', 0.126, 52),
    ('PHL', 'BOX2', 'weekend_or_holiday', 0.045, 39),
    ('PHL', 'BOX4', 'weekday', 0.006, 52),
    ('PHL', 'BOX4', 'weekend_or_holiday', 0.055, 39),
    ('PHL', 'DS', 'weekday', 0.713, 52),
    ('PHL', 'DS', 'weekend_or_holiday', 0.665, 39),
    ('PHL', 'DSM', 'weekday', 0.943, 52),
    ('PHL', 'DSM', 'weekend_or_holiday', 1.334, 39),
    ('PHL', 'SIS', 'weekend_or_holiday', 0.079, 39),
    ('PHL', 'SIT', 'weekday', 0.050, 52),
    ('PHL', 'SIT', 'weekend_or_holiday', 0.124, 39),
    ('PHL', 'SO', 'weekday', 5.400, 52),
    ('PHL', 'SO', 'weekend_or_holiday', 7.372, 39),
    ('PHL', 'SOM', 'weekday', 4.349, 52),
    ('PHL', 'SOM', 'weekend_or_holiday', 4.963, 39),
    ('PHL', 'SP', 'weekday', 3.811, 52),
    ('PHL', 'SP', 'weekend_or_holiday', 4.849, 39),
    ('PHL', 'SPM', 'weekday', 3.239, 52),
    ('PHL', 'SPM', 'weekend_or_holiday', 4.126, 39)
) as v(loc_code, sku, history_group, daily_avg, sample_days)
join public.locations l on l.code = v.loc_code
join public.products  p on p.sku  = v.sku
on conflict (location_id, product_id, history_group) do update
  set daily_avg    = excluded.daily_avg,
      sample_days  = excluded.sample_days,
      source_label = excluded.source_label;

update public.app_settings
   set value = jsonb_build_object('morningSharePct', 50) || value
 where key = 'production_kitchen_order';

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
  v_baselines  jsonb;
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
