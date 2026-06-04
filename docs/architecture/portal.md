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
- Capabilities are resolved by the backend from active account context (account type plus roles); the frontend consumes the named capability map and must not derive permissions from `account_type`, role, or profile.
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

## Appendix: Implementation map

Source of truth for the current portal codebase under `shanoo-portal/src`. Absorbed from the former `docs/feature-map.md` (archived) to keep one portal doc.

### Route → view mapping

| Route path                                    | Feature                | Main screen/component                                       |
| --------------------------------------------- | ---------------------- | ----------------------------------------------------------- |
| `/:locale/login`                              | auth                   | `LoginForm`                                                 |
| `/:locale/verify`                             | auth                   | `VerifyForm`                                                |
| `/:locale/select-account`                     | auth + account-context | `SelectAccountPage` (uses `AuthGuard`, `useAccountContext`) |
| `/:locale/dashboard`                          | dashboard              | `DashboardView`                                             |
| `/:locale/users`                              | users                  | `UsersView`                                                 |
| `/:locale/master-data/destinations`           | destinations           | `DestinationsListView`                                      |
| `/:locale/master-data/destinations/create`    | destinations           | `CreateDestinationView`                                     |
| `/:locale/master-data/destinations/:id/edit`  | destinations           | `EditDestinationView`                                       |
| `/:locale/accounts/customers`                 | accounts               | `AccountsListView` (`accountType="customer"`)               |
| `/:locale/accounts/customers/create`          | accounts               | `CreateAccountView` (`accountType="customer"`)              |
| `/:locale/accounts/logistics-partners`        | accounts               | `AccountsListView` (`accountType="logistics"`)              |
| `/:locale/accounts/logistics-partners/create` | accounts               | `CreateAccountView` (`accountType="logistics"`)             |
| `/:locale/accounts/:accountId`                | accounts               | `AccountDetailsView`                                        |
| `/:locale/accounts/:accountId/edit`           | accounts               | `EditAccountView`                                           |
| `/:locale/coverage`                           | coverage               | `CoverageManagementView`                                    |
| `/:locale`                                    | routing shell          | redirect to `/login`                                        |

Notes:

- Non-plain routes render inside `PortalLayout` through `PortalRouteLayout`.
- `login`, `verify`, and `select-account` are plain routes (no portal shell wrapper).

### Feature ownership (`src/features/`)

- **`auth`** — OTP login request/verify UI, post-login token bootstrap and account-selection redirect. Screens: `LoginForm`, `VerifyForm`. Hooks: `useLogin`, `useVerify`. Utils: `utils/phone.ts`. Status: implemented.
- **`accounts`** — customers + logistics-partners listing, creation, details, edit/deactivate, members section (add/edit/activate/inactivate/remove). Screens: `AccountsListView`, `CreateAccountView`, `AccountDetailsView`, `EditAccountView`. Key components: `account-details/AccountOverview.tsx`, `account-details/MembersSection.tsx`, `account-details/MemberFormModal.tsx`, `lib/account-ui.ts`. Status: implemented.
- **`users`** — current-account users table and add-user modal. Screen: `UsersView`. Status: implemented (basic management only).
- **`destinations`** — hierarchical list, create, edit, deactivate/reactivate, parent picker, strict-hierarchy enforcement, self-parent / cycle / uniqueness guards. Screens: `DestinationsListView`, `CreateDestinationView`, `EditDestinationView`. Key components: `ParentDestinationPicker.tsx`, `lib/destination-ui.ts`. Status: implemented.
- **`coverage`** — city-level account coverage (ship from / deliver to), embedded `AccountCoverageSection` on logistics account detail, standalone `/coverage`. Screen: `CoverageManagementView`. Key components: `AccountCoverageSection.tsx`, `lib/coverage-ui.ts`. Status: implemented.
- **`dashboard`** — dashboard landing. Screen: `DashboardView`. Status: partial (currently placeholder welcome/active-account panel; Option A blocks pending).

### Shared layers

- `src/lib/api/client.ts` — axios client, `Authorization` + `x-account-id` injection, global 401 handling.
- `src/lib/api/query-provider.tsx` — TanStack Query provider config.
- `src/lib/auth/guards.tsx` — `AuthGuard`, `AccountGuard`.
- `src/lib/account-context/account-context.tsx` — account bootstrap, active-account state, switching.
- `src/lib/i18n/resolver.ts` — API `message_key` → localized message resolver.
- `src/lib/utils.ts` — shared `cn()`.
- `src/components/portal/` — shared shell (`PortalLayout`, `PortalHeader`, `PortalSidebar`, `PortalRouteLayout`).
- `src/components/ui/` — reusable primitives (`button`, `input`, `select`, `dialog`, `dropdown-menu`, `confirm-dialog`).
- `src/components/forms/`, `src/components/tables/`, `src/hooks/` — placeholders, currently empty.
- `src/i18n/routing.ts` — locale config (`en`, `ar`).
- `src/i18n/request.ts` — server-side message loading via next-intl.

### Current gaps

1. Dashboard is still a placeholder; Option A KPI row, quick actions, and operational preview table are pending.
2. Sidebar references `/master-data/locations` and `/settings`, but those pages do not exist yet.
3. `src/hooks/`, `components/forms/`, `components/tables/` shared layers are not populated.
4. Users feature supports list + add-user only.
5. Any "pickup_locations" naming in older references is legacy; current master-data serviceability is coverage-based.
