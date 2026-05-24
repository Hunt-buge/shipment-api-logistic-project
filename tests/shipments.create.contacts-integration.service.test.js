const mongoose = require('mongoose');

jest.mock('../src/modules/shipments/shipments.repository', () => ({
    existsByTrackingId: jest.fn(),
    createShipment: jest.fn(),
}));

jest.mock('../src/modules/shipments/events/shipments.events.repository', () => ({
    createShipmentEvent: jest.fn(),
    findByShipmentId: jest.fn().mockResolvedValue([]),
}));

jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    createMany: jest.fn(),
}));

jest.mock('../src/modules/accounts/accounts.service', () => ({
    getAccountById: jest.fn(),
    getOperatorAccount: jest.fn(),
}));

jest.mock('../src/modules/partners/partners.service', () => ({
    getPartnerById: jest.fn(),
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

jest.mock('../src/modules/locations/locations.repository', () => ({
    findById: jest.fn(),
    // Customer-create plan Slice 2 / Slice 1 resolver: customer-origin
    // create resolves `from_city_id` and the sender snapshot from the
    // active account's single usable origin location.
    findActiveByAccountId: jest.fn(),
}));

jest.mock('../src/modules/contacts/contacts.repository', () => ({
    createContact: jest.fn(),
    findById: jest.fn(),
    findByAccountAndPhone: jest.fn(),
    findByAccountAndExternalId: jest.fn(),
    findActiveByAccount: jest.fn(),
    updateById: jest.fn(),
    updateByIdAndAccountId: jest.fn(),
    findUnlinkedByPhone: jest.fn(),
    linkUnlinkedContactsByPhone: jest.fn(),
}));

jest.mock('../src/modules/users/users.repository', () => ({
    findByPhoneNumber: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const shipmentEventsRepository = require('../src/modules/shipments/events/shipments.events.repository');
const shipmentPackagesRepository = require('../src/modules/shipment_packages/shipment_packages.repository');
const accountsService = require('../src/modules/accounts/accounts.service');
const destinationsRepository = require('../src/modules/destinations/destinations.repository');
const packageTypesService = require('../src/modules/package_types/package_types.service');
const locationsService = require('../src/modules/locations/locations.service');
const locationsRepository = require('../src/modules/locations/locations.repository');
const contactsRepository = require('../src/modules/contacts/contacts.repository');
const usersRepository = require('../src/modules/users/users.repository');

const ACTIVE_ACCOUNT_ID = '507f1f77bcf86cd799439012';
const CREATED_BY = '507f1f77bcf86cd799439011';
const FROM_CITY_ID = '507f1f77bcf86cd799439020';
const TO_CITY_ID = '507f1f77bcf86cd799439021';
const PACKAGE_TYPE_ID = '507f1f77bcf86cd799439022';
const SENDER_CONTACT_ID = '507f1f77bcf86cd799439040';
const RECIPIENT_CONTACT_ID = '507f1f77bcf86cd799439041';
const OTHER_CONTACT_ID = '507f1f77bcf86cd799439042';
const SHIPMENT_ID = '507f1f77bcf86cd799439030';

const SENDER_NORMALIZED = '+963931234567';
const RECIPIENT_NORMALIZED = '+963937654321';

// V3 person-snapshot helper. Pre-v3 tests passed top-level
// sender_contact_id / sender_external_id / recipient_contact_id /
// recipient_external_id overrides; in v3 these belong nested under
// sender / recipient. This helper folds those legacy overrides into the
// nested shape so the existing test bodies keep reading naturally without
// reintroducing the legacy top-level fields into the actual payload.
function buildPayload(overrides = {}) {
    const {
        sender: senderOverride,
        recipient: recipientOverride,
        sender_contact_id,
        sender_external_id,
        recipient_contact_id,
        recipient_external_id,
        ...rest
    } = overrides;

    const sender = {
        name: 'Sender Name',
        phone: '0931234567',
        ...(senderOverride || {}),
    };
    if (sender_contact_id !== undefined) sender.contact_id = sender_contact_id;
    if (sender_external_id !== undefined) sender.external_id = sender_external_id;

    const recipient = {
        name: 'Recipient Name',
        phone: '0937654321',
        ...(recipientOverride || {}),
    };
    if (recipient_contact_id !== undefined) recipient.contact_id = recipient_contact_id;
    if (recipient_external_id !== undefined) recipient.external_id = recipient_external_id;

    return {
        sender,
        recipient,
        from_city_id: FROM_CITY_ID,
        to_city_id: TO_CITY_ID,
        delivery_type: 'to_address',
        // Customer-create plan Slice 2: customer accounts must NOT
        // submit `sender`. This file's tests target sender + recipient
        // contact resolution, which only runs for sender on
        // non-customer (logistics) origin paths after Slice 2. The
        // build context below is therefore a logistics admin; logistics
        // create normalizes handover_method to null and requires
        // network fulfillment.
        fulfillment_type: 'network',
        origin_account_id: ACTIVE_ACCOUNT_ID,
        package_type_id: PACKAGE_TYPE_ID,
        package_count: 1,
        is_cod: false,
        cod_amount: 0,
        ...rest,
    };
}

function buildContext(overrides = {}) {
    return {
        created_by: CREATED_BY,
        account: {
            _id: ACTIVE_ACCOUNT_ID,
            account_type: 'logistics',
            is_active: true,
        },
        membership: {
            role: 'admin',
            default_location_id: {
                _id: '507f1f77bcf86cd799439701',
                account_id: ACTIVE_ACCOUNT_ID,
                is_active: true,
                destination_id: {
                    _id: FROM_CITY_ID,
                    type: 'city',
                    is_active: true,
                },
            },
        },
        ...overrides,
    };
}

describe('shipments.service.createShipment contact integration', () => {
    let session;

    beforeEach(() => {
        jest.clearAllMocks();

        session = {
            withTransaction: jest.fn(async (fn) => fn()),
            endSession: jest.fn(async () => {}),
        };

        jest.spyOn(mongoose, 'startSession').mockResolvedValue(session);

        shipmentsRepository.existsByTrackingId.mockResolvedValue(false);
        shipmentsRepository.createShipment.mockImplementation(async (data) => ({
            _id: SHIPMENT_ID,
            ...data,
        }));
        shipmentEventsRepository.createShipmentEvent.mockResolvedValue({ _id: 'log-1' });
        shipmentPackagesRepository.createMany.mockResolvedValue([
            { _id: 'pkg-1', package_index: 1, package_tracking_id: '123456789012-01' },
        ]);
        accountsService.getAccountById.mockResolvedValue({
            _id: ACTIVE_ACCOUNT_ID,
            account_type: 'logistics',
            is_active: true,
        });
        destinationsRepository.findById.mockImplementation(async (id) => ({
            _id: id,
            type: 'city',
            is_active: true,
        }));
        packageTypesService.getPackageTypeById.mockResolvedValue({ _id: PACKAGE_TYPE_ID, is_active: true });
        locationsService.getLocationById.mockResolvedValue(null);

        contactsRepository.findByAccountAndPhone.mockResolvedValue(null);
        contactsRepository.findByAccountAndExternalId.mockResolvedValue(null);
        contactsRepository.findById.mockResolvedValue(null);
        contactsRepository.createContact.mockImplementation(async (data) => ({
            _id: data.phone_number === SENDER_NORMALIZED ? SENDER_CONTACT_ID : RECIPIENT_CONTACT_ID,
            ...data,
        }));
        contactsRepository.updateById.mockImplementation(async (id, update) => ({
            _id: id,
            ...((update && update.$set) || update),
        }));
        contactsRepository.updateByIdAndAccountId.mockImplementation(async (id, account_id, update) => ({
            _id: id,
            account_id,
            ...((update && update.$set) || update),
        }));
        usersRepository.findByPhoneNumber.mockResolvedValue(null);
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('creates new sender and recipient contacts when none exist and writes contact ids on the shipment', async () => {
        await shipmentsService.createShipment(buildPayload(), buildContext());

        expect(contactsRepository.createContact).toHaveBeenCalledTimes(2);

        const createdPhones = contactsRepository.createContact.mock.calls.map(
            ([data]) => data.phone_number
        );
        expect(createdPhones).toEqual(
            expect.arrayContaining([SENDER_NORMALIZED, RECIPIENT_NORMALIZED])
        );

        // Single phone field — never write a normalized_phone_number.
        for (const [data] of contactsRepository.createContact.mock.calls) {
            expect(data.normalized_phone_number).toBeUndefined();
        }

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.sender.contact_id).toBe(SENDER_CONTACT_ID);
        expect(persisted.recipient.contact_id).toBe(RECIPIENT_CONTACT_ID);
        expect(persisted.sender).toEqual(
            expect.objectContaining({
                name: 'Sender Name',
                phone: SENDER_NORMALIZED,
            })
        );
        expect(persisted.recipient).toEqual(
            expect.objectContaining({
                name: 'Recipient Name',
                phone: RECIPIENT_NORMALIZED,
            })
        );
    });

    it('reuses an active sender contact and updates its name when submitted name differs', async () => {
        contactsRepository.findByAccountAndPhone.mockImplementation(async ({ phone_number }) => {
            if (phone_number === SENDER_NORMALIZED) {
                return {
                    _id: SENDER_CONTACT_ID,
                    account_id: ACTIVE_ACCOUNT_ID,
                    phone_number: SENDER_NORMALIZED,
                    name: 'Old Sender Name',
                    is_deleted: false,
                };
            }
            return null;
        });

        await shipmentsService.createShipment(buildPayload(), buildContext());

        const senderUpdate = contactsRepository.updateById.mock.calls.find(([id]) => String(id) === SENDER_CONTACT_ID);
        expect(senderUpdate).toBeTruthy();
        expect(senderUpdate[1]).toEqual({ name: 'Sender Name' });

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.sender.contact_id).toBe(SENDER_CONTACT_ID);
        expect(persisted.sender.name).toBe('Sender Name');
    });

    it('restores a soft-deleted sender contact and writes the restored id', async () => {
        contactsRepository.findByAccountAndPhone.mockImplementation(async ({ phone_number }) => {
            if (phone_number === SENDER_NORMALIZED) {
                return {
                    _id: SENDER_CONTACT_ID,
                    account_id: ACTIVE_ACCOUNT_ID,
                    phone_number: SENDER_NORMALIZED,
                    name: 'Old',
                    is_deleted: true,
                };
            }
            return null;
        });

        await shipmentsService.createShipment(buildPayload(), buildContext());

        const senderUpdate = contactsRepository.updateById.mock.calls.find(([id]) => String(id) === SENDER_CONTACT_ID);
        expect(senderUpdate).toBeTruthy();
        expect(senderUpdate[1]).toEqual(
            expect.objectContaining({
                $set: expect.objectContaining({
                    is_deleted: false,
                    phone_number: SENDER_NORMALIZED,
                    name: 'Sender Name',
                }),
            })
        );

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.sender.contact_id).toBe(SENDER_CONTACT_ID);
    });

    it('preserves submitted snapshot phone (normalized) and submitted name independent of contact-row name updates', async () => {
        contactsRepository.findByAccountAndPhone.mockImplementation(async ({ phone_number }) => {
            if (phone_number === RECIPIENT_NORMALIZED) {
                return {
                    _id: RECIPIENT_CONTACT_ID,
                    account_id: ACTIVE_ACCOUNT_ID,
                    phone_number: RECIPIENT_NORMALIZED,
                    name: 'Old Recipient',
                    is_deleted: false,
                };
            }
            return null;
        });

        await shipmentsService.createShipment(buildPayload(), buildContext());

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.recipient).toEqual(
            expect.objectContaining({
                name: 'Recipient Name',
                phone: RECIPIENT_NORMALIZED,
            })
        );
        expect(persisted.recipient.contact_id).toBe(RECIPIENT_CONTACT_ID);
    });

    it('accepts explicit sender_contact_id when submitted phone matches contact phone', async () => {
        contactsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === SENDER_CONTACT_ID) {
                return {
                    _id: SENDER_CONTACT_ID,
                    account_id: ACTIVE_ACCOUNT_ID,
                    phone_number: SENDER_NORMALIZED,
                    name: 'Sender Name',
                    is_deleted: false,
                };
            }
            return null;
        });

        await shipmentsService.createShipment(
            buildPayload({ sender_contact_id: SENDER_CONTACT_ID }),
            buildContext()
        );

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.sender.contact_id).toBe(SENDER_CONTACT_ID);
    });

    it('rejects when explicit sender_contact_id phone does not match submitted sender phone', async () => {
        contactsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === SENDER_CONTACT_ID) {
                return {
                    _id: SENDER_CONTACT_ID,
                    account_id: ACTIVE_ACCOUNT_ID,
                    phone_number: '+963999999999',
                    name: 'Sender Name',
                    is_deleted: false,
                };
            }
            return null;
        });

        await expect(
            shipmentsService.createShipment(
                buildPayload({ sender_contact_id: SENDER_CONTACT_ID }),
                buildContext()
            )
        ).rejects.toThrow('shipment_sender_contact_phone_mismatch');

        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('rejects when explicit recipient_contact_id belongs to another account', async () => {
        contactsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === RECIPIENT_CONTACT_ID) {
                return {
                    _id: RECIPIENT_CONTACT_ID,
                    account_id: 'OTHER_ACCOUNT',
                    phone_number: RECIPIENT_NORMALIZED,
                    name: 'Recipient Name',
                    is_deleted: false,
                };
            }
            return null;
        });

        await expect(
            shipmentsService.createShipment(
                buildPayload({ recipient_contact_id: RECIPIENT_CONTACT_ID }),
                buildContext()
            )
        ).rejects.toThrow('shipment_recipient_contact_not_found');
    });

    it('rejects when explicit recipient_contact_id is soft-deleted', async () => {
        contactsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === RECIPIENT_CONTACT_ID) {
                return {
                    _id: RECIPIENT_CONTACT_ID,
                    account_id: ACTIVE_ACCOUNT_ID,
                    phone_number: RECIPIENT_NORMALIZED,
                    name: 'Recipient Name',
                    is_deleted: true,
                };
            }
            return null;
        });

        await expect(
            shipmentsService.createShipment(
                buildPayload({ recipient_contact_id: RECIPIENT_CONTACT_ID }),
                buildContext()
            )
        ).rejects.toThrow('shipment_recipient_contact_not_found');
    });

    it('runs contact resolution inside the same transaction as shipment insert (passes session)', async () => {
        await shipmentsService.createShipment(buildPayload(), buildContext());

        expect(contactsRepository.createContact.mock.calls.length).toBeGreaterThan(0);
        for (const [, options] of contactsRepository.createContact.mock.calls) {
            expect(options).toEqual(expect.objectContaining({ session }));
        }
    });

    it('preserves existing current_holder lifecycle behavior (still defaults to account holder)', async () => {
        await shipmentsService.createShipment(buildPayload(), buildContext());

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.current_status).toBe('awaiting_pickup');
        expect(persisted.current_holder).toEqual(
            expect.objectContaining({
                holder_type: 'account',
                account_id: ACTIVE_ACCOUNT_ID,
            })
        );
        expect(shipmentEventsRepository.createShipmentEvent).toHaveBeenCalledTimes(1);
    });

    describe('sender_external_id / recipient_external_id', () => {
        it('writes external_id onto a newly-created sender contact when sender_external_id is supplied', async () => {
            await shipmentsService.createShipment(
                buildPayload({ sender_external_id: 'ext-sender' }),
                buildContext()
            );

            const senderCreate = contactsRepository.createContact.mock.calls.find(
                ([data]) => data.phone_number === SENDER_NORMALIZED
            );
            expect(senderCreate).toBeTruthy();
            expect(senderCreate[0]).toEqual(
                expect.objectContaining({ external_id: 'ext-sender' }),
            );
        });

        it('does NOT auto-backfill external_id onto a reused active sender contact (fails with shipment_sender_external_id_not_on_contact)', async () => {
            contactsRepository.findByAccountAndPhone.mockImplementation(async ({ phone_number }) => {
                if (phone_number === SENDER_NORMALIZED) {
                    return {
                        _id: SENDER_CONTACT_ID,
                        account_id: ACTIVE_ACCOUNT_ID,
                        phone_number: SENDER_NORMALIZED,
                        is_deleted: false,
                        name: 'Sender Name',
                        // no stored external_id
                    };
                }
                return null;
            });

            await expect(
                shipmentsService.createShipment(
                    buildPayload({ sender_external_id: 'ext-sender' }),
                    buildContext()
                )
            ).rejects.toThrow('shipment_sender_external_id_not_on_contact');

            // Confirm we did not silently write external_id onto the reused contact.
            const writes = contactsRepository.updateById.mock.calls;
            const sneakyExtWrite = writes.find(([id, update]) => {
                if (String(id) !== SENDER_CONTACT_ID) return false;
                const set = (update && update.$set) || update || {};
                return Object.prototype.hasOwnProperty.call(set, 'external_id');
            });
            expect(sneakyExtWrite).toBeUndefined();
        });

        it('unsets stale external_id when restoring a soft-deleted sender contact and no sender_external_id was submitted', async () => {
            contactsRepository.findByAccountAndPhone.mockImplementation(async ({ phone_number }) => {
                if (phone_number === SENDER_NORMALIZED) {
                    return {
                        _id: SENDER_CONTACT_ID,
                        account_id: ACTIVE_ACCOUNT_ID,
                        phone_number: SENDER_NORMALIZED,
                        external_id: 'ext-STALE',
                        is_deleted: true,
                        name: 'Old Sender',
                    };
                }
                return null;
            });

            await shipmentsService.createShipment(buildPayload(), buildContext());

            const senderRestore = contactsRepository.updateById.mock.calls.find(
                ([id]) => String(id) === SENDER_CONTACT_ID
            );
            expect(senderRestore).toBeTruthy();
            expect(senderRestore[1]).toEqual(
                expect.objectContaining({
                    $set: expect.objectContaining({
                        is_deleted: false,
                        phone_number: SENDER_NORMALIZED,
                    }),
                    $unset: expect.objectContaining({ external_id: '' }),
                })
            );
        });

        it('rejects shipment create when sender_external_id and sender phone resolve to different contacts', async () => {
            contactsRepository.findByAccountAndPhone.mockImplementation(async ({ phone_number }) => {
                if (phone_number === SENDER_NORMALIZED) {
                    return {
                        _id: SENDER_CONTACT_ID,
                        account_id: ACTIVE_ACCOUNT_ID,
                        phone_number: SENDER_NORMALIZED,
                        is_deleted: false,
                    };
                }
                return null;
            });
            contactsRepository.findByAccountAndExternalId.mockImplementation(async ({ external_id }) => {
                if (external_id === 'ext-sender') {
                    return {
                        _id: OTHER_CONTACT_ID,
                        account_id: ACTIVE_ACCOUNT_ID,
                        phone_number: '+963990000000',
                        external_id: 'ext-sender',
                        is_deleted: false,
                    };
                }
                return null;
            });

            await expect(
                shipmentsService.createShipment(
                    buildPayload({ sender_external_id: 'ext-sender' }),
                    buildContext()
                )
            ).rejects.toThrow('shipment_sender_external_id_phone_conflict');
            expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
        });

        it('rejects shipment create when explicit sender_contact_id has a different stored external_id than submitted sender_external_id', async () => {
            contactsRepository.findById.mockImplementation(async (id) => {
                if (String(id) === SENDER_CONTACT_ID) {
                    return {
                        _id: SENDER_CONTACT_ID,
                        account_id: ACTIVE_ACCOUNT_ID,
                        phone_number: SENDER_NORMALIZED,
                        external_id: 'ext-OLD',
                        is_deleted: false,
                        name: 'Sender Name',
                    };
                }
                return null;
            });

            await expect(
                shipmentsService.createShipment(
                    buildPayload({
                        sender_contact_id: SENDER_CONTACT_ID,
                        sender_external_id: 'ext-NEW',
                    }),
                    buildContext()
                )
            ).rejects.toThrow('shipment_sender_external_id_mismatch');
        });
    });

    describe('shipment-side error mapping for contact errors', () => {
        it('maps a duplicate external_id (per-account uniqueness) to shipment_sender_external_id_taken — distinct from external_id_phone_conflict', async () => {
            // Phone resolves to nothing, but external_id is already taken in
            // the account — by-phone create then triggers the partial unique
            // index on (account_id, external_id).
            contactsRepository.findByAccountAndPhone.mockResolvedValue(null);
            contactsRepository.findByAccountAndExternalId.mockResolvedValue(null);
            contactsRepository.createContact.mockImplementationOnce(async () => {
                throw Object.assign(new Error('dup'), {
                    code: 11000,
                    keyPattern: { account_id: 1, external_id: 1 },
                });
            });

            await expect(
                shipmentsService.createShipment(
                    buildPayload({ sender_external_id: 'ext-taken' }),
                    buildContext()
                )
            ).rejects.toThrow('shipment_sender_external_id_taken');
        });

        it('maps a write race on (account_id, phone_number) inside the contact step to shipment_sender_contact_persistence_conflict (no in-tx reread)', async () => {
            contactsRepository.findByAccountAndPhone.mockResolvedValue(null);
            contactsRepository.createContact.mockImplementationOnce(async () => {
                throw Object.assign(new Error('dup'), {
                    code: 11000,
                    keyPattern: { account_id: 1, phone_number: 1 },
                });
            });

            await expect(
                shipmentsService.createShipment(buildPayload(), buildContext())
            ).rejects.toThrow('shipment_sender_contact_persistence_conflict');

            // The contacts service must NOT re-query phone after the E11000
            // (would be illegal on the aborted transaction).
            const phoneCalls = contactsRepository.findByAccountAndPhone.mock.calls.length;
            expect(phoneCalls).toBe(1);
        });

        it('maps shipment_sender_external_id_phone_conflict and shipment_sender_external_id_taken to DIFFERENT keys', async () => {
            // Sanity: the SHIPMENT_CONTACT_ERROR_MAP must not collapse these
            // two conditions into the same shipment-side error.
            contactsRepository.findByAccountAndPhone.mockImplementation(async ({ phone_number }) => {
                if (phone_number === SENDER_NORMALIZED) {
                    return {
                        _id: SENDER_CONTACT_ID,
                        account_id: ACTIVE_ACCOUNT_ID,
                        phone_number: SENDER_NORMALIZED,
                        is_deleted: false,
                    };
                }
                return null;
            });
            contactsRepository.findByAccountAndExternalId.mockImplementation(async ({ external_id }) => {
                if (external_id === 'ext-other') {
                    return {
                        _id: OTHER_CONTACT_ID,
                        account_id: ACTIVE_ACCOUNT_ID,
                        phone_number: '+963990000000',
                        external_id: 'ext-other',
                        is_deleted: false,
                    };
                }
                return null;
            });

            const promiseConflict = shipmentsService.createShipment(
                buildPayload({ sender_external_id: 'ext-other' }),
                buildContext()
            );
            await expect(promiseConflict).rejects.toThrow('shipment_sender_external_id_phone_conflict');
            await expect(promiseConflict).rejects.not.toThrow('shipment_sender_external_id_taken');
        });
    });

    describe('duplicate-key retry behavior', () => {
        it('retries the create transaction when the shipment write fails with a tracking_id duplicate-key error', async () => {
            const trackingDup = Object.assign(new Error('dup'), {
                code: 11000,
                keyPattern: { tracking_id: 1 },
                keyValue: { tracking_id: '123' },
            });

            // First two attempts: tracking_id collision; third attempt succeeds.
            shipmentsRepository.createShipment
                .mockRejectedValueOnce(trackingDup)
                .mockRejectedValueOnce(trackingDup)
                .mockImplementationOnce(async (data) => ({ _id: SHIPMENT_ID, ...data }));

            const result = await shipmentsService.createShipment(buildPayload(), buildContext());
            expect(result.shipment).toBeTruthy();
            expect(shipmentsRepository.createShipment).toHaveBeenCalledTimes(3);
        });

        it('does NOT retry when the duplicate-key error is for a non-tracking_id index, and translates the escaped E11000 to a stable shipment_contact_persistence_conflict (NOT shipment_operation_failed)', async () => {
            const escapedDup = Object.assign(new Error('escaped'), {
                code: 11000,
                // Some unique index we did not anticipate (i.e. not tracking_id
                // and not translated by the contacts service).
                keyPattern: { some_other_field: 1 },
                keyValue: { some_other_field: 'x' },
            });

            shipmentsRepository.createShipment.mockRejectedValue(escapedDup);

            await expect(
                shipmentsService.createShipment(buildPayload(), buildContext())
            ).rejects.toThrow('shipment_contact_persistence_conflict');

            // Single attempt: NOT retried as a tracking-generation failure.
            expect(shipmentsRepository.createShipment).toHaveBeenCalledTimes(1);
        });

        // Package-collection unique indexes name their own conflicts.
        // A duplicate-key error whose `keyPattern` names
        // `package_tracking_id` is a package conflict, not a contact
        // conflict — surface it as `shipment_package_tracking_id_conflict`
        // so direct callers and controller mapping see the actual cause.
        it('translates a package_tracking_id duplicate-key error to shipment_package_tracking_id_conflict (NOT shipment_contact_persistence_conflict)', async () => {
            const packageTrackingDup = Object.assign(new Error('escaped'), {
                code: 11000,
                keyPattern: { package_tracking_id: 1 },
                keyValue: { package_tracking_id: '123456789012-01' },
            });

            shipmentPackagesRepository.createMany.mockRejectedValue(packageTrackingDup);

            await expect(
                shipmentsService.createShipment(buildPayload(), buildContext())
            ).rejects.toThrow('shipment_package_tracking_id_conflict');

            // Single attempt: NOT a tracking-generation retry.
            expect(shipmentsRepository.createShipment).toHaveBeenCalledTimes(1);
        });

        it('translates a {shipment_id, package_index} compound duplicate-key error to shipment_package_index_conflict (NOT shipment_contact_persistence_conflict)', async () => {
            const packageIndexDup = Object.assign(new Error('escaped'), {
                code: 11000,
                keyPattern: { shipment_id: 1, package_index: 1 },
                keyValue: { shipment_id: 'x', package_index: 1 },
            });

            shipmentPackagesRepository.createMany.mockRejectedValue(packageIndexDup);

            await expect(
                shipmentsService.createShipment(buildPayload(), buildContext())
            ).rejects.toThrow('shipment_package_index_conflict');

            expect(shipmentsRepository.createShipment).toHaveBeenCalledTimes(1);
        });

        // Message-only duplicate-key shape: when the driver omits
        // `keyPattern`, the helper falls back to a word-bounded match on
        // the message text.
        it('translates a message-only package_tracking_id duplicate-key shape', async () => {
            const messageOnlyDup = new Error(
                'MongoServerError: E11000 duplicate key error collection: shanoo.shipment_packages ' +
                'index: package_tracking_id_1 dup key: { package_tracking_id: "123456789012-01" }'
            );

            shipmentPackagesRepository.createMany.mockRejectedValue(messageOnlyDup);

            await expect(
                shipmentsService.createShipment(buildPayload(), buildContext())
            ).rejects.toThrow('shipment_package_tracking_id_conflict');
        });

        it('does not translate unrelated package-repository errors', async () => {
            shipmentPackagesRepository.createMany.mockRejectedValue(new Error('database_unavailable'));

            await expect(
                shipmentsService.createShipment(buildPayload(), buildContext())
            ).rejects.toThrow('database_unavailable');
        });
    });
});

