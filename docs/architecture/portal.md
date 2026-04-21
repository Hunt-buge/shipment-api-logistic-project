# Portal Architecture

## Implemented (fully working in code)

### Foundation and shell
- Auth guard flow is implemented.
- Account context guard is implemented.
- Multi-account selection flow exists through /select-account.
- Shared protected shell is implemented with header, sidebar, and content area.
- Topbar controls implemented: language switch, theme switch, profile menu, account switcher.
- Sidebar supports collapsible desktop mode and mobile drawer mode.
- Capability-based sidebar visibility is implemented.
- Operator master-data destinations workflow is implemented:
  - Destinations list
  - Destinations create
  - Destinations edit
  - Destinations deactivate/reactivate
  - Strict hierarchy matrix is enforced (country -> governorate -> city -> district -> neighborhood).
  - Parent change and type change are allowed only when final state remains valid.
  - Self-parent and cycle moves are blocked, and direct child compatibility is validated on type change.
- Operator IA split under Accounts is implemented:
  - Customers (list and create)
  - Logistics Partners (list and create)
- Logistics account detail embeds city-level `AccountCoverageSection`:
  - Read mode groups covered cities into Ship From + Deliver To / Deliver To Only / Ship From Only
  - Edit mode opens a Dialog popup with searchable city table and per-row Ship From / Deliver To checkboxes
  - Inactive covered cities appear with an amber `(inactive)` label; they can be removed but not re-added
  - Save filters inactive city IDs from the payload before syncing to backend
  - Duplicate city IDs in the same array are explicitly rejected by the backend

### Architecture principles in force
- Backend is source of truth for auth, account membership, and roles.
- Frontend derives visible capabilities from active account type plus roles.
- Account context is mandatory for all protected portal behavior.
- Inactive accounts are ignored during auth bootstrap and account selection.
- API client sends x-account-id on every account-scoped request.
- UI baseline for phase-1 is Option A Minimal Ops.

## Partially implemented (exists but incomplete or not validated)

- Dashboard Option A structure is in progress; KPI row, quick actions, and operational preview table are not complete.
- i18n parity for shell and navigation has remaining keys pending.
- Role and account visibility guard behavior needs scenario validation.

## Planned (not yet implemented)

1. Complete Dashboard Option A blocks: KPI row, quick actions, operational preview table.
2. Add account detail view and account-level user management links from account lists.
3. Complete shell and navigation i18n key coverage and verify parity.
4. Validate guard scenarios for role and account visibility.

## Deprecated or legacy assumptions

- Portal is not a throwaway operator-only CMS.
- Separate portal applications per account type are not part of the agreed architecture.
- Decorative analytics dashboards and template chart blocks are not part of the phase-1 baseline.
