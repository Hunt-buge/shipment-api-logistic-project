const request = require('supertest');
const app = require('../src/app');

describe('Health endpoint', () => {
    it('returns service health payload', async () => {
        const response = await request(app).get('/health');

        expect(response.status).toBe(200);
        expect(response.body).toEqual({
            status: 'ok',
            service: 'shanoo-api',
        });
    });
});
