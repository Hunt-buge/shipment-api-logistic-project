const { resolveCapabilities } = require('../src/modules/capabilities/capabilities.service');

describe('capabilities.service', () => {
    it('returns all enabled v1 capabilities for logistics admin', () => {
        expect(
            resolveCapabilities({
                account: { account_type: 'logistics' },
                membership: { role: 'admin' },
            })
        ).toEqual({
            'shipments.create': true,
            'shipments.view': true,
            'shipments.scan': true,
            'shipments.track': true,
            'account.manage': true,
            'account.members.manage': true,
            'contacts.manage': true,
        });
    });

    it('returns scan and track only for logistics driver', () => {
        expect(
            resolveCapabilities({
                account: { account_type: 'logistics' },
                membership: { role: 'driver' },
            })
        ).toEqual({
            'shipments.create': false,
            'shipments.view': false,
            'shipments.scan': true,
            'shipments.track': true,
            'account.manage': false,
            'account.members.manage': false,
            'contacts.manage': false,
        });
    });

    it('returns create, view, scan, track, and account management for customer admin', () => {
        expect(
            resolveCapabilities({
                account: { account_type: 'customer' },
                membership: { role: 'admin' },
            })
        ).toEqual({
            'shipments.create': true,
            'shipments.view': true,
            'shipments.scan': true,
            'shipments.track': true,
            'account.manage': true,
            'account.members.manage': true,
            'contacts.manage': true,
        });
    });

    it('returns create, view, scan, track, and contacts.manage for customer operations', () => {
        expect(
            resolveCapabilities({
                account: { account_type: 'customer' },
                membership: { role: 'operations' },
            })
        ).toEqual({
            'shipments.create': true,
            'shipments.view': true,
            'shipments.scan': true,
            'shipments.track': true,
            'account.manage': false,
            'account.members.manage': false,
            'contacts.manage': true,
        });
    });

    it('returns scan and track only for customer driver', () => {
        expect(
            resolveCapabilities({
                account: { account_type: 'customer' },
                membership: { role: 'driver' },
            })
        ).toEqual({
            'shipments.create': false,
            'shipments.view': false,
            'shipments.scan': true,
            'shipments.track': true,
            'account.manage': false,
            'account.members.manage': false,
            'contacts.manage': false,
        });
    });

    describe('contacts.manage matrix', () => {
        test.each([
            ['customer', 'admin', true],
            ['customer', 'operations', true],
            ['customer', 'driver', false],
            ['logistics', 'admin', true],
            ['logistics', 'operations', true],
            ['logistics', 'driver', false],
            ['operator', 'admin', false],
            ['operator', 'operations', false],
            ['operator', 'driver', false],
        ])('%s/%s -> contacts.manage=%s', (account_type, role, expected) => {
            const caps = resolveCapabilities({
                account: { account_type },
                membership: { role },
            });
            expect(caps['contacts.manage']).toBe(expected);
        });
    });

    describe('shipments.view matrix', () => {
        // Allowed: customer admin/operations, logistics admin/operations.
        // Denied: drivers (customer or logistics) and ALL operator roles.
        test.each([
            ['customer', 'admin', true],
            ['customer', 'operations', true],
            ['customer', 'driver', false],
            ['logistics', 'admin', true],
            ['logistics', 'operations', true],
            ['logistics', 'driver', false],
            ['operator', 'admin', false],
            ['operator', 'operations', false],
            ['operator', 'driver', false],
        ])('%s/%s -> shipments.view=%s', (account_type, role, expected) => {
            const caps = resolveCapabilities({
                account: { account_type },
                membership: { role },
            });
            expect(caps['shipments.view']).toBe(expected);
        });
    });

    describe('no-role-union regression', () => {
        // The resolver authority is membership.role (singular). Even if a
        // caller hands in an object decorated with extra role-shaped fields,
        // the driver capability set must not pick up admin/operations grants.
        it('keeps driver capabilities even when the membership object carries extra role-shaped fields', () => {
            const caps = resolveCapabilities({
                account: { account_type: 'logistics' },
                membership: {
                    role: 'driver',
                    // Decoys: not part of the contract, must be ignored.
                    roles: ['admin', 'operations', 'driver'],
                    extra_role: 'admin',
                    is_admin: true,
                },
            });

            expect(caps).toEqual({
                'shipments.create': false,
                'shipments.view': false,
                'shipments.scan': true,
                'shipments.track': true,
                'account.manage': false,
                'account.members.manage': false,
                'contacts.manage': false,
            });
        });

        it('returns denied capabilities when membership.role is an array (no roles[] support)', () => {
            const caps = resolveCapabilities({
                account: { account_type: 'logistics' },
                membership: { role: ['admin', 'driver'] },
            });

            expect(caps).toEqual({
                'shipments.create': false,
                'shipments.view': false,
                'shipments.scan': false,
                'shipments.track': false,
                'account.manage': false,
                'account.members.manage': false,
                'contacts.manage': false,
            });
        });
    });

    it('returns all denied capabilities for missing or unknown contexts', () => {
        const expected = {
            'shipments.create': false,
            'shipments.view': false,
            'shipments.scan': false,
            'shipments.track': false,
            'account.manage': false,
            'account.members.manage': false,
            'contacts.manage': false,
        };

        expect(
            resolveCapabilities({
                account: { account_type: 'logistics' },
                membership: { role: 'unknown' },
            })
        ).toEqual(expected);

        expect(
            resolveCapabilities({
                account: { account_type: 'unknown' },
                membership: { role: 'admin' },
            })
        ).toEqual(expected);

        expect(
            resolveCapabilities({
                account: null,
                membership: { role: 'admin' },
            })
        ).toEqual(expected);
    });
});
