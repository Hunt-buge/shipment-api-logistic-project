const AccountsModel = require('./accounts.model');

async function createAccount(data) {
  return AccountsModel.create(data);
}

async function findById(id) {
  return AccountsModel.findById(id);
}

// Batch id-set resolver for read models that hydrate many rows at once
// (e.g. linked-account official names for the partners list and the
// service-routes display read model). Returns whatever exists; missing ids
// are simply absent, so callers build a map and fail neutral on a miss
// rather than echoing a raw id.
async function findByIds(ids) {
  if (!Array.isArray(ids) || ids.length === 0) {
    return [];
  }
  return AccountsModel.find({ _id: { $in: ids } });
}

async function updateById(id, updates) {
  return AccountsModel.findByIdAndUpdate(id, updates, {
    returnDocument: 'after',
    runValidators: true,
  });
}

async function listAccounts({ account_type, search, is_active }) {
  const match = {};

  if (account_type) {
    match.account_type = account_type;
  }

  if (typeof is_active === 'boolean') {
    match.is_active = is_active;
  }

  if (search) {
    match.name = { $regex: search, $options: 'i' };
  }

  return AccountsModel.aggregate([
    { $match: match },
    {
      $lookup: {
        from: 'user_roles',
        let: { accountId: '$_id' },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [{ $eq: ['$account_id', '$$accountId'] }, { $eq: ['$is_active', true] }],
              },
            },
          },
        ],
        as: 'member_roles',
      },
    },
    {
      $addFields: {
        members_count: { $size: '$member_roles' },
      },
    },
    {
      $project: {
        member_roles: 0,
      },
    },
    { $sort: { created_at: -1 } },
  ]);
}

async function findByIdWithMembersCount(id) {
  const results = await AccountsModel.aggregate([
    { $match: { _id: id } },
    {
      $lookup: {
        from: 'user_roles',
        let: { accountId: '$_id' },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [{ $eq: ['$account_id', '$$accountId'] }, { $eq: ['$is_active', true] }],
              },
            },
          },
        ],
        as: 'member_roles',
      },
    },
    {
      $addFields: {
        members_count: { $size: '$member_roles' },
      },
    },
    {
      $project: {
        member_roles: 0,
      },
    },
  ]);

  return results[0] || null;
}

async function findOperatorAccount() {
  return AccountsModel.findOne({ account_type: 'operator', is_active: true });
}

module.exports = {
  createAccount,
  findById,
  findByIds,
  updateById,
  listAccounts,
  findByIdWithMembersCount,
  findOperatorAccount,
};
