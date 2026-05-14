// V1 account-custody route_chain advancement helpers + projection
// behavior tests.
//
// applyTransferToAccountAdvance moves: receiver pending → active, prior
// active → completed. Cancelled hops never reactivate. Idempotent.
//
// applyReceiveFromAccountAdvance stamps received_at on the matching
// active hop. Idempotent.
//
// projection (existing module) sets current_account_id from the
// transferred to_holder.account_id, satisfying the projection
// requirements 1 + 2 + 5 in the spec.

const {
    HOP_STATUSES,
    applyTransferToAccountAdvance,
    applyReceiveFromAccountAdvance,
    applyReportHandoverAdvance,
    applyOriginReclaimRouteChain,
    findReportHandoverDownstreamTarget,
    findActiveHopForAccount,
    isCurrentControllingAccount,
    hasUnconfirmedInboundReceipt,
    hasAcceptedCustodyHistory,
    hasAnyActiveHop,
    hasActiveUnresolvedHop,
} = require('../src/modules/shipments/route_chain/shipments.route_chain.custody');

const { projectShipment } = require('../src/modules/shipments/events/shipments.events.projection');

const ORIGIN_CUSTOMER = '507f1f77bcf86cd799439500';
const HOP_A = '507f1f77bcf86cd799439801';
const HOP_B = '507f1f77bcf86cd799439802';
const HOP_C = '507f1f77bcf86cd799439803';

function hop(index, accountId, status, received_at = null) {
    return { index, type: 'account', account_id: accountId, status, received_at };
}

