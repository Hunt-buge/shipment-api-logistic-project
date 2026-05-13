// Shared route-hop type vocabulary.
//
// One enum is the source of truth for both:
//   - service-route templates (setup-side, no runtime status); and
//   - persisted shipment route-plan hops (runtime, with status +
//     optional received_at).
//
// Template hops and persisted hops differ by shape and by whether they
// carry `status` / `received_at`, NOT by their type vocabulary. Both
// kinds of hop use the same three type strings:
//
//   - `account`  → handoff to a logistics account; account_id is the
//                  target identity.
//   - `location` → drop into an account-owned location
//                  (account_id + location_id, both required).
//   - `partner`  → handoff to an off-platform partner of the owning
//                  account; partner_id is the target identity.
//
// Importers in the shipments module re-use these constants so we never
// duplicate the enum vocabulary.
const ROUTE_HOP_TYPE_ACCOUNT = 'account';
const ROUTE_HOP_TYPE_LOCATION = 'location';
const ROUTE_HOP_TYPE_PARTNER = 'partner';

const ROUTE_HOP_TYPES = [
    ROUTE_HOP_TYPE_ACCOUNT,
    ROUTE_HOP_TYPE_LOCATION,
    ROUTE_HOP_TYPE_PARTNER,
];

module.exports = {
    ROUTE_HOP_TYPE_ACCOUNT,
    ROUTE_HOP_TYPE_LOCATION,
    ROUTE_HOP_TYPE_PARTNER,
    ROUTE_HOP_TYPES,
};