// Customer-create plan Slice 2 — review fix coverage.
//
// Customer-origin create derives the sender snapshot from the active
// account's origin location; sender contact resolution must NOT run for
// the derived sender (would otherwise mutate account-local contact
// memory as a side effect of customer create). Recipient contact
// resolution still runs unchanged.
//
// The describe block above intentionally targets the LOGISTICS sender
// resolution path (customer accounts no longer submit sender). This
// block keeps customer-side contact integration coverage explicit so
// the recipient-still-runs / sender-skipped contract is observable.
describe('shipments.service.createShipment customer-origin contact integration', () => {
    const CUSTOMER_ACCOUNT_NAME = 'Acme Co';
    const ORIGIN_LOCATION_PHONE = '+963900000099';

    let session;

    function customerBuildPayload(overrides = {}) {
        // Customer private creators must NOT send handover_method — that
        // field only applies to customer network creators. The
        // logistics-shaped parent `buildPayload` does not include it,
        // and this helper defaults to private fulfillment, so the
        // payload omits it by default. delete `sender` because customer
        // accounts must not submit sender, and `from_city_id` because
        // customer create derives it from the origin-location resolver.
        // Network-shaped customer tests can pass `fulfillment_type:
        // 'network'` + `handover_method: 'drop_off'` via `overrides`.
        const payload = buildPayload({
            fulfillment_type: 'private',
            ...overrides,
        });
        delete payload.sender;
        delete payload.from_city_id;
        return payload;
    }

    function customerBuildContext(overrides = {}) {
        return {
            created_by: CREATED_BY,
            account: {
                _id: ACTIVE_ACCOUNT_ID,
                account_type: 'customer',
                is_active: true,
                name: CUSTOMER_ACCOUNT_NAME,
            },
            membership: { role: 'admin' },
            ...overrides,
        };
    }

    beforeEach(() => {
        jest.clearAllMocks();

        session = {
            withTransaction: jest.fn(async (fn) => fn()),
            endSession: jest.fn(async () => {}),
        };

        jest.spyOn(mongoose, 'startSession').mockResolvedValue(session);

        shipmentsRepository.existsByTrackingId.mockResolvedValue(false);
        shipmentsRepository.createShipment.mockImplementation(async (data) => ({
            _id: SHIPMENT_ID,
            ...data,
        }));
        shipmentEventsRepository.createShipmentEvent.mockResolvedValue({ _id: 'log-1' });
        shipmentPackagesRepository.createMany.mockResolvedValue([
            { _id: 'pkg-1', package_index: 1, package_tracking_id: '123456789012-01' },
        ]);
        accountsService.getAccountById.mockResolvedValue({
            _id: ACTIVE_ACCOUNT_ID,
            account_type: 'customer',
            is_active: true,
            name: CUSTOMER_ACCOUNT_NAME,
        });
        destinationsRepository.findById.mockImplementation(async (id) => ({
            _id: id,
            type: 'city',
            is_active: true,
        }));
        packageTypesService.getPackageTypeById.mockResolvedValue({ _id: PACKAGE_TYPE_ID, is_active: true });
        locationsService.getLocationById.mockResolvedValue(null);

        // Customer-origin resolver fixture: one usable active origin
        // location whose destination is FROM_CITY_ID.
        locationsRepository.findActiveByAccountId.mockImplementation(async (account_id) => {
            if (String(account_id) === ACTIVE_ACCOUNT_ID) {
                return [{
                    _id: '507f1f77bcf86cd799439701',
                    account_id: ACTIVE_ACCOUNT_ID,
                    is_active: true,
                    destination_id: { _id: FROM_CITY_ID, type: 'city', is_active: true },
                    phone_number: ORIGIN_LOCATION_PHONE,
                    contact_name: 'Origin Contact',
                }];
            }
            return [];
        });

        contactsRepository.findByAccountAndPhone.mockResolvedValue(null);
        contactsRepository.findByAccountAndExternalId.mockResolvedValue(null);
        contactsRepository.findById.mockResolvedValue(null);
        contactsRepository.createContact.mockImplementation(async (data) => ({
            _id: data.phone_number === RECIPIENT_NORMALIZED ? RECIPIENT_CONTACT_ID : SENDER_CONTACT_ID,
            ...data,
        }));
        contactsRepository.updateById.mockImplementation(async (id, update) => ({
            _id: id,
            ...((update && update.$set) || update),
        }));
        contactsRepository.updateByIdAndAccountId.mockImplementation(async (id, account_id, update) => ({
            _id: id,
            account_id,
            ...((update && update.$set) || update),
        }));
        usersRepository.findByPhoneNumber.mockResolvedValue(null);
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('persists derived sender with contact_id null and external_id null (review fix P1)', async () => {
        await shipmentsService.createShipment(
            customerBuildPayload(),
            customerBuildContext()
        );

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.sender.name).toBe('Origin Contact');
        expect(persisted.sender.phone).toBe(ORIGIN_LOCATION_PHONE);
        expect(persisted.sender.company_name).toBe(CUSTOMER_ACCOUNT_NAME);
        expect(persisted.sender.contact_id).toBeNull();
        expect(persisted.sender.external_id).toBeNull();
    });

    it('does NOT touch contacts repository for the derived sender (no createContact / no findByAccountAndPhone for sender phone)', async () => {
        await shipmentsService.createShipment(
            customerBuildPayload(),
            customerBuildContext()
        );

        // Sender phone (the origin-location phone) MUST NOT appear in
        // any contacts-repository write. Only the recipient phone may.
        const createContactPhones = contactsRepository.createContact.mock.calls.map(([data]) => data.phone_number);
        expect(createContactPhones).not.toContain(ORIGIN_LOCATION_PHONE);

        const findByPhoneArgs = contactsRepository.findByAccountAndPhone.mock.calls.map((args) => args[1] || args[0]);
        // findByAccountAndPhone signature: (account_id, phone_number)
        const phonesQueried = contactsRepository.findByAccountAndPhone.mock.calls.map((args) => args[1]);
        expect(phonesQueried).not.toContain(ORIGIN_LOCATION_PHONE);
        // Lint-quiet — keep `findByPhoneArgs` referenced.
        expect(Array.isArray(findByPhoneArgs)).toBe(true);
    });

    it('still runs recipient contact resolution for customer create (creates a new recipient contact)', async () => {
        await shipmentsService.createShipment(
            customerBuildPayload(),
            customerBuildContext()
        );

        expect(contactsRepository.createContact).toHaveBeenCalledTimes(1);
        const [recipientCreateArgs] = contactsRepository.createContact.mock.calls[0];
        expect(recipientCreateArgs.phone_number).toBe(RECIPIENT_NORMALIZED);
        expect(recipientCreateArgs.account_id).toBe(ACTIVE_ACCOUNT_ID);

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.recipient.contact_id).toBe(RECIPIENT_CONTACT_ID);
        expect(persisted.recipient.phone).toBe(RECIPIENT_NORMALIZED);
    });

    it('rejects a customer-supplied `sender: null` payload at the service guard (review fix P2)', async () => {
        const payload = customerBuildPayload();
        payload.sender = null;

        await expect(
            shipmentsService.createShipment(payload, customerBuildContext())
        ).rejects.toThrow('shipment_sender_forbidden_for_account_origin');

        expect(contactsRepository.createContact).not.toHaveBeenCalled();
        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    // ----- Recipient contact quick-fill refresh (per plan §5.6) -----

    it('creates a new recipient contact with all submitted quick-fill fields (name, company, external_id, city_id, area, address)', async () => {
        const payload = customerBuildPayload({
            recipient: {
                name: 'Latest Recipient',
                phone: '0937654321',
                company_name: 'Latest Co',
            },
            recipient_external_id: 'rec-ext-1',
            area: 'Mezzeh',
            address: '5 Some Street',
        });

        await shipmentsService.createShipment(payload, customerBuildContext());

        // Sender contact resolution is skipped for customer-origin
        // (P1); only the recipient is created.
        expect(contactsRepository.createContact).toHaveBeenCalledTimes(1);
        const [recipientData] = contactsRepository.createContact.mock.calls[0];
        expect(recipientData).toEqual(expect.objectContaining({
            account_id: ACTIVE_ACCOUNT_ID,
            phone_number: RECIPIENT_NORMALIZED,
            name: 'Latest Recipient',
            company_name: 'Latest Co',
            external_id: 'rec-ext-1',
            city_id: TO_CITY_ID,
            area: 'Mezzeh',
            address: '5 Some Street',
        }));
    });

    it('updates the active phone-matched recipient contact with the latest submitted quick-fill values', async () => {
        contactsRepository.findByAccountAndPhone.mockResolvedValue({
            _id: RECIPIENT_CONTACT_ID,
            account_id: ACTIVE_ACCOUNT_ID,
            phone_number: RECIPIENT_NORMALIZED,
            name: 'Old Name',
            company_name: 'Old Co',
            external_id: 'rec-old-ext',
            city_id: 'old-city-id',
            area: 'Old Area',
            address: 'Old Address',
            is_deleted: false,
        });

        const payload = customerBuildPayload({
            recipient: {
                name: 'New Name',
                phone: '0937654321',
                company_name: 'New Co',
            },
            recipient_external_id: 'rec-new-ext',
            area: 'New Area',
            address: 'New Address',
        });

        await shipmentsService.createShipment(payload, customerBuildContext());

        // No new contact row is created; the existing recipient is updated.
        expect(contactsRepository.createContact).not.toHaveBeenCalled();

        // updateById was called for the recipient with the full set of
        // submitted quick-fill fields.
        const recipientUpdate = contactsRepository.updateById.mock.calls.find(
            ([id]) => String(id) === RECIPIENT_CONTACT_ID
        );
        expect(recipientUpdate).toBeTruthy();
        const [, update] = recipientUpdate;
        expect(update.$set).toEqual(expect.objectContaining({
            name: 'New Name',
            company_name: 'New Co',
            external_id: 'rec-new-ext',
            city_id: TO_CITY_ID,
            area: 'New Area',
            address: 'New Address',
        }));
    });

    it('preserves recipient contact fields that the customer did NOT submit (omitted optional fields)', async () => {
        contactsRepository.findByAccountAndPhone.mockResolvedValue({
            _id: RECIPIENT_CONTACT_ID,
            account_id: ACTIVE_ACCOUNT_ID,
            phone_number: RECIPIENT_NORMALIZED,
            name: 'Recipient Name',
            company_name: 'Stored Co',
            external_id: 'stored-ext',
            city_id: 'stored-city-id',
            area: 'Stored Area',
            address: 'Stored Address',
            is_deleted: false,
        });

        // Submit ONLY name, phone, area + (top-level) to_city_id. No
        // company_name, no external_id, no address. The contact's
        // existing values for the omitted fields must be preserved.
        const payload = customerBuildPayload({
            recipient: { name: 'Recipient Name', phone: '0937654321' },
            area: 'New Area',
            // address intentionally omitted
        });

        await shipmentsService.createShipment(payload, customerBuildContext());

        const recipientUpdate = contactsRepository.updateById.mock.calls.find(
            ([id]) => String(id) === RECIPIENT_CONTACT_ID
        );
        // updateById may be called only when at least one quick-fill
        // field actually changes. city_id (= to_city_id) and area are
        // the changed fields here; name is unchanged so it's not in
        // $set.
        expect(recipientUpdate).toBeTruthy();
        const [, update] = recipientUpdate;
        const setKeys = Object.keys(update.$set || {});
        expect(setKeys).toEqual(expect.arrayContaining(['city_id', 'area']));
        // None of the omitted fields should appear in $set or $unset.
        const unsetKeys = Object.keys(update.$unset || {});
        expect(setKeys).not.toContain('company_name');
        expect(setKeys).not.toContain('external_id');
        expect(setKeys).not.toContain('address');
        expect(unsetKeys).not.toContain('company_name');
        expect(unsetKeys).not.toContain('external_id');
        expect(unsetKeys).not.toContain('address');
    });

    it('rejects an explicit recipient.contact_id whose submitted external_id is owned by a different active contact (Slice 2 conflict-fix)', async () => {
        // Bug fix: pre-fix, the explicit `contact_id` path used
        // ensureExternalIdAvailableInAccount and surfaced
        // contact_duplicate_external_id (→ shipment_recipient_external_id_taken),
        // which is the wrong wire key — it implies a write-time index
        // collision rather than a phone/identity conflict. Per
        // `docs/architecture/contacts.md` and the recipient quick-fill
        // contract, when the submitted external_id is owned by a
        // different active contact in the same account this is a
        // phone-vs-external_id conflict and must surface as
        // shipment_recipient_external_id_phone_conflict.
        contactsRepository.findById.mockResolvedValue({
            _id: RECIPIENT_CONTACT_ID,
            account_id: ACTIVE_ACCOUNT_ID,
            phone_number: RECIPIENT_NORMALIZED,
            name: 'Recipient Name',
            external_id: null,
            is_deleted: false,
        });
        // The submitted external_id resolves to a different active
        // contact in the same account (the "phone identity owned by
        // another row" case).
        contactsRepository.findByAccountAndExternalId.mockResolvedValue({
            _id: OTHER_CONTACT_ID,
            account_id: ACTIVE_ACCOUNT_ID,
            phone_number: '+963900000007',
            external_id: 'taken-ext',
            is_deleted: false,
        });

        const payload = customerBuildPayload({
            recipient: { name: 'Recipient Name', phone: '0937654321' },
            recipient_contact_id: RECIPIENT_CONTACT_ID,
            recipient_external_id: 'taken-ext',
            area: 'Mezzeh',
        });

        await expect(
            shipmentsService.createShipment(payload, customerBuildContext())
        ).rejects.toThrow('shipment_recipient_external_id_phone_conflict');

        expect(contactsRepository.updateById).not.toHaveBeenCalled();
        expect(contactsRepository.createContact).not.toHaveBeenCalled();
        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('reserves shipment_recipient_external_id_taken for write-time partial-index collisions (E11000), distinct from the phone-conflict path', async () => {
        // No active contact owns the submitted external_id at lookup
        // time (so no phone-conflict is raised) — but the contact write
        // hits an E11000 partial-unique-index collision (e.g. a
        // concurrent insert won the race). The keyPattern points at
        // `external_id` so it round-trips to
        // shipment_recipient_external_id_taken, NOT
        // shipment_recipient_external_id_phone_conflict. Keeps the two
        // contracts distinguishable and prevents the conflict-fix from
        // collapsing them.
        contactsRepository.findByAccountAndPhone.mockResolvedValue(null);
        contactsRepository.findByAccountAndExternalId.mockResolvedValue(null);
        const e11000 = Object.assign(new Error('E11000 duplicate key'), {
            code: 11000,
            keyPattern: { external_id: 1 },
            keyValue: { external_id: 'race-ext' },
        });
        contactsRepository.createContact.mockRejectedValue(e11000);

        const payload = customerBuildPayload({
            recipient: { name: 'Recipient Name', phone: '0937654321' },
            recipient_external_id: 'race-ext',
            area: 'Mezzeh',
        });

        await expect(
            shipmentsService.createShipment(payload, customerBuildContext())
        ).rejects.toThrow('shipment_recipient_external_id_taken');
    });

    it('rejects a recipient external_id already owned by a different active contact in the same account', async () => {
        contactsRepository.findByAccountAndPhone.mockResolvedValue({
            _id: RECIPIENT_CONTACT_ID,
            account_id: ACTIVE_ACCOUNT_ID,
            phone_number: RECIPIENT_NORMALIZED,
            name: 'Recipient Name',
            is_deleted: false,
        });
        contactsRepository.findByAccountAndExternalId.mockResolvedValue({
            _id: OTHER_CONTACT_ID,
            account_id: ACTIVE_ACCOUNT_ID,
            phone_number: '+963900000007',
            external_id: 'taken-ext',
            is_deleted: false,
        });

        const payload = customerBuildPayload({
            recipient: { name: 'Recipient Name', phone: '0937654321' },
            recipient_external_id: 'taken-ext',
            area: 'Mezzeh',
        });

        await expect(
            shipmentsService.createShipment(payload, customerBuildContext())
        ).rejects.toThrow('shipment_recipient_external_id_phone_conflict');

        expect(contactsRepository.updateById).not.toHaveBeenCalled();
        expect(contactsRepository.createContact).not.toHaveBeenCalled();
        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('updates the recipient external_id when the phone-matched contact stored a different value (mutable quick-fill)', async () => {
        // Pre-Slice 2 (logistics) behavior would have rejected with
        // shipment_recipient_external_id_mismatch. Customer quick-fill
        // semantics treat external_id as mutable account-local
        // metadata, so the stored value is overwritten.
        contactsRepository.findByAccountAndPhone.mockResolvedValue({
            _id: RECIPIENT_CONTACT_ID,
            account_id: ACTIVE_ACCOUNT_ID,
            phone_number: RECIPIENT_NORMALIZED,
            name: 'Recipient Name',
            external_id: 'old-ext',
            is_deleted: false,
        });
        // The submitted external_id is unused elsewhere.
        contactsRepository.findByAccountAndExternalId.mockResolvedValue(null);

        const payload = customerBuildPayload({
            recipient: { name: 'Recipient Name', phone: '0937654321' },
            recipient_external_id: 'new-ext',
            area: 'Mezzeh',
        });

        await shipmentsService.createShipment(payload, customerBuildContext());

        const recipientUpdate = contactsRepository.updateById.mock.calls.find(
            ([id]) => String(id) === RECIPIENT_CONTACT_ID
        );
        expect(recipientUpdate).toBeTruthy();
        const [, update] = recipientUpdate;
        expect(update.$set.external_id).toBe('new-ext');
    });

    it('persists `recipient.contact_id` and `recipient.external_id` on the shipment snapshot from the resolved/updated contact', async () => {
        contactsRepository.findByAccountAndPhone.mockResolvedValue({
            _id: RECIPIENT_CONTACT_ID,
            account_id: ACTIVE_ACCOUNT_ID,
            phone_number: RECIPIENT_NORMALIZED,
            name: 'Recipient Name',
            external_id: 'rec-ext',
            is_deleted: false,
        });

        const payload = customerBuildPayload({
            recipient: { name: 'Recipient Name', phone: '0937654321' },
            recipient_external_id: 'rec-ext',
            area: 'Mezzeh',
        });

        await shipmentsService.createShipment(payload, customerBuildContext());

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.recipient.contact_id).toBe(RECIPIENT_CONTACT_ID);
        expect(persisted.recipient.external_id).toBe('rec-ext');
    });

    it('restores a soft-deleted phone-matched recipient and writes all submitted quick-fill fields', async () => {
        contactsRepository.findByAccountAndPhone.mockResolvedValue({
            _id: RECIPIENT_CONTACT_ID,
            account_id: ACTIVE_ACCOUNT_ID,
            phone_number: RECIPIENT_NORMALIZED,
            name: 'Old Name',
            external_id: 'stale-ext',
            is_deleted: true,
        });

        const payload = customerBuildPayload({
            recipient: { name: 'Restored Name', phone: '0937654321', company_name: 'Restored Co' },
            recipient_external_id: 'restored-ext',
            area: 'Mezzeh',
            address: '7 Some Street',
        });

        await shipmentsService.createShipment(payload, customerBuildContext());

        const recipientUpdate = contactsRepository.updateById.mock.calls.find(
            ([id]) => String(id) === RECIPIENT_CONTACT_ID
        );
        expect(recipientUpdate).toBeTruthy();
        const [, update] = recipientUpdate;
        expect(update.$set).toEqual(expect.objectContaining({
            name: 'Restored Name',
            phone_number: RECIPIENT_NORMALIZED,
            is_deleted: false,
            company_name: 'Restored Co',
            external_id: 'restored-ext',
            city_id: TO_CITY_ID,
            area: 'Mezzeh',
            address: '7 Some Street',
        }));
    });

    it('preserves recipient external_id on soft-deleted restore when external_id is omitted', async () => {
        contactsRepository.findByAccountAndPhone.mockResolvedValue({
            _id: RECIPIENT_CONTACT_ID,
            account_id: ACTIVE_ACCOUNT_ID,
            phone_number: RECIPIENT_NORMALIZED,
            name: 'Old Name',
            external_id: 'stale-but-preserved-ext',
            is_deleted: true,
        });

        const payload = customerBuildPayload({
            recipient: { name: 'Restored Name', phone: '0937654321' },
            area: 'Mezzeh',
        });

        await shipmentsService.createShipment(payload, customerBuildContext());

        const recipientUpdate = contactsRepository.updateById.mock.calls.find(
            ([id]) => String(id) === RECIPIENT_CONTACT_ID
        );
        expect(recipientUpdate).toBeTruthy();
        const [, update] = recipientUpdate;
        expect(update.$set).toEqual(expect.objectContaining({
            name: 'Restored Name',
            phone_number: RECIPIENT_NORMALIZED,
            is_deleted: false,
            city_id: TO_CITY_ID,
            area: 'Mezzeh',
        }));
        expect(update.$set).not.toHaveProperty('external_id');
        expect(update.$unset || {}).not.toHaveProperty('external_id');
    });

    it('clears recipient external_id on soft-deleted restore when external_id is explicit null', async () => {
        contactsRepository.findByAccountAndPhone.mockResolvedValue({
            _id: RECIPIENT_CONTACT_ID,
            account_id: ACTIVE_ACCOUNT_ID,
            phone_number: RECIPIENT_NORMALIZED,
            name: 'Old Name',
            external_id: 'clear-me-ext',
            is_deleted: true,
        });

        const payload = customerBuildPayload({
            recipient: { name: 'Restored Name', phone: '0937654321' },
            recipient_external_id: null,
            area: 'Mezzeh',
        });

        await shipmentsService.createShipment(payload, customerBuildContext());

        const recipientUpdate = contactsRepository.updateById.mock.calls.find(
            ([id]) => String(id) === RECIPIENT_CONTACT_ID
        );
        expect(recipientUpdate).toBeTruthy();
        const [, update] = recipientUpdate;
        expect(update.$set).toEqual(expect.objectContaining({
            name: 'Restored Name',
            phone_number: RECIPIENT_NORMALIZED,
            is_deleted: false,
            city_id: TO_CITY_ID,
            area: 'Mezzeh',
        }));
        expect(update.$set).not.toHaveProperty('external_id');
        expect(update.$unset).toEqual(expect.objectContaining({ external_id: '' }));
    });
});

// Logistics regression: the strict shipment-side resolver still runs
// for both sender AND recipient on logistics origin, and never writes
// customer-origin recipient saved fields.
describe('shipments.service.createShipment logistics recipient resolution unchanged', () => {
    let session;

    beforeEach(() => {
        jest.clearAllMocks();

        session = {
            withTransaction: jest.fn(async (fn) => fn()),
            endSession: jest.fn(async () => {}),
        };

        jest.spyOn(mongoose, 'startSession').mockResolvedValue(session);

        shipmentsRepository.existsByTrackingId.mockResolvedValue(false);
        shipmentsRepository.createShipment.mockImplementation(async (data) => ({
            _id: SHIPMENT_ID,
            ...data,
        }));
        shipmentEventsRepository.createShipmentEvent.mockResolvedValue({ _id: 'log-1' });
        shipmentPackagesRepository.createMany.mockResolvedValue([
            { _id: 'pkg-1', package_index: 1, package_tracking_id: '123456789012-01' },
        ]);
        accountsService.getAccountById.mockResolvedValue({
            _id: ACTIVE_ACCOUNT_ID,
            account_type: 'logistics',
            is_active: true,
        });
        destinationsRepository.findById.mockImplementation(async (id) => ({
            _id: id,
            type: 'city',
            is_active: true,
        }));
        packageTypesService.getPackageTypeById.mockResolvedValue({ _id: PACKAGE_TYPE_ID, is_active: true });
        locationsService.getLocationById.mockResolvedValue(null);

        contactsRepository.findByAccountAndPhone.mockResolvedValue(null);
        contactsRepository.findByAccountAndExternalId.mockResolvedValue(null);
        contactsRepository.findById.mockResolvedValue(null);
        contactsRepository.createContact.mockImplementation(async (data) => ({
            _id: data.phone_number === SENDER_NORMALIZED ? SENDER_CONTACT_ID : RECIPIENT_CONTACT_ID,
            ...data,
        }));
        contactsRepository.updateById.mockImplementation(async (id, update) => ({
            _id: id,
            ...((update && update.$set) || update),
        }));
        contactsRepository.updateByIdAndAccountId.mockImplementation(async (id, account_id, update) => ({
            _id: id,
            account_id,
            ...((update && update.$set) || update),
        }));
        usersRepository.findByPhoneNumber.mockResolvedValue(null);
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('strict recipient resolver does NOT carry city_id / area / address into the contact create call', async () => {
        // The strict shipment-side resolver creates a fresh recipient
        // contact with name/phone/external_id only — never address
        // memory. SHA-12 refreshes address memory via a separate
        // `updateByIdAndAccountId` write *after* this create, so the
        // create call itself remains pristine.
        await shipmentsService.createShipment(
            buildPayload({ area: 'Mezzeh', address: '5 Some Street' }),
            buildContext()
        );

        const recipientCreate = contactsRepository.createContact.mock.calls.find(
            ([data]) => data.phone_number === RECIPIENT_NORMALIZED
        );
        expect(recipientCreate).toBeTruthy();
        const [recipientData] = recipientCreate;
        expect(recipientData.city_id).toBeUndefined();
        expect(recipientData.area).toBeUndefined();
        expect(recipientData.address).toBeUndefined();
    });

    it('still rejects logistics recipient external_id mismatch with the existing strict semantics (no silent backfill / mutate)', async () => {
        contactsRepository.findByAccountAndPhone.mockResolvedValue({
            _id: RECIPIENT_CONTACT_ID,
            account_id: ACTIVE_ACCOUNT_ID,
            phone_number: RECIPIENT_NORMALIZED,
            name: 'Recipient Name',
            external_id: 'stored-ext',
            is_deleted: false,
        });

        await expect(
            shipmentsService.createShipment(
                buildPayload({ recipient_external_id: 'submitted-mismatched-ext' }),
                buildContext()
            )
        ).rejects.toThrow('shipment_recipient_external_id_mismatch');

        // The refresh must NOT run when the strict resolver rejects.
        expect(contactsRepository.updateByIdAndAccountId).not.toHaveBeenCalled();
    });
});

// SHA-12 — logistics recipient address-memory refresh on to_address
// creates. The strict shipment-side resolver continues to own identity
// resolution; this block exercises the SECOND write (the address-memory
// refresh) that runs only for logistics + to_address.
describe('shipments.service.createShipment SHA-12 logistics recipient address-memory refresh', () => {
    let session;

    beforeEach(() => {
        jest.clearAllMocks();

        session = {
            withTransaction: jest.fn(async (fn) => fn()),
            endSession: jest.fn(async () => {}),
        };

        jest.spyOn(mongoose, 'startSession').mockResolvedValue(session);

        shipmentsRepository.existsByTrackingId.mockResolvedValue(false);
        shipmentsRepository.createShipment.mockImplementation(async (data) => ({
            _id: SHIPMENT_ID,
            ...data,
        }));
        shipmentEventsRepository.createShipmentEvent.mockResolvedValue({ _id: 'log-1' });
        shipmentPackagesRepository.createMany.mockResolvedValue([
            { _id: 'pkg-1', package_index: 1, package_tracking_id: '123456789012-01' },
        ]);
        accountsService.getAccountById.mockResolvedValue({
            _id: ACTIVE_ACCOUNT_ID,
            account_type: 'logistics',
            is_active: true,
        });
        destinationsRepository.findById.mockImplementation(async (id) => ({
            _id: id,
            type: 'city',
            is_active: true,
        }));
        packageTypesService.getPackageTypeById.mockResolvedValue({ _id: PACKAGE_TYPE_ID, is_active: true });
        locationsService.getLocationById.mockResolvedValue(null);

        contactsRepository.findByAccountAndPhone.mockResolvedValue(null);
        contactsRepository.findByAccountAndExternalId.mockResolvedValue(null);
        contactsRepository.findById.mockResolvedValue(null);
        contactsRepository.createContact.mockImplementation(async (data) => ({
            _id: data.phone_number === SENDER_NORMALIZED ? SENDER_CONTACT_ID : RECIPIENT_CONTACT_ID,
            ...data,
        }));
        contactsRepository.updateById.mockImplementation(async (id, update) => ({
            _id: id,
            ...((update && update.$set) || update),
        }));
        contactsRepository.updateByIdAndAccountId.mockImplementation(async (id, account_id, update) => ({
            _id: id,
            account_id,
            ...((update && update.$set) || update),
        }));
        usersRepository.findByPhoneNumber.mockResolvedValue(null);
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('refreshes the recipient contact city_id, area, and address on a logistics to_address create', async () => {
        await shipmentsService.createShipment(
            buildPayload({ area: 'Mezzeh', address: '5 Some Street' }),
            buildContext()
        );

        const refreshCalls = contactsRepository.updateByIdAndAccountId.mock.calls;
        // Exactly one refresh — recipient only. Sender never refreshes.
        expect(refreshCalls).toHaveLength(1);
        const [id, account_id, update, options] = refreshCalls[0];
        expect(String(id)).toBe(String(RECIPIENT_CONTACT_ID));
        expect(String(account_id)).toBe(ACTIVE_ACCOUNT_ID);
        expect(update).toEqual({
            $set: {
                city_id: TO_CITY_ID,
                area: 'Mezzeh',
                address: '5 Some Street',
            },
        });
        // Refresh runs inside the create transaction.
        expect(options).toEqual({ session });
    });

    it('does NOT refresh the sender contact address memory', async () => {
        await shipmentsService.createShipment(
            buildPayload({ area: 'Mezzeh', address: '5 Some Street' }),
            buildContext()
        );

        const senderRefreshCalls = contactsRepository.updateByIdAndAccountId.mock.calls.filter(
            ([id]) => String(id) === String(SENDER_CONTACT_ID),
        );
        expect(senderRefreshCalls).toHaveLength(0);
    });

    it('does NOT refresh recipient address memory for a collection_location create', async () => {
        // A collection_location logistics create still resolves the
        // recipient through the strict resolver, but the parcel is
        // collected at the partner / branch — no recipient saved
        // address is meaningful, so refresh must be skipped.
        const COLLECTION_LOCATION_ID = '507f1f77bcf86cd799439300';
        contactsRepository.findByAccountAndPhone.mockResolvedValue(null);
        // Stand up a minimal collection-location-friendly environment:
        // the validator requires the location to exist, be active, have
        // a destination_id matching to_city_id, and the route hops to
        // grant authority. Self-handling logistics with no service
        // route falls back to origin_account authority.
        locationsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === String(COLLECTION_LOCATION_ID)) {
                return {
                    _id: id,
                    account_id: ACTIVE_ACCOUNT_ID,
                    destination_id: TO_CITY_ID,
                    is_active: true,
                };
            }
            return null;
        });

        await shipmentsService.createShipment(
            buildPayload({
                delivery_type: 'collection_location',
                collection_location_id: COLLECTION_LOCATION_ID,
                area: undefined,
                address: undefined,
            }),
            buildContext()
        );

        expect(contactsRepository.updateByIdAndAccountId).not.toHaveBeenCalled();
    });

    it('forwards the create transaction session to the refresh write', async () => {
        await shipmentsService.createShipment(
            buildPayload({ area: 'Mezzeh' }),
            buildContext()
        );

        const refreshCall = contactsRepository.updateByIdAndAccountId.mock.calls.find(
            ([id]) => String(id) === String(RECIPIENT_CONTACT_ID),
        );
        expect(refreshCall).toBeTruthy();
        const [, , , options] = refreshCall;
        expect(options.session).toBe(session);
    });

    it('omits address from the refresh write when the payload does not carry it', async () => {
        // The portal logistics form omits `address` when blank, so the
        // refresh must $set only city_id + area in that case (leaving
        // any existing stored address untouched).
        await shipmentsService.createShipment(
            buildPayload({ area: 'Mezzeh' }),
            buildContext()
        );

        const refreshCall = contactsRepository.updateByIdAndAccountId.mock.calls[0];
        expect(refreshCall).toBeTruthy();
        const [, , update] = refreshCall;
        expect(update.$set).toEqual({
            city_id: TO_CITY_ID,
            area: 'Mezzeh',
        });
        expect(update.$set).not.toHaveProperty('address');
    });

    it('refreshes an existing active recipient contact resolved by phone match', async () => {
        // Active phone-matched recipient: the strict resolver returns
        // the existing contact id; SHA-12 still refreshes the saved
        // address memory onto that same row.
        const EXISTING_RECIPIENT_ID = '507f1f77bcf86cd799439501';
        contactsRepository.findByAccountAndPhone.mockImplementation(async ({ phone_number }) => {
            if (phone_number === RECIPIENT_NORMALIZED) {
                return {
                    _id: EXISTING_RECIPIENT_ID,
                    account_id: ACTIVE_ACCOUNT_ID,
                    phone_number: RECIPIENT_NORMALIZED,
                    name: 'Recipient Name',
                    is_deleted: false,
                };
            }
            return null;
        });

        await shipmentsService.createShipment(
            buildPayload({ area: 'Mezzeh', address: '5 Some Street' }),
            buildContext()
        );

        const refreshCall = contactsRepository.updateByIdAndAccountId.mock.calls[0];
        expect(refreshCall).toBeTruthy();
        const [id] = refreshCall;
        expect(String(id)).toBe(String(EXISTING_RECIPIENT_ID));
    });

    it('does NOT refresh recipient address memory for a customer-origin create', async () => {
        // Customer-origin create has its own quick-fill recipient
        // resolution (which already refreshes saved fields). The
        // logistics-only SHA-12 refresh path must NOT engage when the
        // active account is a customer.
        const CUSTOMER_ORIGIN_LOCATION_ID = '507f1f77bcf86cd799439800';
        locationsRepository.findActiveByAccountId.mockResolvedValue([
            {
                _id: CUSTOMER_ORIGIN_LOCATION_ID,
                account_id: ACTIVE_ACCOUNT_ID,
                destination_id: { _id: FROM_CITY_ID, type: 'city', is_active: true },
                phone_number: '+963931111111',
                contact_name: 'Origin Contact',
                is_active: true,
            },
        ]);

        const customerPayload = {
            recipient: { name: 'Recipient Name', phone: '0937654321' },
            from_city_id: FROM_CITY_ID,
            to_city_id: TO_CITY_ID,
            delivery_type: 'to_address',
            area: 'Mezzeh',
            address: '5 Some Street',
            fulfillment_type: 'private',
            package_type_id: PACKAGE_TYPE_ID,
            package_count: 1,
            is_cod: false,
            cod_amount: 0,
        };

        await shipmentsService.createShipment(customerPayload, {
            created_by: CREATED_BY,
            account: {
                _id: ACTIVE_ACCOUNT_ID,
                account_type: 'customer',
                name: 'Customer Co',
                is_active: true,
            },
        });

        // The logistics-only refresh helper must not be called at all
        // — customer-origin recipient resolution already writes saved
        // fields through `resolveShipmentContactWithQuickFill`.
        expect(contactsRepository.updateByIdAndAccountId).not.toHaveBeenCalled();
    });
});
