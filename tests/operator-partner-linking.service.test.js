// Operator-admin partner-account linking — service-layer contract.
//
// Covers:
//   - findPartnerLinkCandidates: target-account validity, phone-derived
//     candidate matching, global search across owner accounts, exclusion
//     of inactive/deleted partners and inactive/deleted admin roles.
//   - setPartnerLinkedAccount: link/unlink semantics, target-account
//     validity (active + logistics), partner existence.

jest.mock('../src/modules/partners/partners.repository', () => ({
    createPartner: jest.fn(),
    findById: jest.fn(),
    findByAccountAndPhone: jest.fn(),
    findActiveByAccount: jest.fn(),
    findActiveByPhoneNumbersGlobal: jest.fn(),
    updateById: jest.fn(),
    updateLinkedAccountById: jest.fn(),
}));

jest.mock('../src/modules/accounts/accounts.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('../src/modules/user_roles/user_roles.repository', () => ({
    findActiveAdminRolesForAccount: jest.fn(),
}));

const partnersService = require('../src/modules/partners/partners.service');
const partnersRepository = require('../src/modules/partners/partners.repository');
const accountsRepository = require('../src/modules/accounts/accounts.repository');
const userRolesRepository = require('../src/modules/user_roles/user_roles.repository');

const TARGET_ACCOUNT_ID = '507f1f77bcf86cd799439010';
const PARTNER_ID = '507f1f77bcf86cd799439020';
const PARTNER_ID_2 = '507f1f77bcf86cd799439021';
const OWNER_ACCOUNT_OTHER = '507f1f77bcf86cd799439aa1';
const OWNER_ACCOUNT_OTHER_2 = '507f1f77bcf86cd799439aa2';
const ADMIN_USER_A = '507f1f77bcf86cd799439b01';
const ADMIN_USER_B = '507f1f77bcf86cd799439b02';
const NORMALIZED_PHONE_A = '+963991234567';
const NORMALIZED_PHONE_B = '+963991111111';
const RAW_PHONE_A_LOCAL = '0991234567';
const LINKED_ACCOUNT_ID = '507f1f77bcf86cd799439040';

function buildLogisticsAccount(overrides = {}) {
    return {
        _id: TARGET_ACCOUNT_ID,
        account_type: 'logistics',
        is_active: true,
        ...overrides,
    };
}

function buildAdminUserRole({ user_id, phone_number }) {
    return {
        user_id: {
            _id: user_id,
            phone_number,
            first_name: 'Admin',
            last_name: 'User',
        },
        role: 'admin',
        is_active: true,
        is_deleted: false,
    };
}

function buildPartner(overrides = {}) {
    return {
        _id: PARTNER_ID,
        account_id: OWNER_ACCOUNT_OTHER,
        name: 'Acme',
        phone_number: NORMALIZED_PHONE_A,
        city_id: null,
        linked_account_id: null,
        is_active: true,
        is_deleted: false,
        ...overrides,
    };
}

beforeEach(() => {
    jest.clearAllMocks();
});

