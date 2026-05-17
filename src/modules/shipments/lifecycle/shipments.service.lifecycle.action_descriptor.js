// Shared shipment action descriptor normalizer.
//
// Detail `next_action`, the scanner action envelope, and any other
// read surface that emits a backend-derived action descriptor route
// through this one path so the wire shape cannot drift:
//
//   { key, label, endpoint, method, requires, enabled, disabled_reason }
//
// Scanner additionally carries `screen` as scanner-routing metadata
// only (never action authority); it is included only when the caller
// asks for it.
//
// This module owns the shared shape and availability defaults ONLY. It
// does not own cascade order, eligibility, or labels: the calling
// resolver still decides which action applies and supplies the
// localized label via the message-key path. The normalizer never
// invents or falls back a user-facing label.

// `requires` defaults to `[]`, `enabled` to `true`, and
// `disabled_reason` to `null`. A resolver opts into the disabled
// variant by setting `enabled: false` with a resolver-localized
// `disabled_reason`. `label` is passed through exactly as the resolver
// produced it — a missing label stays missing rather than becoming an
// empty string.
function normalizeActionDescriptor(descriptor, { includeScannerScreen = false } = {}) {
    if (!descriptor) return null;

    const normalized = {
        key: descriptor.key,
        label: descriptor.label,
        endpoint: descriptor.endpoint,
        method: descriptor.method,
        requires: Array.isArray(descriptor.requires) ? descriptor.requires : [],
        enabled: descriptor.enabled !== undefined ? descriptor.enabled : true,
        disabled_reason: descriptor.disabled_reason !== undefined
            ? descriptor.disabled_reason
            : null,
    };

    if (includeScannerScreen) {
        normalized.screen = descriptor.screen;
    }

    return normalized;
}

module.exports = {
    normalizeActionDescriptor,
};
