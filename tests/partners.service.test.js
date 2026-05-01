jest.mock('../src/modules/partners/partners.repository', () => ({
    createPartner: jest.fn(),
    findById: jest.fn(),
    findByAccountAndPhone: jest.fn(),
    findActiveByAccount: jest.fn(),
    updateById: jest.fn(),
}));

jest.mock('../src/modules/accounts/accounts.repository', () => ({
    findById: jest.fn(),
}));

const partnersService = require('../src/modules/partners/partners.service');
const partnersRepository = require('../src/modules/partners/partners.repository');
const accountsRepository = require('../src/modules/accounts/accounts.repository');

const ACCOUNT_A = '507f1f77bcf86cd799439001';
const ACCOUNT_B = '507f1f77bcf86cd799439002';
const PARTNER_ID = '507f1f77bcf86cd799439010';
const OTHER_PARTNER_ID = '507f1f77bcf86cd799439011';
const USER_ID = '507f1f77bcf86cd799439020';
const CITY_ID = '507f1f77bcf86cd799439030';
const LINKED_ACCOUNT_ID = '507f1f77bcf86cd799439040';

const NORMALIZED_PHONE = '+963991234567';
const RAW_PHONE_LOCAL = '0991234567';
const NORMALIZED_PHONE_2 = '+963991111111';

