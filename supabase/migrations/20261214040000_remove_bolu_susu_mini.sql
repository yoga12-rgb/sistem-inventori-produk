-- =========================================================================
--  Hapus kategori & varian produk "Bolu Susu Mini" secara aman (idempoten).
--
--  Jika produk sudah memiliki riwayat transaksi (FK di stock_batches,
--  stock_movements, sale_items, transfer_items, atau stock_opname_items),
--  produk/kategori dinonaktifkan (is_active = false) alih-alih melanggar FK.
--  Jika belum pernah dipakai, baris dihapus permanen.
-- =========================================================================

do $$
declare
  v_cat_id uuid;
  v_prod   record;
  v_used   boolean;
begin
  select id into v_cat_id
    from public.product_categories
   where code = 'bsm'
   limit 1;

  for v_prod in
    select id
      from public.products
     where sku in ('BCM', 'BDM', 'BKM')
        or (v_cat_id is not null and category_id = v_cat_id)
  loop
    select (
      exists (select 1 from public.stock_batches where product_id = v_prod.id)
      or exists (select 1 from public.stock_movements where product_id = v_prod.id)
      or exists (select 1 from public.sale_items where product_id = v_prod.id)
      or exists (select 1 from public.transfer_items where product_id = v_prod.id)
      or exists (select 1 from public.stock_opname_items where product_id = v_prod.id)
    ) into v_used;

    if v_used then
      update public.products
         set is_active = false
       where id = v_prod.id;
    else
      delete from public.products
       where id = v_prod.id;
    end if;
  end loop;

  if v_cat_id is not null then
    if not exists (
      select 1 from public.products where category_id = v_cat_id
    ) then
      delete from public.product_categories where id = v_cat_id;
    else
      update public.product_categories
         set is_active = false
       where id = v_cat_id;
    end if;
  end if;
end;
$$;