describe('applyTransferToAccountAdvance', () => {
    it('moves receiver pending → active when no prior hop is active (origin not in chain)', () => {
        const result = applyTransferToAccountAdvance(
            { hops: [hop(0, HOP_A, 'pending')] },
            { fromAccountId: ORIGIN_CUSTOMER, toAccountId: HOP_A }
        );
        expect(result.hops).toEqual([
            expect.objectContaining({ index: 0, type: 'account', account_id: HOP_A, status: 'active' }),
        ]);
    });

    it('completes the prior active hop when the from account is in the chain', () => {
        const result = applyTransferToAccountAdvance(
            {
                hops: [
                    hop(0, HOP_A, 'active', new Date('2026-05-04')),
                    hop(1, HOP_B, 'pending'),
                ],
            },
            { fromAccountId: HOP_A, toAccountId: HOP_B }
        );
        expect(result.hops[0].status).toBe('completed');
        expect(result.hops[1].status).toBe('active');
    });

    it('never reactivates cancelled hops', () => {
        const result = applyTransferToAccountAdvance(
            {
                hops: [
                    hop(0, HOP_A, 'cancelled'),
                    hop(1, HOP_B, 'pending'),
                ],
            },
            { fromAccountId: HOP_A, toAccountId: HOP_B }
        );
        expect(result.hops[0].status).toBe('cancelled');
        expect(result.hops[1].status).toBe('active');
    });

    it('is idempotent: re-applying the same advance keeps the state stable', () => {
        const initial = {
            hops: [hop(0, HOP_A, 'active', new Date('2026-05-04')), hop(1, HOP_B, 'pending')],
        };
        const first = applyTransferToAccountAdvance(initial, {
            fromAccountId: HOP_A,
            toAccountId: HOP_B,
        });
        const second = applyTransferToAccountAdvance(first, {
            fromAccountId: HOP_A,
            toAccountId: HOP_B,
        });
        expect(second).toEqual(first);
    });

    it('does not invent a hop for an origin account that is not in route_chain', () => {
        const result = applyTransferToAccountAdvance(
            { hops: [hop(0, HOP_A, 'pending')] },
            { fromAccountId: ORIGIN_CUSTOMER, toAccountId: HOP_A }
        );
        // Only the existing hop is present; ORIGIN_CUSTOMER is not added.
        expect(result.hops).toHaveLength(1);
        expect(result.hops[0].account_id).toBe(HOP_A);
    });

    it('returns the hops list unchanged when toAccountId is missing', () => {
        const initial = { hops: [hop(0, HOP_A, 'pending')] };
        const result = applyTransferToAccountAdvance(initial, {
            fromAccountId: ORIGIN_CUSTOMER,
            toAccountId: null,
        });
        expect(result.hops[0].status).toBe('pending');
    });

    // Duplicate-account regression: a route_chain may legitimately revisit
    // the same account_id (e.g. a hub-and-spoke route that returns to a
    // central hop). The transfer advance must move EXACTLY one hop —
    // the first non-cancelled pending match by stable index.
    it('advances only the first pending matching receiver when the account_id appears more than once', () => {
        const result = applyTransferToAccountAdvance(
            {
                hops: [
                    hop(0, HOP_A, 'pending'),
                    hop(1, HOP_B, 'pending'),
                    hop(2, HOP_A, 'pending'), // duplicate account_id, later in chain
                ],
            },
            { fromAccountId: ORIGIN_CUSTOMER, toAccountId: HOP_A }
        );
        expect(result.hops[0].status).toBe('active');
        expect(result.hops[1].status).toBe('pending');
        expect(result.hops[2].status).toBe('pending'); // duplicate stays pending
    });

    it('still completes a prior active sender when activating the first duplicate-account receiver', () => {
        // HOP_B is the active sender; the next pending hop is HOP_A (first
        // of two duplicates). Sender completes; only the first HOP_A
        // duplicate activates.
        const result = applyTransferToAccountAdvance(
            {
                hops: [
                    hop(0, HOP_B, 'active', new Date('2026-05-04')),
                    hop(1, HOP_A, 'pending'),
                    hop(2, HOP_A, 'pending'),
                ],
            },
            { fromAccountId: HOP_B, toAccountId: HOP_A }
        );
        expect(result.hops[0].status).toBe('completed');
        expect(result.hops[1].status).toBe('active');
        expect(result.hops[2].status).toBe('pending');
    });

    it('stays idempotent across duplicate-account hops on re-apply', () => {
        const initial = {
            hops: [
                hop(0, HOP_A, 'pending'),
                hop(1, HOP_A, 'pending'),
            ],
        };
        const first = applyTransferToAccountAdvance(initial, {
            fromAccountId: ORIGIN_CUSTOMER,
            toAccountId: HOP_A,
        });
        const second = applyTransferToAccountAdvance(first, {
            fromAccountId: ORIGIN_CUSTOMER,
            toAccountId: HOP_A,
        });
        expect(second).toEqual(first);
        expect(second.hops[0].status).toBe('active');
        expect(second.hops[1].status).toBe('pending');
    });

    it('skips a cancelled duplicate and activates the next pending match by stable index', () => {
        const result = applyTransferToAccountAdvance(
            {
                hops: [
                    hop(0, HOP_A, 'cancelled'),
                    hop(1, HOP_A, 'pending'),
                    hop(2, HOP_A, 'pending'),
                ],
            },
            { fromAccountId: ORIGIN_CUSTOMER, toAccountId: HOP_A }
        );
        expect(result.hops[0].status).toBe('cancelled'); // never reactivated
        expect(result.hops[1].status).toBe('active'); // first non-cancelled pending
        expect(result.hops[2].status).toBe('pending'); // later duplicate stays pending
    });

    it('does not mutate the source shipment when duplicate hops exist', () => {
        const source = {
            hops: [
                hop(0, HOP_A, 'pending'),
                hop(1, HOP_A, 'pending'),
            ],
        };
        applyTransferToAccountAdvance(source, {
            fromAccountId: ORIGIN_CUSTOMER,
            toAccountId: HOP_A,
        });
        expect(source.hops[0].status).toBe('pending');
        expect(source.hops[1].status).toBe('pending');
    });

    // Same-account-revisit blocker fix: when the active sender's account
    // is the same as the receiver's account (e.g. a hub returning to the
    // same hub later in the route), the helper must NOT mistake the
    // active sender for an "already-advanced" receiver. It must complete
    // the sender AND activate the next pending matching hop after the
    // sender's index. Without this, the chain would be left without any
    // active hop after the transfer step.
    it('completes the active sender and activates the next pending receiver when sender_account_id === to_account_id (same-account revisit)', () => {
        const result = applyTransferToAccountAdvance(
            {
                hops: [
                    hop(0, HOP_A, 'active', new Date('2026-05-04')),
                    hop(1, HOP_A, 'pending'),
                ],
            },
            { fromAccountId: HOP_A, toAccountId: HOP_A }
        );
        expect(result.hops[0].status).toBe('completed');
        expect(result.hops[1].status).toBe('active');
    });

    it('same-account-revisit: only the next pending duplicate activates; later pending duplicates stay pending', () => {
        const result = applyTransferToAccountAdvance(
            {
                hops: [
                    hop(0, HOP_A, 'active', new Date('2026-05-04')),
                    hop(1, HOP_A, 'pending'),
                    hop(2, HOP_A, 'pending'),
                ],
            },
            { fromAccountId: HOP_A, toAccountId: HOP_A }
        );
        expect(result.hops[0].status).toBe('completed');
        expect(result.hops[1].status).toBe('active');
        expect(result.hops[2].status).toBe('pending');
    });

    it('same-account-revisit: re-applying after the step is a no-op (does not complete the new active receiver)', () => {
        // Initial post-advance state: [{A, completed}, {A, active}].
        // Re-applying { from: A, to: A } must NOT complete hop[1] —
        // there's no further pending A hop, so the advance is fully
        // applied and any further work would strand the chain.
        const initial = {
            hops: [
                hop(0, HOP_A, 'completed', new Date('2026-05-04T00:00:00Z')),
                hop(1, HOP_A, 'active', new Date('2026-05-04T01:00:00Z')),
            ],
        };
        const result = applyTransferToAccountAdvance(initial, {
            fromAccountId: HOP_A,
            toAccountId: HOP_A,
        });
        expect(result.hops[0].status).toBe('completed');
        expect(result.hops[1].status).toBe('active');
    });
});

