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

jest.mock('../src/modules/service_routes/service_routes.service', () => ({
    convertServiceRouteTemplatesForPartnerLink: jest.fn().mockResolvedValue({ converted: [] }),
}));

// Mongo session mock. `withTransaction(fn)` mirrors the real Mongoose
// contract: it runs `fn`, propagates any throw (no commit), and returns
// fn's resolved value on success. The link-only path passes the session
// into both the route-conversion helper and the partner repo update so
// a mid-batch failure aborts both writes.
jest.mock('mongoose', () => {
    const actual = jest.requireActual('mongoose');
    return {
        ...actual,
        startSession: jest.fn(),
    };
});

const mongoose = require('mongoose');
const partnersService = require('../src/modules/partners/partners.service');
const partnersRepository = require('../src/modules/partners/partners.repository');
const accountsRepository = require('../src/modules/accounts/accounts.repository');
const userRolesRepository = require('../src/modules/user_roles/user_roles.repository');
const serviceRoutesService = require('../src/modules/service_routes/service_routes.service');

function setupMongoSession() {
    const session = {
        endSession: jest.fn().mockResolvedValue(),
        abortTransaction: jest.fn().mockResolvedValue(),
        commitTransaction: jest.fn().mockResolvedValue(),
        withTransaction: jest.fn(async (fn) => fn()),
    };
    mongoose.startSession.mockResolvedValue(session);
    return session;
}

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
    setupMongoSession();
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

        expect(partnersRepository.updateLinkedAccountById).toHaveBeenCalledWith(
            PARTNER_ID,
            LINKED_ACCOUNT_ID,
            { session: expect.any(Object) }
        );
        expect(result.linked_account_id).toBe(LINKED_ACCOUNT_ID);
    });

    // Re-link to a different account is rejected: once partner P has
    // been linked to account A, the service-route templates that
    // referenced P were rewritten to `{ type: 'account', account_id: A }`
    // hops with no surviving provenance back to P. Re-pointing those
    // hops at a different account B would require guessing which
    // existing account hops "came from" P, so the operation rejects
    // before any partner-link or template mutation runs.
    it('rejects a relink that targets a different non-null account with partner_relink_forbidden (no partner write, no template conversion)', async () => {
        const PREVIOUSLY_LINKED_ACCOUNT_ID = '507f1f77bcf86cd7994390a1';
        const NEW_LINKED_ACCOUNT_ID = '507f1f77bcf86cd7994390a2';

        partnersRepository.findById.mockResolvedValue(
            buildPartner({ linked_account_id: PREVIOUSLY_LINKED_ACCOUNT_ID })
        );

        await expect(
            partnersService.setPartnerLinkedAccount({
                partnerId: PARTNER_ID,
                linkedAccountId: NEW_LINKED_ACCOUNT_ID,
            })
        ).rejects.toThrow('partner_relink_forbidden');

        // Reject before any external state mutation: no target-account
        // lookup, no template conversion, no partner-link write.
        expect(accountsRepository.findById).not.toHaveBeenCalled();
        expect(serviceRoutesService.convertServiceRouteTemplatesForPartnerLink).not.toHaveBeenCalled();
        expect(partnersRepository.updateLinkedAccountById).not.toHaveBeenCalled();
        expect(partnersRepository.updateById).not.toHaveBeenCalled();
    });

    // Same-value re-link is idempotent: the partner is already linked
    // to the requested account, so the conversion helper finds zero
    // matching partner hops left to convert and the partner-link write
    // is a no-op overwrite. No `partner_relink_forbidden` reject.
    it('accepts a same-value relink as an idempotent no-op (conversion helper is invoked but finds zero matching hops)', async () => {
        partnersRepository.findById.mockResolvedValue(
            buildPartner({ linked_account_id: LINKED_ACCOUNT_ID })
        );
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

        expect(serviceRoutesService.convertServiceRouteTemplatesForPartnerLink)
            .toHaveBeenCalledWith({
                partner_id: PARTNER_ID,
                partner_owner_account_id: OWNER_ACCOUNT_OTHER,
                linked_account_id: LINKED_ACCOUNT_ID,
                session: expect.any(Object),
            });
        expect(partnersRepository.updateLinkedAccountById).toHaveBeenCalledTimes(1);
        expect(partnersRepository.updateLinkedAccountById).toHaveBeenCalledWith(
            PARTNER_ID,
            LINKED_ACCOUNT_ID,
            { session: expect.any(Object) }
        );
        expect(result.linked_account_id).toBe(LINKED_ACCOUNT_ID);
    });

    // Already-linked clear coverage: passing null on a partner that
    // already has linked_account_id set MUST clear the link and only the
    // link. No account-existence check runs in this path, and service-
    // route templates are NEVER reverse-converted from `account` hops
    // back to `partner` hops.
    it('clears an already-linked partner with null (only linked_account_id changes; no account lookup; no template reverse-conversion)', async () => {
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
        // Service-route templates are NOT touched on unlink — converted
        // account hops are sticky.
        expect(serviceRoutesService.convertServiceRouteTemplatesForPartnerLink).not.toHaveBeenCalled();
        expect(partnersRepository.updateLinkedAccountById).toHaveBeenCalledTimes(1);
        expect(partnersRepository.updateLinkedAccountById).toHaveBeenCalledWith(PARTNER_ID, null);
        expect(partnersRepository.updateById).not.toHaveBeenCalled();
        expect(result.linked_account_id).toBeNull();
    });
});

