// V1 regular/off-platform partner handoff — service-level eligibility,
// resolver labels, and orchestrator tests.
//
// This file covers ONLY the transfer_to_partner surface. Account
// custody actions (transfer_to_account / receive_from_account /
// report_delivered / report_handover) live in their own files; this
// suite explicitly pins that account-route shipments still surface
// transfer_to_account when route_chain hops are present.

jest.mock('../src/modules/shipments/shipments.repository', () => ({
    findById: jest.fn(),
    updateShipmentRouteChain: jest.fn(),
}));
jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    findByShipmentId: jest.fn(),
}));
jest.mock('../src/modules/shipments/events/shipments.events.repository', () => ({
    getNextSequenceNo: jest.fn(),
    createShipmentEvent: jest.fn(),
    findByShipmentId: jest.fn(),
}));
jest.mock('../src/modules/user_roles/user_roles.repository', () => ({
    findUserRole: jest.fn(),
    findUserRolesByUserId: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');

const { mapReadableMessage } = require('../src/utils/responseMessages');
const messageKeys = require('../src/config/messageKeys.shared.json');

const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const ACCOUNT_A = '507f1f77bcf86cd799439500';
const ACCOUNT_HOP_B = '507f1f77bcf86cd799439801';
const PARTNER_ID = '507f1f77bcf86cd799439701';
const DRIVER_USER_ID = '507f1f77bcf86cd799439055';
const ADMIN_USER_ID = '507f1f77bcf86cd799439011';
const OTHER_DRIVER_USER_ID = '507f1f77bcf86cd799439056';

function buildPartnerShipment(overrides = {}) {
    // Off-platform partner shipment after pickup: the route_chain
    // carries a typed `partner` hop as the next pending step. Top-level
    // partner_id stays null — typed partner hops are the only routing
    // truth. Status in_transit, current_holder = driver who picked up.
    return {
        _id: SHIPMENT_ID,
        tracking_id: '123456789012',
        current_status: 'in_transit',
        origin_account_id: ACCOUNT_A,
        current_account_id: ACCOUNT_A,
        current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
        route_chain: {
            hops: [
                { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
            ],
        },
        partner_id: null,
        ...overrides,
    };
}

function adminContext(accountId) {
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: ADMIN_USER_ID },
        userRoles: [],
        activeMembership: { role: 'admin' },
    };
}

function operationsContext(accountId) {
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: ADMIN_USER_ID },
        userRoles: [],
        activeMembership: { role: 'operations' },
    };
}

function driverContext(accountId, userId = DRIVER_USER_ID, { withActiveRole = true } = {}) {
    // Slice 6B review fix: detail resolver and POST orchestrator now
    // require an active driver role in the active account for the
    // driver branch, matching the scanner resolver. Default to
    // `withActiveRole: true` so the existing positive-path tests
    // continue to assert the visible/successful case; tests that
    // exercise the no-role branch opt in with `withActiveRole: false`.
    const userRoles = withActiveRole
        ? [{
            user_id: userId,
            account_id: String(accountId),
            role: 'driver',
            is_active: true,
            is_deleted: false,
        }]
        : [];
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: userId },
        userRoles,
        activeMembership: { role: 'driver' },
    };
}

beforeEach(() => {
    jest.clearAllMocks();
});