describe('applyReceiveFromAccountAdvance', () => {
    it('stamps received_at on the matching active hop', () => {
        const stamp = new Date('2026-05-04T03:00:00Z');
        const result = applyReceiveFromAccountAdvance(
            { hops: [hop(0, HOP_A, 'active'), hop(1, HOP_B, 'pending')] },
            { accountId: HOP_A, receivedAt: stamp }
        );
        expect(result.hops[0].received_at).toEqual(stamp);
        expect(result.hops[1].received_at).toBeNull();
    });

    it('is idempotent: existing received_at is preserved', () => {
        const original = new Date('2026-05-04T01:00:00Z');
        const result = applyReceiveFromAccountAdvance(
            { hops: [hop(0, HOP_A, 'active', original)] },
            { accountId: HOP_A, receivedAt: new Date('2026-05-04T02:00:00Z') }
        );
        expect(result.hops[0].received_at).toEqual(original);
    });

    it('does not stamp pending or cancelled hops when no Path B match exists', () => {
        // HOP_A is pending but HOP_B is cancelled — no Path B activation
        // because there's a pending non-matching hop ahead would be a real
        // case; here HOP_A IS the first pending and matches, so Path B
        // would activate it. Use HOP_C as the receiving account so neither
        // pending nor cancelled hop is the target.
        const result = applyReceiveFromAccountAdvance(
            {
                hops: [
                    hop(0, HOP_A, 'pending'),
                    hop(1, HOP_B, 'cancelled'),
                ],
            },
            { accountId: HOP_C, receivedAt: new Date() }
        );
        expect(result.hops[0].status).toBe('pending');
        expect(result.hops[0].received_at).toBeNull();
        expect(result.hops[1].status).toBe('cancelled');
        expect(result.hops[1].received_at).toBeNull();
    });

    // Path B: pending receiver no-reliance acceptance.
    describe('Path B — pending receiver acceptance', () => {
        it('activates and stamps the first pending hop when no active hop exists', () => {
            const stamp = new Date('2026-05-04T03:00:00Z');
            const result = applyReceiveFromAccountAdvance(
                { hops: [hop(0, HOP_A, 'pending'), hop(1, HOP_B, 'pending')] },
                { accountId: HOP_A, receivedAt: stamp }
            );
            expect(result.hops[0].status).toBe('active');
            expect(result.hops[0].received_at).toEqual(stamp);
            expect(result.hops[1].status).toBe('pending');
            expect(result.hops[1].received_at).toBeNull();
        });

        it('does NOT activate pending hop when another hop is active (single-active invariant)', () => {
            // HOP_A active without received_at; HOP_B pending. HOP_B requesting
            // receive must NOT activate — Path B requires no active hop.
            const result = applyReceiveFromAccountAdvance(
                { hops: [hop(0, HOP_A, 'active'), hop(1, HOP_B, 'pending')] },
                { accountId: HOP_B, receivedAt: new Date() }
            );
            expect(result.hops[0].status).toBe('active');
            expect(result.hops[1].status).toBe('pending');
            expect(result.hops[1].received_at).toBeNull();
        });

        it('does NOT activate a later pending duplicate when the first pending hop matches a different account', () => {
            // First pending is HOP_A; HOP_B pending is later. Even if
            // accountId matches HOP_B, Path B requires the FIRST pending
            // hop's account_id to match. No-op.
            const result = applyReceiveFromAccountAdvance(
                { hops: [hop(0, HOP_A, 'pending'), hop(1, HOP_B, 'pending')] },
                { accountId: HOP_B, receivedAt: new Date() }
            );
            expect(result.hops[0].status).toBe('pending');
            expect(result.hops[1].status).toBe('pending');
        });

        it('skips cancelled hops when picking the first pending', () => {
            const stamp = new Date('2026-05-04T04:00:00Z');
            const result = applyReceiveFromAccountAdvance(
                {
                    hops: [
                        hop(0, HOP_A, 'cancelled'),
                        hop(1, HOP_B, 'pending'),
                    ],
                },
                { accountId: HOP_B, receivedAt: stamp }
            );
            expect(result.hops[0].status).toBe('cancelled');
            expect(result.hops[0].received_at).toBeNull();
            expect(result.hops[1].status).toBe('active');
            expect(result.hops[1].received_at).toEqual(stamp);
        });

        it('Path A wins over Path B when the receiving account already has an active hop', () => {
            // HOP_A has an active hop AND a later pending hop. The active
            // hop must take Path A (stamp received_at); the later pending
            // hop stays pending.
            const stamp = new Date('2026-05-04T05:00:00Z');
            const result = applyReceiveFromAccountAdvance(
                { hops: [hop(0, HOP_A, 'active'), hop(1, HOP_A, 'pending')] },
                { accountId: HOP_A, receivedAt: stamp }
            );
            expect(result.hops[0].status).toBe('active');
            expect(result.hops[0].received_at).toEqual(stamp);
            expect(result.hops[1].status).toBe('pending');
            expect(result.hops[1].received_at).toBeNull();
        });

        it('is idempotent: re-applying after Path B → Path A confirmation is a no-op', () => {
            const initial = { hops: [hop(0, HOP_A, 'pending'), hop(1, HOP_B, 'pending')] };
            const stamp = new Date('2026-05-04T06:00:00Z');
            const first = applyReceiveFromAccountAdvance(initial, {
                accountId: HOP_A,
                receivedAt: stamp,
            });
            const second = applyReceiveFromAccountAdvance(first, {
                accountId: HOP_A,
                receivedAt: new Date('2026-05-04T07:00:00Z'),
            });
            expect(second).toEqual(first);
        });
    });
});

