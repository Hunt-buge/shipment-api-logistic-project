const mongoose = require('mongoose');

jest.mock('../src/modules/shipments/shipments.repository', () => ({
    existsByTrackingId: jest.fn(),
    createShipment: jest.fn(),
}));

jest.mock('../src/modules/shipments/shipment_transfer_logs.repository', () => ({
    createTransferLog: jest.fn(),
}));

jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    createMany: jest.fn(),
}));

jest.mock('../src/modules/accounts/accounts.service', () => ({
    getAccountById: jest.fn(),
    getOperatorAccount: jest.fn(),
}));

jest.mock('../src/modules/accounts/accounts.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('../src/modules/operator_settings/operator_settings.repository', () => ({
    findActiveByOperatorAccountId: jest.fn(),
    findLatestByOperatorAccountId: jest.fn(),
    upsertActiveByOperatorAccountId: jest.fn(),
}));

jest.mock('../src/modules/destinations/destinations.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('../src/modules/package_types/package_types.service', () => ({
    getPackageTypeById: jest.fn(),
}));

jest.mock('../src/modules/locations/locations.service', () => ({
    getLocationById: jest.fn(),
}));

jest.mock('../src/modules/contacts/contacts.service', () => ({
    resolveShipmentContact: jest.fn(),
    linkVerifiedUserToContactsByPhone: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const shipmentTransferLogsRepository = require('../src/modules/shipments/shipment_transfer_logs.repository');
const shipmentPackagesRepository = require('../src/modules/shipment_packages/shipment_packages.repository');
const accountsService = require('../src/modules/accounts/accounts.service');
const accountsRepository = require('../src/modules/accounts/accounts.repository');
const operatorSettingsRepository = require('../src/modules/operator_settings/operator_settings.repository');
const destinationsRepository = require('../src/modules/destinations/destinations.repository');
const packageTypesService = require('../src/modules/package_types/package_types.service');
const locationsService = require('../src/modules/locations/locations.service');
const contactsService = require('../src/modules/contacts/contacts.service');

const CUSTOMER_ACCOUNT_ID = '507f1f77bcf86cd799439012';
const CREATED_BY = '507f1f77bcf86cd799439011';
const OPERATOR_ACCOUNT_ID = '507f1f77bcf86cd799439088';
const PREFERRED_LOGISTICS_PARTNER_ACCOUNT_ID = '507f1f77bcf86cd799439099';
const CUSTOMER_SUPPLIED_FULFILLMENT_ACCOUNT_ID = '507f1f77bcf86cd799439077';
const FROM_CITY_ID = '507f1f77bcf86cd799439020';
const TO_CITY_ID = '507f1f77bcf86cd799439021';
const PACKAGE_TYPE_ID = '507f1f77bcf86cd799439022';

function buildNetworkRequestPickupPayload() {
    return {
        sender: {
            name: 'Sender',
            phone: '0931234567',
        },
        recipient: {
            name: 'Recipient',
            phone: '0937654321',
        },
        from_city_id: FROM_CITY_ID,
        to_city_id: TO_CITY_ID,
        delivery_type: 'to_address',
        handover_method: 'request_pickup',
        fulfillment_type: 'network',
        owner_account_id: CUSTOMER_ACCOUNT_ID,
        fulfillment_account_id: CUSTOMER_SUPPLIED_FULFILLMENT_ACCOUNT_ID,
        package_type_id: PACKAGE_TYPE_ID,
        package_count: 1,
        is_cod: false,
        cod_amount: 0,
    };
}

describe('shipments.service.createShipment operator settings integration', () => {
    let session;

    beforeEach(() => {
        jest.clearAllMocks();

        session = {
            withTransaction: jest.fn(async (fn) => fn()),
            endSession: jest.fn(async () => { }),
        };

        jest.spyOn(mongoose, 'startSession').mockResolvedValue(session);

        shipmentsRepository.existsByTrackingId.mockResolvedValue(false);
        shipmentsRepository.createShipment.mockImplementation(async (data) => ({
            _id: '507f1f77bcf86cd799439030',
            ...data,
        }));
        shipmentTransferLogsRepository.createTransferLog.mockResolvedValue({
            _id: '507f1f77bcf86cd799439040',
        });
        shipmentPackagesRepository.createMany.mockResolvedValue([
            { _id: '507f1f77bcf86cd799439031', package_index: 1, package_tracking_id: '123456789012-01' },
        ]);

        accountsService.getOperatorAccount.mockResolvedValue({
            _id: OPERATOR_ACCOUNT_ID,
            account_type: 'operator',
            is_active: true,
        });
        accountsService.getAccountById.mockImplementation(async (id) => {
            const accountId = String(id);

            if (accountId === PREFERRED_LOGISTICS_PARTNER_ACCOUNT_ID) {
                return {
                    _id: PREFERRED_LOGISTICS_PARTNER_ACCOUNT_ID,
                    account_type: 'logistics',
                    is_active: true,
                };
            }

            if (accountId === CUSTOMER_ACCOUNT_ID) {
                return {
                    _id: CUSTOMER_ACCOUNT_ID,
                    account_type: 'customer',
                    is_active: true,
                };
            }

            return null;
        });
        accountsRepository.findById.mockImplementation(async (id) => {
            const accountId = String(id);

            if (accountId === OPERATOR_ACCOUNT_ID) {
                return {
                    _id: OPERATOR_ACCOUNT_ID,
                    account_type: 'operator',
                    is_active: true,
                };
            }

            if (accountId === PREFERRED_LOGISTICS_PARTNER_ACCOUNT_ID) {
                return {
                    _id: PREFERRED_LOGISTICS_PARTNER_ACCOUNT_ID,
                    account_type: 'logistics',
                    is_active: true,
                };
            }

            return null;
        });
        operatorSettingsRepository.findActiveByOperatorAccountId.mockResolvedValue({
            _id: '507f1f77bcf86cd799439055',
            operator_account_id: OPERATOR_ACCOUNT_ID,
            preferred_logistics_partner_account_id: PREFERRED_LOGISTICS_PARTNER_ACCOUNT_ID,
            is_active: true,
        });
        operatorSettingsRepository.findLatestByOperatorAccountId.mockResolvedValue(null);

        destinationsRepository.findById.mockImplementation(async (id) => ({ _id: id, type: 'city', is_active: true }));
        packageTypesService.getPackageTypeById.mockResolvedValue({ _id: PACKAGE_TYPE_ID, is_active: true });
        locationsService.getLocationById.mockResolvedValue(null);

        contactsService.resolveShipmentContact.mockImplementation(async ({ contact_id }) => ({
            contact_id: contact_id || '507f1f77bcf86cd799439062',
        }));
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('uses the real network fulfillment resolver to persist preferred logistics partner fulfillment', async () => {
        const payload = buildNetworkRequestPickupPayload();

        await shipmentsService.createShipment(payload, {
            created_by: CREATED_BY,
            account: {
                _id: CUSTOMER_ACCOUNT_ID,
                account_type: 'customer',
                is_active: true,
            },
        });

        expect(accountsService.getOperatorAccount).toHaveBeenCalledTimes(1);
        expect(operatorSettingsRepository.findActiveByOperatorAccountId).toHaveBeenCalledWith(OPERATOR_ACCOUNT_ID);
        expect(accountsRepository.findById).toHaveBeenCalledWith(OPERATOR_ACCOUNT_ID);
        expect(accountsRepository.findById).toHaveBeenCalledWith(PREFERRED_LOGISTICS_PARTNER_ACCOUNT_ID);

        const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persistedShipment.operator_account_id).toBe(OPERATOR_ACCOUNT_ID);
        expect(persistedShipment.fulfillment_account_id).toBe(PREFERRED_LOGISTICS_PARTNER_ACCOUNT_ID);
        expect(persistedShipment.fulfillment_account_id).not.toBe(CUSTOMER_SUPPLIED_FULFILLMENT_ACCOUNT_ID);
        expect(payload.fulfillment_account_id).toBe(CUSTOMER_SUPPLIED_FULFILLMENT_ACCOUNT_ID);
    });
});