describe('partnersService.findPartnerLinkCandidates', () => {
    it('rejects when the target account is not found', async () => {
        accountsRepository.findById.mockResolvedValue(null);
        await expect(
            partnersService.findPartnerLinkCandidates({ accountId: TARGET_ACCOUNT_ID })
        ).rejects.toThrow('partner_link_target_account_not_found');
        expect(userRolesRepository.findActiveAdminRolesForAccount).not.toHaveBeenCalled();
    });

    it('rejects when the target account is inactive', async () => {
        accountsRepository.findById.mockResolvedValue(buildLogisticsAccount({ is_active: false }));
        await expect(
            partnersService.findPartnerLinkCandidates({ accountId: TARGET_ACCOUNT_ID })
        ).rejects.toThrow('partner_link_target_account_inactive');
    });

    it('rejects when the target account is not a logistics account', async () => {
        accountsRepository.findById.mockResolvedValue(buildLogisticsAccount({ account_type: 'customer' }));
        await expect(
            partnersService.findPartnerLinkCandidates({ accountId: TARGET_ACCOUNT_ID })
        ).rejects.toThrow('partner_link_target_account_not_logistics');
    });

    it('returns candidates whose phone matches an active admin user phone (globally), normalizing local-format admin phones', async () => {
        accountsRepository.findById.mockResolvedValue(buildLogisticsAccount());
        // Admin phone arrives in local format from the DB. The service
        // must normalize it before scanning partners so partner phones
        // (always stored normalized) are matched correctly.
        userRolesRepository.findActiveAdminRolesForAccount.mockResolvedValue([
            buildAdminUserRole({ user_id: ADMIN_USER_A, phone_number: RAW_PHONE_A_LOCAL }),
        ]);
        const partnerOwnedByOtherAccount = buildPartner({
            _id: PARTNER_ID,
            account_id: OWNER_ACCOUNT_OTHER,
            phone_number: NORMALIZED_PHONE_A,
            name: 'Acme',
        });
        partnersRepository.findActiveByPhoneNumbersGlobal.mockResolvedValue([partnerOwnedByOtherAccount]);

        const candidates = await partnersService.findPartnerLinkCandidates({ accountId: TARGET_ACCOUNT_ID });

        expect(userRolesRepository.findActiveAdminRolesForAccount).toHaveBeenCalledWith(TARGET_ACCOUNT_ID);
        // The partner repo helper is queried with the normalized admin phone.
        expect(partnersRepository.findActiveByPhoneNumbersGlobal).toHaveBeenCalledWith([NORMALIZED_PHONE_A]);
        expect(candidates).toHaveLength(1);
        expect(candidates[0].partner._id).toBe(PARTNER_ID);
        expect(candidates[0].partner.account_id).toBe(OWNER_ACCOUNT_OTHER);
        expect(candidates[0].matchedUser._id).toBe(ADMIN_USER_A);
        // matchedUser is returned as the raw user record from the DB; the
        // controller-level shape can format it. The service does not
        // mutate the underlying user document.
        expect(candidates[0].matchedUser.phone_number).toBe(RAW_PHONE_A_LOCAL);
    });

    it('searches partners GLOBALLY across owner accounts (does not scope to the target account)', async () => {
        accountsRepository.findById.mockResolvedValue(buildLogisticsAccount());
        userRolesRepository.findActiveAdminRolesForAccount.mockResolvedValue([
            buildAdminUserRole({ user_id: ADMIN_USER_A, phone_number: NORMALIZED_PHONE_A }),
        ]);
        partnersRepository.findActiveByPhoneNumbersGlobal.mockResolvedValue([
            buildPartner({ _id: PARTNER_ID, account_id: OWNER_ACCOUNT_OTHER, phone_number: NORMALIZED_PHONE_A }),
            buildPartner({
                _id: PARTNER_ID_2,
                account_id: OWNER_ACCOUNT_OTHER_2,
                phone_number: NORMALIZED_PHONE_A,
                name: 'Beta',
            }),
        ]);

        const candidates = await partnersService.findPartnerLinkCandidates({ accountId: TARGET_ACCOUNT_ID });

        // Both partners surface even though they belong to different owner
        // accounts. The repository helper is responsible for the global
        // scan; the service must not re-narrow by owner.
        expect(candidates.map((c) => c.partner.account_id)).toEqual([
            OWNER_ACCOUNT_OTHER,
            OWNER_ACCOUNT_OTHER_2,
        ]);
    });

    it('does not return partners that the repo helper filtered out (inactive/deleted)', async () => {
        accountsRepository.findById.mockResolvedValue(buildLogisticsAccount());
        userRolesRepository.findActiveAdminRolesForAccount.mockResolvedValue([
            buildAdminUserRole({ user_id: ADMIN_USER_A, phone_number: NORMALIZED_PHONE_A }),
        ]);
        // The repo helper returns only active+non-deleted partners; here
        // we simulate an empty result to confirm the service does not try
        // to widen scope or fall back to the inactive set.
        partnersRepository.findActiveByPhoneNumbersGlobal.mockResolvedValue([]);

        const candidates = await partnersService.findPartnerLinkCandidates({ accountId: TARGET_ACCOUNT_ID });
        expect(candidates).toEqual([]);
    });

    it('skips admin user_role rows whose populated user is null (orphaned data)', async () => {
        accountsRepository.findById.mockResolvedValue(buildLogisticsAccount());
        userRolesRepository.findActiveAdminRolesForAccount.mockResolvedValue([
            { user_id: null, role: 'admin', is_active: true, is_deleted: false },
            buildAdminUserRole({ user_id: ADMIN_USER_A, phone_number: NORMALIZED_PHONE_A }),
        ]);
        partnersRepository.findActiveByPhoneNumbersGlobal.mockResolvedValue([
            buildPartner({ phone_number: NORMALIZED_PHONE_A }),
        ]);

        const candidates = await partnersService.findPartnerLinkCandidates({ accountId: TARGET_ACCOUNT_ID });
        expect(partnersRepository.findActiveByPhoneNumbersGlobal).toHaveBeenCalledWith([NORMALIZED_PHONE_A]);
        expect(candidates).toHaveLength(1);
    });

    it('returns [] when the target logistics account has no admin roles (no phones to match)', async () => {
        accountsRepository.findById.mockResolvedValue(buildLogisticsAccount());
        userRolesRepository.findActiveAdminRolesForAccount.mockResolvedValue([]);

        const candidates = await partnersService.findPartnerLinkCandidates({ accountId: TARGET_ACCOUNT_ID });
        expect(candidates).toEqual([]);
        expect(partnersRepository.findActiveByPhoneNumbersGlobal).not.toHaveBeenCalled();
    });

    it('returns one row per matched partner (distinct partners → distinct rows, each carrying its matched admin)', async () => {
        accountsRepository.findById.mockResolvedValue(buildLogisticsAccount());
        userRolesRepository.findActiveAdminRolesForAccount.mockResolvedValue([
            buildAdminUserRole({ user_id: ADMIN_USER_A, phone_number: NORMALIZED_PHONE_A }),
            buildAdminUserRole({ user_id: ADMIN_USER_B, phone_number: NORMALIZED_PHONE_B }),
        ]);
        partnersRepository.findActiveByPhoneNumbersGlobal.mockResolvedValue([
            buildPartner({ _id: PARTNER_ID, phone_number: NORMALIZED_PHONE_A, name: 'Alpha' }),
            buildPartner({ _id: PARTNER_ID_2, phone_number: NORMALIZED_PHONE_B, name: 'Beta' }),
        ]);

        const candidates = await partnersService.findPartnerLinkCandidates({ accountId: TARGET_ACCOUNT_ID });
        expect(candidates).toHaveLength(2);
        expect(candidates[0].matchedUser._id).toBe(ADMIN_USER_A);
        expect(candidates[1].matchedUser._id).toBe(ADMIN_USER_B);
    });

    // Backend contract: when two active admins on the target logistics
    // account share the same normalized phone number and one partner
    // matches that phone, the candidate list contains exactly ONE row for
    // that partner. The operator UI is single-select partner linking, so
    // duplicating the partner row per admin would make the UI lie about
    // how many partners are eligible. A deterministic tie-breaker picks
    // the surfaced `matchedUser` so callers see the same row regardless
    // of underlying read order.
    it('returns ONE row per matched partner with deterministic matchedUser selection (lowest _id wins) when multiple admins share the same phone number, regardless of input order', async () => {
        accountsRepository.findById.mockResolvedValue(buildLogisticsAccount());
        // Feed admins in REVERSE id order so a "first input row" tie-break
        // would surface ADMIN_USER_B. The contract requires the lowest
        // _id among matched admins (ADMIN_USER_A) to be surfaced.
        userRolesRepository.findActiveAdminRolesForAccount.mockResolvedValue([
            buildAdminUserRole({ user_id: ADMIN_USER_B, phone_number: NORMALIZED_PHONE_A }),
            buildAdminUserRole({ user_id: ADMIN_USER_A, phone_number: NORMALIZED_PHONE_A }),
        ]);
        partnersRepository.findActiveByPhoneNumbersGlobal.mockResolvedValue([
            buildPartner({
                _id: PARTNER_ID,
                phone_number: NORMALIZED_PHONE_A,
                name: 'Acme',
                account_id: OWNER_ACCOUNT_OTHER,
            }),
        ]);

        const candidates = await partnersService.findPartnerLinkCandidates({ accountId: TARGET_ACCOUNT_ID });

        // Exactly one row for the matched partner.
        expect(candidates).toHaveLength(1);
        expect(candidates[0].partner._id).toBe(PARTNER_ID);
        // Deterministic tie-break: the admin with the lowest `_id`
        // (ADMIN_USER_A: ...b01) wins over (ADMIN_USER_B: ...b02), even
        // though ADMIN_USER_B appears first in the input list. This guards
        // against drift if Mongo-side storage order changes.
        expect(candidates[0].matchedUser._id).toBe(ADMIN_USER_A);
        expect(candidates[0].matchedUser.phone_number).toBe(NORMALIZED_PHONE_A);
    });
});