describe('applyReportHandoverAdvance', () => {
    it('completes the active-unresolved hop (received_at stays null) and activates the next pending hop', () => {
        const result = applyReportHandoverAdvance({
            hops: [
                hop(0, HOP_A, 'active', null), // receiver who never confirmed
                hop(1, HOP_B, 'pending'),
            ],
        });
        expect(result.advanced).toBe(true);
        expect(result.hops[0].status).toBe('completed');
        expect(result.hops[0].received_at).toBeNull(); // audit evidence preserved
        expect(result.hops[1].status).toBe('active');
        expect(result.hops[1].received_at).toBeNull();
    });

    it('returns advanced=false when there is no active-unresolved hop', () => {
        const result = applyReportHandoverAdvance({
            hops: [
                hop(0, HOP_A, 'completed', new Date('2026-05-04')),
                hop(1, HOP_B, 'pending'),
            ],
        });
        expect(result.advanced).toBe(false);
        expect(result.hops[0].status).toBe('completed');
        expect(result.hops[1].status).toBe('pending');
    });

    it('returns advanced=false when the active hop already has received_at (Path A territory, not handover)', () => {
        const result = applyReportHandoverAdvance({
            hops: [
                hop(0, HOP_A, 'active', new Date('2026-05-04')),
                hop(1, HOP_B, 'pending'),
            ],
        });
        expect(result.advanced).toBe(false);
        expect(result.hops[0].status).toBe('active');
        expect(result.hops[1].status).toBe('pending');
    });

    it('returns advanced=false when no pending hop downstream exists', () => {
        const result = applyReportHandoverAdvance({
            hops: [hop(0, HOP_A, 'active', null)],
        });
        expect(result.advanced).toBe(false);
        expect(result.hops[0].status).toBe('active');
    });

    it('skips cancelled hops and activates the next non-cancelled pending hop', () => {
        const result = applyReportHandoverAdvance({
            hops: [
                hop(0, HOP_A, 'active', null),
                hop(1, HOP_B, 'cancelled'),
                hop(2, HOP_C, 'pending'),
            ],
        });
        expect(result.advanced).toBe(true);
        expect(result.hops[0].status).toBe('completed');
        expect(result.hops[0].received_at).toBeNull();
        expect(result.hops[1].status).toBe('cancelled');
        expect(result.hops[2].status).toBe('active');
    });

    it('is idempotent: a second apply on the post-state is a no-op', () => {
        const initial = {
            hops: [
                hop(0, HOP_A, 'active', null),
                hop(1, HOP_B, 'pending'),
            ],
        };
        const first = applyReportHandoverAdvance(initial);
        const second = applyReportHandoverAdvance({ hops: first.hops });
        expect(second.advanced).toBe(false);
        // first.hops[1] is the new active receiver with received_at=null;
        // second apply would try to advance it but there's no further
        // pending hop. So state remains stable.
        expect(second.hops).toEqual(first.hops);
    });
});

describe('findReportHandoverDownstreamTarget', () => {
    it('returns the next pending hop strictly AFTER the active-unresolved hop by stable index (not the first pending hop anywhere)', () => {
        // Drifted/malformed shape: stale pending hop at index 0 BEFORE the
        // active-unresolved hop. The downstream target must be the pending
        // hop AFTER the active-unresolved hop (D), not the stale pending
        // hop at index 0 (C).
        const target = findReportHandoverDownstreamTarget({
            hops: [
                hop(0, HOP_C, 'pending'),
                hop(1, HOP_A, 'completed', new Date('2026-05-04')),
                hop(2, HOP_B, 'active', null),
                hop(3, '507f1f77bcf86cd799439804', 'pending'),
            ],
        });
        expect(target).not.toBeNull();
        expect(target.activeHop.account_id).toBe(HOP_B);
        expect(target.activeIndex).toBe(2);
        expect(target.nextPendingHop.account_id).toBe('507f1f77bcf86cd799439804');
        expect(target.nextPendingIndex).toBe(3);
    });

    it('returns null when there is no active-unresolved hop', () => {
        const target = findReportHandoverDownstreamTarget({
            hops: [
                hop(0, HOP_A, 'completed', new Date()),
                hop(1, HOP_B, 'pending'),
            ],
        });
        expect(target).toBeNull();
    });

    it('returns null when active hop has received_at (not "unresolved")', () => {
        const target = findReportHandoverDownstreamTarget({
            hops: [
                hop(0, HOP_A, 'active', new Date()),
                hop(1, HOP_B, 'pending'),
            ],
        });
        expect(target).toBeNull();
    });

    it('returns null when no pending hop exists strictly AFTER the active-unresolved hop (only stale pending hops before it)', () => {
        const target = findReportHandoverDownstreamTarget({
            hops: [
                hop(0, HOP_C, 'pending'),
                hop(1, HOP_A, 'completed', new Date()),
                hop(2, HOP_B, 'active', null),
            ],
        });
        expect(target).toBeNull();
    });

    it('skips cancelled hops between the active-unresolved hop and the next pending hop', () => {
        const target = findReportHandoverDownstreamTarget({
            hops: [
                hop(0, HOP_A, 'active', null),
                hop(1, HOP_B, 'cancelled'),
                hop(2, HOP_C, 'pending'),
            ],
        });
        expect(target).not.toBeNull();
        expect(target.nextPendingHop.account_id).toBe(HOP_C);
        expect(target.nextPendingIndex).toBe(2);
    });

    it('uses stable hop.index, not array position, to pick the downstream hop', () => {
        // Out-of-order array; index field is the stable sort key.
        const target = findReportHandoverDownstreamTarget({
            hops: [
                hop(2, HOP_C, 'pending'),
                hop(0, HOP_A, 'active', null),
                hop(1, HOP_B, 'pending'),
            ],
        });
        expect(target).not.toBeNull();
        // Active is HOP_A at index 0; first pending strictly after index
        // 0 is HOP_B at index 1.
        expect(target.activeIndex).toBe(0);
        expect(target.nextPendingHop.account_id).toBe(HOP_B);
        expect(target.nextPendingIndex).toBe(1);
    });

    it('accepts a shipment-shaped object as well as a routeChain-shaped object', () => {
        const shipment = {
            route_chain: {
                hops: [
                    hop(0, HOP_A, 'active', null),
                    hop(1, HOP_B, 'pending'),
                ],
            },
        };
        const target = findReportHandoverDownstreamTarget(shipment);
        expect(target).not.toBeNull();
        expect(target.nextPendingHop.account_id).toBe(HOP_B);
    });
});

