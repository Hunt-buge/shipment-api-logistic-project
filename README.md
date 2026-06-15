# Shipment-API Logistics

A mission-critical, multi-tenant logistics and supply chain management API. Engineered for high data integrity, strict security isolation, and complex physical shipment lifecycle orchestration.

## 🏛 Architectural Blueprint

The system is built on **Domain-Driven Design (DDD)** principles and a strict **N-Tier Layered Architecture**, ensuring that business logic is decoupled from transport and persistence concerns.

### 1. N-Tier Layering
*   **Validation Layer (`.validation.js`):** Fail-fast schema enforcement using `express-validator`.
*   **Controller Layer (`.controller.js`):** HTTP orchestration and standard response mapping.
*   **Service Layer (`.service.js`):** The single source of truth for business rules. Complex domains like `shipments` utilize sub-module partitioning (Events, Lifecycle, Route-Chain) to maintain clean ownership seams.
*   **Repository Layer (`.repository.js`):** Persistence abstraction that enforces tenant boundaries at the query level.

### 2. Event-Sourcing & Projections
Unlike traditional CRUD apps, a Shipment's status is a **projection** of an immutable event log (`shipment_events`).
*   **Immutable Facts:** Every physical move (Pick up, Transfer, Delivery) is recorded as a permanent event.
*   **Calculated State:** The `shipments` collection stores a materialized view of the latest event, allowing for high-performance listing and filtering.
*   **Atomic Consistency:** MongoDB sessions wrap the event append and projection update, ensuring they never drift.

### 3. Multi-Tenancy & Authorization
The API implements a robust "Defense in Depth" model for account isolation:
*   **Account Context:** Middleware validates the `x-account-id` against the user's active memberships.
*   **Standing vs. Current Control:**
    *   **Standing:** Visibility is granted to any account participating in the shipment's route (Origin, Current, or planned Hops).
    *   **Current Control:** Only the account currently responsible for the shipment can perform state-mutating actions.
*   **Capabilities Matrix:** A fine-grained RBAC system that gates specific operations (e.g., `shipments.scan`) based on the user's role within an account.

## 🛠 Tech Stack & Core Dependencies

| Component | Technology | Role |
| :--- | :--- | :--- |
| **Runtime** | Node.js (>= 26.0.0) | High-concurrency event-driven platform. |
| **Framework** | Express.js | Industrial-standard web framework. |
| **Database** | MongoDB 7.0+ | Document-oriented storage with ACID transactions. |
| **Cache/Limit** | Redis 7.0+ | Real-time rate limiting and atomic locking. |
| **Identity** | JWT (HS256) | Stateless identity transport. |
| **Communication**| Bird API | WhatsApp OTP delivery and notification bridge. |
| **Testing** | Jest | Unified test suite for units and integration. |

## 🛡 Security Hardening

The API is hardened against automated attacks and data breaches:
*   **Refresh Token Rotation & Replay Detection:** One-time-use refresh tokens. Reusing an old token triggers an immediate global session revocation ("Kill Switch") for that user.
*   **Redis-Backed Rate Limiting:** Sliding-window limits for both IP and Phone number to prevent SMS/WhatsApp pumping fraud.
*   **OTP Lockout:** 15-minute account lockout after 10 failed verification attempts within an hour.
*   **Enumeration Collapse:** Auth endpoints use artificial latency floors (250ms) and byte-identical responses to prevent user-probing.
*   **CAS (Compare-And-Swap):** Optimistic concurrency control via a `lifecycle_version` field prevents lost updates during simultaneous shipment state transitions.

## 📦 Core Domain Concepts

### 🚚 The Shipment Lifecycle
Shipments move through a sophisticated state machine:
`created` → `awaiting_pickup` → `in_transit` → `out_for_delivery` → `delivered`

- **Route Chain:** A physical path template compiled into a sequence of "Hops" (Accounts, Locations, or Partners).
- **Current Holder:** Tracks physical custody (e.g., a specific Driver, Warehouse Location, or external Partner).
- **Automated Labeling:** PDF/Barcode generation using Puppeteer and bwip-js, stored in S3 or Local drivers.

## 🚀 Development & Operations

### Getting Started
1.  **Install:** `npm install`
2.  **Config:** Copy `.env.example` to `.env`.
3.  **Boot:** `npm run dev` (Nodemon) or `npm start`.

### Testing Standards
The project follows a **Change-Driven Test Policy**. All PRs must include:
- **Endpoint Specs:** Contract validation for inputs and response shapes.
- **Service Logic:** Verification of state machine transitions and business rules.

```bash
npm test              # Run all tests
npm run test:watch    # Development watch mode
```

## 🗺 Roadmap & Gaps
*   **Personal Mode:** Future support for users without account memberships.
*   **SMS Bridge:** Structural support exists; pending delivery provider integration.
*   **Response Unification:** ongoing migration to a unified `message_key`-first response format.

---
*Created with architectural rigor for the Shanoo Logistics Ecosystem.*
