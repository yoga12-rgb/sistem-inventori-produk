-- =========================================================================
--  P1 Performance Indexes & Duplicate Index Cleanup
--
--  Addresses missing composite/partial indexes for:
--   - stock_movements reference lookup (fn_void_sale, fn_update_transfer_items)
--   - global / unfiltered stock_movements timeline (aktivitas, matrix, production)
--   - active batches per location & expiry dashboard queries
--   - unfiltered sales date history & transfer inbox/sequence lookups
--   - drops redundant idx_products_sku (already covered by products_sku_key)
-- =========================================================================

drop index if exists public.idx_products_sku;

create index if not exists idx_movements_ref_type_id
  on public.stock_movements (reference_type, reference_id)
  where reference_id is not null;

create index if not exists idx_movements_occurred_at_id
  on public.stock_movements (occurred_at desc, id desc);

create index if not exists idx_movements_type_occurred
  on public.stock_movements (movement_type, occurred_at desc);

create index if not exists idx_batches_location_active_produced
  on public.stock_batches (location_id, produced_at asc)
  where remaining_qty > 0;

create index if not exists idx_batches_active_expires
  on public.stock_batches (expires_at asc)
  where remaining_qty > 0 and expires_at is not null;

create index if not exists idx_sales_occurred_at
  on public.sales (occurred_at desc);

create index if not exists idx_transfers_to_active
  on public.transfers (to_location_id, status)
  where status in ('pending', 'in_transit');

create index if not exists idx_transfers_from_to_created
  on public.transfers (from_location_id, to_location_id, created_at desc);
