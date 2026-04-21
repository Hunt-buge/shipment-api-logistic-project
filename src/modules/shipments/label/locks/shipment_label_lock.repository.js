const mongoose = require('mongoose');
const ShipmentLabelLocksModel = require('./shipment_label_locks.model');

async function acquireLock(shipmentId, owner, ttlMs) {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlMs);

    try {
        const shipmentObjectId = new mongoose.Types.ObjectId(shipmentId);
        const lock = await ShipmentLabelLocksModel.findOneAndUpdate(
            {
                shipment_id: shipmentObjectId,
                $or: [{ expires_at: { $lte: now } }, { lock_owner: owner }],
            },
            {
                $set: {
                    lock_owner: owner,
                    expires_at: expiresAt,
                },
                $setOnInsert: {
                    shipment_id: shipmentObjectId,
                },
            },
            {
                upsert: true,
                returnDocument: 'after',
            }
        );

        return Boolean(lock && lock.lock_owner === owner);
    } catch (error) {
        if (error && error.code === 11000) {
            return false;
        }
        throw error;
    }
}

async function releaseLock(shipmentId, owner) {
    await ShipmentLabelLocksModel.deleteOne({
        shipment_id: new mongoose.Types.ObjectId(shipmentId),
        lock_owner: owner,
    });
}

async function extendLock(shipmentId, owner, ttlMs) {
    const expiresAt = new Date(Date.now() + ttlMs);
    const result = await ShipmentLabelLocksModel.updateOne(
        {
            shipment_id: new mongoose.Types.ObjectId(shipmentId),
            lock_owner: owner,
        },
        {
            $set: {
                expires_at: expiresAt,
            },
        }
    );

    return result.modifiedCount > 0;
}

async function assertLockOwned(shipmentId, owner) {
    const now = new Date();
    const lock = await ShipmentLabelLocksModel.findOne({
        shipment_id: new mongoose.Types.ObjectId(shipmentId),
        lock_owner: owner,
        expires_at: { $gt: now },
    }).lean();

    return Boolean(lock);
}

module.exports = {
    acquireLock,
    releaseLock,
    extendLock,
    assertLockOwned,
};
