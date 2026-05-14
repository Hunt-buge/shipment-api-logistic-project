// Slice 1 of the Customer Account Create Shipment plan:
// focused service tests for the customer-origin location resolver
// foundation. The resolver is exported from shipments.service for
// foundation-only testing; Slice 2 will wire it into the create path.
//
// Coverage:
//   - zero / multiple / single active origin location
//   - missing / inactive / non-city destination
//   - missing / invalid location phone
//   - one valid active origin location derives sender + from_city_id
//   - new neutral message keys map to readable messages that do not
//     call the actor a "customer"
//
// These tests mock only what the resolver touches (the locations
// repository and the destinations repository). They do NOT exercise
// shipment persistence; the broader create pipeline is unaffected by
// Slice 1.

jest.mock('../src/modules/shipments/shipments.repository', () => ({
    createShipment: jest.fn(),
    existsByTrackingId: jest.fn().mockResolvedValue(false),
    findById: jest.fn(),
    findByTrackingId: jest.fn(),
    updateShipmentAssignment: jest.fn(),
    updateShipmentCustodyTransfer: jest.fn(),
    updateShipmentProjection: jest.fn(),
    listShipments: jest.fn(),
}));

jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    createMany: jest.fn().mockResolvedValue([]),
    findByShipmentId: jest.fn(),
}));

jest.mock('../src/modules/shipment_labels/shipment_labels.repository', () => ({}));

jest.mock('../src/modules/shipments/events/shipments.events.repository', () => ({
    createShipmentEvent: jest.fn().mockResolvedValue({}),
    findByShipmentId: jest.fn(),
    getNextSequenceNo: jest.fn(),
}));

jest.mock('../src/modules/user_roles/user_roles.repository', () => ({
    findUserRole: jest.fn(),
}));

jest.mock('../src/modules/accounts/accounts.service', () => ({
    getAccountById: jest.fn(),
    getOperatorAccount: jest.fn(),
}));

