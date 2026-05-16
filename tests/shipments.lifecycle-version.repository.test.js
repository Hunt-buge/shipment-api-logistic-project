// F1A — lifecycle_version CAS, repository unit contract.
//
// `updateShipmentProjection` is the SINGLE version-check + version-bump
// owner per successful `recordShipmentEvent` transaction:
//   - CAS filter is `_id` + the expected `lifecycle_version`;
//   - `$set` carries exactly the four projection fields (unchanged);
//   - `$inc` bumps `lifecycle_version` by exactly one;
//   - a 0-document match (stale expected version) fails closed with
//     `shipment_lifecycle_conflict`.
// Hook writers (`updateShipmentRouteChain`, `updateShipmentCurrentAccountId`)
// must never touch `lifecycle_version`.

jest.mock('../src/modules/shipments/shipments.model', () => ({
    findOneAndUpdate: jest.fn(),
    findByIdAndUpdate: jest.fn(),
    findById: jest.fn(),
}));

const ShipmentsModel = require('../src/modules/shipments/shipments.model');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');

const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const ACCOUNT_ID = '507f1f77bcf86cd799439002';

function projectionInput() {
    return {
        current_status: 'in_transit',
        current_holder: { holder_type: 'account', account_id: ACCOUNT_ID, acquired_at: new Date() },
        current_account_id: ACCOUNT_ID,
        last_event_at: new Date('2026-05-01T12:00:00.000Z'),
    };
}

beforeEach(() => {
    jest.clearAllMocks();
});

describe('updateShipmentProjection — lifecycle_version CAS owner', () => {
    it('includes the expected lifecycle_version in the CAS filter', async () => {
        ShipmentsModel.findOneAndUpdate.mockResolvedValue({ _id: SHIPMENT_ID });

        await shipmentsRepository.updateShipmentProjection(
            SHIPMENT_ID,
            projectionInput(),
            { session: 'S', expectedLifecycleVersion: 4 },
        );

        const [filter] = ShipmentsModel.findOneAndUpdate.mock.calls[0];
        expect(filter._id).toBe(SHIPMENT_ID);
        expect(filter.lifecycle_version).toBe(4);
    });

    it('matches an absent or zero lifecycle_version for the initial generation', async () => {
        ShipmentsModel.findOneAndUpdate.mockResolvedValue({ _id: SHIPMENT_ID });

        await shipmentsRepository.updateShipmentProjection(
            SHIPMENT_ID,
            projectionInput(),
            { session: 'S', expectedLifecycleVersion: 0 },
        );

        const [filter] = ShipmentsModel.findOneAndUpdate.mock.calls[0];
        expect(filter._id).toBe(SHIPMENT_ID);
        expect(filter.lifecycle_version).toBeUndefined();
        expect(filter.$or).toEqual([
            { lifecycle_version: 0 },
            { lifecycle_version: { $exists: false } },
        ]);
    });

    it('increments lifecycle_version exactly once and $sets only the projection fields', async () => {
        ShipmentsModel.findOneAndUpdate.mockResolvedValue({ _id: SHIPMENT_ID });
        const input = projectionInput();

        await shipmentsRepository.updateShipmentProjection(
            SHIPMENT_ID,
            input,
            { session: 'S', expectedLifecycleVersion: 4 },
        );

        const [, update, options] = ShipmentsModel.findOneAndUpdate.mock.calls[0];
        expect(update.$inc).toEqual({ lifecycle_version: 1 });
        expect(update.$set).toEqual({
            current_status: input.current_status,
            current_holder: input.current_holder,
            current_account_id: input.current_account_id,
            last_event_at: input.last_event_at,
        });
        expect(update.$set.lifecycle_version).toBeUndefined();
        expect(options.session).toBe('S');
        expect(options.runValidators).toBe(true);
    });

    it('throws shipment_lifecycle_conflict when no document matches the CAS filter', async () => {
        ShipmentsModel.findOneAndUpdate.mockResolvedValue(null);

        await expect(
            shipmentsRepository.updateShipmentProjection(
                SHIPMENT_ID,
                projectionInput(),
                { session: 'S', expectedLifecycleVersion: 99 },
            ),
        ).rejects.toThrow('shipment_lifecycle_conflict');
    });
});

describe('hook writers do not bump lifecycle_version', () => {
    it('updateShipmentRouteChain never touches lifecycle_version', async () => {
        ShipmentsModel.findByIdAndUpdate.mockResolvedValue({ _id: SHIPMENT_ID });

        await shipmentsRepository.updateShipmentRouteChain(
            SHIPMENT_ID,
            [{ index: 0, type: 'account', account_id: ACCOUNT_ID, status: 'active' }],
            { session: 'S' },
        );

        const [, update] = ShipmentsModel.findByIdAndUpdate.mock.calls[0];
        expect(update.$inc).toBeUndefined();
        expect(JSON.stringify(update)).not.toContain('lifecycle_version');
    });

    it('updateShipmentCurrentAccountId never touches lifecycle_version', async () => {
        ShipmentsModel.findByIdAndUpdate.mockResolvedValue({ _id: SHIPMENT_ID });

        await shipmentsRepository.updateShipmentCurrentAccountId(
            SHIPMENT_ID,
            ACCOUNT_ID,
            { session: 'S' },
        );

        const [, update] = ShipmentsModel.findByIdAndUpdate.mock.calls[0];
        expect(update.$inc).toBeUndefined();
        expect(JSON.stringify(update)).not.toContain('lifecycle_version');
    });
});
