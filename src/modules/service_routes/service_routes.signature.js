const {
    ROUTE_HOP_TYPE_ACCOUNT,
    ROUTE_HOP_TYPE_LOCATION,
    ROUTE_HOP_TYPE_PARTNER,
} = require('./service_routes.constants');

// Canonical route-identity signature.
//
// A service route's identity is `origin_location_id + destination_city_id
// + canonical hops`. `is_active` is route state, not identity, and is
// deliberately excluded. This helper is the single owner of that
// identity definition: duplicate detection in the service layer and the
// one-time dedupe cleanup script both compute identity through here so
// the rule lives in exactly one place.
//
// The helper fails closed. It enforces the canonical route shape
// directly and throws `service_route_signature_invalid` for any input
// that does not satisfy it — a missing origin/destination, a non-array
// hop list, a malformed hop, an unknown hop type, or a hop missing an
// identity-bearing reference. It never turns a missing reference into an
// empty token and never silently skips a malformed hop, so two distinct
// malformed rows can never collapse into the same signature.
//
// Valid input must be the backend-normalized/persisted route shape — the
// hop list produced by `validateRouteTemplate` (terminal account hops
// already promoted to location hops), not a raw request payload. Two
// payloads that normalize to the same persisted shape yield the same
// signature.

const SIGNATURE_INVALID = 'service_route_signature_invalid';

function isPresent(value) {
    return value !== null && value !== undefined && value !== '';
}

function idToken(value) {
    return String(value);
}

// Enforces the canonical shape of a single persisted hop. Throws when
// the hop is not an object, lacks a valid index, has an unsupported or
// missing type, or is missing an identity-bearing reference for its
// type.
function assertCanonicalHop(hop) {
    if (!hop || typeof hop !== 'object' || Array.isArray(hop)) {
        throw new Error(SIGNATURE_INVALID);
    }
    if (!Number.isInteger(hop.index) || hop.index < 0) {
        throw new Error(SIGNATURE_INVALID);
    }
    if (hop.type === ROUTE_HOP_TYPE_ACCOUNT) {
        if (!isPresent(hop.account_id)) {
            throw new Error(SIGNATURE_INVALID);
        }
        return;
    }
    if (hop.type === ROUTE_HOP_TYPE_LOCATION) {
        if (!isPresent(hop.account_id) || !isPresent(hop.location_id)) {
            throw new Error(SIGNATURE_INVALID);
        }
        return;
    }
    if (hop.type === ROUTE_HOP_TYPE_PARTNER) {
        if (!isPresent(hop.partner_id)) {
            throw new Error(SIGNATURE_INVALID);
        }
        return;
    }
    throw new Error(SIGNATURE_INVALID);
}

// Emits only the canonical, identity-bearing fields for each hop type.
// `index` is included so reordered-but-otherwise-equal templates remain
// distinct identities. The hop is already shape-checked by
// `assertCanonicalHop`.
function hopToken(hop) {
    if (hop.type === ROUTE_HOP_TYPE_ACCOUNT) {
        return `${idToken(hop.index)}:account:${idToken(hop.account_id)}`;
    }
    if (hop.type === ROUTE_HOP_TYPE_LOCATION) {
        return `${idToken(hop.index)}:location:${idToken(hop.account_id)}:${idToken(hop.location_id)}`;
    }
    return `${idToken(hop.index)}:partner:${idToken(hop.partner_id)}`;
}

function computeRouteSignature({ origin_location_id, destination_city_id, hops } = {}) {
    if (!isPresent(origin_location_id) || !isPresent(destination_city_id)) {
        throw new Error(SIGNATURE_INVALID);
    }
    if (!Array.isArray(hops) || hops.length === 0) {
        throw new Error(SIGNATURE_INVALID);
    }

    for (const hop of hops) {
        assertCanonicalHop(hop);
    }

    // The hop indexes must be exactly the canonical set 0..N-1: unique,
    // contiguous, no gaps. A duplicate or gapped index set is a
    // malformed route, not an orderable one — reject it rather than
    // sign it. Array order itself is not part of identity, so an
    // out-of-order but canonical index set is accepted; sorting below
    // only produces deterministic output.
    const sortedIndexes = hops.map((hop) => hop.index).sort((a, b) => a - b);
    for (let position = 0; position < sortedIndexes.length; position += 1) {
        if (sortedIndexes[position] !== position) {
            throw new Error(SIGNATURE_INVALID);
        }
    }

    // Sort by index so callers may not influence identity through input
    // ordering; the index set is validated as canonical above, so this
    // only normalizes incidental ordering.
    const orderedTokens = [...hops]
        .sort((a, b) => a.index - b.index)
        .map(hopToken);

    return [
        `origin=${idToken(origin_location_id)}`,
        `destination=${idToken(destination_city_id)}`,
        `hops=${orderedTokens.join('|')}`,
    ].join(';');
}

module.exports = computeRouteSignature;
