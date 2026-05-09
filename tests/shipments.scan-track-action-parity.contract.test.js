// Scan / Track Action Parity — Slice 0 contract lock (pending tests).
//
// This file is the executable form of the parity laws in
// `docs/architecture/scan-track-action-parity-implementation-plan.md` § 2.
// Slice 0 lands the laws as `test.todo` entries only; later slices replace
// each `test.todo` with a real assertion as the runtime behavior catches up.
//
// Slice mapping (see implementation plan):
//   - Slice 1 fills the descriptor-shape todos (key/label/endpoint/method/requires).
//   - Slice 2 fills the active-run visibility todos (no-run, expired-run).
//   - Slice 3 fills the mobile type-correction implications consumed by the
//     descriptor-shape todos.
//   - Slice 4 fills the Track-detail-uses-`next_action`,
//     workspace-task-list-row-only, and no-frontend-eligibility todos.
//   - Slice 5 fills the context-aware CTA todos.
//   - Slice 6 cross-checks all of the above as a parity matrix and locks the
//     contract.
//
// Hard rules for this file (Slice 0):
//   - Every entry is `test.todo(...)`. No real assertions, no failing tests.
//   - Each todo name reads as a contract sentence — what must be true once
//     the matching slice lands. The wording mirrors the parity laws so a
//     reviewer can map todo → law without re-reading the plan.
//   - Some todos describe contracts that span backend AND mobile. Slice 6
//     decides which assertions live in `shanoo-api` vs `shanoo-mobile`; this
//     file holds them all as todos until then.
//
// References:
//   - docs/architecture/scan-track-action-parity-implementation-plan.md
//   - docs/architecture/scan-track-action-parity-audit.md (truth tables, drift IDs)
//   - docs/architecture/ai-development-prompting-guide.md § 8 (Project Laws)

describe('Scan / Track Action Parity — Slice 0 contract lock (pending)', () => {
    describe('Law 6 — scanner action and detail next_action share one descriptor shape', () => {
        // Slice 1 — `buildScannerActionEnvelope` is extended to include
        // `requires` so the scanner envelope and the detail-view
        // `next_action` are interchangeable.
        test.todo('scanner action descriptor includes key, label, endpoint, method, requires');

        // Slice 1 — same wire shape as the scanner descriptor; mobile
        // (Slice 3) validates `next_action` against the same type.
        test.todo('detail next_action descriptor uses the same action shape (key, label, endpoint, method, requires)');
    });

    describe('Law 1 — same actor + same shipment + same state ⇒ same actionable outcome', () => {
        // Slice 1 + Slice 2 — for the canonical confirm-delivery row in
        // audit Table 3 C1, both surfaces must emit the same descriptor.
        test.todo('Scan and detail both expose confirm_delivery for OFD + driver holder-self + active run');
    });

    describe('Law 7 — driver confirm_delivery visibility agrees with the active-run rule', () => {
        // Slice 2 — resolver-level run check; defense-in-depth at the
        // orchestrator stays. Audit Table 3 C2.
        test.todo('Scan, detail, and workspace agree confirm_delivery is not actionable without an active run');

        // Slice 2 — same resolver-level check, expired-run branch.
        // Audit Table 3 C3.
        test.todo('Scan, detail, and workspace agree confirm_delivery is not actionable with an expired run');
    });

    describe('Laws 4 and 5 — workspace.task is list-row only; detail uses shipment.next_action', () => {
        // Slice 4 — `ShipmentViewScreen` reads `shipment.next_action`;
        // `TrackScreen` stops passing `workspaceTask` into it.
        test.todo('Track detail must render shipment.next_action, not workspace.task');

        // Slice 4 — `workspace.task` continues to drive the workspace
        // card chip and nothing else.
        test.todo('workspace.task remains list-row only (workspace card render only)');
    });

    describe('Law 8 — post-action CTA matches entry context', () => {
        // Slice 5 — Scan path supplies "Scan Another Shipment" via the
        // shared completion-CTA prop.
        test.todo('post-action CTA is "Scan Another Shipment" when entered from Scan');

        // Slice 5 — Track path supplies "Back to Track" via the same prop.
        test.todo('post-action CTA is "Back to Track" when entered from Track');
    });

    describe('Laws 2 and 3 — backend owns availability; mobile must not infer eligibility', () => {
        // Slice 4 + Slice 6 — mobile renders backend descriptors verbatim;
        // no client-side branching on status, holder, route, account, or
        // run state to alter action behavior.
        test.todo('no frontend eligibility inference is allowed (mobile renders backend descriptors verbatim)');
    });
});
