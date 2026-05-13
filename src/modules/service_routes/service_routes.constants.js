// Service-route template hop types. A service route is the setup-side
// definition of an ordered route plan from an origin location to a
// destination city. Each template hop carries its target identity by
// `type`:
//
//   - `account`  → handoff to another logistics account; the account
//                  id is the target identity.
//   - `location` → drop into another location owned by an account
//                  (account_id + location_id, both required).
//   - `partner`  → handoff to an off-platform partner of the owning
//                  account; the partner id is the target identity.
//
// Template hops are pure plan; they carry no runtime status or holder
// state. Runtime status lives on persisted shipment hops compiled from
// this template by the create flow (out of scope for this module).
const HOP_TYPE_ACCOUNT = 'account';
const HOP_TYPE_LOCATION = 'location';
const HOP_TYPE_PARTNER = 'partner';

const TEMPLATE_HOP_TYPES = [
    HOP_TYPE_ACCOUNT,
    HOP_TYPE_LOCATION,
    HOP_TYPE_PARTNER,
];

module.exports = {
    HOP_TYPE_ACCOUNT,
    HOP_TYPE_LOCATION,
    HOP_TYPE_PARTNER,
    TEMPLATE_HOP_TYPES,
};