describe('resolveShipmentNextAction — transfer_to_partner cascade', () => {
    it('admin sees transfer_to_partner with label "Report Handover" for the manual smoke shape', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment(),
            ...adminContext(ACCOUNT_A),
        });
        expect(action).toEqual({
            key: 'transfer_to_partner',
            label: mapReadableMessage(messageKeys.shipmentAction.reportHandover),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/transfer-to-partner`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('customer origin admin sees transfer_to_partner with label "Report Handover" for a local/off-platform partner customer network shipment after pickup', () => {
        // Slice 6: customer create derives current_account_id to the
        // customer origin so post-pickup admin/ops actions surface.
        // This pins the customer-origin shape for the local-partner
        // path: active actor is admin on the customer origin, partner_id
        // present, route_chain hops empty, current_holder is the
        // picked-up driver. The resolver must surface `transfer_to_partner`
        // with the unified "Report Handover" admin label.
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment(),
            account: { _id: ACCOUNT_A, account_type: 'customer' },
            user: { user_id: ADMIN_USER_ID },
            userRoles: [],
            activeMembership: { role: 'admin' },
        });
        expect(action).toEqual({
            key: 'transfer_to_partner',
            label: mapReadableMessage(messageKeys.shipmentAction.reportHandover),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/transfer-to-partner`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('operations sees transfer_to_partner with label "Report Handover"', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment(),
            ...operationsContext(ACCOUNT_A),
        });
        expect(action?.key).toBe('transfer_to_partner');
        expect(action?.label).toBe(mapReadableMessage(messageKeys.shipmentAction.reportHandover));
    });

    it('current driver sees transfer_to_partner with label "Confirm Handover"', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment(),
            ...driverContext(ACCOUNT_A, DRIVER_USER_ID),
        });
        expect(action).toEqual({
            key: 'transfer_to_partner',
            label: mapReadableMessage(messageKeys.shipmentAction.confirmHandover),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/transfer-to-partner`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('non-current driver does NOT see transfer_to_partner', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment(),
            ...driverContext(ACCOUNT_A, OTHER_DRIVER_USER_ID),
        });
        expect(action).toBeNull();
    });

    // Slice 6B review fix — current-holder driver WITHOUT an active
    // driver role in the active account must not see the descriptor.
    // Closes the Parity Law 1 gap between the detail resolver and the
    // scanner resolver (`resolveScannerTransferToPartnerAction`),
    // which already required the active role.
    it('Slice 6B review fix: current-holder driver WITHOUT an active role does NOT see transfer_to_partner', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment(),
            ...driverContext(ACCOUNT_A, DRIVER_USER_ID, { withActiveRole: false }),
        });
        expect(action).toBeNull();
    });

    it('does NOT surface transfer_to_partner when the route has no pending partner hop', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment({
                route_chain: { hops: [] },
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('transfer_to_partner');
    });

    it('does NOT surface transfer_to_partner when current_status is not in_transit', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment({ current_status: 'created' }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('transfer_to_partner');
    });

    it('does NOT surface transfer_to_partner when current_holder is not a driver (no pickup yet)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment({
                current_holder: { holder_type: 'account', account_id: ACCOUNT_A },
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('transfer_to_partner');
    });

    it('does NOT surface transfer_to_partner when active account is not the current controller', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment(),
            ...adminContext('507f1f77bcf86cd799439999'),
        });
        // No standing → returns null entirely.
        expect(action).toBeNull();
    });

    // First-pending-overall gate: an earlier pending account hop
    // blocks transfer_to_partner — the account-route cascade owns
    // the next step. The driver must hand off to the account hop
    // first; the typed partner hop activates only after that.
    it('earlier pending account hop suppresses transfer_to_partner (cannot leapfrog)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment({
                current_holder: { holder_type: 'account', account_id: ACCOUNT_A },
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: ACCOUNT_HOP_B, status: 'pending', received_at: null },
                        { index: 1, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                    ],
                },
            }),
            ...adminContext(ACCOUNT_A),
        });
        // transfer_to_account now requires driver-held custody, so from
        // this account-held state the corrected next step is
        // dispatch_to_driver. The invariant under test is unchanged:
        // transfer_to_partner must stay suppressed behind the earlier
        // pending account hop (no leapfrog).
        expect(action?.key).toBe('dispatch_to_driver');
        expect(action?.key).not.toBe('transfer_to_partner');
    });

    // Cancelled account hop earlier in the chain grants no route
    // standing, so the typed partner hop is the first pending hop
    // overall and transfer_to_partner remains eligible.
    it('cancelled earlier account hop does NOT suppress transfer_to_partner', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: ACCOUNT_HOP_B, status: 'cancelled', received_at: null },
                        { index: 1, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                    ],
                },
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).toBe('transfer_to_partner');
    });

    // Earlier pending location hop also blocks transfer_to_partner:
    // typed partner hop is not first-pending overall.
    it('earlier pending location hop suppresses transfer_to_partner', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'location', account_id: ACCOUNT_A, location_id: '507f1f77bcf86cd799439040', status: 'pending' },
                        { index: 1, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                    ],
                },
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('transfer_to_partner');
    });

    // Pure account-only route: no typed partner hop anywhere. The
    // typed partner-hop eligibility predicate must not fire — the
    // account-route cascade owns the shipment.
    it('account-only route (no typed partner hop) does NOT surface transfer_to_partner', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment({
                route_chain: {
                    hops: [
                        {
                            index: 0,
                            type: 'account', account_id: ACCOUNT_A,
                            status: 'active',
                            received_at: new Date('2026-05-09T00:00:00Z'),
                        },
                    ],
                },
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('transfer_to_partner');
    });
});

describe('performTransferToPartnerAction', () => {
    function setup(shipmentOverrides = {}) {
        const shipment = buildPartnerShipment(shipmentOverrides);
        shipmentsRepository.findById.mockResolvedValue(shipment);
        const recordSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockImplementation(async (_id, payload, opts = {}) => {
                // The action commits the typed partner-hop advancement
                // inside the recordShipmentEvent transaction via the
                // afterProjectionWrite hook. Invoke the hook here so
                // tests can assert the route_chain write side-effect
                // on the repo mock.
                if (typeof opts.afterProjectionWrite === 'function') {
                    await opts.afterProjectionWrite({ session: 'mock-session', shipment });
                }
                return {
                    event: { _id: 'evt_p', event_type: 'transferred', confirmation_state: 'reported' },
                    projection: {
                        // Projection mirrors recordShipmentEvent's expected
                        // shape: partner to_holder leaves current_account_id
                        // untouched (applyAccountResponsibility is a no-op
                        // for non-account holders).
                        current_status: 'in_transit',
                        current_holder: { holder_type: 'partner', partner_id: PARTNER_ID },
                        current_account_id: shipment.current_account_id,
                        last_event_at: new Date(),
                    },
                };
            });
        return { shipment, recordSpy };
    }

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('records a transferred event with to_holder = { holder_type: partner, partner_id }', async () => {
        const { recordSpy } = setup();
        await shipmentsService.performTransferToPartnerAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A)
        );
        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.event_type).toBe('transferred');
        expect(payload.to_holder).toEqual({
            holder_type: 'partner',
            partner_id: PARTNER_ID,
        });
        // from_holder snapshot is the current_holder (the driver who
        // carried the parcel).
        expect(payload.from_holder).toEqual(expect.objectContaining({
            holder_type: 'driver',
            user_id: DRIVER_USER_ID,
        }));
    });

    it('advances the route_chain inside the recordShipmentEvent transaction (typed partner hop pending → active)', async () => {
        // The orchestrator pre-computes the advanced route_chain and
        // commits it via the afterProjectionWrite hook so the event,
        // projection, and route_chain mutation land in the same
        // transaction.
        const { recordSpy } = setup();
        await shipmentsService.performTransferToPartnerAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A)
        );
        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, , opts] = recordSpy.mock.calls[0];
        expect(typeof opts.afterProjectionWrite).toBe('function');
        expect(shipmentsRepository.updateShipmentRouteChain).toHaveBeenCalledTimes(1);
        const [shipmentIdArg, hopsArg, optsArg] = shipmentsRepository.updateShipmentRouteChain.mock.calls[0];
        expect(shipmentIdArg).toBe(SHIPMENT_ID);
        expect(hopsArg).toEqual([
            {
                index: 0,
                type: 'partner',
                partner_id: PARTNER_ID,
                status: 'active',
                received_at: null,
            },
        ]);
        expect(optsArg).toEqual({ session: 'mock-session' });
    });

    it('completes the active sender hop and activates the matching partner hop (account → partner handoff)', async () => {
        // Pre-state: account A's hop is active (route owner already
        // received custody), partner P's hop is the next pending step.
        // After transfer_to_partner: account A's hop is completed,
        // partner P's hop becomes active.
        setup({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_A, status: 'active', received_at: new Date('2026-05-05T01:00:00Z') },
                    { index: 1, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                ],
            },
        });
        await shipmentsService.performTransferToPartnerAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A)
        );
        const [, hopsArg] = shipmentsRepository.updateShipmentRouteChain.mock.calls[0];
        expect(hopsArg).toEqual([
            expect.objectContaining({ index: 0, type: 'account', account_id: ACCOUNT_A, status: 'completed' }),
            expect.objectContaining({ index: 1, type: 'partner', partner_id: PARTNER_ID, status: 'active' }),
        ]);
    });

    it('preserves current_account_id (partner to_holder is non-account, so applyAccountResponsibility is a no-op)', async () => {
        const { shipment } = setup();
        const result = await shipmentsService.performTransferToPartnerAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A)
        );
        expect(result.projection.current_account_id).toBe(shipment.current_account_id);
        expect(result.projection.current_status).toBe('in_transit');
    });

    it('current driver may submit and records the event', async () => {
        const { recordSpy } = setup();
        await shipmentsService.performTransferToPartnerAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_A, DRIVER_USER_ID)
        );
        expect(recordSpy).toHaveBeenCalledTimes(1);
    });

    // Slice 6B review fix — current-holder driver WITHOUT an active
    // driver role in the active account must be rejected at the
    // orchestrator. Defense in depth: even if a route-gate change
    // ever widened access, the service still requires the active
    // role to record the partner handoff.
    it('Slice 6B review fix: rejects a current-holder driver WITHOUT an active driver role', async () => {
        setup();
        await expect(
            shipmentsService.performTransferToPartnerAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_USER_ID, { withActiveRole: false })
            )
        ).rejects.toThrow('shipment_transfer_to_partner_not_eligible');
    });

    it('rejects a driver who is not the current holder with not_eligible', async () => {
        setup();
        await expect(
            shipmentsService.performTransferToPartnerAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, OTHER_DRIVER_USER_ID)
            )
        ).rejects.toThrow('shipment_transfer_to_partner_not_eligible');
    });

    it('rejects when the route has no pending partner hop', async () => {
        setup({ route_chain: { hops: [] } });
        await expect(
            shipmentsService.performTransferToPartnerAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_transfer_to_partner_not_eligible');
    });

    it('rejects when the first pending hop is an account hop (cannot skip past earlier route step)', async () => {
        setup({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_HOP_B, status: 'pending', received_at: null },
                    { index: 1, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                ],
            },
        });
        await expect(
            shipmentsService.performTransferToPartnerAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_transfer_to_partner_not_eligible');
    });

    it('derives to_holder.partner_id from the typed partner hop (ignores top-level shipment.partner_id even if set)', async () => {
        // Set top-level partner_id to a DIFFERENT id so the assertion
        // proves derivation comes from the route hop, not the top-level
        // column.
        const OTHER_PARTNER_ID = '507f1f77bcf86cd799439888';
        const { recordSpy } = setup({ partner_id: OTHER_PARTNER_ID });
        await shipmentsService.performTransferToPartnerAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A)
        );
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.to_holder).toEqual({
            holder_type: 'partner',
            partner_id: PARTNER_ID,
        });
    });

    it('rejects when current_status is not in_transit', async () => {
        setup({ current_status: 'created' });
        await expect(
            shipmentsService.performTransferToPartnerAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_transfer_to_partner_not_eligible');
    });

    it('rejects when current_holder is not a driver (no pickup yet)', async () => {
        setup({ current_holder: { holder_type: 'account', account_id: ACCOUNT_A } });
        await expect(
            shipmentsService.performTransferToPartnerAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_transfer_to_partner_not_eligible');
    });

    it('rejects when active account is not the current controller', async () => {
        setup();
        await expect(
            shipmentsService.performTransferToPartnerAction(
                SHIPMENT_ID,
                {},
                adminContext('507f1f77bcf86cd799439999')
            )
        ).rejects.toThrow('shipment_event_no_standing');
    });

    it('rejects an unsupported role', async () => {
        setup();
        await expect(
            shipmentsService.performTransferToPartnerAction(
                SHIPMENT_ID,
                {},
                {
                    account: { _id: ACCOUNT_A, account_type: 'logistics' },
                    user: { user_id: ADMIN_USER_ID },
                    userRoles: [],
                    activeMembership: { role: 'sender' },
                }
            )
        ).rejects.toThrow('shipment_transfer_to_partner_role_invalid');
    });

    it('rejects a hostile body field', async () => {
        setup();
        await expect(
            shipmentsService.performTransferToPartnerAction(
                SHIPMENT_ID,
                { partner_id: 'hostile' },
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_action_field_not_allowed');
    });

    it('rejects when shipment is not found', async () => {
        shipmentsRepository.findById.mockResolvedValue(null);
        await expect(
            shipmentsService.performTransferToPartnerAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_not_found');
    });

    it('does not leak shipment_transfer_to_account_not_eligible when current_holder is missing', async () => {
        // Eligibility passes when current_holder is a driver. If the
        // driver disappears mid-flight (current_holder becomes null),
        // the shared buildHolderSnapshotOrThrow must surface this
        // action's own error key, not the transfer-to-account one.
        // We make eligibility pass through the setup branch by setting
        // current_holder to a driver, then null it out via override.
        setup({ current_holder: null });
        await expect(
            shipmentsService.performTransferToPartnerAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_transfer_to_partner_not_eligible');
    });
});

// Post-handover state — current_holder = partner, status = in_transit,
// route_chain carries the typed partner hop in `active` status. Admin /
// operations see the partner outcome report (`report_delivered`) as the
// next action. Drivers continue to see no next action because the
// driver is no longer the current holder.
describe('resolveShipmentNextAction — post-partner-handoff outcome cascade', () => {
    function buildPostHandoverShipment(overrides = {}) {
        return buildPartnerShipment({
            current_holder: { holder_type: 'partner', partner_id: PARTNER_ID, acquired_at: new Date() },
            route_chain: {
                hops: [
                    { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'active', received_at: null },
                ],
            },
            ...overrides,
        });
    }

    it('admin now sees report_delivered as the partner outcome report', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPostHandoverShipment(),
            ...adminContext(ACCOUNT_A),
        });
        expect(action).toEqual({
            key: 'report_delivered',
            label: mapReadableMessage(messageKeys.shipmentAction.reportDelivered),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/report-delivered`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('operations sees report_delivered (same key/endpoint, same label as admin for to_address)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPostHandoverShipment(),
            ...operationsContext(ACCOUNT_A),
        });
        expect(action?.key).toBe('report_delivered');
        expect(action?.label).toBe(mapReadableMessage(messageKeys.shipmentAction.reportDelivered));
    });

    it('admin sees label "Report Collected" for collection_location partner-held shipments', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPostHandoverShipment({ delivery_type: 'collection_location' }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).toBe('report_delivered');
        expect(action?.label).toBe(mapReadableMessage(messageKeys.shipmentAction.reportCollected));
    });

    it('driver context returns null after partner handoff (no driver outcome action)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPostHandoverShipment(),
            ...driverContext(ACCOUNT_A, DRIVER_USER_ID),
        });
        expect(action).toBeNull();
    });

    it('does NOT surface transfer_to_partner again (single-emission cascade)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPostHandoverShipment(),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('transfer_to_partner');
    });
});
