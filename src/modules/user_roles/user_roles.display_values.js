// Role-owned DisplayValue formatter and selectable role options.
//
// Single source of truth for the user-facing `{ key, label }` shape of the
// member `role` enum (admin | operations | driver). Labels resolve
// server-side from the shared dictionary so clients render them verbatim and
// never translate the enum (Translation Ownership Law 2/3). The raw `role`
// stays the gating/authorization authority and is emitted alongside this.
// This module owns only response formatting, not the role enum itself; the
// raw enum stays owned by the user_roles model.

const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');

const ROLE_MESSAGE_KEYS = messageKeys.role;

// Selectable roles in canonical order (admin, operations, driver), matching
// the user_roles model enum. `unavailable` is a fallback label only and is
// never a selectable option.
const SELECTABLE_ROLE_KEYS = ['admin', 'operations', 'driver'];

// Backend-owned role DisplayValue. A known role resolves its label from the
// shared dictionary and keeps the raw enum as `key`. An unknown or absent
// role yields a safe `unavailable` DisplayValue (never a title-cased raw
// enum), mirroring the account-type fallback shape.
function formatRoleDisplayValue(role, locale) {
    const raw = role ? String(role) : '';
    if (raw !== 'unavailable'
        && Object.prototype.hasOwnProperty.call(ROLE_MESSAGE_KEYS, raw)) {
        return { key: raw, label: mapReadableMessage(ROLE_MESSAGE_KEYS[raw], locale) };
    }
    return {
        key: 'role.unavailable',
        label: mapReadableMessage(ROLE_MESSAGE_KEYS.unavailable, locale),
    };
}

// The selectable role options as DisplayValues, for the member create/edit
// role picker. Labels come from the same dictionary path as the per-row
// role_display, so the picker is not a client-side enum translation.
function getRoleDisplayOptions(locale) {
    return SELECTABLE_ROLE_KEYS.map((role) => formatRoleDisplayValue(role, locale));
}

module.exports = { formatRoleDisplayValue, getRoleDisplayOptions };