describe('partnersService.setPartnerLinkedAccount', () => {
    it('rejects when the partner is not found', async () => {
        partnersRepository.findById.mockResolvedValue(null);
        await expect(
            partnersService.setPartnerLinkedAccount({
                partnerId: PARTNER_ID,
                linkedAccountId: LINKED_ACCOUNT_ID,
            })
        ).rejects.toThrow('partner_not_found');
        expect(partnersRepository.updateLinkedAccountById).not.toHaveBeenCalled();
    });

    it('rejects when the partner is soft-deleted', async () => {
        partnersRepository.findById.mockResolvedValue(buildPartner({ is_deleted: true }));
        await expect(
            partnersService.setPartnerLinkedAccount({
                partnerId: PARTNER_ID,
                linkedAccountId: LINKED_ACCOUNT_ID,
            })
        ).rejects.toThrow('partner_not_found');
    });

    it('clears the link when linkedAccountId is null (no account validation needed)', async () => {
        partnersRepository.findById.mockResolvedValue(buildPartner({ linked_account_id: LINKED_ACCOUNT_ID }));
        partnersRepository.updateLinkedAccountById.mockResolvedValue(buildPartner({ linked_account_id: null }));

        const result = await partnersService.setPartnerLinkedAccount({
            partnerId: PARTNER_ID,
            linkedAccountId: null,
        });

        expect(accountsRepository.findById).not.toHaveBeenCalled();
        expect(partnersRepository.updateLinkedAccountById).toHaveBeenCalledWith(PARTNER_ID, null);
        expect(result.linked_account_id).toBeNull();
    });

    it('rejects with partner_linked_account_invalid when the linked account does not exist', async () => {
        partnersRepository.findById.mockResolvedValue(buildPartner());
        accountsRepository.findById.mockResolvedValue(null);
        await expect(
            partnersService.setPartnerLinkedAccount({
                partnerId: PARTNER_ID,
                linkedAccountId: LINKED_ACCOUNT_ID,
            })
        ).rejects.toThrow('partner_linked_account_invalid');
        expect(partnersRepository.updateLinkedAccountById).not.toHaveBeenCalled();
    });

    it('rejects with partner_linked_account_inactive when the linked account is inactive', async () => {
        partnersRepository.findById.mockResolvedValue(buildPartner());
        accountsRepository.findById.mockResolvedValue({
            _id: LINKED_ACCOUNT_ID,
            account_type: 'logistics',
            is_active: false,
        });
        await expect(
            partnersService.setPartnerLinkedAccount({
                partnerId: PARTNER_ID,
                linkedAccountId: LINKED_ACCOUNT_ID,
            })
        ).rejects.toThrow('partner_linked_account_inactive');
    });

    it('rejects with partner_linked_account_not_logistics when the linked account is not logistics', async () => {
        partnersRepository.findById.mockResolvedValue(buildPartner());
        accountsRepository.findById.mockResolvedValue({
            _id: LINKED_ACCOUNT_ID,
            account_type: 'customer',
            is_active: true,
        });
        await expect(
            partnersService.setPartnerLinkedAccount({
                partnerId: PARTNER_ID,
                linkedAccountId: LINKED_ACCOUNT_ID,
            })
        ).rejects.toThrow('partner_linked_account_not_logistics');
    });

    it('persists only linked_account_id when linking to a valid active logistics account', async () => {
        partnersRepository.findById.mockResolvedValue(buildPartner());
        accountsRepository.findById.mockResolvedValue({
            _id: LINKED_ACCOUNT_ID,
            account_type: 'logistics',
            is_active: true,
        });
        partnersRepository.updateLinkedAccountById.mockResolvedValue(
            buildPartner({ linked_account_id: LINKED_ACCOUNT_ID })
        );

        const result = await partnersService.setPartnerLinkedAccount({
            partnerId: PARTNER_ID,
            linkedAccountId: LINKED_ACCOUNT_ID,
        });

        expect(partnersRepository.updateLinkedAccountById).toHaveBeenCalledWith(PARTNER_ID, LINKED_ACCOUNT_ID);
        expect(result.linked_account_id).toBe(LINKED_ACCOUNT_ID);
    });

    // Already-linked relink coverage: a partner that already has
    // linked_account_id set must be relinkable to a different valid
    // active logistics account. Only linked_account_id changes; the
    // mutation goes through the dedicated repo helper that touches that
    // field exclusively.
    it('relinks an already-linked partner to a different valid active logistics account (only linked_account_id changes)', async () => {
        const PREVIOUSLY_LINKED_ACCOUNT_ID = '507f1f77bcf86cd7994390a1';
        const NEW_LINKED_ACCOUNT_ID = '507f1f77bcf86cd7994390a2';

        partnersRepository.findById.mockResolvedValue(
            buildPartner({ linked_account_id: PREVIOUSLY_LINKED_ACCOUNT_ID })
        );
        accountsRepository.findById.mockResolvedValue({
            _id: NEW_LINKED_ACCOUNT_ID,
            account_type: 'logistics',
            is_active: true,
        });
        partnersRepository.updateLinkedAccountById.mockResolvedValue(
            buildPartner({ linked_account_id: NEW_LINKED_ACCOUNT_ID })
        );

        const result = await partnersService.setPartnerLinkedAccount({
            partnerId: PARTNER_ID,
            linkedAccountId: NEW_LINKED_ACCOUNT_ID,
        });

        expect(accountsRepository.findById).toHaveBeenCalledWith(NEW_LINKED_ACCOUNT_ID);
        // The dedicated link-only helper is the only repo write call.
        // No other partner field is mutated.
        expect(partnersRepository.updateLinkedAccountById).toHaveBeenCalledTimes(1);
        expect(partnersRepository.updateLinkedAccountById).toHaveBeenCalledWith(
            PARTNER_ID,
            NEW_LINKED_ACCOUNT_ID
        );
        expect(partnersRepository.updateById).not.toHaveBeenCalled();
        expect(result.linked_account_id).toBe(NEW_LINKED_ACCOUNT_ID);
    });

    // Already-linked clear coverage: passing null on a partner that
    // already has linked_account_id set MUST clear the link and only the
    // link. No account-existence check runs in this path.
    it('clears an already-linked partner with null (only linked_account_id changes; no account lookup)', async () => {
        const PREVIOUSLY_LINKED_ACCOUNT_ID = '507f1f77bcf86cd7994390a1';

        partnersRepository.findById.mockResolvedValue(
            buildPartner({ linked_account_id: PREVIOUSLY_LINKED_ACCOUNT_ID })
        );
        partnersRepository.updateLinkedAccountById.mockResolvedValue(
            buildPartner({ linked_account_id: null })
        );

        const result = await partnersService.setPartnerLinkedAccount({
            partnerId: PARTNER_ID,
            linkedAccountId: null,
        });

        // Clearing does NOT validate the previous account; we go straight
        // to the link-only repo write.
        expect(accountsRepository.findById).not.toHaveBeenCalled();
        expect(partnersRepository.updateLinkedAccountById).toHaveBeenCalledTimes(1);
        expect(partnersRepository.updateLinkedAccountById).toHaveBeenCalledWith(PARTNER_ID, null);
        expect(partnersRepository.updateById).not.toHaveBeenCalled();
        expect(result.linked_account_id).toBeNull();
    });
});