// First-link service-route template conversion. When a partner is
// linked to a logistics account, matching service-route template hops
// owned by the partner's account convert from typed `partner` hops to
// typed `account` hops via the route-routes service. The partner-link
// flow invokes the conversion helper atomically BEFORE the partner
// record's link-only repo write so a conversion conflict leaves both
// the partner and the route templates untouched.
describe('partnersService.setPartnerLinkedAccount — service-route template conversion', () => {
    it('invokes the service-routes conversion helper with the partner + owner + linked account ids when first-linking', async () => {
        partnersRepository.findById.mockResolvedValue(buildPartner());
        accountsRepository.findById.mockResolvedValue({
            _id: LINKED_ACCOUNT_ID,
            account_type: 'logistics',
            is_active: true,
        });
        partnersRepository.updateLinkedAccountById.mockResolvedValue(
            buildPartner({ linked_account_id: LINKED_ACCOUNT_ID })
        );
        serviceRoutesService.convertServiceRouteTemplatesForPartnerLink.mockResolvedValue({
            converted: [{ _id: 'route_1' }, { _id: 'route_2' }],
        });

        const result = await partnersService.setPartnerLinkedAccount({
            partnerId: PARTNER_ID,
            linkedAccountId: LINKED_ACCOUNT_ID,
        });

        expect(serviceRoutesService.convertServiceRouteTemplatesForPartnerLink)
            .toHaveBeenCalledTimes(1);
        expect(serviceRoutesService.convertServiceRouteTemplatesForPartnerLink)
            .toHaveBeenCalledWith({
                partner_id: PARTNER_ID,
                partner_owner_account_id: OWNER_ACCOUNT_OTHER,
                linked_account_id: LINKED_ACCOUNT_ID,
                session: expect.any(Object),
            });
        expect(partnersRepository.updateLinkedAccountById)
            .toHaveBeenCalledWith(PARTNER_ID, LINKED_ACCOUNT_ID, {
                session: expect.any(Object),
            });
        // The conversion helper and the partner update receive the SAME
        // Mongo session instance — atomicity depends on a single
        // transaction wrapping both writes.
        const conversionSession = serviceRoutesService
            .convertServiceRouteTemplatesForPartnerLink.mock.calls[0][0].session;
        const partnerUpdateSession = partnersRepository
            .updateLinkedAccountById.mock.calls[0][2].session;
        expect(conversionSession).toBe(partnerUpdateSession);
        expect(result.linked_account_id).toBe(LINKED_ACCOUNT_ID);
    });

    it('conversion-conflict thrown by the helper aborts the partner-link write (no partner mutation)', async () => {
        partnersRepository.findById.mockResolvedValue(buildPartner());
        accountsRepository.findById.mockResolvedValue({
            _id: LINKED_ACCOUNT_ID,
            account_type: 'logistics',
            is_active: true,
        });
        serviceRoutesService.convertServiceRouteTemplatesForPartnerLink.mockRejectedValue(
            new Error('partner_link_service_route_conversion_conflict')
        );

        await expect(
            partnersService.setPartnerLinkedAccount({
                partnerId: PARTNER_ID,
                linkedAccountId: LINKED_ACCOUNT_ID,
            })
        ).rejects.toThrow('partner_link_service_route_conversion_conflict');

        // Partner-link write must NOT run when the conversion helper
        // throws — the contract is "fail before any partner-link
        // mutation lands."
        expect(partnersRepository.updateLinkedAccountById).not.toHaveBeenCalled();
    });

    it('conversion runs BEFORE the partner-link write (call order is helper → updateLinkedAccountById)', async () => {
        const callOrder = [];
        partnersRepository.findById.mockResolvedValue(buildPartner());
        accountsRepository.findById.mockResolvedValue({
            _id: LINKED_ACCOUNT_ID,
            account_type: 'logistics',
            is_active: true,
        });
        serviceRoutesService.convertServiceRouteTemplatesForPartnerLink.mockImplementation(async () => {
            callOrder.push('convertServiceRouteTemplatesForPartnerLink');
            return { converted: [] };
        });
        partnersRepository.updateLinkedAccountById.mockImplementation(async () => {
            callOrder.push('updateLinkedAccountById');
            return buildPartner({ linked_account_id: LINKED_ACCOUNT_ID });
        });

        await partnersService.setPartnerLinkedAccount({
            partnerId: PARTNER_ID,
            linkedAccountId: LINKED_ACCOUNT_ID,
        });

        expect(callOrder).toEqual([
            'convertServiceRouteTemplatesForPartnerLink',
            'updateLinkedAccountById',
        ]);
    });

    it('unlink (linkedAccountId=null) does not invoke the service-route conversion helper', async () => {
        partnersRepository.findById.mockResolvedValue(
            buildPartner({ linked_account_id: LINKED_ACCOUNT_ID })
        );
        partnersRepository.updateLinkedAccountById.mockResolvedValue(
            buildPartner({ linked_account_id: null })
        );

        await partnersService.setPartnerLinkedAccount({
            partnerId: PARTNER_ID,
            linkedAccountId: null,
        });

        expect(serviceRoutesService.convertServiceRouteTemplatesForPartnerLink)
            .not.toHaveBeenCalled();
    });

    it('partner not found rejects before any conversion runs', async () => {
        partnersRepository.findById.mockResolvedValue(null);

        await expect(
            partnersService.setPartnerLinkedAccount({
                partnerId: PARTNER_ID,
                linkedAccountId: LINKED_ACCOUNT_ID,
            })
        ).rejects.toThrow('partner_not_found');

        expect(serviceRoutesService.convertServiceRouteTemplatesForPartnerLink)
            .not.toHaveBeenCalled();
        expect(partnersRepository.updateLinkedAccountById).not.toHaveBeenCalled();
    });

    it('target-account validation failure rejects before any conversion runs', async () => {
        partnersRepository.findById.mockResolvedValue(buildPartner());
        accountsRepository.findById.mockResolvedValue(null);

        await expect(
            partnersService.setPartnerLinkedAccount({
                partnerId: PARTNER_ID,
                linkedAccountId: LINKED_ACCOUNT_ID,
            })
        ).rejects.toThrow('partner_linked_account_invalid');

        expect(serviceRoutesService.convertServiceRouteTemplatesForPartnerLink)
            .not.toHaveBeenCalled();
        expect(partnersRepository.updateLinkedAccountById).not.toHaveBeenCalled();
    });
});

