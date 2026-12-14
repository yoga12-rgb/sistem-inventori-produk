-- =========================================================================
--  Pengaturan Aplikasi (`app_settings`) & Default Gramasi Order Dapur
--
--  Menyimpan konfigurasi resep pemakaian abon & kapasitas loyang agar dapat
--  disesuaikan sewaktu-waktu oleh Super Admin tanpa ubah kode.
-- =========================================================================

create table if not exists public.app_settings (
  key        text primary key,
  value      jsonb not null,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_app_settings_updated on public.app_settings;
create trigger trg_app_settings_updated
  before update on public.app_settings
  for each row execute function public.tg_set_updated_at();

alter table public.app_settings enable row level security;

drop policy if exists "app_settings_read_active" on public.app_settings;
create policy "app_settings_read_active"
  on public.app_settings for select
  to authenticated
  using (public.is_active_user());

drop policy if exists "app_settings_admin_write" on public.app_settings;
create policy "app_settings_admin_write"
  on public.app_settings for all
  to authenticated
  using (public.is_super_admin())
  with check (public.is_super_admin());

insert into public.app_settings (key, value)
values (
  'production_kitchen_order',
  jsonb_build_object(
    'soBottomGrams', 100,
    'soTopGrams', 50,
    'spBottomGrams', 100,
    'spTopGrams', 50,
    'aoGrams', 175,
    'apGrams', 175,
    'boxesPerLoyang', 4,
    'noteText', 'Siapkan abon sesuai perhitungan diatas,agar pemakaian abon tidak berlebihan.'
  )
)
on conflict (key) do nothing;
