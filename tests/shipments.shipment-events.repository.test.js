jest.mock('../src/modules/shipments/shipment_events.model', () => {
    const findOneChain = {
        sort: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        lean: jest.fn(),
    };
    const findChain = {
        sort: jest.fn(),
    };

    return {
        __findOneChain: findOneChain,
        __findChain: findChain,
        create: jest.fn(),
        find: jest.fn(() => findChain),
        findOne: jest.fn(() => findOneChain),
    };
});

const ShipmentEventsModel = require('../src/modules/shipments/shipment_events.model');
const shipmentEventsRepository = require('../src/modules/shipments/shipment_events.repository');

describe('shipment_events.repository — v3 contract', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    describe('createShipmentEvent', () => {
        it('forwards the data verbatim into model.create as a single-row array', async () => {
            const created = { _id: 'evt_1', sequence_no: 1 };
            ShipmentEventsModel.create.mockResolvedValue([created]);

            const data = {
                shipment_id: 'shp_1',
                sequence_no: 1,
                event_type: 'created',
                confirmation_state: 'confirmed',
                initiated_by_user_id: 'usr_1',
            };

            const result = await shipmentEventsRepository.createShipmentEvent(data);

            expect(ShipmentEventsModel.create).toHaveBeenCalledWith([data], { session: undefined });
            expect(result).toBe(created);
        });

        it('passes the session option through when provided', async () => {
            ShipmentEventsModel.create.mockResolvedValue([{ _id: 'evt_1' }]);
            await shipmentEventsRepository.createShipmentEvent({}, { session: 'sess_1' });
            expect(ShipmentEventsModel.create).toHaveBeenCalledWith([{}], { session: 'sess_1' });
        });
    });

    describe('findByShipmentId', () => {
        it('queries by shipment_id and returns rows sorted by sequence_no', async () => {
            const rows = [{ _id: 'evt_1' }, { _id: 'evt_2' }];
            ShipmentEventsModel.__findChain.sort.mockResolvedValue(rows);

            const result = await shipmentEventsRepository.findByShipmentId('shp_1');

            expect(ShipmentEventsModel.find).toHaveBeenCalledWith({ shipment_id: 'shp_1' });
            expect(ShipmentEventsModel.__findChain.sort).toHaveBeenCalledWith({ sequence_no: 1 });
            expect(result).toBe(rows);
        });
    });

    describe('getNextSequenceNo', () => {
        it('returns 1 when no events exist yet', async () => {
            ShipmentEventsModel.__findOneChain.lean.mockResolvedValue(null);
            const next = await shipmentEventsRepository.getNextSequenceNo('shp_1');
            expect(next).toBe(1);
        });

        it('returns latest sequence_no + 1 when events exist', async () => {
            ShipmentEventsModel.__findOneChain.lean.mockResolvedValue({ sequence_no: 7 });
            const next = await shipmentEventsRepository.getNextSequenceNo('shp_1');
            expect(next).toBe(8);
        });

        it('orders by sequence_no descending and only selects sequence_no', async () => {
            ShipmentEventsModel.__findOneChain.lean.mockResolvedValue({ sequence_no: 3 });
            await shipmentEventsRepository.getNextSequenceNo('shp_1');
            expect(ShipmentEventsModel.findOne).toHaveBeenCalledWith({ shipment_id: 'shp_1' });
            expect(ShipmentEventsModel.__findOneChain.sort).toHaveBeenCalledWith({ sequence_no: -1 });
            expect(ShipmentEventsModel.__findOneChain.select).toHaveBeenCalledWith('sequence_no');
        });
    });
});
