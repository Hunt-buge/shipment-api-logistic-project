# Portal Feature Map

Implementation map for the current portal codebase.

## 1. Route -> Feature mapping

| Route path | Owning feature | Main screen/component |
|---|---|---|
| `/:locale/login` | auth | `LoginForm` |
| `/:locale/verify` | auth | `VerifyForm` |
| `/:locale/select-account` | auth + account-context | `SelectAccountPage` (uses `AuthGuard`, `useAccountContext`) |
| `/:locale/dashboard` | dashboard | `DashboardView` |
| `/:locale/users` | users | `UsersView` |
| `/:locale/master-data/destinations` | destinations | `DestinationsListView` |
| `/:locale/master-data/destinations/create` | destinations | `CreateDestinationView` |
| `/:locale/master-data/destinations/:id/edit` | destinations | `EditDestinationView` |
| `/:locale/accounts/customers` | accounts | `AccountsListView` (`accountType="customer"`) |
| `/:locale/accounts/customers/create` | accounts | `CreateAccountView` (`accountType="customer"`) |
| `/:locale/accounts/logistics-partners` | accounts | `AccountsListView` (`accountType="logistics"`) |
| `/:locale/accounts/logistics-partners/create` | accounts | `CreateAccountView` (`accountType="logistics"`) |
| `/:locale/accounts/:accountId` | accounts | `AccountDetailsView` |
| `/:locale/accounts/:accountId/edit` | accounts | `EditAccountView` |
| `/:locale/coverage` | coverage | `CoverageManagementView` |
| `/:locale` | routing shell | redirect to `/login` |

Notes:
- Non-plain routes render inside `PortalLayout` through `PortalRouteLayout`.
- `login`, `verify`, and `select-account` are plain routes (no portal shell wrapper).

## 2. Feature breakdown

### `src/features/auth`
- Owns:
  - OTP login request and verify UI flow
  - post-login token bootstrap and account selection redirect logic
- Main screens:
  - `LoginForm`
  - `VerifyForm`
- Key components/hooks:
  - `components/LoginForm.tsx`
  - `components/VerifyForm.tsx`
  - `hooks/useLogin.ts`
  - `hooks/useVerify.ts`
  - `utils/phone.ts`
- Status: **implemented**

### `src/features/accounts`
- Owns:
  - customers and logistics-partners listing
  - account creation
  - account details
  - account edit/deactivate
  - account members section (add/edit/activate/inactivate/remove)
- Main screens:
  - `AccountsListView`
  - `CreateAccountView`
  - `AccountDetailsView`
  - `EditAccountView`
- Key components:
  - `components/account-details/AccountOverview.tsx`
  - `components/account-details/MembersSection.tsx`
  - `components/account-details/MemberFormModal.tsx`
  - `lib/account-ui.ts`
- Status: **implemented**

### `src/features/users`
- Owns:
  - current-account users table
  - add-user modal for active account
- Main screens:
  - `UsersView`
- Key components:
  - `components/UsersView.tsx`
- Status: **implemented** (basic management only)

### `src/features/destinations`
- Owns:
  - hierarchical destinations list
  - destination create
  - destination edit
  - destination deactivate/reactivate
  - parent destination selection
  - strict hierarchy matrix enforcement (no skipped/same-level/reverse parenting, and country has no parent)
  - final-state validation for moves and type changes
  - structural guards: self-parent blocked, cycle prevention, uniqueness on name + parent + type
  - inactive status does not change structural validation
- Main screens:
  - `DestinationsListView`
  - `CreateDestinationView`
  - `EditDestinationView`
- Key components:
  - `components/ParentDestinationPicker.tsx`
  - `lib/destination-ui.ts`
- Status: **implemented**

### `src/features/coverage`
- Owns:
  - City-level account coverage management (ship from / deliver to)
  - Embedded `AccountCoverageSection` on logistics account detail page
  - Standalone coverage management page at `/coverage`
- Main screens:
  - `CoverageManagementView`
- Key components:
  - `components/AccountCoverageSection.tsx`
  - `lib/coverage-ui.ts`
- Status: **implemented**

### `src/features/dashboard`
- Owns:
  - dashboard landing content
- Main screens:
  - `DashboardView`
- Key components:
  - `components/DashboardView.tsx`
- Status: **partial** (currently placeholder welcome/active account panel)

## 3. Shared layers

### `src/lib/`
- `api/client.ts`: axios client, auth header + `x-account-id` injection, global 401 handling
- `api/query-provider.tsx`: TanStack Query provider config
- `auth/guards.tsx`: `AuthGuard` and `AccountGuard`
- `account-context/account-context.tsx`: account bootstrap, active account state, switching
- `i18n/resolver.ts`: API message_key -> localized message resolver
- `utils.ts`: shared `cn()` utility

### `src/components/`
- `portal/`: shared shell (`PortalLayout`, `PortalHeader`, `PortalSidebar`, `PortalRouteLayout`)
- `ui/`: reusable UI primitives (`button`, `input`, `select`, `dialog`, `dropdown-menu`, `confirm-dialog`)
- `forms/`: currently empty
- `tables/`: currently empty

### `src/hooks/`
- Currently empty (shared hooks folder not used yet)

### `src/i18n/`
- `routing.ts`: locale config (`en`, `ar`)
- `request.ts`: server-side message loading via next-intl

## 4. Current gaps (short)

1. Dashboard foundation is still placeholder; Option A KPI/quick actions/operational table not implemented yet.
2. Sidebar includes routes for `/master-data/locations` and `/settings`, but those pages do not exist yet.
3. Shared `src/hooks/` and shared `components/forms` / `components/tables` layers are still empty.
4. Users feature is basic; it currently supports listing and add-user only.
5. Pickup Locations legacy naming may appear in older references, but active API master-data serviceability is coverage-based.
