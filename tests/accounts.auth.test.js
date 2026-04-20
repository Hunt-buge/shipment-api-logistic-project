const request = require('supertest');
const app = require('../src/app');

describe('Accounts auth protections', () => {
    it('rejects listing accounts without authorization header', async () => {
        const response = await request(app).get('/accounts');

        expect(response.status).toBe(401);
        expect(response.body.message).toBe('missing_authorization_header');
    });

    it('rejects creating account without authorization header', async () => {
        const response = await request(app)
            .post('/accounts')
            .send({
                name: 'Test Customer',
                account_type: 'customer',
                account_profile: 'business',
            });

        expect(response.status).toBe(401);
        expect(response.body.message).toBe('missing_authorization_header');
    });
});