describe('partners.service', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        partnersRepository.findByAccountAndPhone.mockResolvedValue(null);
        partnersRepository.createPartner.mockImplementation(async (data) => ({
            _id: PARTNER_ID,
            ...data,
        }));
        partnersRepository.updateById.mockImplementation(async (id, update) => ({
            _id: id,
            ...((update && update.$set) || update),
        }));
        partnersRepository.findActiveByAccount.mockResolvedValue([]);
        partnersRepository.findById.mockResolvedValue(null);
        accountsRepository.findById.mockResolvedValue({ _id: LINKED_ACCOUNT_ID, is_active: true });
    });

    describe('createPartner', () => {
        it('creates a partner without phone_number when none is provided', async () => {
            await partnersService.createPartner({
                account_id: ACCOUNT_A,
                name: 'Acme',
                created_by: USER_ID,
            });

            expect(partnersRepository.createPartner).toHaveBeenCalledTimes(1);
            const data = partnersRepository.createPartner.mock.calls[0][0];
            expect(Object.prototype.hasOwnProperty.call(data, 'phone_number')).toBe(false);
            expect(data).toEqual(expect.objectContaining({
                account_id: ACCOUNT_A,
                name: 'Acme',
                created_by: USER_ID,
                is_active: true,
                is_deleted: false,
            }));
        });

        it('normalizes phone_number and persists only the normalized value', async () => {
            await partnersService.createPartner({
                account_id: ACCOUNT_A,
                name: 'Acme',
                phone_number: RAW_PHONE_LOCAL,
                created_by: USER_ID,
            });

            const data = partnersRepository.createPartner.mock.calls[0][0];
            expect(data.phone_number).toBe(NORMALIZED_PHONE);
            // never persists the raw value, never persists a normalized_phone_number companion
            expect(data.normalized_phone_number).toBeUndefined();
            expect(Object.values(data)).not.toContain(RAW_PHONE_LOCAL);
        });

        it('rejects invalid phone_number', async () => {
            await expect(
                partnersService.createPartner({
                    account_id: ACCOUNT_A,
                    name: 'Acme',
                    phone_number: '12345',
                    created_by: USER_ID,
                })
            ).rejects.toThrow('partner_phone_invalid');
        });

        it('rejects whitespace-only phone_number with partner_phone_invalid (service does not silently treat as no phone)', async () => {
            await expect(
                partnersService.createPartner({
                    account_id: ACCOUNT_A,
                    name: 'Acme',
                    phone_number: '   ',
                    created_by: USER_ID,
                })
            ).rejects.toThrow('partner_phone_invalid');

            expect(partnersRepository.createPartner).not.toHaveBeenCalled();
            expect(partnersRepository.findByAccountAndPhone).not.toHaveBeenCalled();
        });

        it('creates a partner without phone_number when phone_number is explicitly null', async () => {
            await partnersService.createPartner({
                account_id: ACCOUNT_A,
                name: 'Acme',
                phone_number: null,
                created_by: USER_ID,
            });

            expect(partnersRepository.createPartner).toHaveBeenCalledTimes(1);
            const data = partnersRepository.createPartner.mock.calls[0][0];
            expect(Object.prototype.hasOwnProperty.call(data, 'phone_number')).toBe(false);
            // Pre-create lookup must be skipped when there is no phone to check.
            expect(partnersRepository.findByAccountAndPhone).not.toHaveBeenCalled();
        });

        it('rejects when an active partner already exists for the same account+phone', async () => {
            partnersRepository.findByAccountAndPhone.mockResolvedValue({
                _id: PARTNER_ID,
                account_id: ACCOUNT_A,
                phone_number: NORMALIZED_PHONE,
                is_deleted: false,
            });

            await expect(
                partnersService.createPartner({
                    account_id: ACCOUNT_A,
                    name: 'Acme',
                    phone_number: RAW_PHONE_LOCAL,
                    created_by: USER_ID,
                })
            ).rejects.toThrow('partner_duplicate_phone');

            expect(partnersRepository.createPartner).not.toHaveBeenCalled();
        });

        it('restores a soft-deleted partner when one exists for the same account+normalized phone', async () => {
            partnersRepository.findByAccountAndPhone.mockResolvedValue({
                _id: PARTNER_ID,
                account_id: ACCOUNT_A,
                phone_number: NORMALIZED_PHONE,
                is_deleted: true,
                is_active: false,
                name: 'Old Name',
                created_by: 'OTHER_USER',
            });

            await partnersService.createPartner({
                account_id: ACCOUNT_A,
                name: 'New Name',
                phone_number: RAW_PHONE_LOCAL,
                created_by: USER_ID,
            });

            expect(partnersRepository.createPartner).not.toHaveBeenCalled();
            const [restoredId, restoreUpdate] = partnersRepository.updateById.mock.calls[0];
            expect(restoredId).toBe(PARTNER_ID);
            expect(restoreUpdate.$set).toEqual(expect.objectContaining({
                name: 'New Name',
                phone_number: NORMALIZED_PHONE,
                is_deleted: false,
                is_active: true,
            }));
            // Never overwrite created_by during restore.
            expect(Object.prototype.hasOwnProperty.call(restoreUpdate.$set, 'created_by')).toBe(false);
            // Never reassign account_id during restore.
            expect(Object.prototype.hasOwnProperty.call(restoreUpdate.$set, 'account_id')).toBe(false);
        });

        it('does not restore by name (only by account_id + normalized phone)', async () => {
            // Even if a soft-deleted partner exists with matching name but no phone match,
            // service must NOT restore it — phone is the only restoration anchor.
            partnersRepository.findByAccountAndPhone.mockResolvedValue(null);

            await partnersService.createPartner({
                account_id: ACCOUNT_A,
                name: 'Existing Name',
                created_by: USER_ID,
            });

            expect(partnersRepository.createPartner).toHaveBeenCalledTimes(1);
            expect(partnersRepository.updateById).not.toHaveBeenCalled();
        });

        it('maps a duplicate-key E11000 on phone_number index to partner_duplicate_phone', async () => {
            partnersRepository.createPartner.mockRejectedValueOnce(
                Object.assign(new Error('dup'), {
                    code: 11000,
                    keyPattern: { account_id: 1, phone_number: 1 },
                })
            );

            await expect(
                partnersService.createPartner({
                    account_id: ACCOUNT_A,
                    name: 'Acme',
                    phone_number: RAW_PHONE_LOCAL,
                    created_by: USER_ID,
                })
            ).rejects.toThrow('partner_duplicate_phone');
        });

        it('rejects when name is missing', async () => {
            await expect(
                partnersService.createPartner({
                    account_id: ACCOUNT_A,
                    created_by: USER_ID,
                })
            ).rejects.toThrow('partner_name_required');
        });
    });

    describe('listPartners', () => {
        it('defaults to is_deleted false and is_active true (passes include_inactive=false)', async () => {
            await partnersService.listPartners({ account_id: ACCOUNT_A });

            expect(partnersRepository.findActiveByAccount).toHaveBeenCalledWith(
                expect.objectContaining({
                    account_id: ACCOUNT_A,
                    include_inactive: false,
                }),
                expect.any(Object)
            );
        });

        it('with include_inactive=true forwards include_inactive (still excludes is_deleted true)', async () => {
            await partnersService.listPartners({
                account_id: ACCOUNT_A,
                include_inactive: true,
            });

            expect(partnersRepository.findActiveByAccount).toHaveBeenCalledWith(
                expect.objectContaining({
                    account_id: ACCOUNT_A,
                    include_inactive: true,
                }),
                expect.any(Object)
            );
        });

        it('normalizes phone query before forwarding', async () => {
            await partnersService.listPartners({
                account_id: ACCOUNT_A,
                phone: RAW_PHONE_LOCAL,
            });

            expect(partnersRepository.findActiveByAccount).toHaveBeenCalledWith(
                expect.objectContaining({
                    phone_number: NORMALIZED_PHONE,
                }),
                expect.any(Object)
            );
        });

        it('forwards trimmed name', async () => {
            await partnersService.listPartners({
                account_id: ACCOUNT_A,
                name: '  Acme  ',
            });

            expect(partnersRepository.findActiveByAccount).toHaveBeenCalledWith(
                expect.objectContaining({ name: 'Acme' }),
                expect.any(Object)
            );
        });

        it('forwards city_id', async () => {
            await partnersService.listPartners({
                account_id: ACCOUNT_A,
                city_id: CITY_ID,
            });

            expect(partnersRepository.findActiveByAccount).toHaveBeenCalledWith(
                expect.objectContaining({ city_id: CITY_ID }),
                expect.any(Object)
            );
        });

        it('forwards linked_account_id', async () => {
            await partnersService.listPartners({
                account_id: ACCOUNT_A,
                linked_account_id: LINKED_ACCOUNT_ID,
            });

            expect(partnersRepository.findActiveByAccount).toHaveBeenCalledWith(
                expect.objectContaining({ linked_account_id: LINKED_ACCOUNT_ID }),
                expect.any(Object)
            );
        });
    });

    describe('updatePartner', () => {
        beforeEach(() => {
            partnersRepository.findById.mockResolvedValue({
                _id: PARTNER_ID,
                account_id: ACCOUNT_A,
                name: 'Old',
                phone_number: NORMALIZED_PHONE,
                is_deleted: false,
                is_active: true,
            });
        });

        it('updates name', async () => {
            await partnersService.updatePartner({
                id: PARTNER_ID,
                account_id: ACCOUNT_A,
                update: { name: 'New' },
            });

            expect(partnersRepository.updateById).toHaveBeenCalledWith(
                PARTNER_ID,
                expect.objectContaining({ $set: expect.objectContaining({ name: 'New' }) }),
                expect.any(Object)
            );
        });

        it('sets phone_number as normalized only', async () => {
            partnersRepository.findByAccountAndPhone.mockResolvedValue(null);

            await partnersService.updatePartner({
                id: PARTNER_ID,
                account_id: ACCOUNT_A,
                update: { phone_number: '0991111111' },
            });

            const call = partnersRepository.updateById.mock.calls[0];
            expect(call[1].$set.phone_number).toBe(NORMALIZED_PHONE_2);
        });

        it('never persists raw/unformatted phone values on update', async () => {
            partnersRepository.findByAccountAndPhone.mockResolvedValue(null);

            await partnersService.updatePartner({
                id: PARTNER_ID,
                account_id: ACCOUNT_A,
                update: { phone_number: '0991111111' },
            });

            const update = partnersRepository.updateById.mock.calls[0][1];
            expect(JSON.stringify(update)).not.toContain('0991111111');
        });

        it('clears phone_number when null', async () => {
            await partnersService.updatePartner({
                id: PARTNER_ID,
                account_id: ACCOUNT_A,
                update: { phone_number: null },
            });

            expect(partnersRepository.updateById).toHaveBeenCalledWith(
                PARTNER_ID,
                expect.objectContaining({ $unset: { phone_number: '' } }),
                expect.any(Object)
            );
        });

        it('rejects duplicate phone_number in same account', async () => {
            partnersRepository.findByAccountAndPhone.mockResolvedValue({
                _id: OTHER_PARTNER_ID,
                account_id: ACCOUNT_A,
                phone_number: NORMALIZED_PHONE_2,
                is_deleted: false,
            });

            await expect(
                partnersService.updatePartner({
                    id: PARTNER_ID,
                    account_id: ACCOUNT_A,
                    update: { phone_number: '0991111111' },
                })
            ).rejects.toThrow('partner_duplicate_phone');
        });

        it('sets city_id without existence lookup', async () => {
            await partnersService.updatePartner({
                id: PARTNER_ID,
                account_id: ACCOUNT_A,
                update: { city_id: CITY_ID },
            });

            expect(partnersRepository.updateById).toHaveBeenCalledWith(
                PARTNER_ID,
                expect.objectContaining({ $set: expect.objectContaining({ city_id: CITY_ID }) }),
                expect.any(Object)
            );
        });

        it('clears city_id with null', async () => {
            partnersRepository.findById.mockResolvedValue({
                _id: PARTNER_ID,
                account_id: ACCOUNT_A,
                name: 'Old',
                phone_number: NORMALIZED_PHONE,
                city_id: CITY_ID,
                is_deleted: false,
                is_active: true,
            });

            await partnersService.updatePartner({
                id: PARTNER_ID,
                account_id: ACCOUNT_A,
                update: { city_id: null },
            });

            expect(partnersRepository.updateById).toHaveBeenCalledWith(
                PARTNER_ID,
                expect.objectContaining({ $set: expect.objectContaining({ city_id: null }) }),
                expect.any(Object)
            );
        });

        it('sets linked_account_id after account existence validation', async () => {
            await partnersService.updatePartner({
                id: PARTNER_ID,
                account_id: ACCOUNT_A,
                update: { linked_account_id: LINKED_ACCOUNT_ID },
            });

            expect(accountsRepository.findById).toHaveBeenCalledWith(LINKED_ACCOUNT_ID);
            expect(partnersRepository.updateById).toHaveBeenCalledWith(
                PARTNER_ID,
                expect.objectContaining({ $set: expect.objectContaining({ linked_account_id: LINKED_ACCOUNT_ID }) }),
                expect.any(Object)
            );
        });

        it('rejects with partner_linked_account_invalid when linked account does not exist', async () => {
            accountsRepository.findById.mockResolvedValue(null);

            await expect(
                partnersService.updatePartner({
                    id: PARTNER_ID,
                    account_id: ACCOUNT_A,
                    update: { linked_account_id: LINKED_ACCOUNT_ID },
                })
            ).rejects.toThrow('partner_linked_account_invalid');
            expect(partnersRepository.updateById).not.toHaveBeenCalled();
        });

        it('clears linked_account_id with null', async () => {
            partnersRepository.findById.mockResolvedValue({
                _id: PARTNER_ID,
                account_id: ACCOUNT_A,
                name: 'Old',
                phone_number: NORMALIZED_PHONE,
                linked_account_id: LINKED_ACCOUNT_ID,
                is_deleted: false,
                is_active: true,
            });

            await partnersService.updatePartner({
                id: PARTNER_ID,
                account_id: ACCOUNT_A,
                update: { linked_account_id: null },
            });

            expect(partnersRepository.updateById).toHaveBeenCalledWith(
                PARTNER_ID,
                expect.objectContaining({ $set: expect.objectContaining({ linked_account_id: null }) }),
                expect.any(Object)
            );
        });

        it('sets is_active', async () => {
            await partnersService.updatePartner({
                id: PARTNER_ID,
                account_id: ACCOUNT_A,
                update: { is_active: false },
            });

            expect(partnersRepository.updateById).toHaveBeenCalledWith(
                PARTNER_ID,
                expect.objectContaining({ $set: expect.objectContaining({ is_active: false }) }),
                expect.any(Object)
            );
        });

        it('returns existing when no effective update exists', async () => {
            const existing = {
                _id: PARTNER_ID,
                account_id: ACCOUNT_A,
                name: 'Same',
                phone_number: NORMALIZED_PHONE,
                is_deleted: false,
                is_active: true,
            };
            partnersRepository.findById.mockResolvedValue(existing);

            const result = await partnersService.updatePartner({
                id: PARTNER_ID,
                account_id: ACCOUNT_A,
                update: { name: 'Same' },
            });

            expect(result).toBe(existing);
            expect(partnersRepository.updateById).not.toHaveBeenCalled();
        });

        it('returns partner_not_found when partner is in a different account', async () => {
            partnersRepository.findById.mockResolvedValue({
                _id: PARTNER_ID,
                account_id: ACCOUNT_B,
                name: 'X',
                phone_number: NORMALIZED_PHONE,
                is_deleted: false,
                is_active: true,
            });

            await expect(
                partnersService.updatePartner({
                    id: PARTNER_ID,
                    account_id: ACCOUNT_A,
                    update: { name: 'New' },
                })
            ).rejects.toThrow('partner_not_found');
        });
    });

    describe('deletePartner', () => {
        it('soft-deletes the partner', async () => {
            partnersRepository.findById.mockResolvedValue({
                _id: PARTNER_ID,
                account_id: ACCOUNT_A,
                is_deleted: false,
                is_active: true,
            });

            await partnersService.deletePartner({ id: PARTNER_ID, account_id: ACCOUNT_A });

            expect(partnersRepository.updateById).toHaveBeenCalledWith(
                PARTNER_ID,
                { is_deleted: true },
                expect.any(Object)
            );
        });

        it('returns partner_not_found when partner is in a different account', async () => {
            partnersRepository.findById.mockResolvedValue({
                _id: PARTNER_ID,
                account_id: ACCOUNT_B,
                is_deleted: false,
                is_active: true,
            });

            await expect(
                partnersService.deletePartner({ id: PARTNER_ID, account_id: ACCOUNT_A })
            ).rejects.toThrow('partner_not_found');
        });
    });
});
