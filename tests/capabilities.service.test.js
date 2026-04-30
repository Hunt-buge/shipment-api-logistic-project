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
            'shipments.scan': true,
            'shipments.track': true,
            'account.manage': true,
            'account.members.manage': true,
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
            'shipments.scan': true,
            'shipments.track': true,
            'account.manage': false,
            'account.members.manage': false,
        });
    });

    it('returns create, scan, track, and account management for customer admin', () => {
        expect(
            resolveCapabilities({
                account: { account_type: 'customer' },
                membership: { role: 'admin' },
            })
        ).toEqual({
            'shipments.create': true,
            'shipments.scan': true,
            'shipments.track': true,
            'account.manage': true,
            'account.members.manage': true,
        });
    });

    it('returns create, scan, and track for customer operations', () => {
        expect(
            resolveCapabilities({
                account: { account_type: 'customer' },
                membership: { role: 'operations' },
            })
        ).toEqual({
            'shipments.create': true,
            'shipments.scan': true,
            'shipments.track': true,
            'account.manage': false,
            'account.members.manage': false,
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
            'shipments.scan': true,
            'shipments.track': true,
            'account.manage': false,
            'account.members.manage': false,
        });
    });

    it('returns all denied capabilities for missing or unknown contexts', () => {
        expect(
            resolveCapabilities({
                account: { account_type: 'logistics' },
                membership: { role: 'unknown' },
            })
        ).toEqual({
            'shipments.create': false,
            'shipments.scan': false,
            'shipments.track': false,
            'account.manage': false,
            'account.members.manage': false,
        });

        expect(
            resolveCapabilities({
                account: { account_type: 'unknown' },
                membership: { role: 'admin' },
            })
        ).toEqual({
            'shipments.create': false,
            'shipments.scan': false,
            'shipments.track': false,
            'account.manage': false,
            'account.members.manage': false,
        });

        expect(
            resolveCapabilities({
                account: null,
                membership: { role: 'admin' },
            })
        ).toEqual({
            'shipments.create': false,
            'shipments.scan': false,
            'shipments.track': false,
            'account.manage': false,
            'account.members.manage': false,
        });
    });
});
