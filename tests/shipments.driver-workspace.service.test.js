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
}));
jest.mock('../src/modules/delivery_runs/delivery_runs.repository', () => ({
    findCurrentRunByDriverAccount: jest.fn(),
    endRunIfNotEnded: jest.fn(),
    createRun: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const deliveryRunsRepository = require('../src/modules/delivery_runs/delivery_runs.repository');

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
        pickup_location_id: null,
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
            label: 'Deliver',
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
            label: 'Deliver',
            enabled: false,
            disabled_reason: 'Delivery has not started for this shipment yet',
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
            label: 'Deliver',
            enabled: false,
            disabled_reason: 'You must start delivery run to confirm',
        });
    });

    it('drop_off task — pickup_location delivery type is classified as drop_off', async () => {
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(buildLiveRun());
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({
                _id: '507f1f77bcf86cd799439111',
                delivery_type: 'pickup_location',
                current_status: 'in_transit',
            }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.on_route;
        expect(shipment.task).toEqual({
            type: 'drop_off',
            label: 'Drop Off',
            enabled: true,
            disabled_reason: null,
        });
    });

    it('drop_off task — partner-handoff shape is classified as drop_off', async () => {
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(buildLiveRun());
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({
                _id: '507f1f77bcf86cd799439111',
                partner_id: PARTNER_ID,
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
                route_chain: { hops: [{ index: 0, account_id: ACCOUNT_B, status: 'pending', received_at: null }] },
                current_status: 'in_transit',
            }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.on_route;
        expect(shipment.task.type).toBe('drop_off');
    });

    it('drop_off task — pickup_location_id set is classified as drop_off', async () => {
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(buildLiveRun());
        shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValueOnce([
            buildHeldShipment({
                _id: '507f1f77bcf86cd799439111',
                pickup_location_id: PICKUP_LOCATION_ID,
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
                partner_id: PARTNER_ID,
                current_status: 'in_transit',
            }),
        ]);

        const result = await shipmentsService.getDriverWorkspace(driverContext(ACCOUNT_A));
        const [shipment] = result.buckets.in_custody;
        expect(shipment.task).toEqual({
            type: 'drop_off',
            label: 'Drop Off',
            enabled: false,
            disabled_reason: 'You must start delivery run to drop off',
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
