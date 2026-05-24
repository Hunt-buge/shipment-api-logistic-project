jest.mock('../src/modules/accounts/accounts.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('../src/modules/operator_settings/operator_settings.repository', () => ({
    findActiveByOperatorAccountId: jest.fn(),
    findLatestByOperatorAccountId: jest.fn(),
    upsertActiveByOperatorAccountId: jest.fn(),
}));

const operatorSettingsService = require('../src/modules/operator_settings/operator_settings.service');
const accountsRepository = require('../src/modules/accounts/accounts.repository');
const operatorSettingsRepository = require('../src/modules/operator_settings/operator_settings.repository');

const OPERATOR_ACCOUNT_ID = '507f1f77bcf86cd799439088';
const LOGISTICS_ACCOUNT_ID = '507f1f77bcf86cd799439099';
const CUSTOMER_ACCOUNT_ID = '507f1f77bcf86cd799439012';

function mockAccountLookup(overrides = {}) {
    accountsRepository.findById.mockImplementation(async (id) => {
        const accountId = String(id);

        if (Object.prototype.hasOwnProperty.call(overrides, accountId)) {
            return overrides[accountId];
        }

        if (accountId === OPERATOR_ACCOUNT_ID) {
            return {
                _id: OPERATOR_ACCOUNT_ID,
                account_type: 'operator',
                is_active: true,
            };
        }

        if (accountId === LOGISTICS_ACCOUNT_ID) {
            return {
                _id: LOGISTICS_ACCOUNT_ID,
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
}

describe('operator_settings.service', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockAccountLookup();
        operatorSettingsRepository.findActiveByOperatorAccountId.mockResolvedValue({
            _id: '507f1f77bcf86cd799439030',
            operator_account_id: OPERATOR_ACCOUNT_ID,
            preferred_logistics_partner_account_id: LOGISTICS_ACCOUNT_ID,
            is_active: true,
        });
        operatorSettingsRepository.findLatestByOperatorAccountId.mockResolvedValue(null);
        operatorSettingsRepository.upsertActiveByOperatorAccountId.mockImplementation(async (data) => ({
            _id: '507f1f77bcf86cd799439031',
            is_active: true,
            ...data,
        }));
    });

    it('reads active settings for an operator', async () => {
        const settings = await operatorSettingsService.getActiveSettingsForOperator(OPERATOR_ACCOUNT_ID);

        expect(settings).toEqual(expect.objectContaining({
            operator_account_id: OPERATOR_ACCOUNT_ID,
            preferred_logistics_partner_account_id: LOGISTICS_ACCOUNT_ID,
            is_active: true,
        }));
        expect(operatorSettingsRepository.findActiveByOperatorAccountId).toHaveBeenCalledWith(OPERATOR_ACCOUNT_ID);
    });

    it('validates operator account type', async () => {
        await expect(
            operatorSettingsService.getActiveSettingsForOperator(CUSTOMER_ACCOUNT_ID)
        ).rejects.toThrow('operator_settings_operator_account_invalid');
        expect(operatorSettingsRepository.findActiveByOperatorAccountId).not.toHaveBeenCalled();
    });

    it('validates preferred logistics partner account type', async () => {
        await expect(
            operatorSettingsService.validatePreferredLogisticsPartner(CUSTOMER_ACCOUNT_ID)
        ).rejects.toThrow('operator_settings_preferred_logistics_partner_invalid');
    });

    it('validates missing preferred logistics partner', async () => {
        await expect(
            operatorSettingsService.validatePreferredLogisticsPartner('507f1f77bcf86cd799439111')
        ).rejects.toThrow('operator_settings_preferred_logistics_partner_invalid');
    });

    it('validates inactive preferred logistics partner', async () => {
        mockAccountLookup({
            [LOGISTICS_ACCOUNT_ID]: {
                _id: LOGISTICS_ACCOUNT_ID,
                account_type: 'logistics',
                is_active: false,
            },
        });

        await expect(
            operatorSettingsService.validatePreferredLogisticsPartner(LOGISTICS_ACCOUNT_ID)
        ).rejects.toThrow('operator_settings_preferred_logistics_partner_inactive');
    });

    it('returns missing settings as a clear error', async () => {
        operatorSettingsRepository.findActiveByOperatorAccountId.mockResolvedValueOnce(null);
        operatorSettingsRepository.findLatestByOperatorAccountId.mockResolvedValueOnce(null);

        await expect(
            operatorSettingsService.getActiveSettingsForOperator(OPERATOR_ACCOUNT_ID)
        ).rejects.toThrow('operator_settings_not_configured');
    });

    it('returns inactive settings as a clear error', async () => {
        operatorSettingsRepository.findActiveByOperatorAccountId.mockResolvedValueOnce(null);
        operatorSettingsRepository.findLatestByOperatorAccountId.mockResolvedValueOnce({
            _id: '507f1f77bcf86cd799439030',
            operator_account_id: OPERATOR_ACCOUNT_ID,
            preferred_logistics_partner_account_id: LOGISTICS_ACCOUNT_ID,
            is_active: false,
        });

        await expect(
            operatorSettingsService.getActiveSettingsForOperator(OPERATOR_ACCOUNT_ID)
        ).rejects.toThrow('operator_settings_inactive');
    });

    it('returns the validated preferred logistics partner for an operator', async () => {
        const partner = await operatorSettingsService.getPreferredLogisticsPartnerForOperator(OPERATOR_ACCOUNT_ID);

        expect(partner).toEqual(expect.objectContaining({
            _id: LOGISTICS_ACCOUNT_ID,
            account_type: 'logistics',
            is_active: true,
        }));
    });

    it('accepts an active logistics account with no account_profile as a valid preferred partner', async () => {
        const partner = await operatorSettingsService.validatePreferredLogisticsPartner(LOGISTICS_ACCOUNT_ID);

        expect(partner).toEqual({
            _id: LOGISTICS_ACCOUNT_ID,
            account_type: 'logistics',
            is_active: true,
        });
        expect(partner).not.toHaveProperty('account_profile');
    });

    it('upserts preferred logistics partner settings for future CMS use', async () => {
        const settings = await operatorSettingsService.upsertOperatorSettings({
            operator_account_id: OPERATOR_ACCOUNT_ID,
            preferred_logistics_partner_account_id: LOGISTICS_ACCOUNT_ID,
        });

        expect(operatorSettingsRepository.upsertActiveByOperatorAccountId).toHaveBeenCalledWith({
            operator_account_id: OPERATOR_ACCOUNT_ID,
            preferred_logistics_partner_account_id: LOGISTICS_ACCOUNT_ID,
        });
        expect(settings).toEqual(expect.objectContaining({
            operator_account_id: OPERATOR_ACCOUNT_ID,
            preferred_logistics_partner_account_id: LOGISTICS_ACCOUNT_ID,
            is_active: true,
        }));
    });

    // The partial unique index on the active-settings singleton can
    // surface a duplicate-key error when two upserts race. The service
    // converges by re-reading the active row, so the loser returns the
    // winner's row instead of a misleading account-invalid response.
    it('converges to the winner active row when the upsert races on the partial unique index', async () => {
        function buildDuplicateKeyError() {
            const err = new Error(
                'E11000 duplicate key error collection: shanoo.operator_settings index: operator_account_id_1_is_active_1 ' +
                'dup key: { operator_account_id: "x", is_active: true }'
            );
            err.code = 11000;
            err.name = 'MongoServerError';
            err.keyPattern = { operator_account_id: 1, is_active: 1 };
            return err;
        }
        operatorSettingsRepository.upsertActiveByOperatorAccountId.mockRejectedValueOnce(
            buildDuplicateKeyError()
        );
        const winnerRow = {
            _id: 'winner-row-id',
            operator_account_id: OPERATOR_ACCOUNT_ID,
            preferred_logistics_partner_account_id: LOGISTICS_ACCOUNT_ID,
            is_active: true,
        };
        operatorSettingsRepository.findActiveByOperatorAccountId.mockResolvedValueOnce(winnerRow);

        const settings = await operatorSettingsService.upsertOperatorSettings({
            operator_account_id: OPERATOR_ACCOUNT_ID,
            preferred_logistics_partner_account_id: LOGISTICS_ACCOUNT_ID,
        });

        expect(settings).toBe(winnerRow);
        expect(operatorSettingsRepository.findActiveByOperatorAccountId).toHaveBeenCalledWith(
            OPERATOR_ACCOUNT_ID
        );
    });

    it('translates a message-only duplicate-key shape on upsert the same way', async () => {
        const legacyDuplicate = new Error(
            'MongoServerError: E11000 duplicate key error collection: shanoo.operator_settings ' +
            'index: operator_account_id_1_is_active_1 dup key: { operator_account_id: "x", is_active: true }'
        );
        operatorSettingsRepository.upsertActiveByOperatorAccountId.mockRejectedValueOnce(legacyDuplicate);
        const winnerRow = {
            _id: 'winner-row-id-2',
            operator_account_id: OPERATOR_ACCOUNT_ID,
            preferred_logistics_partner_account_id: LOGISTICS_ACCOUNT_ID,
            is_active: true,
        };
        operatorSettingsRepository.findActiveByOperatorAccountId.mockResolvedValueOnce(winnerRow);

        const settings = await operatorSettingsService.upsertOperatorSettings({
            operator_account_id: OPERATOR_ACCOUNT_ID,
            preferred_logistics_partner_account_id: LOGISTICS_ACCOUNT_ID,
        });

        expect(settings._id).toBe('winner-row-id-2');
    });

    it('throws operator_settings_concurrent_upsert when the re-read finds no active row', async () => {
        function buildDuplicateKeyError() {
            const err = new Error(
                'E11000 duplicate key error collection: shanoo.operator_settings index: operator_account_id_1_is_active_1'
            );
            err.code = 11000;
            err.name = 'MongoServerError';
            err.keyPattern = { operator_account_id: 1, is_active: 1 };
            return err;
        }
        operatorSettingsRepository.upsertActiveByOperatorAccountId.mockRejectedValueOnce(
            buildDuplicateKeyError()
        );
        // Pathological re-read miss: the winner row is not visible.
        operatorSettingsRepository.findActiveByOperatorAccountId.mockResolvedValueOnce(null);

        let thrown;
        try {
            await operatorSettingsService.upsertOperatorSettings({
                operator_account_id: OPERATOR_ACCOUNT_ID,
                preferred_logistics_partner_account_id: LOGISTICS_ACCOUNT_ID,
            });
        } catch (error) {
            thrown = error;
        }

        expect(thrown).toBeDefined();
        expect(thrown.message).toBe('operator_settings_concurrent_upsert');
        // No raw Mongo text in the typed error.
        expect(thrown.message).not.toMatch(/E11000/);
        expect(thrown.message).not.toMatch(/duplicate key/);
    });

    it('does not translate unrelated upsert errors', async () => {
        operatorSettingsRepository.upsertActiveByOperatorAccountId.mockRejectedValueOnce(
            new Error('database_unavailable')
        );

        await expect(
            operatorSettingsService.upsertOperatorSettings({
                operator_account_id: OPERATOR_ACCOUNT_ID,
                preferred_logistics_partner_account_id: LOGISTICS_ACCOUNT_ID,
            })
        ).rejects.toThrow('database_unavailable');

        expect(operatorSettingsRepository.findActiveByOperatorAccountId).not.toHaveBeenCalled();
    });
});
