// F3A — shared shipment action descriptor normalizer.
//
// Detail `next_action` and the scanner action envelope must produce the
// same wire shape from the same normalization path. The normalizer only
// applies availability defaults and the shared field set; it never
// invents a user-facing label (labels stay owned by the resolver /
// message-key path) and `screen` is scanner-routing metadata included
// only when the caller asks for it.

const {
    normalizeActionDescriptor,
} = require('../src/modules/shipments/lifecycle/shipments.service.lifecycle.action_descriptor');

describe('normalizeActionDescriptor', () => {
    it('returns null for a null/absent descriptor', () => {
        expect(normalizeActionDescriptor(null)).toBeNull();
        expect(normalizeActionDescriptor(undefined)).toBeNull();
    });

    it('applies actionable defaults: requires [], enabled true, disabled_reason null', () => {
        const out = normalizeActionDescriptor({
            key: 'confirm_delivery',
            label: 'Confirm Delivery',
            endpoint: '/shipments/abc/actions/confirm-delivery',
            method: 'POST',
        });

        expect(out).toEqual({
            key: 'confirm_delivery',
            label: 'Confirm Delivery',
            endpoint: '/shipments/abc/actions/confirm-delivery',
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
        expect('screen' in out).toBe(false);
    });

    it('preserves an explicit requires array unchanged', () => {
        const requires = [{ key: 'driver_user_id', type: 'driver_select', required: true }];
        const out = normalizeActionDescriptor({
            key: 'dispatch_to_driver',
            label: 'Dispatch To Driver',
            endpoint: '/shipments/abc/actions/dispatch-to-driver',
            method: 'POST',
            requires,
        });
        expect(out.requires).toEqual(requires);
    });

    it('preserves a disabled descriptor: enabled false and disabled_reason', () => {
        const out = normalizeActionDescriptor({
            key: 'confirm_delivery',
            label: 'Confirm Delivery',
            endpoint: '/shipments/abc/actions/confirm-delivery',
            method: 'POST',
            requires: [],
            enabled: false,
            disabled_reason: 'Start a delivery run first',
        });
        expect(out.enabled).toBe(false);
        expect(out.disabled_reason).toBe('Start a delivery run first');
    });

    it('includes scanner `screen` only when scanner metadata is requested', () => {
        const descriptor = {
            key: 'pickup',
            label: 'Confirm Pickup',
            endpoint: '/shipments/abc/actions/pickup',
            method: 'POST',
            screen: 'confirm',
        };

        const detail = normalizeActionDescriptor(descriptor);
        expect('screen' in detail).toBe(false);

        const scanner = normalizeActionDescriptor(descriptor, {
            includeScannerScreen: true,
        });
        expect(scanner.screen).toBe('confirm');
    });

    it('does not invent a missing label (no empty-string fallback)', () => {
        const out = normalizeActionDescriptor({
            key: 'pickup',
            endpoint: '/shipments/abc/actions/pickup',
            method: 'POST',
        });
        expect(out.label).toBeUndefined();
        expect(out.label).not.toBe('');
    });
});
