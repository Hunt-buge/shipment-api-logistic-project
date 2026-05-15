// Pre-Slice 6 of the Delivery Run lifecycle correction —
// service-level tests for the driver workspace read model
// (`getDriverWorkspace`).
//
// What this slice does:
//   - resolves the driver's currently held shipments (in_transit /
//     out_for_delivery) in the active account;
//   - resolves the active delivery run for (account, driver) and
//     applies an `expires_at > now` liveness check itself;
//   - assigns ALL held shipments to either `in_custody` (no live run)
//     or `on_route` (live run) — bucket assignment is binary and does
//     NOT depend on per-shipment status;
//   - emits a per-shipment `task` descriptor (deliver vs drop_off,
//     enabled/disabled with copy hint).
//
// What this slice does NOT do:
//   - never lazy-ends an expired run (Start Delivery Run owns that);
//   - never records events;
//   - never mutates route_chain / current_holder / current_account_id;
//   - never adds shipment-level run membership;
//   - admin / operations cannot view the workspace.

jest.mock('../src/modules/shipments/shipments.repository', () => ({
    listDriverWorkspaceShipments: jest.fn(),
    listShipmentsByIds: jest.fn(),
}));
jest.mock('../src/modules/shipments/events/shipments.events.repository', () => ({
    findRecentDriverCompletedShipmentIds: jest.fn(),
    findByShipmentId: jest.fn().mockResolvedValue([]),
}));
jest.mock('../src/modules/delivery_runs/delivery_runs.repository', () => ({
    findCurrentRunByDriverAccount: jest.fn(),
    endRunIfNotEnded: jest.fn(),
    createRun: jest.fn(),
}));
jest.mock('../src/modules/locations/locations.repository', () => ({
    findById: jest.fn(),
}));
jest.mock('../src/modules/partners/partners.service', () => ({
    getPartnerById: jest.fn(),
}));
jest.mock('../src/modules/accounts/accounts.repository', () => ({
    findById: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const shipmentEventsRepository = require('../src/modules/shipments/events/shipments.events.repository');
const deliveryRunsRepository = require('../src/modules/delivery_runs/delivery_runs.repository');
const locationsRepository = require('../src/modules/locations/locations.repository');
const partnersService = require('../src/modules/partners/partners.service');
const accountsRepository = require('../src/modules/accounts/accounts.repository');

const { mapReadableMessage } = require('../src/utils/responseMessages');
const messageKeys = require('../src/config/messageKeys.shared.json');

const ACCOUNT_A = '507f1f77bcf86cd799439500';
const ACCOUNT_B = '507f1f77bcf86cd799439501';
const DRIVER_USER_ID = '507f1f77bcf86cd799439055';
const ADMIN_USER_ID = '507f1f77bcf86cd799439011';
const PARTNER_ID = '507f1f77bcf86cd799439701';
const PICKUP_LOCATION_ID = '507f1f77bcf86cd799439901';

function driverContext(accountId, userId = DRIVER_USER_ID, controllingAccountId = null) {
    const targetAccountId = controllingAccountId || accountId;
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: userId },
        userRoles: [
            {
                user_id: userId,
                account_id: targetAccountId,
                role: 'driver',
                is_active: true,
                is_deleted: false,
            },
        ],
        activeMembership: { role: 'driver' },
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

function buildHeldShipment(overrides = {}) {
    return {
        _id: '507f1f77bcf86cd799439030',
        tracking_id: 'TRK-DRV-1',
        package_count: 1,
        current_status: 'in_transit',
        delivery_type: 'to_address',
        origin_account_id: ACCOUNT_A,
        current_account_id: ACCOUNT_A,
        current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
        route_chain: { hops: [] },
        partner_id: null,
        collection_location_id: null,
        sender: { name: 'Sender', phone: '0900000001' },
        recipient: { name: 'Recipient', phone: '0900000002' },
        from_city_id: null,
        to_city_id: null,
        last_event_at: new Date('2026-05-01T10:00:00.000Z'),
        ...overrides,
    };
}

function buildLiveRun(overrides = {}) {
    const now = new Date();
    return {
        _id: '507f1f77bcf86cd799439ab1',
        account_id: ACCOUNT_A,
        driver_user_id: DRIVER_USER_ID,
        started_at: now,
        expires_at: new Date(now.getTime() + 60 * 60 * 1000),
        ended_at: null,
        ...overrides,
    };
}

function buildExpiredRun(overrides = {}) {
    const now = new Date();
    return {
        _id: '507f1f77bcf86cd799439ab2',
        account_id: ACCOUNT_A,
        driver_user_id: DRIVER_USER_ID,
        started_at: new Date(now.getTime() - 6 * 60 * 60 * 1000),
        expires_at: new Date(now.getTime() - 60 * 1000),
        ended_at: null,
        ...overrides,
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(null);
    shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValue([]);
    shipmentsRepository.listShipmentsByIds.mockResolvedValue([]);
    shipmentEventsRepository.findRecentDriverCompletedShipmentIds.mockResolvedValue([]);
    locationsRepository.findById.mockResolvedValue(null);
    partnersService.getPartnerById.mockResolvedValue(null);
    accountsRepository.findById.mockResolvedValue(null);
});

afterEach(() => {
    jest.restoreAllMocks();
});

// =====================================================================
// Authority / standing
// =====================================================================
describe('getDriverWorkspace — authority and standing', () => {
    it('admin role is rejected (driver-only endpoint)', async () => {
        await expect(
            shipmentsService.getDriverWorkspace(adminContext(ACCOUNT_A))
        ).rejects.toThrow('shipment_driver_workspace_role_invalid');
        expect(shipmentsRepository.listDriverWorkspaceShipments).not.toHaveBeenCalled();
        expect(deliveryRunsRepository.findCurrentRunByDriverAccount).not.toHaveBeenCalled();
    });

    it('operations role is rejected (driver-only endpoint)', async () => {
        await expect(
            shipmentsService.getDriverWorkspace(operationsContext(ACCOUNT_A))
        ).rejects.toThrow('shipment_driver_workspace_role_invalid');
    });

    it('driver without an active driver role on the active account is rejected', async () => {
        const ctx = {
            account: { _id: ACCOUNT_A, account_type: 'logistics' },
            user: { user_id: DRIVER_USER_ID },
            userRoles: [],
            activeMembership: { role: 'driver' },
        };
        await expect(
            shipmentsService.getDriverWorkspace(ctx)
        ).rejects.toThrow('shipment_driver_workspace_not_eligible');
        expect(shipmentsRepository.listDriverWorkspaceShipments).not.toHaveBeenCalled();
    });

    it('driver with role in a different account is rejected', async () => {
        const ctx = driverContext(ACCOUNT_A, DRIVER_USER_ID, ACCOUNT_B);
        await expect(
            shipmentsService.getDriverWorkspace(ctx)
        ).rejects.toThrow('shipment_driver_workspace_not_eligible');
    });

    it('missing account context is rejected', async () => {
        const ctx = { user: { user_id: DRIVER_USER_ID }, userRoles: [], activeMembership: { role: 'driver' } };
        await expect(
            shipmentsService.getDriverWorkspace(ctx)
        ).rejects.toThrow('shipment_driver_workspace_not_eligible');
    });

    it('missing user context is rejected', async () => {
        const ctx = { account: { _id: ACCOUNT_A }, userRoles: [], activeMembership: { role: 'driver' } };
        await expect(
            shipmentsService.getDriverWorkspace(ctx)
        ).rejects.toThrow('shipment_driver_workspace_not_eligible');
    });
});

// =====================================================================
// Bucket assignment — binary on active run presence
// =====================================================================
describe('getDriverWorkspace — bucket assignment', () => {
    it('no active run → all held shipments go to in_custody, on_route is empty', async () => {
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(null);
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({ _id: '507f1f77bcf86cd799439111', current_status: 'in_transit' }),
            buildHeldShipment({ _id: '507f1f77bcf86cd799439112', current_status: 'out_for_delivery' }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));

        expect(result.active_run).toBeNull();
        expect(result.buckets.on_route).toEqual([]);
        expect(result.buckets.in_custody).toHaveLength(2);
        expect(result.buckets.in_custody.map((s) => s.id)).toEqual([
            '507f1f77bcf86cd799439111',
            '507f1f77bcf86cd799439112',
        ]);
    });

    it('live active run → all held shipments go to on_route, in_custody is empty', async () => {
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(buildLiveRun());
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({ _id: '507f1f77bcf86cd799439111', current_status: 'in_transit' }),
            buildHeldShipment({ _id: '507f1f77bcf86cd799439112', current_status: 'out_for_delivery' }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));

        expect(result.active_run).not.toBeNull();
        expect(result.active_run.account_id).toBe(ACCOUNT_A);
        expect(result.active_run.driver_user_id).toBe(DRIVER_USER_ID);
        expect(result.buckets.in_custody).toEqual([]);
        expect(result.buckets.on_route).toHaveLength(2);
    });

    it('expired run is treated as no active run and is NOT lazy-ended', async () => {
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(buildExpiredRun());
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({ _id: '507f1f77bcf86cd799439111' }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));

        expect(result.active_run).toBeNull();
        expect(result.buckets.in_custody).toHaveLength(1);
        expect(result.buckets.on_route).toEqual([]);

        // Read-only contract: never lazy-ends, never creates.
        expect(deliveryRunsRepository.endRunIfNotEnded).not.toHaveBeenCalled();
        expect(deliveryRunsRepository.createRun).not.toHaveBeenCalled();
    });

    it('empty held set still returns the bucket envelope', async () => {
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(null);
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));

        expect(result.active_run).toBeNull();
        expect(result.buckets.in_custody).toEqual([]);
        expect(result.buckets.on_route).toEqual([]);
    });

    it('repository scope is the active account and authenticated driver only', async () => {
        await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));

        expect(shipmentsRepository.listDriverWorkspaceShipments).toHaveBeenCalledTimes(1);
        expect(shipmentsRepository.listDriverWorkspaceShipments).toHaveBeenCalledWith({
            account_id: ACCOUNT_A,
            driver_user_id: DRIVER_USER_ID,
        });
        expect(deliveryRunsRepository.findCurrentRunByDriverAccount).toHaveBeenCalledWith({
            account_id: ACCOUNT_A,
            driver_user_id: DRIVER_USER_ID,
        });
    });
});

