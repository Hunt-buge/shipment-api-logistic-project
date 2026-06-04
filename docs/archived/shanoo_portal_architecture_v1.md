# Shanoo Portal Architecture — v1

## Status

Draft for implementation

## Goal

Design a single scalable web portal that can start as an operator-focused operations CMS, while being structurally ready to evolve into a full portal for:

- operator accounts
- logistics accounts
- business accounts

The portal must be built on the existing backend model:

- user = identity
- account = tenant / workspace
- role = permission within account

---

# 1. Product Direction

This should **not** be treated as a throwaway CMS.

It should be built as a **single portal platform** with:

- one login flow
- one layout shell
- one account context model
- one permission system
- different visible modules depending on account type and role

This allows the first shipped experience to be operator-only, while preserving a clean path for future logistics and business portal access.

---

# 2. Core Principles

## 2.1 One Portal, Multiple Workspaces

The system should be one portal application, not separate apps for operator, logistics, and business.

The user experience changes based on:

- authenticated user
- active account
- role(s) within that account
- derived capabilities

## 2.2 Account Context Is Mandatory

Every authenticated session operates inside an active account context.

The portal must always know:

- who the user is
- what accounts they belong to
- which account is currently active
- what actions are allowed in that account

This mirrors the backend pattern:

- `GET /auth/me`
- `x-account-id`

## 2.3 Capabilities Drive UI

Navigation and access should not be hardcoded by account type alone.

Instead, the portal should derive a capability set from:

- account type
- active role(s)

Examples of capabilities:

- `canManageAccounts`
- `canManageMasterData`
- `canManageAccountUsers`
- `canManageDrivers`
- `canCreateShipments`
- `canViewShipments`

The UI should render modules based on capabilities.

## 2.4 Operator First, But Not Operator Only

The first shipped workspace is operator-facing.

However, architecture must already support future logistics and business access without restructuring the whole app.

---

# 3. Portal User Types

## 3.1 Operator Workspace

Purpose:

- global operations control
- master data management
- account management
- system setup

Typical visible modules:

- Dashboard
- Accounts
- Master Data
- Users
- Settings

## 3.2 Logistics Workspace

Purpose:

- shipment label creation
- shipment operations
- driver and team management
- pickup location usage

Typical visible modules:

- Dashboard
- Create Label
- Shipments
- Drivers
- Pickup Locations
- Team

## 3.3 Business Workspace

Purpose:

- create shipments
- track shipments
- manage team users
- later pricing / billing

Typical visible modules:

- Dashboard
- New Shipment
- Shipments
- Tracking
- Team

---

# 4. Authentication and Session Flow

## 4.1 Login

The portal uses the existing backend auth flow:

1. request OTP
2. verify OTP
3. receive JWT access token
4. call `/auth/me`

## 4.2 Post-Login Resolution

After login:

- if user has one account → auto-enter
- if user has multiple accounts → user selects account
- later: remember last used account

## 4.3 Account Switcher

The portal header should include an account switcher when multiple accounts exist.

Switching account should update:

- active account
- visible navigation
- capability set
- `x-account-id` used by API client

---

# 5. High-Level App Structure

## 5.1 Public Routes

- `/login`
- `/verify`

## 5.2 Portal Routes

- `/dashboard`
- `/accounts/customers`
- `/accounts/logistics-partners`
- `/accounts/[id]`
- `/master-data/destinations`
- `/master-data/package-types`
- `/master-data/routes`
- `/master-data/account-routes`
- `/master-data/pickup-locations`
- `/shipments`
- `/shipments/new`
- `/shipments/[id]`
- `/users`
- `/drivers`
- `/settings`

Not all routes are visible to all users.

---

# 6. Layout Structure

## 6.1 Shared Portal Shell

All authenticated portal pages should use one shared shell with:

- top header
- sidebar navigation
- content area

## 6.2 Header

The header should include:

- logo / product identity
- active account name
- account type indicator
- account switcher
- language switch (`en` / `ar`)
- theme switch (light / dark)
- user menu

## 6.3 Sidebar

Sidebar items are generated from capabilities.

Sidebar behavior requirements:

- collapsible (expanded and icon-only modes)
- icon-first navigation for recognition in collapsed state
- label tooltips when collapsed
- mobile drawer behavior with the same capability rules
- settings action pinned at sidebar bottom

### Operator Example

- Dashboard
- Accounts
- Customers
- Logistics Partners
- Users
- Network (Destinations, Routes, Pickup Locations)
- Package Types
- Settings

### Logistics Example

- Dashboard
- Create Label
- Shipments
- Drivers
- Pickup Locations
- Team

### Business Example

- Dashboard
- New Shipment
- Shipments
- Tracking
- Team

## 6.4 Dashboard UX Baseline (Phase-1)

For phase-1, the dashboard baseline is **Option A: Minimal Ops**.

Purpose:

- keep first delivery operational and clear
- avoid speculative analytics not yet defined in product docs
- provide a reusable shell that can scale to logistics and business workspaces

