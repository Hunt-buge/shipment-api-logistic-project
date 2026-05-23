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

jest.mock('../src/modules/destinations/destinations.repository', () => ({
    findById: jest.fn(),
}));

const contactsService = require('../src/modules/contacts/contacts.service');
const contactsRepository = require('../src/modules/contacts/contacts.repository');
const usersRepository = require('../src/modules/users/users.repository');
const destinationsRepository = require('../src/modules/destinations/destinations.repository');

const ACCOUNT_A = '507f1f77bcf86cd799439001';
const ACCOUNT_B = '507f1f77bcf86cd799439002';
const CONTACT_ID = '507f1f77bcf86cd799439010';
const OTHER_CONTACT_ID = '507f1f77bcf86cd799439011';
const USER_ID = '507f1f77bcf86cd799439020';
const CITY_ID = '507f1f77bcf86cd799439030';
const OTHER_CITY_ID = '507f1f77bcf86cd799439031';

const NORMALIZED_PHONE = '+963991234567';
const RAW_PHONE_LOCAL = '0991234567';
const NORMALIZED_PHONE_2 = '+963991111111';

function mockActiveCity(id = CITY_ID) {
    destinationsRepository.findById.mockImplementation(async (cityId) => {
        if (String(cityId) === String(id)) {
            return { _id: id, type: 'city', is_active: true };
        }
        return null;
    });
}