describe('applyReportHandoverAdvance — drifted route', () => {
    it('completes the active-unresolved hop and activates the pending hop AFTER it (NOT the stale pending hop before it)', () => {
        const result = applyReportHandoverAdvance({
            hops: [
                hop(0, HOP_C, 'pending'),
                hop(1, HOP_A, 'completed', new Date('2026-05-04')),
                hop(2, HOP_B, 'active', null),
                hop(3, '507f1f77bcf86cd799439804', 'pending'),
            ],
        });
        expect(result.advanced).toBe(true);
        // Stale pending at index 0 stays pending — handover does not
        // activate hops before the active-unresolved hop.
        expect(result.hops[0].status).toBe('pending');
        expect(result.hops[0].account_id).toBe(HOP_C);
        // HOP_A completed hop is unchanged.
        expect(result.hops[1].status).toBe('completed');
        // HOP_B (the stuck active) becomes completed with received_at null.
        expect(result.hops[2].status).toBe('completed');
        expect(result.hops[2].received_at).toBeNull();
        // The pending hop AFTER the active-unresolved is activated.
        expect(result.hops[3].status).toBe('active');
        expect(result.hops[3].account_id).toBe('507f1f77bcf86cd799439804');
    });
});

describe('findActiveHopForAccount', () => {
    it('returns the active hop for the account, skipping earlier completed hops with the same account_id', () => {
        const shipment = {
            route_chain: {
                hops: [
                    hop(0, HOP_A, 'completed', new Date('2026-05-04')),
                    hop(1, HOP_B, 'pending'),
                    hop(2, HOP_A, 'active'),
                ],
            },
        };
        const found = findActiveHopForAccount(shipment, HOP_A);
        expect(found).not.toBeNull();
        expect(found.status).toBe('active');
    });

    it('returns null when the account has no active hop (only completed/pending/cancelled)', () => {
        const shipment = {
            route_chain: {
                hops: [
                    hop(0, HOP_A, 'completed', new Date()),
                    hop(1, HOP_B, 'pending'),
                ],
            },
        };
        expect(findActiveHopForAccount(shipment, HOP_A)).toBeNull();
        expect(findActiveHopForAccount(shipment, HOP_B)).toBeNull();
    });

    it('returns null for an account not in the route_chain', () => {
        const shipment = { route_chain: { hops: [hop(0, HOP_A, 'active')] } };
        expect(findActiveHopForAccount(shipment, HOP_C)).toBeNull();
    });
});

describe('hasAnyActiveHop / hasActiveUnresolvedHop', () => {
    it('hasAnyActiveHop true when at least one hop is active (regardless of received_at)', () => {
        expect(hasAnyActiveHop({ route_chain: { hops: [hop(0, HOP_A, 'active', new Date())] } })).toBe(true);
        expect(hasAnyActiveHop({ route_chain: { hops: [hop(0, HOP_A, 'active', null)] } })).toBe(true);
    });

    it('hasAnyActiveHop false when no hop is active', () => {
        expect(hasAnyActiveHop({ route_chain: { hops: [hop(0, HOP_A, 'pending')] } })).toBe(false);
        expect(hasAnyActiveHop({ route_chain: { hops: [] } })).toBe(false);
        expect(hasAnyActiveHop({})).toBe(false);
    });

    it('hasActiveUnresolvedHop true only when active hop has received_at=null', () => {
        expect(hasActiveUnresolvedHop({ route_chain: { hops: [hop(0, HOP_A, 'active', null)] } })).toBe(true);
        expect(hasActiveUnresolvedHop({ route_chain: { hops: [hop(0, HOP_A, 'active', new Date())] } })).toBe(false);
        expect(hasActiveUnresolvedHop({ route_chain: { hops: [hop(0, HOP_A, 'pending')] } })).toBe(false);
    });
});