Required dashboard composition (phase-1):

- top bar controls: language switch, theme switch, profile menu, account switcher
- collapsible icon sidebar with capability-driven sections
- KPI cards for doc-backed counts only
- quick actions panel for high-frequency operator tasks
- operational table preview with links to full module pages

Out of scope for this baseline:

- non-doc trend analytics
- decorative demo charts from starter templates

Implementation detail should live in the UI plan; architecture keeps this section as the governing baseline.

---

# 7. Permission Model

## 7.1 Backend as Source of Truth

The backend remains the source of truth for:

- account membership
- roles
- account context

## 7.2 Frontend Capability Mapping

The frontend derives capabilities from:

- `active_account.account_type`
- `roles`

### Example Capability Mapping

#### Operator Admin

- all capabilities enabled

#### Logistics Admin

- can manage account users
- can manage drivers
- can create shipments
- can view shipments

#### Logistics Operations

- can create shipments
- can view shipments
- may not manage users

#### Business Admin

- can create shipments
- can view shipments
- can manage account users

---

# 8. Recommended Frontend Stack

## 8.1 Framework

Use **Next.js** for the portal.

Why:

- scalable route structure
- good long-term fit for portal/product
- easy auth bootstrapping
- good layout and module organization

## 8.2 Data Fetching

Use **TanStack Query** for server state.

Why:

- caching
- invalidation
- request lifecycle handling
- less custom state management

## 8.3 UI

Use:

- a simple shared design system
- reusable tables
- reusable forms
- reusable layout components

Avoid overengineering early.

## 8.4 Global State

Keep global state minimal:

- auth token
- current user
- accounts list
- active account
- capability set

Do not start with Redux.

---

# 9. Frontend Folder Structure

Recommended structure:

```text
src/
  app/
  components/
    portal/
    forms/
    tables/
    ui/
  features/
    auth/
    accounts/
    destinations/
    package-types/
    routes/
    account-routes/
    pickup-locations/
    shipments/
    users/
  lib/
    api/
    auth/
    permissions/
    account-context/
  hooks/
  types/
```

This keeps the portal modular and avoids giant mixed folders.

---

# 10. Shared API Client Rules

The frontend should have one shared API client that:

- adds `Authorization`
- adds `x-account-id` when an active account exists
- centralizes error handling
- centralizes token usage

This is required for multi-tenant correctness.

For operator account management screens, the client uses:

- `GET /accounts?account_type=customer`
- `GET /accounts?account_type=logistics`
- `POST /accounts`
- `GET /accounts/:accountId`

---

# 11. Guard System

The portal should use three guard layers.

## 11.1 Auth Guard

Blocks all private pages unless the user is logged in.

## 11.2 Account Guard

Blocks account-scoped pages unless an active account exists.

## 11.3 Capability Guard

Blocks pages/modules/actions that the current user is not allowed to access.

Examples:

- operator-only routes
- admin-only actions
- shipment-create permissions

---

# 12. Initial Shipped Scope

The first shipped version of the portal should focus on operator workflows only.

## Included

- login
- portal shell
- account switcher
- dashboard shell
- accounts list
- account details
- destinations management
- package types management
- routes management
- account routes management
- pickup locations management

## Excluded for first ship

- logistics shipment screens
- business shipment screens
- driver live operations
- tracking portal
- pricing UI
- billing UI

This keeps first delivery small and meaningful.

---

# 13. Recommended Build Order

## Phase A — Portal Foundation

1. login page
2. verify page
3. auth bootstrap (`/auth/me`)
4. account switcher
5. portal shell
6. language and theme switchers
7. collapsible icon sidebar generation
8. capability mapping

## Phase B — Operator Modules

1. accounts list
2. account details
3. destinations
4. package types
5. routes
6. account routes
7. pickup locations

## Phase C — Logistics Workspace

1. create label
2. shipment list
3. drivers
4. team

## Phase D — Business Workspace

1. shipment creation
2. tracking
3. team
4. later pricing and billing

---

# 14. Naming Guidance

Internally, treat this as the **Portal**, not as a “CMS”.

The first released workspace is:

- operator workspace

But the product should always be designed as:

- one portal
- many workspace modes

This naming will help make better architectural decisions over time.

---

# 15. Completion Criteria for Portal Foundation

Portal foundation is complete when:

- user can log in with OTP
- app can restore session
- `/auth/me` is loaded at bootstrap
- active account is resolved
- account switcher works
- capability set is derived from active account + role
- sidebar changes based on permissions
- operator-only pages are protected
- shared API client includes auth + account context correctly

---

# 16. Summary

Shanoo should be built as a single scalable portal platform.

The first version is operator-focused, but the architecture must already support:

- logistics access
- business access
- account-based workspace switching
- permission-driven navigation

The portal should mirror the backend model exactly:

- identity is global
- access is account-scoped
- UI is capability-driven