describe('contacts.service', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        contactsRepository.findByAccountAndPhone.mockResolvedValue(null);
        contactsRepository.findByAccountAndExternalId.mockResolvedValue(null);
        contactsRepository.createContact.mockImplementation(async (data) => ({
            _id: CONTACT_ID,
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
        contactsRepository.findActiveByAccount.mockResolvedValue([]);
        contactsRepository.findById.mockResolvedValue(null);
        usersRepository.findByPhoneNumber.mockResolvedValue(null);
        destinationsRepository.findById.mockResolvedValue(null);
    });

    describe('createContact', () => {
        it('persists the normalized phone in phone_number and never sets a separate normalized field', async () => {
            await contactsService.createContact({
                account_id: ACCOUNT_A,
                name: 'Ali',
                phone_number: RAW_PHONE_LOCAL,
            });

            expect(contactsRepository.createContact).toHaveBeenCalledWith(
                expect.objectContaining({
                    account_id: ACCOUNT_A,
                    name: 'Ali',
                    phone_number: NORMALIZED_PHONE,
                    is_deleted: false,
                }),
                expect.any(Object)
            );
            const saved = contactsRepository.createContact.mock.calls[0][0];
            expect(saved.normalized_phone_number).toBeUndefined();
        });

        it('rejects when an active contact already exists for the same account/phone', async () => {
            contactsRepository.findByAccountAndPhone.mockResolvedValue({
                _id: CONTACT_ID,
                account_id: ACCOUNT_A,
                phone_number: NORMALIZED_PHONE,
                is_deleted: false,
            });

            await expect(
                contactsService.createContact({
                    account_id: ACCOUNT_A,
                    name: 'Ali',
                    phone_number: RAW_PHONE_LOCAL,
                })
            ).rejects.toThrow('contact_duplicate_phone');

            expect(contactsRepository.createContact).not.toHaveBeenCalled();
        });

        it('restores a soft-deleted contact when one exists for the same account/phone', async () => {
            contactsRepository.findByAccountAndPhone.mockResolvedValue({
                _id: CONTACT_ID,
                account_id: ACCOUNT_A,
                phone_number: NORMALIZED_PHONE,
                is_deleted: true,
                name: 'Old',
            });

            await contactsService.createContact({
                account_id: ACCOUNT_A,
                name: 'New Name',
                phone_number: RAW_PHONE_LOCAL,
                company_name: 'Acme',
            });

            expect(contactsRepository.createContact).not.toHaveBeenCalled();
            expect(contactsRepository.updateById).toHaveBeenCalledWith(
                CONTACT_ID,
                expect.objectContaining({
                    $set: expect.objectContaining({
                        name: 'New Name',
                        company_name: 'Acme',
                        is_deleted: false,
                        phone_number: NORMALIZED_PHONE,
                    }),
                }),
                expect.any(Object)
            );
        });

        it('sets linked_user_id when a verified user exists with matching normalized phone', async () => {
            usersRepository.findByPhoneNumber.mockResolvedValue({
                _id: USER_ID,
                phone_number: NORMALIZED_PHONE,
                is_phone_verified: true,
            });

            await contactsService.createContact({
                account_id: ACCOUNT_A,
                name: 'Ali',
                phone_number: RAW_PHONE_LOCAL,
            });

            expect(usersRepository.findByPhoneNumber).toHaveBeenCalledWith(
                NORMALIZED_PHONE,
                expect.any(Object)
            );
            expect(contactsRepository.createContact).toHaveBeenCalledWith(
                expect.objectContaining({
                    linked_user_id: USER_ID,
                }),
                expect.any(Object)
            );
        });

        it('does not set linked_user_id when matching user exists but is not verified', async () => {
            usersRepository.findByPhoneNumber.mockResolvedValue({
                _id: USER_ID,
                phone_number: NORMALIZED_PHONE,
                is_phone_verified: false,
            });

            await contactsService.createContact({
                account_id: ACCOUNT_A,
                name: 'Ali',
                phone_number: RAW_PHONE_LOCAL,
            });

            const call = contactsRepository.createContact.mock.calls[0][0];
            expect(call.linked_user_id).toBeNull();
        });

        it('rejects invalid phone numbers', async () => {
            await expect(
                contactsService.createContact({
                    account_id: ACCOUNT_A,
                    name: 'Ali',
                    phone_number: '12345',
                })
            ).rejects.toThrow('contact_phone_invalid');
        });

        describe('external_id behavior', () => {
            it('does not include external_id in create data when not provided', async () => {
                await contactsService.createContact({
                    account_id: ACCOUNT_A,
                    name: 'Ali',
                    phone_number: RAW_PHONE_LOCAL,
                });

                const data = contactsRepository.createContact.mock.calls[0][0];
                expect(Object.prototype.hasOwnProperty.call(data, 'external_id')).toBe(false);
            });

            it('persists trimmed external_id and ensures it is not used by another contact in the same account', async () => {
                contactsRepository.findByAccountAndExternalId.mockResolvedValue(null);

                await contactsService.createContact({
                    account_id: ACCOUNT_A,
                    name: 'Ali',
                    phone_number: RAW_PHONE_LOCAL,
                    external_id: '  ext-001  ',
                });

                expect(contactsRepository.findByAccountAndExternalId).toHaveBeenCalledWith(
                    { account_id: ACCOUNT_A, external_id: 'ext-001' },
                    expect.any(Object)
                );
                expect(contactsRepository.createContact).toHaveBeenCalledWith(
                    expect.objectContaining({ external_id: 'ext-001' }),
                    expect.any(Object)
                );
            });

            it('rejects when external_id is already used by a different contact (no phone match)', async () => {
                contactsRepository.findByAccountAndExternalId.mockResolvedValue({
                    _id: OTHER_CONTACT_ID,
                    account_id: ACCOUNT_A,
                    phone_number: '+963990000000',
                    external_id: 'ext-001',
                });

                await expect(
                    contactsService.createContact({
                        account_id: ACCOUNT_A,
                        name: 'Ali',
                        phone_number: RAW_PHONE_LOCAL,
                        external_id: 'ext-001',
                    })
                ).rejects.toThrow('contact_duplicate_external_id');
                expect(contactsRepository.createContact).not.toHaveBeenCalled();
            });

            it('rejects when external_id resolves to one contact and phone resolves to another in the same account', async () => {
                contactsRepository.findByAccountAndPhone.mockResolvedValue({
                    _id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    phone_number: NORMALIZED_PHONE,
                    is_deleted: true,
                });
                contactsRepository.findByAccountAndExternalId.mockResolvedValue({
                    _id: OTHER_CONTACT_ID,
                    account_id: ACCOUNT_A,
                    phone_number: '+963990000000',
                    external_id: 'ext-001',
                    is_deleted: false,
                });

                await expect(
                    contactsService.createContact({
                        account_id: ACCOUNT_A,
                        name: 'Ali',
                        phone_number: RAW_PHONE_LOCAL,
                        external_id: 'ext-001',
                    })
                ).rejects.toThrow('contact_external_id_phone_conflict');
            });

            it('maps a 11000 dup-key with keyPattern.phone_number to contact_duplicate_phone (NO post-error reread)', async () => {
                contactsRepository.createContact.mockRejectedValueOnce(
                    Object.assign(new Error('dup'), {
                        code: 11000,
                        keyPattern: { account_id: 1, phone_number: 1 },
                    })
                );

                await expect(
                    contactsService.createContact({
                        account_id: ACCOUNT_A,
                        name: 'Ali',
                        phone_number: RAW_PHONE_LOCAL,
                        external_id: 'ext-001',
                    })
                ).rejects.toThrow('contact_duplicate_phone');

                // Critical: do not query findByAccountAndExternalId after the
                // E11000 to "guess" which index collided — read keyPattern.
                // The pre-create lookup is the single permitted call.
                expect(contactsRepository.findByAccountAndExternalId).toHaveBeenCalledTimes(1);
            });

            it('maps a 11000 dup-key with keyPattern.external_id to contact_duplicate_external_id', async () => {
                contactsRepository.createContact.mockRejectedValueOnce(
                    Object.assign(new Error('dup'), {
                        code: 11000,
                        keyPattern: { account_id: 1, external_id: 1 },
                    })
                );

                await expect(
                    contactsService.createContact({
                        account_id: ACCOUNT_A,
                        name: 'Ali',
                        phone_number: RAW_PHONE_LOCAL,
                        external_id: 'ext-001',
                    })
                ).rejects.toThrow('contact_duplicate_external_id');
            });

            it('passes options.session into the user lookup so linked_user_id is computed inside the transaction', async () => {
                const session = { id: 'tx-1' };

                await contactsService.createContact(
                    {
                        account_id: ACCOUNT_A,
                        name: 'Ali',
                        phone_number: RAW_PHONE_LOCAL,
                    },
                    { session }
                );

                expect(usersRepository.findByPhoneNumber).toHaveBeenCalledWith(
                    NORMALIZED_PHONE,
                    expect.objectContaining({ session })
                );
            });
        });

        describe('address memory', () => {
            it('omits city_id, area, and address from the create payload when the caller does not provide them', async () => {
                await contactsService.createContact({
                    account_id: ACCOUNT_A,
                    name: 'Ali',
                    phone_number: RAW_PHONE_LOCAL,
                });

                const data = contactsRepository.createContact.mock.calls[0][0];
                expect(Object.prototype.hasOwnProperty.call(data, 'city_id')).toBe(false);
                expect(Object.prototype.hasOwnProperty.call(data, 'area')).toBe(false);
                expect(Object.prototype.hasOwnProperty.call(data, 'address')).toBe(false);
                // The destinations lookup must be skipped entirely when city_id is absent.
                expect(destinationsRepository.findById).not.toHaveBeenCalled();
            });

            it('persists trimmed area, address, and a validated city_id', async () => {
                mockActiveCity();

                await contactsService.createContact({
                    account_id: ACCOUNT_A,
                    name: 'Ali',
                    phone_number: RAW_PHONE_LOCAL,
                    city_id: CITY_ID,
                    area: '  Mezzeh  ',
                    address: '  Building 5, Apt 3  ',
                });

                expect(destinationsRepository.findById).toHaveBeenCalledWith(CITY_ID);
                expect(contactsRepository.createContact).toHaveBeenCalledWith(
                    expect.objectContaining({
                        city_id: CITY_ID,
                        area: 'Mezzeh',
                        address: 'Building 5, Apt 3',
                    }),
                    expect.any(Object)
                );
            });

            it('rejects when city_id does not resolve to any destination', async () => {
                destinationsRepository.findById.mockResolvedValue(null);

                await expect(
                    contactsService.createContact({
                        account_id: ACCOUNT_A,
                        name: 'Ali',
                        phone_number: RAW_PHONE_LOCAL,
                        city_id: CITY_ID,
                    })
                ).rejects.toThrow('contact_city_id_invalid');
                expect(contactsRepository.createContact).not.toHaveBeenCalled();
            });

            it('rejects when city_id resolves to a destination whose type is not city', async () => {
                destinationsRepository.findById.mockResolvedValue({
                    _id: CITY_ID,
                    type: 'governorate',
                    is_active: true,
                });

                await expect(
                    contactsService.createContact({
                        account_id: ACCOUNT_A,
                        name: 'Ali',
                        phone_number: RAW_PHONE_LOCAL,
                        city_id: CITY_ID,
                    })
                ).rejects.toThrow('contact_city_id_invalid');
                expect(contactsRepository.createContact).not.toHaveBeenCalled();
            });

            it('rejects when city_id resolves to an inactive city', async () => {
                destinationsRepository.findById.mockResolvedValue({
                    _id: CITY_ID,
                    type: 'city',
                    is_active: false,
                });

                await expect(
                    contactsService.createContact({
                        account_id: ACCOUNT_A,
                        name: 'Ali',
                        phone_number: RAW_PHONE_LOCAL,
                        city_id: CITY_ID,
                    })
                ).rejects.toThrow('contact_city_id_invalid');
                expect(contactsRepository.createContact).not.toHaveBeenCalled();
            });

            it('writes city_id: null on create when the caller explicitly passes null', async () => {
                await contactsService.createContact({
                    account_id: ACCOUNT_A,
                    name: 'Ali',
                    phone_number: RAW_PHONE_LOCAL,
                    city_id: null,
                    area: null,
                    address: null,
                });

                // Explicit nulls flow through; no destinations lookup is performed.
                expect(destinationsRepository.findById).not.toHaveBeenCalled();
                const data = contactsRepository.createContact.mock.calls[0][0];
                expect(data.city_id).toBeNull();
                expect(data.area).toBeNull();
                expect(data.address).toBeNull();
            });

            it('persists address memory on restore from soft-deleted when the new submission carries it', async () => {
                mockActiveCity();
                contactsRepository.findByAccountAndPhone.mockResolvedValue({
                    _id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    phone_number: NORMALIZED_PHONE,
                    is_deleted: true,
                    name: 'Old',
                    city_id: null,
                    area: null,
                    address: null,
                });

                await contactsService.createContact({
                    account_id: ACCOUNT_A,
                    name: 'New Name',
                    phone_number: RAW_PHONE_LOCAL,
                    city_id: CITY_ID,
                    area: 'Mezzeh',
                    address: 'Bldg 5',
                });

                expect(contactsRepository.createContact).not.toHaveBeenCalled();
                expect(contactsRepository.updateById).toHaveBeenCalledWith(
                    CONTACT_ID,
                    expect.objectContaining({
                        $set: expect.objectContaining({
                            is_deleted: false,
                            name: 'New Name',
                            city_id: CITY_ID,
                            area: 'Mezzeh',
                            address: 'Bldg 5',
                        }),
                    }),
                    expect.any(Object)
                );
            });

            it('does NOT touch existing city_id / area / address on restore when the new submission omits them', async () => {
                contactsRepository.findByAccountAndPhone.mockResolvedValue({
                    _id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    phone_number: NORMALIZED_PHONE,
                    is_deleted: true,
                    name: 'Old',
                    city_id: OTHER_CITY_ID,
                    area: 'Old Area',
                    address: 'Old Address',
                });

                await contactsService.createContact({
                    account_id: ACCOUNT_A,
                    name: 'New Name',
                    phone_number: RAW_PHONE_LOCAL,
                });

                const update = contactsRepository.updateById.mock.calls[0][1];
                const set = update.$set || {};
                expect(Object.prototype.hasOwnProperty.call(set, 'city_id')).toBe(false);
                expect(Object.prototype.hasOwnProperty.call(set, 'area')).toBe(false);
                expect(Object.prototype.hasOwnProperty.call(set, 'address')).toBe(false);
                // The destinations lookup must not run for an absent city_id.
                expect(destinationsRepository.findById).not.toHaveBeenCalled();
            });
        });
    });

    describe('listContacts', () => {
        it('forwards account scope and excludes deleted rows by default', async () => {
            await contactsService.listContacts({ account_id: ACCOUNT_A });

            expect(contactsRepository.findActiveByAccount).toHaveBeenCalledWith(
                expect.objectContaining({ account_id: ACCOUNT_A }),
                expect.any(Object)
            );
        });

        it('passes normalized phone as phone_number for exact phone search', async () => {
            await contactsService.listContacts({ account_id: ACCOUNT_A, phone: RAW_PHONE_LOCAL });

            expect(contactsRepository.findActiveByAccount).toHaveBeenCalledWith(
                expect.objectContaining({
                    account_id: ACCOUNT_A,
                    phone_number: NORMALIZED_PHONE,
                }),
                expect.any(Object)
            );
        });

        it('passes a trimmed name for partial name search', async () => {
            await contactsService.listContacts({ account_id: ACCOUNT_A, name: '  Ali  ' });

            expect(contactsRepository.findActiveByAccount).toHaveBeenCalledWith(
                expect.objectContaining({
                    account_id: ACCOUNT_A,
                    name: 'Ali',
                }),
                expect.any(Object)
            );
        });

        it('passes trimmed external_id for exact external_id search', async () => {
            await contactsService.listContacts({ account_id: ACCOUNT_A, external_id: '  ext-001  ' });

            expect(contactsRepository.findActiveByAccount).toHaveBeenCalledWith(
                expect.objectContaining({
                    account_id: ACCOUNT_A,
                    external_id: 'ext-001',
                }),
                expect.any(Object)
            );
        });

        it('rejects when phone search input is invalid', async () => {
            await expect(
                contactsService.listContacts({ account_id: ACCOUNT_A, phone: '12345' })
            ).rejects.toThrow('contact_phone_invalid');
        });
    });

    describe('updateContact', () => {
        it('rejects edit when contact belongs to a different account', async () => {
            contactsRepository.findById.mockResolvedValue({
                _id: CONTACT_ID,
                account_id: ACCOUNT_B,
                phone_number: NORMALIZED_PHONE,
                is_deleted: false,
            });

            await expect(
                contactsService.updateContact({
                    id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    update: { name: 'New' },
                })
            ).rejects.toThrow('contact_not_found');
        });

        it('on phone change: enforces uniqueness, recomputes link to verified user', async () => {
            contactsRepository.findById.mockResolvedValue({
                _id: CONTACT_ID,
                account_id: ACCOUNT_A,
                phone_number: NORMALIZED_PHONE,
                is_deleted: false,
            });
            contactsRepository.findByAccountAndPhone.mockResolvedValue(null);
            usersRepository.findByPhoneNumber.mockResolvedValue({
                _id: USER_ID,
                phone_number: NORMALIZED_PHONE_2,
                is_phone_verified: true,
            });

            await contactsService.updateContact({
                id: CONTACT_ID,
                account_id: ACCOUNT_A,
                update: { phone_number: '0991111111' },
            });

            expect(contactsRepository.findByAccountAndPhone).toHaveBeenCalledWith(
                { account_id: ACCOUNT_A, phone_number: NORMALIZED_PHONE_2 },
                expect.any(Object)
            );
            expect(contactsRepository.updateById).toHaveBeenCalledWith(
                CONTACT_ID,
                expect.objectContaining({
                    $set: expect.objectContaining({
                        phone_number: NORMALIZED_PHONE_2,
                        linked_user_id: USER_ID,
                    }),
                }),
                expect.any(Object)
            );
        });

        it('on phone change: clears linked_user_id when no verified user exists', async () => {
            contactsRepository.findById.mockResolvedValue({
                _id: CONTACT_ID,
                account_id: ACCOUNT_A,
                phone_number: NORMALIZED_PHONE,
                is_deleted: false,
            });
            usersRepository.findByPhoneNumber.mockResolvedValue(null);

            await contactsService.updateContact({
                id: CONTACT_ID,
                account_id: ACCOUNT_A,
                update: { phone_number: '0991111111' },
            });

            expect(contactsRepository.updateById).toHaveBeenCalledWith(
                CONTACT_ID,
                expect.objectContaining({
                    $set: expect.objectContaining({
                        phone_number: NORMALIZED_PHONE_2,
                        linked_user_id: null,
                    }),
                }),
                expect.any(Object)
            );
        });

        it('rejects phone change that collides with existing soft-deleted or active contact', async () => {
            contactsRepository.findById.mockResolvedValue({
                _id: CONTACT_ID,
                account_id: ACCOUNT_A,
                phone_number: NORMALIZED_PHONE,
                is_deleted: false,
            });
            contactsRepository.findByAccountAndPhone.mockResolvedValue({
                _id: 'OTHER',
                account_id: ACCOUNT_A,
                phone_number: NORMALIZED_PHONE_2,
                is_deleted: true,
            });

            await expect(
                contactsService.updateContact({
                    id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    update: { phone_number: '0991111111' },
                })
            ).rejects.toThrow('contact_duplicate_phone');
        });

        describe('external_id edits', () => {
            it('rejects when new external_id is already used by another contact in the same account', async () => {
                contactsRepository.findById.mockResolvedValue({
                    _id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    phone_number: NORMALIZED_PHONE,
                    external_id: 'ext-old',
                    is_deleted: false,
                });
                contactsRepository.findByAccountAndExternalId.mockResolvedValue({
                    _id: OTHER_CONTACT_ID,
                    account_id: ACCOUNT_A,
                    external_id: 'ext-new',
                });

                await expect(
                    contactsService.updateContact({
                        id: CONTACT_ID,
                        account_id: ACCOUNT_A,
                        update: { external_id: 'ext-new' },
                    })
                ).rejects.toThrow('contact_duplicate_external_id');
                expect(contactsRepository.updateById).not.toHaveBeenCalled();
            });

            it('allows setting external_id to its current value (no-op for that field)', async () => {
                contactsRepository.findById.mockResolvedValue({
                    _id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    phone_number: NORMALIZED_PHONE,
                    external_id: 'ext-001',
                    is_deleted: false,
                });
                contactsRepository.findByAccountAndExternalId.mockResolvedValue({
                    _id: CONTACT_ID,
                    external_id: 'ext-001',
                });

                await contactsService.updateContact({
                    id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    update: { external_id: 'ext-001' },
                });

                expect(contactsRepository.findByAccountAndExternalId).not.toHaveBeenCalled();
                expect(contactsRepository.updateById).not.toHaveBeenCalled();
            });

            it('clears external_id via $unset when the caller sends external_id: null', async () => {
                contactsRepository.findById.mockResolvedValue({
                    _id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    phone_number: NORMALIZED_PHONE,
                    external_id: 'ext-001',
                    is_deleted: false,
                });

                await contactsService.updateContact({
                    id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    update: { external_id: null },
                });

                expect(contactsRepository.updateById).toHaveBeenCalledWith(
                    CONTACT_ID,
                    expect.objectContaining({ $unset: { external_id: '' } }),
                    expect.any(Object)
                );
            });

            it('on E11000 from updateById, maps via keyPattern (external_id index) to contact_duplicate_external_id', async () => {
                contactsRepository.findById.mockResolvedValue({
                    _id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    phone_number: NORMALIZED_PHONE,
                    is_deleted: false,
                });
                contactsRepository.updateById.mockRejectedValueOnce(
                    Object.assign(new Error('dup'), {
                        code: 11000,
                        keyPattern: { account_id: 1, external_id: 1 },
                    })
                );

                await expect(
                    contactsService.updateContact({
                        id: CONTACT_ID,
                        account_id: ACCOUNT_A,
                        update: { external_id: 'ext-new' },
                    })
                ).rejects.toThrow('contact_duplicate_external_id');
            });

            it('on E11000 from updateById, maps via keyPattern (phone index) to contact_duplicate_phone', async () => {
                contactsRepository.findById.mockResolvedValue({
                    _id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    phone_number: NORMALIZED_PHONE,
                    is_deleted: false,
                });
                contactsRepository.updateById.mockRejectedValueOnce(
                    Object.assign(new Error('dup'), {
                        code: 11000,
                        keyPattern: { account_id: 1, phone_number: 1 },
                    })
                );

                await expect(
                    contactsService.updateContact({
                        id: CONTACT_ID,
                        account_id: ACCOUNT_A,
                        update: { phone_number: '0991111111' },
                    })
                ).rejects.toThrow('contact_duplicate_phone');
            });
        });

        describe('address memory edits', () => {
            beforeEach(() => {
                contactsRepository.findById.mockResolvedValue({
                    _id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    phone_number: NORMALIZED_PHONE,
                    is_deleted: false,
                    city_id: null,
                    area: null,
                    address: null,
                });
            });

            it('persists trimmed area, address, and a validated city_id on edit', async () => {
                mockActiveCity();

                await contactsService.updateContact({
                    id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    update: {
                        city_id: CITY_ID,
                        area: '  Mezzeh  ',
                        address: '  Bldg 5  ',
                    },
                });

                expect(destinationsRepository.findById).toHaveBeenCalledWith(CITY_ID);
                expect(contactsRepository.updateById).toHaveBeenCalledWith(
                    CONTACT_ID,
                    {
                        $set: {
                            city_id: CITY_ID,
                            area: 'Mezzeh',
                            address: 'Bldg 5',
                        },
                    },
                    expect.any(Object)
                );
            });

            it('clears city_id, area, and address when the caller passes null', async () => {
                await contactsService.updateContact({
                    id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    update: {
                        city_id: null,
                        area: null,
                        address: null,
                    },
                });

                expect(destinationsRepository.findById).not.toHaveBeenCalled();
                expect(contactsRepository.updateById).toHaveBeenCalledWith(
                    CONTACT_ID,
                    {
                        $set: {
                            city_id: null,
                            area: null,
                            address: null,
                        },
                    },
                    expect.any(Object)
                );
            });

            it('rejects edit when city_id does not resolve to any destination', async () => {
                destinationsRepository.findById.mockResolvedValue(null);

                await expect(
                    contactsService.updateContact({
                        id: CONTACT_ID,
                        account_id: ACCOUNT_A,
                        update: { city_id: CITY_ID },
                    })
                ).rejects.toThrow('contact_city_id_invalid');
                expect(contactsRepository.updateById).not.toHaveBeenCalled();
            });

            it('rejects edit when city_id resolves to a non-city destination', async () => {
                destinationsRepository.findById.mockResolvedValue({
                    _id: CITY_ID,
                    type: 'neighborhood',
                    is_active: true,
                });

                await expect(
                    contactsService.updateContact({
                        id: CONTACT_ID,
                        account_id: ACCOUNT_A,
                        update: { city_id: CITY_ID },
                    })
                ).rejects.toThrow('contact_city_id_invalid');
            });

            it('rejects edit when city_id resolves to an inactive city', async () => {
                destinationsRepository.findById.mockResolvedValue({
                    _id: CITY_ID,
                    type: 'city',
                    is_active: false,
                });

                await expect(
                    contactsService.updateContact({
                        id: CONTACT_ID,
                        account_id: ACCOUNT_A,
                        update: { city_id: CITY_ID },
                    })
                ).rejects.toThrow('contact_city_id_invalid');
            });

            it('does not touch address-memory fields the caller did not include', async () => {
                await contactsService.updateContact({
                    id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    update: { name: 'Renamed' },
                });

                expect(destinationsRepository.findById).not.toHaveBeenCalled();
                const update = contactsRepository.updateById.mock.calls[0][1];
                const set = update.$set || {};
                expect(Object.prototype.hasOwnProperty.call(set, 'city_id')).toBe(false);
                expect(Object.prototype.hasOwnProperty.call(set, 'area')).toBe(false);
                expect(Object.prototype.hasOwnProperty.call(set, 'address')).toBe(false);
                expect(set.name).toBe('Renamed');
            });

            it('allows empty strings on area and address (treated as the trimmed value, not null)', async () => {
                await contactsService.updateContact({
                    id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    update: { area: '   ', address: '' },
                });

                expect(contactsRepository.updateById).toHaveBeenCalledWith(
                    CONTACT_ID,
                    { $set: { area: '', address: '' } },
                    expect.any(Object)
                );
            });
        });
    });

    describe('deleteContact', () => {
        it('soft-deletes the contact', async () => {
            contactsRepository.findById.mockResolvedValue({
                _id: CONTACT_ID,
                account_id: ACCOUNT_A,
                is_deleted: false,
            });

            await contactsService.deleteContact({ id: CONTACT_ID, account_id: ACCOUNT_A });

            expect(contactsRepository.updateById).toHaveBeenCalledWith(
                CONTACT_ID,
                { is_deleted: true },
                expect.any(Object)
            );
        });

        it('rejects when contact belongs to a different account', async () => {
            contactsRepository.findById.mockResolvedValue({
                _id: CONTACT_ID,
                account_id: ACCOUNT_B,
                is_deleted: false,
            });

            await expect(
                contactsService.deleteContact({ id: CONTACT_ID, account_id: ACCOUNT_A })
            ).rejects.toThrow('contact_not_found');
        });
    });

    describe('linkVerifiedUserToContactsByPhone', () => {
        it('links unlinked contacts whose phone matches the verified user (no separate normalized field)', async () => {
            contactsRepository.linkUnlinkedContactsByPhone.mockResolvedValue({
                matchedCount: 3,
                modifiedCount: 2,
            });

            const result = await contactsService.linkVerifiedUserToContactsByPhone({
                _id: USER_ID,
                phone_number: NORMALIZED_PHONE,
            });

            expect(contactsRepository.linkUnlinkedContactsByPhone).toHaveBeenCalledWith({
                phone_number: NORMALIZED_PHONE,
                user_id: USER_ID,
            });
            expect(result).toEqual({ matched_count: 3, modified_count: 2 });
        });

        it('re-normalizes the user phone defensively before issuing the update', async () => {
            contactsRepository.linkUnlinkedContactsByPhone.mockResolvedValue({
                matchedCount: 0,
                modifiedCount: 0,
            });

            await contactsService.linkVerifiedUserToContactsByPhone({
                _id: USER_ID,
                phone_number: RAW_PHONE_LOCAL,
            });

            expect(contactsRepository.linkUnlinkedContactsByPhone).toHaveBeenCalledWith({
                phone_number: NORMALIZED_PHONE,
                user_id: USER_ID,
            });
        });

        it('is a no-op when user has no usable phone', async () => {
            const result = await contactsService.linkVerifiedUserToContactsByPhone({ _id: USER_ID });

            expect(contactsRepository.linkUnlinkedContactsByPhone).not.toHaveBeenCalled();
            expect(result).toEqual({ matched_count: 0, modified_count: 0 });
        });

        it('is a no-op when user phone cannot be normalized/validated', async () => {
            const result = await contactsService.linkVerifiedUserToContactsByPhone({
                _id: USER_ID,
                phone_number: '12345',
            });

            expect(contactsRepository.linkUnlinkedContactsByPhone).not.toHaveBeenCalled();
            expect(result).toEqual({ matched_count: 0, modified_count: 0 });
        });
    });

    describe('resolveShipmentContact', () => {
        it('reuses an existing active contact and updates the name when submitted name differs', async () => {
            contactsRepository.findByAccountAndPhone.mockResolvedValue({
                _id: CONTACT_ID,
                account_id: ACCOUNT_A,
                phone_number: NORMALIZED_PHONE,
                is_deleted: false,
                name: 'Old Name',
            });

            const result = await contactsService.resolveShipmentContact({
                account_id: ACCOUNT_A,
                contact_id: null,
                name: 'New Name',
                phone_number: NORMALIZED_PHONE,
            });

            expect(result).toEqual({ contact_id: CONTACT_ID });
            expect(contactsRepository.updateById).toHaveBeenCalledWith(
                CONTACT_ID,
                { name: 'New Name' },
                expect.any(Object)
            );
            expect(contactsRepository.createContact).not.toHaveBeenCalled();
        });

        it('restores a soft-deleted contact when one exists for the same account/phone', async () => {
            contactsRepository.findByAccountAndPhone.mockResolvedValue({
                _id: CONTACT_ID,
                account_id: ACCOUNT_A,
                phone_number: NORMALIZED_PHONE,
                is_deleted: true,
                name: 'Old',
            });

            await contactsService.resolveShipmentContact({
                account_id: ACCOUNT_A,
                contact_id: null,
                name: 'New Name',
                phone_number: NORMALIZED_PHONE,
            });

            expect(contactsRepository.updateById).toHaveBeenCalledWith(
                CONTACT_ID,
                expect.objectContaining({
                    $set: expect.objectContaining({
                        is_deleted: false,
                        name: 'New Name',
                        phone_number: NORMALIZED_PHONE,
                    }),
                }),
                expect.any(Object)
            );
        });

        it('creates a new contact when none exists', async () => {
            contactsRepository.findByAccountAndPhone.mockResolvedValue(null);

            await contactsService.resolveShipmentContact({
                account_id: ACCOUNT_A,
                contact_id: null,
                name: 'Brand New',
                phone_number: NORMALIZED_PHONE,
            });

            expect(contactsRepository.createContact).toHaveBeenCalledWith(
                expect.objectContaining({
                    account_id: ACCOUNT_A,
                    name: 'Brand New',
                    phone_number: NORMALIZED_PHONE,
                    is_deleted: false,
                }),
                expect.any(Object)
            );
        });

        it('accepts an explicit contact ID when phone matches and updates name when changed', async () => {
            contactsRepository.findById.mockResolvedValue({
                _id: CONTACT_ID,
                account_id: ACCOUNT_A,
                phone_number: NORMALIZED_PHONE,
                is_deleted: false,
                name: 'Old Name',
            });

            await contactsService.resolveShipmentContact({
                account_id: ACCOUNT_A,
                contact_id: CONTACT_ID,
                name: 'Changed Name',
                phone_number: NORMALIZED_PHONE,
            });

            expect(contactsRepository.updateById).toHaveBeenCalledWith(
                CONTACT_ID,
                { name: 'Changed Name' },
                expect.any(Object)
            );
        });

        it('rejects when explicit contact phone does not match submitted phone', async () => {
            contactsRepository.findById.mockResolvedValue({
                _id: CONTACT_ID,
                account_id: ACCOUNT_A,
                phone_number: '+963990000000',
                is_deleted: false,
                name: 'Existing',
            });

            await expect(
                contactsService.resolveShipmentContact({
                    account_id: ACCOUNT_A,
                    contact_id: CONTACT_ID,
                    name: 'Existing',
                    phone_number: NORMALIZED_PHONE,
                })
            ).rejects.toThrow('contact_phone_mismatch');
            expect(contactsRepository.updateById).not.toHaveBeenCalled();
        });

        it('rejects when explicit contact belongs to a different account', async () => {
            contactsRepository.findById.mockResolvedValue({
                _id: CONTACT_ID,
                account_id: ACCOUNT_B,
                phone_number: NORMALIZED_PHONE,
                is_deleted: false,
                name: 'Existing',
            });

            await expect(
                contactsService.resolveShipmentContact({
                    account_id: ACCOUNT_A,
                    contact_id: CONTACT_ID,
                    name: 'Existing',
                    phone_number: NORMALIZED_PHONE,
                })
            ).rejects.toThrow('contact_not_found');
        });

        it('rejects when explicit contact is soft-deleted', async () => {
            contactsRepository.findById.mockResolvedValue({
                _id: CONTACT_ID,
                account_id: ACCOUNT_A,
                phone_number: NORMALIZED_PHONE,
                is_deleted: true,
                name: 'Existing',
            });

            await expect(
                contactsService.resolveShipmentContact({
                    account_id: ACCOUNT_A,
                    contact_id: CONTACT_ID,
                    name: 'Existing',
                    phone_number: NORMALIZED_PHONE,
                })
            ).rejects.toThrow('contact_not_found');
        });

        describe('external_id during resolve', () => {
            it('does NOT silently backfill external_id onto a reused active contact whose stored external_id is empty (fails explicitly)', async () => {
                contactsRepository.findByAccountAndPhone.mockResolvedValue({
                    _id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    phone_number: NORMALIZED_PHONE,
                    is_deleted: false,
                    name: 'Existing Name',
                    // no stored external_id
                });

                await expect(
                    contactsService.resolveShipmentContact({
                        account_id: ACCOUNT_A,
                        name: 'Existing Name',
                        phone_number: NORMALIZED_PHONE,
                        external_id: 'ext-001',
                    })
                ).rejects.toThrow('contact_external_id_not_set_on_contact');

                // Active reuse path must update the contact's name only — no
                // shipment-driven write of external_id ever.
                const writes = contactsRepository.updateById.mock.calls;
                const externalIdWrite = writes.find(([, update]) => {
                    const set = (update && update.$set) || update || {};
                    return Object.prototype.hasOwnProperty.call(set, 'external_id');
                });
                expect(externalIdWrite).toBeUndefined();
            });

            it('rejects when external_id and phone resolve to different active contacts in the same account', async () => {
                contactsRepository.findByAccountAndPhone.mockResolvedValue({
                    _id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    phone_number: NORMALIZED_PHONE,
                    is_deleted: false,
                });
                contactsRepository.findByAccountAndExternalId.mockResolvedValue({
                    _id: OTHER_CONTACT_ID,
                    account_id: ACCOUNT_A,
                    phone_number: '+963990000000',
                    external_id: 'ext-001',
                    is_deleted: false,
                });

                await expect(
                    contactsService.resolveShipmentContact({
                        account_id: ACCOUNT_A,
                        name: 'X',
                        phone_number: NORMALIZED_PHONE,
                        external_id: 'ext-001',
                    })
                ).rejects.toThrow('contact_external_id_phone_conflict');
                expect(contactsRepository.createContact).not.toHaveBeenCalled();
            });

            it('rejects when external_id resolves to a contact but phone does not match it', async () => {
                contactsRepository.findByAccountAndPhone.mockResolvedValue(null);
                contactsRepository.findByAccountAndExternalId.mockResolvedValue({
                    _id: OTHER_CONTACT_ID,
                    account_id: ACCOUNT_A,
                    phone_number: '+963990000000',
                    external_id: 'ext-001',
                });

                await expect(
                    contactsService.resolveShipmentContact({
                        account_id: ACCOUNT_A,
                        name: 'X',
                        phone_number: NORMALIZED_PHONE,
                        external_id: 'ext-001',
                    })
                ).rejects.toThrow('contact_external_id_phone_conflict');
            });

            it('rejects when reused contact has a different stored external_id than submitted', async () => {
                contactsRepository.findByAccountAndPhone.mockResolvedValue({
                    _id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    phone_number: NORMALIZED_PHONE,
                    external_id: 'ext-OLD',
                    is_deleted: false,
                });
                contactsRepository.findByAccountAndExternalId.mockResolvedValue(null);

                await expect(
                    contactsService.resolveShipmentContact({
                        account_id: ACCOUNT_A,
                        name: 'X',
                        phone_number: NORMALIZED_PHONE,
                        external_id: 'ext-NEW',
                    })
                ).rejects.toThrow('contact_external_id_mismatch');
            });

            it('rejects when explicit contact_id has a different stored external_id than submitted', async () => {
                contactsRepository.findById.mockResolvedValue({
                    _id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    phone_number: NORMALIZED_PHONE,
                    external_id: 'ext-OLD',
                    is_deleted: false,
                    name: 'X',
                });

                await expect(
                    contactsService.resolveShipmentContact({
                        account_id: ACCOUNT_A,
                        contact_id: CONTACT_ID,
                        name: 'X',
                        phone_number: NORMALIZED_PHONE,
                        external_id: 'ext-NEW',
                    })
                ).rejects.toThrow('contact_external_id_mismatch');
            });
        });

        describe('restore from soft-deleted', () => {
            it('unsets stale external_id when restoring and no external_id is submitted', async () => {
                contactsRepository.findByAccountAndPhone.mockResolvedValue({
                    _id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    phone_number: NORMALIZED_PHONE,
                    external_id: 'ext-STALE',
                    is_deleted: true,
                    name: 'Old',
                });

                await contactsService.resolveShipmentContact({
                    account_id: ACCOUNT_A,
                    name: 'New Name',
                    phone_number: NORMALIZED_PHONE,
                });

                expect(contactsRepository.updateById).toHaveBeenCalledWith(
                    CONTACT_ID,
                    expect.objectContaining({
                        $set: expect.objectContaining({
                            is_deleted: false,
                            name: 'New Name',
                            phone_number: NORMALIZED_PHONE,
                        }),
                        $unset: expect.objectContaining({ external_id: '' }),
                    }),
                    expect.any(Object)
                );
            });

            it('still enforces external_id_phone_conflict when restoring with a submitted external_id that points elsewhere', async () => {
                contactsRepository.findByAccountAndPhone.mockResolvedValue({
                    _id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    phone_number: NORMALIZED_PHONE,
                    external_id: 'ext-OLD',
                    is_deleted: true,
                    name: 'Old',
                });
                contactsRepository.findByAccountAndExternalId.mockResolvedValue({
                    _id: OTHER_CONTACT_ID,
                    account_id: ACCOUNT_A,
                    phone_number: '+963990000000',
                    external_id: 'ext-NEW',
                    is_deleted: false,
                });

                await expect(
                    contactsService.resolveShipmentContact({
                        account_id: ACCOUNT_A,
                        name: 'X',
                        phone_number: NORMALIZED_PHONE,
                        external_id: 'ext-NEW',
                    })
                ).rejects.toThrow('contact_external_id_phone_conflict');
                expect(contactsRepository.updateById).not.toHaveBeenCalled();
            });
        });

        describe('transaction safety', () => {
            it('does NOT re-read the contacts collection on the same session after an E11000 from createContact (translates via keyPattern only)', async () => {
                const session = { id: 'tx-1' };
                contactsRepository.findByAccountAndPhone.mockResolvedValue(null);
                contactsRepository.createContact.mockRejectedValue(
                    Object.assign(new Error('dup'), {
                        code: 11000,
                        keyPattern: { account_id: 1, phone_number: 1 },
                    })
                );

                await expect(
                    contactsService.resolveShipmentContact(
                        {
                            account_id: ACCOUNT_A,
                            name: 'X',
                            phone_number: NORMALIZED_PHONE,
                        },
                        { session }
                    )
                ).rejects.toThrow('contact_duplicate_phone');

                // Pre-create lookups: phone (always) — that's it. The post-
                // E11000 reread that the previous implementation did is gone.
                expect(contactsRepository.findByAccountAndPhone).toHaveBeenCalledTimes(1);
            });

            it('translates an E11000 with keyPattern.external_id to contact_duplicate_external_id', async () => {
                contactsRepository.findByAccountAndPhone.mockResolvedValue(null);
                contactsRepository.findByAccountAndExternalId.mockResolvedValue(null);
                contactsRepository.createContact.mockRejectedValue(
                    Object.assign(new Error('dup'), {
                        code: 11000,
                        keyPattern: { account_id: 1, external_id: 1 },
                    })
                );

                await expect(
                    contactsService.resolveShipmentContact({
                        account_id: ACCOUNT_A,
                        name: 'X',
                        phone_number: NORMALIZED_PHONE,
                        external_id: 'ext-001',
                    })
                ).rejects.toThrow('contact_duplicate_external_id');
            });

            it('forwards options.session into the user lookup for linked_user_id', async () => {
                const session = { id: 'tx-1' };
                contactsRepository.findByAccountAndPhone.mockResolvedValue(null);

                await contactsService.resolveShipmentContact(
                    {
                        account_id: ACCOUNT_A,
                        name: 'X',
                        phone_number: NORMALIZED_PHONE,
                    },
                    { session }
                );

                expect(usersRepository.findByPhoneNumber).toHaveBeenCalledWith(
                    NORMALIZED_PHONE,
                    expect.objectContaining({ session })
                );
            });
        });
    });

    // SHA-12 — narrow address-memory refresh helper. Used by the
    // shipments-create flow after the strict logistics recipient
    // resolver succeeds, to write back the to-address city/area/address
    // onto the resolved recipient contact for the next autoload.
    describe('refreshContactAddressMemory', () => {
        beforeEach(() => {
            mockActiveCity(CITY_ID);
        });

        it('rejects a missing contact id with contact_not_found', async () => {
            await expect(
                contactsService.refreshContactAddressMemory({
                    id: null,
                    account_id: ACCOUNT_A,
                    city_id: CITY_ID,
                    area: 'Mezzeh',
                })
            ).rejects.toThrow('contact_not_found');
        });

        it('rejects a missing account id with contact_account_required', async () => {
            await expect(
                contactsService.refreshContactAddressMemory({
                    id: CONTACT_ID,
                    account_id: null,
                    city_id: CITY_ID,
                    area: 'Mezzeh',
                })
            ).rejects.toThrow('contact_account_required');
        });

        it('writes city_id, area, and address scoped by id+account_id with the caller session', async () => {
            const session = { id: 'tx-1' };
            await contactsService.refreshContactAddressMemory(
                {
                    id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    city_id: CITY_ID,
                    area: 'Mezzeh',
                    address: '5 Some Street',
                },
                { session }
            );

            expect(contactsRepository.updateByIdAndAccountId).toHaveBeenCalledTimes(1);
            const [id, account_id, update, options] = contactsRepository
                .updateByIdAndAccountId.mock.calls[0];
            expect(String(id)).toBe(String(CONTACT_ID));
            expect(String(account_id)).toBe(String(ACCOUNT_A));
            expect(update).toEqual({
                $set: { city_id: CITY_ID, area: 'Mezzeh', address: '5 Some Street' },
            });
            expect(options).toEqual({ session });
        });

        it('skips fields omitted from the payload', async () => {
            await contactsService.refreshContactAddressMemory({
                id: CONTACT_ID,
                account_id: ACCOUNT_A,
                city_id: CITY_ID,
                area: 'Mezzeh',
                // address omitted
            });

            const [, , update] = contactsRepository.updateByIdAndAccountId.mock.calls[0];
            expect(update.$set).toEqual({ city_id: CITY_ID, area: 'Mezzeh' });
            expect(update.$set).not.toHaveProperty('address');
        });

        it('rejects an inactive / non-city / unknown city_id with contact_city_id_invalid', async () => {
            destinationsRepository.findById.mockResolvedValue(null);
            await expect(
                contactsService.refreshContactAddressMemory({
                    id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    city_id: OTHER_CITY_ID,
                    area: 'Mezzeh',
                })
            ).rejects.toThrow('contact_city_id_invalid');
            expect(contactsRepository.updateByIdAndAccountId).not.toHaveBeenCalled();
        });

        it('returns null and does NOT write when no fields are supplied', async () => {
            const result = await contactsService.refreshContactAddressMemory({
                id: CONTACT_ID,
                account_id: ACCOUNT_A,
            });

            expect(result).toBeNull();
            expect(contactsRepository.updateByIdAndAccountId).not.toHaveBeenCalled();
        });

        it('throws contact_not_found when the id+account combination does not match a contact', async () => {
            contactsRepository.updateByIdAndAccountId.mockResolvedValue(null);
            await expect(
                contactsService.refreshContactAddressMemory({
                    id: CONTACT_ID,
                    account_id: ACCOUNT_B,
                    city_id: CITY_ID,
                    area: 'Mezzeh',
                })
            ).rejects.toThrow('contact_not_found');
        });

        it('fails closed for a soft-deleted same-account contact (no restore, no update)', async () => {
            // The repository write enforces `is_deleted: false` in its
            // filter; the helper translates the resulting `null` to
            // `contact_not_found`. Verify that the repository write was
            // attempted and that its filter would have excluded the
            // soft-deleted row, and that no fallback write path mutated
            // the contact.
            contactsRepository.updateByIdAndAccountId.mockImplementation(
                async (id, account_id) => {
                    // Simulate the repository's active-only filter:
                    // anything keyed against a soft-deleted row matches
                    // nothing and returns null.
                    if (String(id) === String(CONTACT_ID)
                        && String(account_id) === String(ACCOUNT_A)) {
                        return null;
                    }
                    return null;
                }
            );

            await expect(
                contactsService.refreshContactAddressMemory({
                    id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    city_id: CITY_ID,
                    area: 'Mezzeh',
                    address: '5 Some Street',
                })
            ).rejects.toThrow('contact_not_found');

            // The write was attempted exactly once (no retry, no
            // restore path, no fallback through updateById).
            expect(contactsRepository.updateByIdAndAccountId).toHaveBeenCalledTimes(1);
            expect(contactsRepository.updateById).not.toHaveBeenCalled();
        });
    });

    // Soft-deleted protection is enforced at the repository write
    // filter (`updateByIdAndAccountId` includes `is_deleted: false`).
    // This block exercises the filter shape directly to prove deleted
    // rows are not silently mutated or restored.
    describe('updateByIdAndAccountId active-only filter', () => {
        const ContactsModel = require('../src/modules/contacts/contacts.model');
        const contactsRepositoryReal = jest.requireActual(
            '../src/modules/contacts/contacts.repository'
        );

        it('passes is_deleted: false to findOneAndUpdate so soft-deleted rows are excluded', async () => {
            const findOneAndUpdateSpy = jest
                .spyOn(ContactsModel, 'findOneAndUpdate')
                .mockResolvedValue(null);

            await contactsRepositoryReal.updateByIdAndAccountId(
                CONTACT_ID,
                ACCOUNT_A,
                { $set: { area: 'Mezzeh' } },
                {}
            );

            expect(findOneAndUpdateSpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    _id: CONTACT_ID,
                    account_id: ACCOUNT_A,
                    is_deleted: false,
                }),
                { $set: { area: 'Mezzeh' } },
                expect.any(Object)
            );

            findOneAndUpdateSpy.mockRestore();
        });
    });
});
