const PartnersModel = require('./partners.model');

async function createPartner(data, options = {}) {
    const [partner] = await PartnersModel.create([data], { session: options.session });
    return partner;
}

async function findById(id, options = {}) {
    return await PartnersModel.findById(id).session(options.session || null);
}

// Looks up a partner by (account_id, phone_number). phone_number is stored
// already-normalized; callers must pass a normalized value here. Includes
// soft-deleted rows so the service can decide whether to restore.
async function findByAccountAndPhone(
    { account_id, phone_number },
    options = {}
) {
    if (!phone_number) {
        return null;
    }

    return await PartnersModel.findOne({
        account_id,
        phone_number,
    }).session(options.session || null);
}

async function findActiveByAccount(
    {
        account_id,
        phone_number,
        name,
        city_id,
        linked_account_id,
        include_inactive,
    },
    options = {}
) {
    const query = {
        account_id,
        is_deleted: false,
    };

    if (!include_inactive) {
        query.is_active = true;
    }

    if (phone_number) {
        query.phone_number = phone_number;
    }

    if (name) {
        const escaped = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        query.name = { $regex: escaped, $options: 'i' };
    }

    if (city_id) {
        query.city_id = city_id;
    }

    if (linked_account_id) {
        query.linked_account_id = linked_account_id;
    }

    return await PartnersModel.find(query)
        .sort({ name: 1 })
        .session(options.session || null);
}

async function updateById(id, update, options = {}) {
    const isOperatorUpdate = update
        && typeof update === 'object'
        && Object.keys(update).some((key) => key.startsWith('$'));
    const mongooseUpdate = isOperatorUpdate ? update : { $set: update };

    return await PartnersModel.findByIdAndUpdate(id, mongooseUpdate, {
        returnDocument: 'after',
        runValidators: true,
        session: options.session || null,
    });
}

// Operator-admin partner linking: search active, non-deleted partners
// across ALL owner accounts whose normalized phone_number matches one of
// the supplied phones. Used to surface candidate partners whose phone
// numbers match active admins of a target logistics account.
async function findActiveByPhoneNumbersGlobal(phoneNumbers, options = {}) {
    if (!Array.isArray(phoneNumbers) || phoneNumbers.length === 0) {
        return [];
    }

    return await PartnersModel.find({
        phone_number: { $in: phoneNumbers },
        is_active: true,
        is_deleted: false,
    })
        .sort({ name: 1 })
        .session(options.session || null);
}

// Operator-admin link/unlink helper. Updates ONLY linked_account_id on the
// partner. The caller (service layer) is responsible for verifying the
// partner exists and the linked account is a valid active logistics
// account when linking. Pass `null` to clear the link.
async function updateLinkedAccountById(partnerId, linkedAccountId, options = {}) {
    return await PartnersModel.findByIdAndUpdate(
        partnerId,
        { $set: { linked_account_id: linkedAccountId } },
        {
            returnDocument: 'after',
            runValidators: true,
            session: options.session || null,
        }
    );
}

module.exports = {
    createPartner,
    findById,
    findByAccountAndPhone,
    findActiveByAccount,
    findActiveByPhoneNumbersGlobal,
    updateById,
    updateLinkedAccountById,
};