describe('hasUnconfirmedInboundReceipt + isCurrentControllingAccount', () => {
    const shipment = {
        current_account_id: HOP_A,
        route_chain: { hops: [hop(0, HOP_A, 'active'), hop(1, HOP_B, 'pending')] },
    };

    it('detects an outstanding receipt for the active controlling account', () => {
        expect(isCurrentControllingAccount(shipment, HOP_A)).toBe(true);
        expect(hasUnconfirmedInboundReceipt(shipment, HOP_A)).toBe(true);
    });

    it('returns false once received_at is stamped', () => {
        const stamped = {
            ...shipment,
            route_chain: { hops: [hop(0, HOP_A, 'active', new Date()), hop(1, HOP_B, 'pending')] },
        };
        expect(hasUnconfirmedInboundReceipt(stamped, HOP_A)).toBe(false);
    });

    it('returns false for accounts without an active hop', () => {
        expect(hasUnconfirmedInboundReceipt(shipment, HOP_B)).toBe(false);
        expect(hasUnconfirmedInboundReceipt(shipment, HOP_C)).toBe(false);
    });
});

describe('projection — account-to-account transfer + receive', () => {
    function shipmentBaseline() {
        return {
            current_status: 'in_transit',
            current_holder: { holder_type: 'driver', user_id: 'drv_1' },
            current_account_id: ORIGIN_CUSTOMER,
            last_event_at: null,
            origin_account_id: ORIGIN_CUSTOMER,
            route_chain: { hops: [hop(0, HOP_A, 'pending')] },
        };
    }

    it('updates current_holder and current_account_id when transferred event has account to_holder', () => {
        const events = [
            {
                sequence_no: 1,
                event_type: 'transferred',
                confirmation_state: 'reported',
                created_at: new Date('2026-05-04T00:00:00Z'),
                from_holder: { holder_type: 'driver', user_id: 'drv_1' },
                to_holder: { holder_type: 'account', account_id: HOP_A },
            },
        ];
        const projection = projectShipment({ shipment: shipmentBaseline(), events });
        expect(projection.current_holder).toEqual(expect.objectContaining({
            holder_type: 'account',
            account_id: HOP_A,
        }));
        expect(projection.current_account_id).toBe(HOP_A);
    });

    it('on receive (account-to-active-account transfer), current_account_id stays at the receiving account', () => {
        // Sequence: prior reported transfer made HOP_A current. Now HOP_A
        // confirms receipt by recording another transferred event with
        // to_holder = HOP_A. Projection result is the same account.
        const events = [
            {
                sequence_no: 1,
                event_type: 'transferred',
                confirmation_state: 'reported',
                created_at: new Date('2026-05-04T00:00:00Z'),
                from_holder: { holder_type: 'driver', user_id: 'drv_1' },
                to_holder: { holder_type: 'account', account_id: HOP_A },
            },
            {
                sequence_no: 2,
                event_type: 'transferred',
                confirmation_state: 'confirmed',
                created_at: new Date('2026-05-04T01:00:00Z'),
                from_holder: { holder_type: 'account', account_id: HOP_A },
                to_holder: { holder_type: 'account', account_id: HOP_A },
            },
        ];
        const projection = projectShipment({ shipment: shipmentBaseline(), events });
        expect(projection.current_account_id).toBe(HOP_A);
    });
});

describe('hasAcceptedCustodyHistory', () => {
    function makeShipment({ origin = ORIGIN_CUSTOMER, hops = [] } = {}) {
        return {
            origin_account_id: origin,
            route_chain: { hops },
        };
    }

    it('origin always qualifies regardless of route_chain shape', () => {
        expect(hasAcceptedCustodyHistory(makeShipment(), ORIGIN_CUSTOMER)).toBe(true);
        expect(
            hasAcceptedCustodyHistory(
                makeShipment({ hops: [hop(0, HOP_A, 'cancelled')] }),
                ORIGIN_CUSTOMER
            )
        ).toBe(true);
    });

    it('hop status=completed + received_at set → true', () => {
        const shipment = makeShipment({
            hops: [hop(0, HOP_A, 'completed', new Date('2026-05-04'))],
        });
        expect(hasAcceptedCustodyHistory(shipment, HOP_A)).toBe(true);
    });

    it('hop status=active + received_at set → true', () => {
        const shipment = makeShipment({
            hops: [hop(0, HOP_A, 'active', new Date('2026-05-04'))],
        });
        expect(hasAcceptedCustodyHistory(shipment, HOP_A)).toBe(true);
    });

    it('hop status=active + received_at=null → false (post-reported-transfer receiver)', () => {
        const shipment = makeShipment({ hops: [hop(0, HOP_A, 'active')] });
        expect(hasAcceptedCustodyHistory(shipment, HOP_A)).toBe(false);
    });

    it('hop status=pending + received_at=null → false', () => {
        const shipment = makeShipment({ hops: [hop(0, HOP_A, 'pending')] });
        expect(hasAcceptedCustodyHistory(shipment, HOP_A)).toBe(false);
    });

    it('hop status=cancelled + received_at set → false (cancelled excludes regardless)', () => {
        const shipment = makeShipment({
            hops: [hop(0, HOP_A, 'cancelled', new Date('2026-05-04'))],
        });
        expect(hasAcceptedCustodyHistory(shipment, HOP_A)).toBe(false);
    });

    it('account not in hops and not origin → false', () => {
        const shipment = makeShipment({
            origin: ORIGIN_CUSTOMER,
            hops: [hop(0, HOP_A, 'completed', new Date())],
        });
        expect(hasAcceptedCustodyHistory(shipment, HOP_C)).toBe(false);
    });
});