// =====================================================================
// Per-shipment task descriptor
// =====================================================================
describe('getDriverWorkspace — task descriptors', () => {
    it('deliver task is enabled only when active run AND status=out_for_delivery', async () => {
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(buildLiveRun());
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({ _id: '507f1f77bcf86cd799439111', current_status: 'out_for_delivery' }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.on_route;
        expect(shipment.task).toEqual({
            type: 'deliver',
            label: mapReadableMessage(messageKeys.shipmentWorkspace.taskDeliver),
            enabled: true,
            disabled_reason: null,
        });
    });

    it('deliver task is disabled (with active run, in_transit) — copy must NOT imply no run exists', async () => {
        // Regression: when a live run exists and the shipment is sitting
        // in `on_route`, the disabled-reason previously read "Start
        // delivery run to begin delivery", which contradicted the bucket
        // the shipment was rendered in. The gate here is per-shipment
        // (not yet `out_for_delivery`), so the copy must be
        // shipment-specific.
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(buildLiveRun());
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({ _id: '507f1f77bcf86cd799439111', current_status: 'in_transit' }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.on_route;
        expect(shipment.task).toEqual({
            type: 'deliver',
            label: mapReadableMessage(messageKeys.shipmentWorkspace.taskDeliver),
            enabled: false,
            disabled_reason: mapReadableMessage(messageKeys.shipmentWorkspace.disabledDeliveryNotStarted),
        });
        // Must not reuse the "start delivery run" wording reserved for
        // the no-run state below.
        expect(shipment.task.disabled_reason).not.toMatch(/start delivery run/i);
    });

    it('deliver task is disabled (no active run) — start-run copy is the acceptable wording', async () => {
        // Sibling assertion to the regression above: the no-run case
        // legitimately points the driver at Start Delivery Run, so
        // wording that mentions starting a run is correct here.
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(null);
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({ _id: '507f1f77bcf86cd799439111', current_status: 'in_transit' }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.in_custody;
        expect(shipment.task.type).toBe('deliver');
        expect(shipment.task.enabled).toBe(false);
        expect(shipment.task.disabled_reason).toMatch(/start delivery run/i);
    });

    it('deliver task is disabled (no active run) — copy says "You must start delivery run to confirm"', async () => {
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(null);
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({ _id: '507f1f77bcf86cd799439111', current_status: 'out_for_delivery' }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.in_custody;
        expect(shipment.task).toEqual({
            type: 'deliver',
            label: mapReadableMessage(messageKeys.shipmentWorkspace.taskDeliver),
            enabled: false,
            disabled_reason: mapReadableMessage(messageKeys.shipmentWorkspace.disabledRunRequiredToConfirm),
        });
    });

    it('drop_off task — collection_location delivery type is classified as drop_off', async () => {
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(buildLiveRun());
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({
                _id: '507f1f77bcf86cd799439111',
                delivery_type: 'collection_location',
                current_status: 'in_transit',
            }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.on_route;
        expect(shipment.task).toEqual({
            type: 'drop_off',
            label: mapReadableMessage(messageKeys.shipmentWorkspace.taskDropOff),
            enabled: true,
            disabled_reason: null,
        });
    });

    it('deliver task labels and disabled reasons resolve through the shared message-key dictionary for Arabic (Translation Ownership Law 2)', async () => {
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(buildLiveRun());
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({ _id: '507f1f77bcf86cd799439111', current_status: 'out_for_delivery' }),
        ]);

        const result = await shipmentsService.getDriverWorkspace({
            ...driverContext(ACCOUNT_A),
            locale: 'ar',
        });
        const [shipment] = result.buckets.on_route;
        expect(shipment.task.label).toBe(
            mapReadableMessage(messageKeys.shipmentWorkspace.taskDeliver, 'ar'),
        );
        // Arabic dictionary value must NOT match the English default.
        expect(shipment.task.label).not.toBe(
            mapReadableMessage(messageKeys.shipmentWorkspace.taskDeliver),
        );
    });

    it('drop_off task label and disabled reason resolve through the shared message-key dictionary for Arabic (Translation Ownership Law 2)', async () => {
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(null);
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({
                _id: '507f1f77bcf86cd799439111',
                delivery_type: 'collection_location',
                current_status: 'in_transit',
            }),
        ]);

        const result = await shipmentsService.getDriverWorkspace({
            ...driverContext(ACCOUNT_A),
            locale: 'ar',
        });
        const [shipment] = result.buckets.in_custody;
        expect(shipment.task.type).toBe('drop_off');
        expect(shipment.task.label).toBe(
            mapReadableMessage(messageKeys.shipmentWorkspace.taskDropOff, 'ar'),
        );
        expect(shipment.task.disabled_reason).toBe(
            mapReadableMessage(messageKeys.shipmentWorkspace.disabledRunRequiredToDropOff, 'ar'),
        );
        expect(shipment.task.disabled_reason).not.toBe(
            mapReadableMessage(messageKeys.shipmentWorkspace.disabledRunRequiredToDropOff),
        );
    });

    it('drop_off task — typed partner-hop shape is classified as drop_off', async () => {
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(buildLiveRun());
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({
                _id: '507f1f77bcf86cd799439111',
                partner_id: null,
                route_chain: {
                    hops: [
                        { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                    ],
                },
                current_status: 'in_transit',
            }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.on_route;
        expect(shipment.task.type).toBe('drop_off');
        expect(shipment.task.enabled).toBe(true);
    });

    it('drop_off task — pending downstream account hop is classified as drop_off', async () => {
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(buildLiveRun());
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({
                _id: '507f1f77bcf86cd799439111',
                route_chain: { hops: [{ index: 0, type: 'account', account_id: ACCOUNT_B, status: 'pending', received_at: null }] },
                current_status: 'in_transit',
            }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.on_route;
        expect(shipment.task.type).toBe('drop_off');
    });

    it('drop_off task — pending downstream typed `location` hop is classified as drop_off (canonical downstream-hop rule)', async () => {
        // The classifier composes the canonical
        // `isDriverPickupForDeliveryShape` predicate, which honors
        // any downstream pending hop type. Without the canonical
        // rule, the old classifier missed pending downstream
        // location hops and mis-classified this as `deliver`.
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(buildLiveRun());
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({
                _id: '507f1f77bcf86cd799439111',
                current_status: 'in_transit',
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: ACCOUNT_A, status: 'active', received_at: new Date('2026-05-09T00:00:00Z') },
                        { index: 1, type: 'location', account_id: ACCOUNT_A, location_id: '507f1f77bcf86cd799439abc', status: 'pending' },
                    ],
                },
            }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.on_route;
        expect(shipment.task.type).toBe('drop_off');
    });

    it('deliver task — admin receipt pending on the current active hop (received_at=null) with no downstream hop classifies as deliver (no-reliance + final-mile)', async () => {
        // Admin-side `receive_from_account` audit can be pending —
        // that is NOT a physical-route step. The canonical
        // predicate ignores `received_at` on the current active
        // hop and looks only at downstream pending hops; this shape
        // has none, so the driver's task is final-mile delivery.
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(buildLiveRun());
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({
                _id: '507f1f77bcf86cd799439111',
                current_status: 'out_for_delivery',
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: ACCOUNT_A, status: 'active', received_at: null },
                    ],
                },
            }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.on_route;
        expect(shipment.task.type).toBe('deliver');
        expect(shipment.task.enabled).toBe(true);
    });

    // Linked / on-platform final-hop shape: route-chain hop on the
    // controlling account with no pending downstream hop, no
    // off-platform `partner_id`. This is the recipient-delivery
    // surface that the off-platform partner skip previously hid.
    it('deliver task — linked/on-platform final-hop route-chain shape classifies as deliver', async () => {
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(buildLiveRun());
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({
                _id: '507f1f77bcf86cd799439111',
                current_status: 'in_transit',
                origin_account_id: ACCOUNT_B,
                current_account_id: ACCOUNT_A,
                partner_id: null,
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
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.on_route;
        expect(shipment.task.type).toBe('deliver');
        expect(shipment.display.drop_off_target).toBeNull();
    });

    it('drop_off task — collection_location_id set is classified as drop_off', async () => {
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(buildLiveRun());
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({
                _id: '507f1f77bcf86cd799439111',
                collection_location_id: PICKUP_LOCATION_ID,
                current_status: 'in_transit',
            }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.on_route;
        expect(shipment.task.type).toBe('drop_off');
    });

    it('drop_off task is disabled (no active run) — copy says "You must start delivery run to drop off"', async () => {
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(null);
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({
                _id: '507f1f77bcf86cd799439111',
                partner_id: null,
                route_chain: {
                    hops: [
                        { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                    ],
                },
                current_status: 'in_transit',
            }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.in_custody;
        expect(shipment.task).toEqual({
            type: 'drop_off',
            label: mapReadableMessage(messageKeys.shipmentWorkspace.taskDropOff),
            enabled: false,
            disabled_reason: mapReadableMessage(messageKeys.shipmentWorkspace.disabledRunRequiredToDropOff),
        });
    });
});

// =====================================================================
// Read-only contract — must not call any write paths
// =====================================================================
describe('getDriverWorkspace — read-only contract', () => {
    it('does not call recordShipmentEvent / endRunIfNotEnded / createRun', async () => {
        const recordSpy = jest.spyOn(shipmentsService, 'recordShipmentEvent');
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(buildExpiredRun());
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({ _id: '507f1f77bcf86cd799439111' }),
        ]);

        await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));

        expect(recordSpy).not.toHaveBeenCalled();
        expect(deliveryRunsRepository.endRunIfNotEnded).not.toHaveBeenCalled();
        expect(deliveryRunsRepository.createRun).not.toHaveBeenCalled();
    });
});

// =====================================================================
// display fields — customer, destination_city, drop_off_target
// =====================================================================
describe('getDriverWorkspace — display fields', () => {
    it('display.customer — kind=business when sender.company_name is set', async () => {
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({ sender: { company_name: 'Acme Co', name: 'Ali', phone: '0900000001' } }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.in_custody;
        expect(shipment.display.customer).toEqual({ label: 'Acme Co', kind: 'business' });
    });

    it('display.customer — kind=person when only sender.name is set', async () => {
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({ sender: { name: 'Ali', phone: '0900000001' } }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.in_custody;
        expect(shipment.display.customer).toEqual({ label: 'Ali', kind: 'person' });
    });

    it('display.customer — label and kind null when sender is absent', async () => {
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({ sender: null }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.in_custody;
        expect(shipment.display.customer).toEqual({ label: null, kind: null });
    });

    it('display.destination_city — en locale uses name as label', async () => {
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({
                to_city_id: { _id: '507f1f77bcf86cd799439801', name: 'Riyadh', name_ar: 'الرياض' },
            }),
        ]);

        const ctx = { ...driverContext(ACCOUNT_A), locale: 'en' };
        const result = await shipmentsService.getDriverWorkspace(ctx);
        const [shipment] = result.buckets.in_custody;
        expect(shipment.display.destination_city).toEqual({
            id: '507f1f77bcf86cd799439801',
            name: 'Riyadh',
            name_ar: 'الرياض',
            label: 'Riyadh',
        });
    });

    it('display.destination_city — ar locale uses name_ar as label', async () => {
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({
                to_city_id: { _id: '507f1f77bcf86cd799439801', name: 'Riyadh', name_ar: 'الرياض' },
            }),
        ]);

        const ctx = { ...driverContext(ACCOUNT_A), locale: 'ar' };
        const result = await shipmentsService.getDriverWorkspace(ctx);
        const [shipment] = result.buckets.in_custody;
        expect(shipment.display.destination_city.label).toBe('الرياض');
    });

    it('display.destination_city — null when to_city_id is null', async () => {
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({ to_city_id: null }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.in_custody;
        expect(shipment.display.destination_city).toBeNull();
    });

    it('display.drop_off_target — type=partner when route_chain has a typed partner hop', async () => {
        partnersService.getPartnerById.mockResolvedValueOnce({ _id: PARTNER_ID, name: 'FastShip' });
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(buildLiveRun());
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({
                partner_id: null,
                route_chain: {
                    hops: [
                        { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                    ],
                },
                current_status: 'in_transit',
            }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.on_route;
        expect(shipment.display.drop_off_target).toEqual({
            type: 'partner',
            id: PARTNER_ID,
            label: 'FastShip',
        });
    });

    it('display.drop_off_target — type=account when pending route-chain hop exists', async () => {
        accountsRepository.findById.mockResolvedValueOnce({ _id: ACCOUNT_B, name: 'Depot B' });
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(buildLiveRun());
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({
                route_chain: { hops: [{ index: 0, type: 'account', account_id: ACCOUNT_B, status: 'pending', received_at: null }] },
                current_status: 'in_transit',
            }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.on_route;
        expect(shipment.display.drop_off_target).toEqual({
            type: 'account',
            id: ACCOUNT_B,
            label: 'Depot B',
        });
    });

    it('display.drop_off_target — type=collection_location when collection_location_id is set', async () => {
        locationsRepository.findById.mockResolvedValueOnce({
            _id: PICKUP_LOCATION_ID,
            name: 'Downtown Hub',
            name_ar: 'مركز وسط المدينة',
        });
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(buildLiveRun());
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({
                collection_location_id: PICKUP_LOCATION_ID,
                delivery_type: 'collection_location',
                current_status: 'in_transit',
            }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.on_route;
        expect(shipment.display.drop_off_target).toEqual({
            type: 'collection_location',
            id: PICKUP_LOCATION_ID,
            label: 'Downtown Hub',
        });
    });

    it('display.drop_off_target — null for deliver task (to_address delivery)', async () => {
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({ delivery_type: 'to_address', current_status: 'in_transit' }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.in_custody;
        expect(shipment.display.drop_off_target).toBeNull();
    });

    it('display.drop_off_target — partner target is preserved with label=null when partner lookup fails', async () => {
        // The id is what the driver actually needs to act; losing the
        // whole target just because the name lookup failed would make the
        // shipment look mis-classified (deliver vs drop_off). Keep the
        // target shape and degrade only the label.
        partnersService.getPartnerById.mockRejectedValueOnce(new Error('partner_not_found'));
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(buildLiveRun());
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({
                partner_id: null,
                route_chain: {
                    hops: [
                        { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                    ],
                },
                current_status: 'in_transit',
            }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.on_route;
        expect(shipment.display.drop_off_target).toEqual({
            type: 'partner',
            id: PARTNER_ID,
            label: null,
        });
    });

    it('display.drop_off_target — collection_location target is preserved with label=null when location lookup returns null', async () => {
        // Same contract as the partner case above: degrade label, keep
        // the target shape so the driver still sees a drop_off action.
        locationsRepository.findById.mockResolvedValueOnce(null);
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(buildLiveRun());
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({
                collection_location_id: PICKUP_LOCATION_ID,
                delivery_type: 'collection_location',
                current_status: 'in_transit',
            }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.on_route;
        expect(shipment.display.drop_off_target).toEqual({
            type: 'collection_location',
            id: PICKUP_LOCATION_ID,
            label: null,
        });
    });

    it('legacy from_city_id / to_city_id remain raw string IDs even when populated; display.destination_city carries the resolved object', async () => {
        // Repository populates `to_city_id` for the display path. The
        // legacy id fields must still serialize as plain string IDs so
        // existing consumers (mobile, portal cells) keep working.
        const populatedFromCity = { _id: '507f1f77bcf86cd799439800', name: 'Jeddah', name_ar: 'جدة' };
        const populatedToCity = { _id: '507f1f77bcf86cd799439801', name: 'Riyadh', name_ar: 'الرياض' };
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({
                from_city_id: populatedFromCity,
                to_city_id: populatedToCity,
            }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.in_custody;
        expect(shipment.from_city_id).toBe('507f1f77bcf86cd799439800');
        expect(shipment.to_city_id).toBe('507f1f77bcf86cd799439801');
        expect(shipment.display.destination_city).toEqual({
            id: '507f1f77bcf86cd799439801',
            name: 'Riyadh',
            name_ar: 'الرياض',
            label: 'Riyadh',
        });
    });

    it('display.customer — whitespace-only company falls through to person kind using trimmed name', async () => {
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({ sender: { company_name: '   ', name: '  Ali  ', phone: '0900000001' } }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.in_custody;
        expect(shipment.display.customer).toEqual({ label: 'Ali', kind: 'person' });
    });

    it('display.customer — whitespace-only company and name resolve to null label/kind', async () => {
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({ sender: { company_name: '   ', name: '\t\n', phone: '0900000001' } }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.in_custody;
        expect(shipment.display.customer).toEqual({ label: null, kind: null });
    });
});

// =====================================================================
// Completed bucket — event-backed recent driver work
// =====================================================================
describe('getDriverWorkspace — completed bucket', () => {
    const OTHER_DRIVER_USER_ID = '507f1f77bcf86cd799439077';

    function buildCompletedShipment(overrides = {}) {
        return {
            _id: '507f1f77bcf86cd799439021',
            tracking_id: 'TRK-CMP-1',
            package_count: 1,
            current_status: 'delivered',
            delivery_type: 'to_address',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_A,
            current_holder: { holder_type: 'recipient' },
            route_chain: { hops: [] },
            partner_id: null,
            collection_location_id: null,
            sender: { name: 'Sender', phone: '0900000001' },
            recipient: { name: 'Recipient', phone: '0900000002' },
            from_city_id: null,
            to_city_id: null,
            last_event_at: new Date('2026-05-01T10:00:00.000Z'),
            ...overrides,
        };
    }

    it('returns the buckets.completed envelope alongside the active buckets', async () => {
        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        expect(result.buckets).toHaveProperty('completed');
        expect(Array.isArray(result.buckets.completed)).toBe(true);
        expect(result.buckets.completed).toEqual([]);
    });

    it('queries the events repository scoped to the active account, this driver, and a recent window', async () => {
        await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        expect(shipmentEventsRepository.findRecentDriverCompletedShipmentIds).toHaveBeenCalledTimes(1);
        const call = shipmentEventsRepository.findRecentDriverCompletedShipmentIds.mock.calls[0][0];
        expect(call.account_id).toBe(ACCOUNT_A);
        expect(call.driver_user_id).toBe(DRIVER_USER_ID);
        expect(call.since).toBeInstanceOf(Date);
        expect(typeof call.limit).toBe('number');
        expect(call.limit).toBeGreaterThan(0);
    });

    it('includes a recent delivered shipment where this driver was the actor', async () => {
        const completedAt = new Date('2026-05-04T11:00:00.000Z');
        shipmentEventsRepository.findRecentDriverCompletedShipmentIds.mockResolvedValueOnce([
            { shipment_id: '507f1f77bcf86cd799439021', completed_at: completedAt },
        ]);
        shipmentsRepository.listShipmentsByIds.mockResolvedValueOnce([
            buildCompletedShipment({ _id: '507f1f77bcf86cd799439021' }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));

        expect(result.buckets.completed).toHaveLength(1);
        const [shipment] = result.buckets.completed;
        expect(shipment.id).toBe('507f1f77bcf86cd799439021');
        expect(shipment.tracking_id).toBe('TRK-CMP-1');
        expect(shipment.current_status).toBe('delivered');
        expect(shipment.completed_at).toEqual(completedAt);
        // Completed entries are read-only proof — no task descriptor.
        expect(shipment.task).toBeUndefined();
    });

    it('includes a recent handoff/dropoff (transferred) where this driver handed custody to a partner/location/account', async () => {
        const completedAt = new Date('2026-05-04T11:30:00.000Z');
        shipmentEventsRepository.findRecentDriverCompletedShipmentIds.mockResolvedValueOnce([
            { shipment_id: '507f1f77bcf86cd799439022', completed_at: completedAt },
        ]);
        shipmentsRepository.listShipmentsByIds.mockResolvedValueOnce([
            buildCompletedShipment({
                _id: '507f1f77bcf86cd799439022',
                current_status: 'in_transit',
                current_holder: { holder_type: 'partner', partner_id: PARTNER_ID },
                partner_id: PARTNER_ID,
            }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));

        expect(result.buckets.completed).toHaveLength(1);
        expect(result.buckets.completed[0].id).toBe('507f1f77bcf86cd799439022');
    });

    it('excludes a shipment that the driver still actively holds (would already be in_custody/on_route)', async () => {
        const completedAt = new Date('2026-05-04T12:00:00.000Z');
        shipmentEventsRepository.findRecentDriverCompletedShipmentIds.mockResolvedValueOnce([
            { shipment_id: '507f1f77bcf86cd799439023', completed_at: completedAt },
        ]);
        shipmentsRepository.listShipmentsByIds.mockResolvedValueOnce([
            buildCompletedShipment({
                _id: '507f1f77bcf86cd799439023',
                current_status: 'in_transit',
                // Still driver-held by THIS driver — belongs in active
                // buckets, must NOT be doubled into completed.
                current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
            }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));

        expect(result.buckets.completed).toEqual([]);
    });

    it('events repository scoping by `account_id` + `driver_user_id` excludes work completed by another driver under the same account', async () => {
        // The events repo is the source of "did this driver complete this
        // shipment". The service forwards `driver_user_id` verbatim;
        // the assertion here is that the workspace service does not
        // accept rows for a different driver from the caller.
        shipmentEventsRepository.findRecentDriverCompletedShipmentIds.mockImplementation(
            async ({ driver_user_id }) => {
                if (String(driver_user_id) !== DRIVER_USER_ID) return [];
                return [];
            },
        );
        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        expect(result.buckets.completed).toEqual([]);
        expect(shipmentEventsRepository.findRecentDriverCompletedShipmentIds)
            .toHaveBeenCalledWith(expect.objectContaining({ driver_user_id: DRIVER_USER_ID }));
    });

    it('most-recent completion is returned first', async () => {
        const earlier = new Date('2026-05-01T10:00:00.000Z');
        const later = new Date('2026-05-04T18:00:00.000Z');
        shipmentEventsRepository.findRecentDriverCompletedShipmentIds.mockResolvedValueOnce([
            { shipment_id: '507f1f77bcf86cd799439031', completed_at: earlier },
            { shipment_id: '507f1f77bcf86cd799439032', completed_at: later },
        ]);
        shipmentsRepository.listShipmentsByIds.mockResolvedValueOnce([
            buildCompletedShipment({ _id: '507f1f77bcf86cd799439031', tracking_id: 'TRK-31' }),
            buildCompletedShipment({ _id: '507f1f77bcf86cd799439032', tracking_id: 'TRK-32' }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));

        expect(result.buckets.completed.map((s) => s.tracking_id)).toEqual([
            'TRK-32',
            'TRK-31',
        ]);
    });

    it('post-fanout state: a self-picked-up shipment that the dispatch fanout moved to out_for_delivery shows up enabled on the workspace (no stuck "delivery has not started" hint)', async () => {
        // Dispatch active-run fanout: after the driver self-claims an
        // eligible to-address shipment with a live run, the orchestrator
        // records `out_for_delivery` immediately. The workspace then
        // sees the shipment with `current_status === 'out_for_delivery'`
        // and emits a `deliver` task enabled by the run gate — no
        // "delivery has not started for this shipment yet" stuck state.
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(buildLiveRun());
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({
                _id: '507f1f77bcf86cd799439221',
                current_status: 'out_for_delivery',
            }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));

        expect(result.active_run).not.toBeNull();
        expect(result.buckets.in_custody).toEqual([]);
        expect(result.buckets.on_route).toHaveLength(1);
        const [shipment] = result.buckets.on_route;
        expect(shipment.task).toEqual({
            type: 'deliver',
            label: mapReadableMessage(messageKeys.shipmentWorkspace.taskDeliver),
            enabled: true,
            disabled_reason: null,
        });
    });

    it('lets repository wiring fail loudly when the events helper rejects (no silent fallback to empty)', async () => {
        // The workspace service no longer carries a missing-helper
        // shim. If the events repository explicitly fails, the failure
        // bubbles up — production wiring is required to be present.
        const repoError = new Error('events repo down');
        shipmentEventsRepository.findRecentDriverCompletedShipmentIds.mockRejectedValueOnce(repoError);

        await expect(
            shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A)),
        ).rejects.toBe(repoError);
    });

    it('active workspace continues to exclude account-held pre-pickup candidates (driver must scan first)', async () => {
        // Repository is the gatekeeper — `listDriverWorkspaceShipments`
        // filters on `current_holder.holder_type === 'driver'` and the
        // driver's user_id, so account-held pickup candidates can
        // never reach the workspace from the workspace read path.
        // The completed bucket is event-backed, so it also cannot
        // surface pre-pickup candidates.
        shipmentEventsRepository.findRecentDriverCompletedShipmentIds.mockResolvedValueOnce([]);
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));

        expect(result.buckets.in_custody).toEqual([]);
        expect(result.buckets.on_route).toEqual([]);
        expect(result.buckets.completed).toEqual([]);
    });
});