// Atomic-link guarantee: the partner link write and every affected
// service-route template rewrite must commit together or not at all.
// `setPartnerLinkedAccount` opens a Mongo session, calls
// `withTransaction(fn)`, and runs both the conversion helper and the
// partner repo update inside `fn`. If `fn` throws (because either a
// route update failed mid-batch, or the partner repo update failed),
// `withTransaction` aborts the transaction — no route templates or
// partner records persist a partial mutation.
describe('partnersService.setPartnerLinkedAccount — atomic link/conversion across persistence failures', () => {
    it('aborts the partner-link write when the conversion helper fails after some route writes already executed (route-update failure rollback)', async () => {
        partnersRepository.findById.mockResolvedValue(buildPartner());
        accountsRepository.findById.mockResolvedValue({
            _id: LINKED_ACCOUNT_ID,
            account_type: 'logistics',
            is_active: true,
        });
        // The conversion helper simulates a partial-batch failure:
        // route A would have persisted, but route B's update threw.
        // The real helper propagates the error; the transaction must
        // abort and the partner-link write must NOT run.
        const midBatchError = new Error('write_failure_on_route_b');
        serviceRoutesService.convertServiceRouteTemplatesForPartnerLink
            .mockRejectedValue(midBatchError);

        await expect(
            partnersService.setPartnerLinkedAccount({
                partnerId: PARTNER_ID,
                linkedAccountId: LINKED_ACCOUNT_ID,
            })
        ).rejects.toThrow('write_failure_on_route_b');

        // Partner update must never have been attempted — the
        // conversion threw inside `withTransaction` so the callback
        // exits before reaching the partner repo write.
        expect(partnersRepository.updateLinkedAccountById).not.toHaveBeenCalled();
        // Conversion was invoked with a session — proving the write
        // batch was scoped to the link transaction (real Mongo would
        // roll back any route writes that ran).
        expect(serviceRoutesService.convertServiceRouteTemplatesForPartnerLink)
            .toHaveBeenCalledWith(expect.objectContaining({
                partner_id: PARTNER_ID,
                partner_owner_account_id: OWNER_ACCOUNT_OTHER,
                linked_account_id: LINKED_ACCOUNT_ID,
                session: expect.any(Object),
            }));
        // The session was opened and closed — `endSession` always runs
        // in the `finally` block regardless of abort/commit.
        const session = await mongoose.startSession.mock.results[0].value;
        expect(session.withTransaction).toHaveBeenCalledTimes(1);
        expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('aborts the route conversion when the partner-link write fails (partner-update failure rollback)', async () => {
        partnersRepository.findById.mockResolvedValue(buildPartner());
        accountsRepository.findById.mockResolvedValue({
            _id: LINKED_ACCOUNT_ID,
            account_type: 'logistics',
            is_active: true,
        });
        // Conversion succeeds (all affected routes would commit).
        serviceRoutesService.convertServiceRouteTemplatesForPartnerLink.mockResolvedValue({
            converted: [{ _id: 'route_a' }, { _id: 'route_b' }],
        });
        // Partner repo update fails AFTER the conversion call. Real
        // Mongo would roll back every route write committed in the
        // same session; the transaction wrapper must propagate the
        // error to the caller.
        partnersRepository.updateLinkedAccountById.mockRejectedValue(
            new Error('partner_link_write_failed')
        );

        await expect(
            partnersService.setPartnerLinkedAccount({
                partnerId: PARTNER_ID,
                linkedAccountId: LINKED_ACCOUNT_ID,
            })
        ).rejects.toThrow('partner_link_write_failed');

        // Both writes ran inside the transaction with the SAME session
        // — a single transaction context that aborts together.
        const conversionCall = serviceRoutesService
            .convertServiceRouteTemplatesForPartnerLink.mock.calls[0][0];
        const partnerUpdateOptions = partnersRepository
            .updateLinkedAccountById.mock.calls[0][2];
        expect(conversionCall.session).toBe(partnerUpdateOptions.session);
        // The transaction wrapper was invoked exactly once and the
        // session was closed.
        const session = await mongoose.startSession.mock.results[0].value;
        expect(session.withTransaction).toHaveBeenCalledTimes(1);
        expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('successful link runs conversion then partner update inside a single transaction and ends the session', async () => {
        partnersRepository.findById.mockResolvedValue(buildPartner());
        accountsRepository.findById.mockResolvedValue({
            _id: LINKED_ACCOUNT_ID,
            account_type: 'logistics',
            is_active: true,
        });
        serviceRoutesService.convertServiceRouteTemplatesForPartnerLink.mockResolvedValue({
            converted: [{ _id: 'route_a' }],
        });
        partnersRepository.updateLinkedAccountById.mockResolvedValue(
            buildPartner({ linked_account_id: LINKED_ACCOUNT_ID })
        );

        const result = await partnersService.setPartnerLinkedAccount({
            partnerId: PARTNER_ID,
            linkedAccountId: LINKED_ACCOUNT_ID,
        });

        expect(result.linked_account_id).toBe(LINKED_ACCOUNT_ID);
        const session = await mongoose.startSession.mock.results[0].value;
        expect(session.withTransaction).toHaveBeenCalledTimes(1);
        expect(session.endSession).toHaveBeenCalledTimes(1);
        // Both writes are scoped to the same session — the link's
        // single transaction context.
        const conversionSession = serviceRoutesService
            .convertServiceRouteTemplatesForPartnerLink.mock.calls[0][0].session;
        const partnerUpdateSession = partnersRepository
            .updateLinkedAccountById.mock.calls[0][2].session;
        expect(conversionSession).toBe(partnerUpdateSession);
    });

    it('prevalidation failure (zero/multiple branches or conflict) aborts before opening any persistence work', async () => {
        // The conversion helper throws BEFORE returning, simulating
        // any prevalidation reject (zero branches, multiple branches,
        // or owner-duplication conflict). Atomicity here is "no
        // writes happened" — the transaction wrapper still ran, the
        // session still closed cleanly.
        partnersRepository.findById.mockResolvedValue(buildPartner());
        accountsRepository.findById.mockResolvedValue({
            _id: LINKED_ACCOUNT_ID,
            account_type: 'logistics',
            is_active: true,
        });
        serviceRoutesService.convertServiceRouteTemplatesForPartnerLink.mockRejectedValue(
            new Error('partner_link_service_route_conversion_requires_exact_branch')
        );

        await expect(
            partnersService.setPartnerLinkedAccount({
                partnerId: PARTNER_ID,
                linkedAccountId: LINKED_ACCOUNT_ID,
            })
        ).rejects.toThrow('partner_link_service_route_conversion_requires_exact_branch');

        expect(partnersRepository.updateLinkedAccountById).not.toHaveBeenCalled();
        const session = await mongoose.startSession.mock.results[0].value;
        expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('unlink (linkedAccountId=null) skips the transaction entirely — no session opened, conversion helper not called', async () => {
        partnersRepository.findById.mockResolvedValue(
            buildPartner({ linked_account_id: LINKED_ACCOUNT_ID })
        );
        partnersRepository.updateLinkedAccountById.mockResolvedValue(
            buildPartner({ linked_account_id: null })
        );

        await partnersService.setPartnerLinkedAccount({
            partnerId: PARTNER_ID,
            linkedAccountId: null,
        });

        // Unlink is a single partner-record write and must not pay the
        // cost of a transaction or invoke the conversion helper.
        expect(mongoose.startSession).not.toHaveBeenCalled();
        expect(serviceRoutesService.convertServiceRouteTemplatesForPartnerLink)
            .not.toHaveBeenCalled();
        // The unlink call goes through the repo without a session arg.
        expect(partnersRepository.updateLinkedAccountById)
            .toHaveBeenCalledWith(PARTNER_ID, null);
    });

    it('relink-to-different-account remains forbidden and never opens a transaction', async () => {
        partnersRepository.findById.mockResolvedValue(
            buildPartner({ linked_account_id: '507f1f77bcf86cd799439999' })
        );

        await expect(
            partnersService.setPartnerLinkedAccount({
                partnerId: PARTNER_ID,
                linkedAccountId: LINKED_ACCOUNT_ID,
            })
        ).rejects.toThrow('partner_relink_forbidden');

        expect(mongoose.startSession).not.toHaveBeenCalled();
        expect(serviceRoutesService.convertServiceRouteTemplatesForPartnerLink)
            .not.toHaveBeenCalled();
        expect(partnersRepository.updateLinkedAccountById).not.toHaveBeenCalled();
    });
});