describe('regression — V1 helpers do not export forbidden names', () => {
    it('does not expose transfer_to_hop / receive_from_hop / handover_to_account / dispatch_to_driver helpers', () => {
        const helpers = require('../src/modules/shipments/route_chain/shipments.route_chain.custody');
        const exposed = Object.keys(helpers).join(' ');
        expect(exposed).not.toMatch(/transfer_to_hop/);
        expect(exposed).not.toMatch(/receive_from_hop/);
        expect(exposed).not.toMatch(/handover_to_account/);
        expect(exposed).not.toMatch(/dispatch_to_driver/);
    });

    it('hop status enum is unchanged (pending/active/completed/cancelled)', () => {
        expect(HOP_STATUSES).toEqual({
            PENDING: 'pending',
            ACTIVE: 'active',
            COMPLETED: 'completed',
            CANCELLED: 'cancelled',
        });
    });
});

// =====================================================================
// Slice 5 — applyOriginReclaimRouteChain
// =====================================================================
//
// Pure helper for the safe v1 origin-reclaim shape: the previous
// current controller has an `active` hop with `received_at` set.
// The helper completes that hop while preserving `received_at`. It
// is a no-op pass-through for empty hops, completed/cancelled-only
// hops, and shapes that the eligibility predicate already rejects
// (active+received_at-null, pending downstream).
describe('applyOriginReclaimRouteChain', () => {
    it('returns mutated:false for an empty route_chain', () => {
        const result = applyOriginReclaimRouteChain(
            { hops: [] },
            { previousControllerAccountId: HOP_A }
        );
        expect(result).toEqual({ hops: [], mutated: false });
    });

    it('returns mutated:false when the previous controller has no active hop (all completed/cancelled)', () => {
        const initial = {
            hops: [
                hop(0, HOP_A, HOP_STATUSES.COMPLETED, new Date('2026-05-04')),
                hop(1, HOP_B, HOP_STATUSES.CANCELLED),
            ],
        };
        const result = applyOriginReclaimRouteChain(initial, {
            previousControllerAccountId: HOP_A,
        });
        expect(result.mutated).toBe(false);
        // hops are returned as cloned-but-unchanged copies.
        expect(result.hops).toEqual(initial.hops);
        // ensure no mutation of the input.
        expect(result.hops).not.toBe(initial.hops);
    });

    it('completes the previous controller`s active+received_at hop and preserves received_at', () => {
        const stamp = new Date('2026-05-08T01:00:00Z');
        const result = applyOriginReclaimRouteChain(
            {
                hops: [
                    hop(0, HOP_A, HOP_STATUSES.COMPLETED, new Date('2026-05-04')),
                    hop(1, HOP_B, HOP_STATUSES.ACTIVE, stamp),
                ],
            },
            { previousControllerAccountId: HOP_B }
        );
        expect(result.mutated).toBe(true);
        expect(result.hops[0].status).toBe(HOP_STATUSES.COMPLETED);
        expect(result.hops[0].received_at).toEqual(new Date('2026-05-04'));
        expect(result.hops[1].status).toBe(HOP_STATUSES.COMPLETED);
        // received_at preserved for audit.
        expect(result.hops[1].received_at).toEqual(stamp);
    });

    it('does NOT touch an active+received_at-null hop (predicate-rejected shape — no mutation here)', () => {
        const initial = {
            hops: [
                hop(0, HOP_B, HOP_STATUSES.ACTIVE, null),
            ],
        };
        const result = applyOriginReclaimRouteChain(initial, {
            previousControllerAccountId: HOP_B,
        });
        expect(result.mutated).toBe(false);
        expect(result.hops[0].status).toBe(HOP_STATUSES.ACTIVE);
        expect(result.hops[0].received_at).toBeNull();
    });

    it('does NOT touch a pending hop on the previous controller', () => {
        const initial = {
            hops: [
                hop(0, HOP_B, HOP_STATUSES.PENDING),
            ],
        };
        const result = applyOriginReclaimRouteChain(initial, {
            previousControllerAccountId: HOP_B,
        });
        expect(result.mutated).toBe(false);
        expect(result.hops[0].status).toBe(HOP_STATUSES.PENDING);
    });

    it('does NOT touch hops belonging to other accounts', () => {
        const stamp = new Date('2026-05-08T01:00:00Z');
        const result = applyOriginReclaimRouteChain(
            {
                hops: [
                    hop(0, HOP_A, HOP_STATUSES.ACTIVE, stamp),
                    hop(1, HOP_B, HOP_STATUSES.PENDING),
                ],
            },
            { previousControllerAccountId: HOP_C }
        );
        expect(result.mutated).toBe(false);
        expect(result.hops[0].status).toBe(HOP_STATUSES.ACTIVE);
        expect(result.hops[1].status).toBe(HOP_STATUSES.PENDING);
    });

    it('returns mutated:false when previousControllerAccountId is missing', () => {
        const initial = {
            hops: [hop(0, HOP_B, HOP_STATUSES.ACTIVE, new Date())],
        };
        const result = applyOriginReclaimRouteChain(initial, {});
        expect(result.mutated).toBe(false);
        expect(result.hops[0].status).toBe(HOP_STATUSES.ACTIVE);
    });

    it('is idempotent: re-applying after a successful reclaim is a no-op', () => {
        const stamp = new Date('2026-05-08T01:00:00Z');
        const initial = {
            hops: [
                hop(0, HOP_B, HOP_STATUSES.ACTIVE, stamp),
            ],
        };
        const first = applyOriginReclaimRouteChain(initial, {
            previousControllerAccountId: HOP_B,
        });
        expect(first.mutated).toBe(true);

        const second = applyOriginReclaimRouteChain(
            { hops: first.hops },
            { previousControllerAccountId: HOP_B }
        );
        expect(second.mutated).toBe(false);
        expect(second.hops[0].status).toBe(HOP_STATUSES.COMPLETED);
        expect(second.hops[0].received_at).toEqual(stamp);
    });

    it('does not mutate the input hops array (returns a clone)', () => {
        const stamp = new Date('2026-05-08');
        const initial = {
            hops: [hop(0, HOP_B, HOP_STATUSES.ACTIVE, stamp)],
        };
        const inputHopsRef = initial.hops;
        const inputHopRef = initial.hops[0];
        const result = applyOriginReclaimRouteChain(initial, {
            previousControllerAccountId: HOP_B,
        });
        // The helper produces a fresh hops array AND fresh per-hop
        // objects; the original references are untouched.
        expect(result.hops).not.toBe(inputHopsRef);
        expect(result.hops[0]).not.toBe(inputHopRef);
        expect(initial.hops[0].status).toBe(HOP_STATUSES.ACTIVE);
        expect(initial.hops[0].received_at).toEqual(stamp);
    });
});

