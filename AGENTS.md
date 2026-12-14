<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## UI table pattern

For operational/admin data tables, prefer the project table pattern used by
`src/components/viewport-table.tsx`:

- Filters live above the table and stay sticky.
- The page itself should not become the primary scroll area; only the table body
  scrolls inside a fixed-height table panel.
- Table headers stay sticky while the table panel scrolls.
- Rows are rendered lazily based on the visible table viewport, then appended
  with infinite scroll from inside that table panel.
- Keep page actions (Tambah/Buat/etc.) in the AppShell topbar via
  `RegisterPageAction`, not inside the filter row.

Use this pattern for new master-data or audit/list pages unless there is a
strong reason not to.

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
