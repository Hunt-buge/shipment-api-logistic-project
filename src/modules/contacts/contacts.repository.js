const ContactsModel = require('./contacts.model');

async function createContact(data, options = {}) {
    const [contact] = await ContactsModel.create([data], { session: options.session });
    return contact;
}

async function findById(id, options = {}) {
    return await ContactsModel.findById(id).session(options.session || null);
}

// Looks up a contact by (account_id, phone_number). phone_number is stored
// already-normalized; callers must pass a normalized value here.
async function findByAccountAndPhone(
    { account_id, phone_number },
    options = {}
) {
    return await ContactsModel.findOne({
        account_id,
        phone_number,
    }).session(options.session || null);
}

// Looks up a contact by (account_id, external_id) including soft-deleted rows
// so callers can detect uniqueness conflicts that the partial unique index
// would also detect (the partial index covers any row carrying external_id).
async function findByAccountAndExternalId(
    { account_id, external_id },
    options = {}
) {
    if (!external_id) {
        return null;
    }

    return await ContactsModel.findOne({
        account_id,
        external_id,
    }).session(options.session || null);
}

async function findActiveByAccount(
    { account_id, phone_number, name, external_id },
    options = {}
) {
    const query = {
        account_id,
        is_deleted: false,
    };

    if (phone_number) {
        query.phone_number = phone_number;
    }

    if (external_id) {
        query.external_id = external_id;
    }

    if (name) {
        const escaped = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        query.name = { $regex: escaped, $options: 'i' };
    }

    return await ContactsModel.find(query)
        .sort({ name: 1 })
        .session(options.session || null);
}

async function updateById(id, update, options = {}) {
    const isOperatorUpdate = update
        && typeof update === 'object'
        && Object.keys(update).some((key) => key.startsWith('$'));
    const mongooseUpdate = isOperatorUpdate ? update : { $set: update };

    return await ContactsModel.findByIdAndUpdate(id, mongooseUpdate, {
        returnDocument: 'after',
        runValidators: true,
        session: options.session || null,
    });
}

// Update an ACTIVE contact constrained to an explicit `account_id`
// filter. The service-level fail-closed scope check (per
// implementation-laws §12) uses this so a refresh helper does not have
// to do a separate findById + scope + active assertion before the
// write — a mis-scoped, missing, or soft-deleted id returns null here
// and the service throws `contact_not_found`. Soft-deleted rows must
// never be silently mutated or restored through this path. Used by
// `refreshContactAddressMemory` to constrain logistics recipient
// address-memory writes to the active shipment account.
async function updateByIdAndAccountId(id, account_id, update, options = {}) {
    const isOperatorUpdate = update
        && typeof update === 'object'
        && Object.keys(update).some((key) => key.startsWith('$'));
    const mongooseUpdate = isOperatorUpdate ? update : { $set: update };

    return await ContactsModel.findOneAndUpdate(
        { _id: id, account_id, is_deleted: false },
        mongooseUpdate,
        {
            returnDocument: 'after',
            runValidators: true,
            session: options.session || null,
        },
    );
}

async function findUnlinkedByPhone(phone_number, options = {}) {
    return await ContactsModel.find({
        phone_number,
        linked_user_id: null,
    }).session(options.session || null);
}

async function linkUnlinkedContactsByPhone(
    { phone_number, user_id },
    options = {}
) {
    const result = await ContactsModel.updateMany(
        {
            phone_number,
            linked_user_id: null,
        },
        {
            $set: { linked_user_id: user_id },
        },
        { session: options.session || null }
    );

    return result;
}

module.exports = {
    createContact,
    findById,
    findByAccountAndPhone,
    findByAccountAndExternalId,
    findActiveByAccount,
    updateById,
    updateByIdAndAccountId,
    findUnlinkedByPhone,
    linkUnlinkedContactsByPhone,
};