// Future-proofing: when location-hop and partner-hop runtime ships,
// the account-route advancement helpers MUST NOT silently activate
// or skip past those hops. These tests pin the gate.
describe('account-route advancement — non-account hop guards', () => {
    const LOCATION_ID = '507f1f77bcf86cd7994390aa';
    const FUTURE_PARTNER_ID = '507f1f77bcf86cd7994390bb';

    function locationHop(index, accountId, status) {
        return { index, type: 'location', account_id: accountId, location_id: LOCATION_ID, status };
    }
    function partnerHop(index, partnerId, status) {
        return { index, type: 'partner', partner_id: partnerId, status };
    }

    it('applyTransferToAccountAdvance does not activate an account hop sitting behind a pending location hop', () => {
        // First pending overall is the location hop at index 0; the
        // account-route transfer must NOT skip past it.
        const initial = {
            hops: [
                locationHop(0, HOP_A, HOP_STATUSES.PENDING),
                hop(1, HOP_B, HOP_STATUSES.PENDING),
            ],
        };
        const result = applyTransferToAccountAdvance(initial, {
            fromAccountId: ORIGIN_CUSTOMER,
            toAccountId: HOP_B,
        });
        // The receiver at index 1 must stay pending; the location hop
        // ahead is what should be processed first by typed location
        // runtime (deferred).
        expect(result.hops[0].status).toBe(HOP_STATUSES.PENDING);
        expect(result.hops[1].status).toBe(HOP_STATUSES.PENDING);
    });

    it('applyReceiveFromAccountAdvance Path B does not activate an account hop when the first pending is a partner hop', () => {
        const stamp = new Date('2026-05-08T00:00:00Z');
        const initial = {
            hops: [
                partnerHop(0, FUTURE_PARTNER_ID, HOP_STATUSES.PENDING),
                hop(1, HOP_B, HOP_STATUSES.PENDING),
            ],
        };
        const result = applyReceiveFromAccountAdvance(initial, {
            accountId: HOP_B,
            receivedAt: stamp,
        });
        // Account hop at index 1 must stay pending — path B cannot
        // skip past the partner hop at index 0.
        expect(result.hops[0].status).toBe(HOP_STATUSES.PENDING);
        expect(result.hops[1].status).toBe(HOP_STATUSES.PENDING);
        expect(result.hops[1].received_at).toBeNull();
    });

    it('applyReportHandoverAdvance does not advance when the next pending hop after the active-unresolved is non-account', () => {
        const initial = {
            hops: [
                hop(0, HOP_A, HOP_STATUSES.ACTIVE, null),
                locationHop(1, HOP_B, HOP_STATUSES.PENDING),
            ],
        };
        const result = applyReportHandoverAdvance(initial);
        expect(result.advanced).toBe(false);
        expect(result.hops[0].status).toBe(HOP_STATUSES.ACTIVE);
        expect(result.hops[1].status).toBe(HOP_STATUSES.PENDING);
    });

    it('applyOriginReclaimRouteChain ignores active+received_at location hops', () => {
        const stamp = new Date('2026-05-08T00:00:00Z');
        const initial = {
            hops: [
                {
                    index: 0,
                    type: 'location',
                    account_id: HOP_A,
                    location_id: LOCATION_ID,
                    status: HOP_STATUSES.ACTIVE,
                    received_at: stamp,
                },
            ],
        };
        const result = applyOriginReclaimRouteChain(initial, {
            previousControllerAccountId: HOP_A,
        });
        expect(result.mutated).toBe(false);
        expect(result.hops[0].status).toBe(HOP_STATUSES.ACTIVE);
    });
});
