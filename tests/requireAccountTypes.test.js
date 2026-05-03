const requireAccountTypes = require('../src/middleware/requireAccountTypes');

function createResponse() {
    return {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
    };
}

describe('requireAccountTypes middleware', () => {
    it('calls next when active account type is in the allow list', () => {
        const middleware = requireAccountTypes(['customer', 'logistics']);
        const req = { account: { account_type: 'customer' } };
        const res = createResponse();
        const next = jest.fn();

        middleware(req, res, next);

        expect(next).toHaveBeenCalled();
        expect(res.status).not.toHaveBeenCalled();
    });

    it('responds 403 when active account type is not in the allow list', () => {
        const middleware = requireAccountTypes(['customer', 'logistics']);
        const req = { account: { account_type: 'operator' } };
        const res = createResponse();
        const next = jest.fn();

        middleware(req, res, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(403);
        expect(res.json).toHaveBeenCalledWith(
            expect.objectContaining({ message_key: 'auth.forbidden' })
        );
    });

    it('responds 403 when req.account is missing', () => {
        const middleware = requireAccountTypes(['customer']);
        const req = {};
        const res = createResponse();
        const next = jest.fn();

        middleware(req, res, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(403);
    });
});