jest.mock('../src/modules/accounts/accounts.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('../src/modules/destinations/destinations.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('../src/modules/package_types/package_types.service', () => ({
    getPackageTypeById: jest.fn(),
}));

jest.mock('../src/modules/locations/locations.service', () => ({}));
jest.mock('../src/modules/locations/locations.repository', () => ({
    findById: jest.fn(),
    findActiveByAccountId: jest.fn(),
}));

jest.mock('../src/modules/users/users.repository', () => ({}));

jest.mock('../src/modules/contacts/contacts.service', () => ({
    resolveShipmentContact: jest.fn(),
}));

jest.mock('../src/modules/partners/partners.service', () => ({
    getPartnerById: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const locationsRepository = require('../src/modules/locations/locations.repository');
const destinationsRepository = require('../src/modules/destinations/destinations.repository');
const { mapReadableMessage } = require('../src/utils/responseMessages');
const { messageKeys } = require('../src/config/messageKeys');

const ACCOUNT_ID = '507f1f77bcf86cd799439001';
const ACCOUNT_NAME = 'Acme Co';
const CITY_ID = '507f1f77bcf86cd799439301';
const LOCATION_ID = '507f1f77bcf86cd799439601';

function buildAccount(overrides = {}) {
    return {
        _id: ACCOUNT_ID,
        account_type: 'customer',
        name: ACCOUNT_NAME,
        ...overrides,
    };
}

function buildLocation(overrides = {}) {
    return {
        _id: LOCATION_ID,
        account_id: ACCOUNT_ID,
        is_active: true,
        destination_id: {
            _id: CITY_ID,
            type: 'city',
            is_active: true,
        },
        phone_number: '+963900000001',
        contact_name: 'Warehouse Manager',
        ...overrides,
    };
}

beforeEach(() => {
    jest.clearAllMocks();
});

describe('resolveCustomerOriginLocationContext — account guard', () => {
    it('throws shipment_origin_location_required when account is null', async () => {
        await expect(
            shipmentsService.resolveCustomerOriginLocationContext({ account: null })
        ).rejects.toThrow('shipment_origin_location_required');
        expect(locationsRepository.findActiveByAccountId).not.toHaveBeenCalled();
    });

    it('throws shipment_origin_location_required when account has no _id', async () => {
        await expect(
            shipmentsService.resolveCustomerOriginLocationContext({
                account: { account_type: 'customer', name: 'No ID Co' },
            })
        ).rejects.toThrow('shipment_origin_location_required');
        expect(locationsRepository.findActiveByAccountId).not.toHaveBeenCalled();
    });
});

describe('resolveCustomerOriginLocationContext — active-location count rules', () => {
    it('throws shipment_origin_location_required when the account has zero active locations', async () => {
        locationsRepository.findActiveByAccountId.mockResolvedValue([]);

        await expect(
            shipmentsService.resolveCustomerOriginLocationContext({ account: buildAccount() })
        ).rejects.toThrow('shipment_origin_location_required');
    });

    it('throws shipment_origin_location_ambiguous when the account has more than one active location', async () => {
        locationsRepository.findActiveByAccountId.mockResolvedValue([
            buildLocation({ _id: LOCATION_ID }),
            buildLocation({ _id: '507f1f77bcf86cd799439602' }),
        ]);

        await expect(
            shipmentsService.resolveCustomerOriginLocationContext({ account: buildAccount() })
        ).rejects.toThrow('shipment_origin_location_ambiguous');
    });
});

describe('resolveCustomerOriginLocationContext — destination validation', () => {
    it('throws shipment_origin_location_destination_invalid when destination_id is missing', async () => {
        locationsRepository.findActiveByAccountId.mockResolvedValue([
            buildLocation({ destination_id: null }),
        ]);

        await expect(
            shipmentsService.resolveCustomerOriginLocationContext({ account: buildAccount() })
        ).rejects.toThrow('shipment_origin_location_destination_invalid');
    });

    it('throws shipment_origin_location_destination_invalid when destination is inactive', async () => {
        locationsRepository.findActiveByAccountId.mockResolvedValue([
            buildLocation({
                destination_id: {
                    _id: CITY_ID,
                    type: 'city',
                    is_active: false,
                },
            }),
        ]);

        await expect(
            shipmentsService.resolveCustomerOriginLocationContext({ account: buildAccount() })
        ).rejects.toThrow('shipment_origin_location_destination_invalid');
    });

    it('throws shipment_origin_location_destination_invalid when destination is not a city', async () => {
        locationsRepository.findActiveByAccountId.mockResolvedValue([
            buildLocation({
                destination_id: {
                    _id: CITY_ID,
                    type: 'area',
                    is_active: true,
                },
            }),
        ]);

        await expect(
            shipmentsService.resolveCustomerOriginLocationContext({ account: buildAccount() })
        ).rejects.toThrow('shipment_origin_location_destination_invalid');
    });

    it('loads destination from repository when destination_id is unpopulated', async () => {
        locationsRepository.findActiveByAccountId.mockResolvedValue([
            buildLocation({ destination_id: CITY_ID }),
        ]);
        destinationsRepository.findById.mockResolvedValue({
            _id: CITY_ID,
            type: 'city',
            is_active: true,
        });

        const result = await shipmentsService.resolveCustomerOriginLocationContext({
            account: buildAccount(),
        });

        expect(destinationsRepository.findById).toHaveBeenCalledWith(CITY_ID);
        expect(result.from_city_id).toBe(CITY_ID);
    });

    it('throws shipment_origin_location_destination_invalid when raw destination_id lookup returns null', async () => {
        locationsRepository.findActiveByAccountId.mockResolvedValue([
            buildLocation({ destination_id: CITY_ID }),
        ]);
        destinationsRepository.findById.mockResolvedValue(null);

        await expect(
            shipmentsService.resolveCustomerOriginLocationContext({ account: buildAccount() })
        ).rejects.toThrow('shipment_origin_location_destination_invalid');
        expect(destinationsRepository.findById).toHaveBeenCalledWith(CITY_ID);
    });

    it('throws shipment_origin_location_destination_invalid when raw destination_id resolves to an inactive destination', async () => {
        locationsRepository.findActiveByAccountId.mockResolvedValue([
            buildLocation({ destination_id: CITY_ID }),
        ]);
        destinationsRepository.findById.mockResolvedValue({
            _id: CITY_ID,
            type: 'city',
            is_active: false,
        });

        await expect(
            shipmentsService.resolveCustomerOriginLocationContext({ account: buildAccount() })
        ).rejects.toThrow('shipment_origin_location_destination_invalid');
    });

    it('throws shipment_origin_location_destination_invalid when raw destination_id resolves to a non-city destination', async () => {
        locationsRepository.findActiveByAccountId.mockResolvedValue([
            buildLocation({ destination_id: CITY_ID }),
        ]);
        destinationsRepository.findById.mockResolvedValue({
            _id: CITY_ID,
            type: 'area',
            is_active: true,
        });

        await expect(
            shipmentsService.resolveCustomerOriginLocationContext({ account: buildAccount() })
        ).rejects.toThrow('shipment_origin_location_destination_invalid');
    });
});

describe('resolveCustomerOriginLocationContext — phone validation', () => {
    it('throws shipment_origin_location_phone_required when phone is missing', async () => {
        locationsRepository.findActiveByAccountId.mockResolvedValue([
            buildLocation({ phone_number: null }),
        ]);

        await expect(
            shipmentsService.resolveCustomerOriginLocationContext({ account: buildAccount() })
        ).rejects.toThrow('shipment_origin_location_phone_required');
    });

    it('throws shipment_origin_location_phone_required when phone fails Syrian-mobile validation', async () => {
        locationsRepository.findActiveByAccountId.mockResolvedValue([
            buildLocation({ phone_number: '12345' }),
        ]);

        await expect(
            shipmentsService.resolveCustomerOriginLocationContext({ account: buildAccount() })
        ).rejects.toThrow('shipment_origin_location_phone_required');
    });
});

describe('resolveCustomerOriginLocationContext — derivation', () => {
    it('derives from_city_id and sender snapshot from one valid active location', async () => {
        locationsRepository.findActiveByAccountId.mockResolvedValue([buildLocation()]);

        const result = await shipmentsService.resolveCustomerOriginLocationContext({
            account: buildAccount(),
        });

        expect(result).toEqual({
            from_city_id: CITY_ID,
            sender: {
                company_name: ACCOUNT_NAME,
                phone: '+963900000001',
                name: 'Warehouse Manager',
            },
        });
    });

    it('falls back to account.name for sender.name when location.contact_name is empty', async () => {
        locationsRepository.findActiveByAccountId.mockResolvedValue([
            buildLocation({ contact_name: '   ' }),
        ]);

        const result = await shipmentsService.resolveCustomerOriginLocationContext({
            account: buildAccount(),
        });

        expect(result.sender.name).toBe(ACCOUNT_NAME);
        expect(result.sender.company_name).toBe(ACCOUNT_NAME);
    });

    it('normalizes a local-format phone number on the location into E.164', async () => {
        locationsRepository.findActiveByAccountId.mockResolvedValue([
            buildLocation({ phone_number: '0900000001' }),
        ]);

        const result = await shipmentsService.resolveCustomerOriginLocationContext({
            account: buildAccount(),
        });

        expect(result.sender.phone).toBe('+963900000001');
    });
});

describe('Slice 1 message keys — neutral wording', () => {
    const sliceKeys = [
        messageKeys.validation.shipmentOriginLocationRequired,
        messageKeys.validation.shipmentOriginLocationAmbiguous,
        messageKeys.validation.shipmentOriginLocationDestinationInvalid,
        messageKeys.validation.shipmentOriginLocationPhoneRequired,
        messageKeys.validation.shipmentFromCityIdOriginLocationMismatch,
        messageKeys.validation.shipmentSenderForbiddenForAccountOrigin,
    ];

    it('exposes all six new validation message keys', () => {
        expect(messageKeys.validation.shipmentOriginLocationRequired).toBe('validation.shipment_origin_location_required');
        expect(messageKeys.validation.shipmentOriginLocationAmbiguous).toBe('validation.shipment_origin_location_ambiguous');
        expect(messageKeys.validation.shipmentOriginLocationDestinationInvalid).toBe('validation.shipment_origin_location_destination_invalid');
        expect(messageKeys.validation.shipmentOriginLocationPhoneRequired).toBe('validation.shipment_origin_location_phone_required');
        expect(messageKeys.validation.shipmentFromCityIdOriginLocationMismatch).toBe('validation.shipment_from_city_id_origin_location_mismatch');
        expect(messageKeys.validation.shipmentSenderForbiddenForAccountOrigin).toBe('validation.shipment_sender_forbidden_for_account_origin');
    });

    it('maps every Slice 1 key to a non-empty readable message', () => {
        for (const key of sliceKeys) {
            const message = mapReadableMessage(key);
            expect(typeof message).toBe('string');
            expect(message.length).toBeGreaterThan(0);
            expect(message).not.toBe(key);
        }
    });

    it('does not call the actor a "customer" in any Slice 1 key or readable message', () => {
        for (const key of sliceKeys) {
            expect(key.toLowerCase()).not.toContain('customer');
            const message = mapReadableMessage(key);
            expect(message.toLowerCase()).not.toContain('customer');
        }
    });
});
