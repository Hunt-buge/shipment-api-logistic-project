// Account-owned account-type DisplayValue formatter.
//
// Single source of truth for the user-facing `{ key, label }` shape of the
// backend-owned `account_type` enum (customer | logistics | operator). The
// label is resolved server-side from the shared dictionary so clients render
// it verbatim and never translate the enum (Translation Ownership Law 2/3).
// This module owns only response formatting, not the account_type enum
// itself; the raw enum stays owned by the account model.

const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');

const ACCOUNT_TYPE_MESSAGE_KEYS = messageKeys.account_type;

// Backend-owned account-type DisplayValue. A known enum value resolves its
// label from the shared dictionary and keeps the raw enum as `key`. An
// unknown or absent type yields a safe `unavailable` DisplayValue (never a
// title-cased raw enum), mirroring the shipment status fallback shape.
function formatAccountTypeDisplayValue(accountType, locale) {
    const raw = accountType ? String(accountType) : '';
    if (raw !== 'unavailable'
        && Object.prototype.hasOwnProperty.call(ACCOUNT_TYPE_MESSAGE_KEYS, raw)) {
        return { key: raw, label: mapReadableMessage(ACCOUNT_TYPE_MESSAGE_KEYS[raw], locale) };
    }
    return {
        key: 'account_type.unavailable',
        label: mapReadableMessage(ACCOUNT_TYPE_MESSAGE_KEYS.unavailable, locale),
    };
}

module.exports = { formatAccountTypeDisplayValue };
