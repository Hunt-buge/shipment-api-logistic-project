const express = require('express');
const request = require('supertest');

const ACTIVE_ACCOUNT_ID = '507f1f77bcf86cd799439012';
const CONTACT_ID = '507f1f77bcf86cd799439010';

let mockAccountRoles;
let mockSkipAccountContext;
let mockAccountType;

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: '507f1f77bcf86cd799439001' };
    next();
});

jest.mock('../src/middleware/requireAccountContext', () => (req, res, next) => {
    if (mockSkipAccountContext) {
        return res.status(400).json({ message_key: 'account_context.missing_account_id' });
    }
    req.account = { _id: ACTIVE_ACCOUNT_ID, account_type: mockAccountType, is_active: true };
    req.activeMembership = { _id: '507f1f77bcf86cd799439013', role: 'admin' };
    req.userRoles = [{ account_id: { _id: ACTIVE_ACCOUNT_ID }, role: mockAccountRoles[0] }];
    next();
});

jest.mock('../src/middleware/requireAccountRoles', () => (allowed) => (req, res, next) => {
    const ok = mockAccountRoles.some((role) => allowed.includes(role));
    if (!ok) {
        return res.status(403).json({ message_key: 'auth.forbidden' });
    }
    next();
});

jest.mock('../src/modules/contacts/contacts.service', () => ({
    createContact: jest.fn(),
    listContacts: jest.fn(),
    updateContact: jest.fn(),
    deleteContact: jest.fn(),
}));

const contactsService = require('../src/modules/contacts/contacts.service');
const contactsRoutes = require('../src/modules/contacts/contacts.routes');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/contacts', contactsRoutes);
    return app;
}

const MOCK_CONTACT = {
    _id: CONTACT_ID,
    account_id: ACTIVE_ACCOUNT_ID,
    name: 'Ali',
    phone_number: '+963991234567',
    company_name: null,
    external_id: null,
    linked_user_id: null,
    city_id: null,
    area: null,
    address: null,
    is_deleted: false,
};

const MOCK_CONTACT_WITH_ADDRESS = {
    ...MOCK_CONTACT,
    city_id: '507f1f77bcf86cd799439030',
    area: 'Mezzeh',
    address: 'Bldg 5, Apt 3',
};

describe('Contacts endpoint requirements (spec suite)', () => {
    let app;

    beforeEach(() => {
        app = buildApp();
        jest.clearAllMocks();
        mockAccountRoles = ['admin'];
        mockSkipAccountContext = false;
        mockAccountType = 'customer';
        contactsService.createContact.mockResolvedValue(MOCK_CONTACT);
        contactsService.listContacts.mockResolvedValue([MOCK_CONTACT]);
        contactsService.updateContact.mockResolvedValue({ ...MOCK_CONTACT, name: 'Ali Updated' });
        contactsService.deleteContact.mockResolvedValue(undefined);
    });

    describe('account context and role enforcement', () => {
        it('REQ: 400 when active account context is missing', async () => {
            mockSkipAccountContext = true;
            const res = await request(app).get('/contacts');
            expect(res.status).toBe(400);
        });

        it('REQ: 403 when active account role is not admin or operations', async () => {
            mockAccountRoles = ['driver'];
            const res = await request(app).get('/contacts');
            expect(res.status).toBe(403);
        });

        it('REQ: operations role can list contacts', async () => {
            mockAccountRoles = ['operations'];
            const res = await request(app).get('/contacts');
            expect(res.status).toBe(200);
        });
    });

    describe('account type enforcement', () => {
        it('REQ: customer accounts can list contacts', async () => {
            mockAccountType = 'customer';
            const res = await request(app).get('/contacts');
            expect(res.status).toBe(200);
        });

        it('REQ: logistics accounts can list contacts', async () => {
            mockAccountType = 'logistics';
            const res = await request(app).get('/contacts');
            expect(res.status).toBe(200);
        });

        it('REQ: operator accounts are denied on GET /contacts even with admin role', async () => {
            mockAccountType = 'operator';
            mockAccountRoles = ['admin'];
            const res = await request(app).get('/contacts');
            expect(res.status).toBe(403);
            expect(res.body.message_key).toBe('auth.forbidden');
        });

        it('REQ: operator accounts are denied on POST /contacts even with operations role', async () => {
            mockAccountType = 'operator';
            mockAccountRoles = ['operations'];
            const res = await request(app)
                .post('/contacts')
                .send({ name: 'Ali', phone_number: '0991234567' });
            expect(res.status).toBe(403);
            expect(res.body.message_key).toBe('auth.forbidden');
            expect(contactsService.createContact).not.toHaveBeenCalled();
        });

        it('REQ: operator accounts are denied on PATCH /contacts/:id', async () => {
            mockAccountType = 'operator';
            const res = await request(app)
                .patch(`/contacts/${CONTACT_ID}`)
                .send({ name: 'Ali Updated' });
            expect(res.status).toBe(403);
            expect(contactsService.updateContact).not.toHaveBeenCalled();
        });

        it('REQ: operator accounts are denied on DELETE /contacts/:id', async () => {
            mockAccountType = 'operator';
            const res = await request(app).delete(`/contacts/${CONTACT_ID}`);
            expect(res.status).toBe(403);
            expect(contactsService.deleteContact).not.toHaveBeenCalled();
        });
    });

    describe('POST /contacts', () => {
        const validPayload = { name: 'Ali', phone_number: '0991234567' };

        it('REQ: returns 201 with contact data and the (already-normalized) phone_number, with no separate normalized field', async () => {
            const res = await request(app).post('/contacts').send(validPayload);

            expect(res.status).toBe(201);
            expect(res.body.message_key).toBe('success.contact_created');
            expect(res.body.data).toMatchObject({
                name: 'Ali',
                phone_number: '+963991234567',
            });
            expect(Object.prototype.hasOwnProperty.call(res.body.data, 'normalized_phone_number')).toBe(false);
        });

        it('REQ: returns 409 when an active duplicate exists for the account', async () => {
            contactsService.createContact.mockRejectedValue(new Error('contact_duplicate_phone'));

            const res = await request(app).post('/contacts').send(validPayload);

            expect(res.status).toBe(409);
            expect(res.body.message_key).toBe('validation.contact_duplicate_phone');
        });

        it('REQ: returns 400 when the submitted phone number is invalid format', async () => {
            const res = await request(app)
                .post('/contacts')
                .send({ name: 'Ali', phone_number: '12345' });

            expect(res.status).toBe(400);
            expect(res.body.message).toBe('validation_failed');
        });

        it('REQ: returns 400 when name is missing', async () => {
            const res = await request(app)
                .post('/contacts')
                .send({ phone_number: '0991234567' });

            expect(res.status).toBe(400);
        });

        describe('address memory', () => {
            it('REQ: forwards optional city_id, area, and address to the service when present', async () => {
                const cityId = '507f1f77bcf86cd799439030';
                await request(app)
                    .post('/contacts')
                    .send({
                        name: 'Ali',
                        phone_number: '0991234567',
                        city_id: cityId,
                        area: 'Mezzeh',
                        address: 'Bldg 5',
                    });

                expect(contactsService.createContact).toHaveBeenCalledWith(
                    expect.objectContaining({
                        account_id: ACTIVE_ACCOUNT_ID,
                        city_id: cityId,
                        area: 'Mezzeh',
                        address: 'Bldg 5',
                    })
                );
            });

            it('REQ: returns 400 when city_id is not a valid mongo id (validator rejects shape)', async () => {
                const res = await request(app)
                    .post('/contacts')
                    .send({
                        name: 'Ali',
                        phone_number: '0991234567',
                        city_id: 'not-an-objectid',
                    });

                expect(res.status).toBe(400);
                expect(res.body.message).toBe('validation_failed');
                expect(contactsService.createContact).not.toHaveBeenCalled();
            });

            it('REQ: returns 400 with contact_city_id_invalid when service rejects an unknown / inactive / non-city destination', async () => {
                contactsService.createContact.mockRejectedValue(new Error('contact_city_id_invalid'));

                const res = await request(app)
                    .post('/contacts')
                    .send({
                        name: 'Ali',
                        phone_number: '0991234567',
                        city_id: '507f1f77bcf86cd799439030',
                    });

                expect(res.status).toBe(400);
                expect(res.body.message_key).toBe('validation.contact_city_id_invalid');
            });

            it('REQ: accepts null for city_id, area, and address (explicit clear)', async () => {
                const res = await request(app)
                    .post('/contacts')
                    .send({
                        name: 'Ali',
                        phone_number: '0991234567',
                        city_id: null,
                        area: null,
                        address: null,
                    });

                expect(res.status).toBe(201);
                expect(contactsService.createContact).toHaveBeenCalledWith(
                    expect.objectContaining({
                        city_id: null,
                        area: null,
                        address: null,
                    })
                );
            });

            it('REQ: PATCH forwards address-memory edits and rejects malformed city_id', async () => {
                const cityId = '507f1f77bcf86cd799439030';
                await request(app)
                    .patch(`/contacts/${CONTACT_ID}`)
                    .send({ city_id: cityId, area: 'Mezzeh', address: 'Bldg 5' });

                expect(contactsService.updateContact).toHaveBeenCalledWith(
                    expect.objectContaining({
                        id: CONTACT_ID,
                        account_id: ACTIVE_ACCOUNT_ID,
                        update: expect.objectContaining({
                            city_id: cityId,
                            area: 'Mezzeh',
                            address: 'Bldg 5',
                        }),
                    })
                );

                contactsService.updateContact.mockClear();
                const res = await request(app)
                    .patch(`/contacts/${CONTACT_ID}`)
                    .send({ city_id: 'nope' });

                expect(res.status).toBe(400);
                expect(res.body.message).toBe('validation_failed');
                expect(contactsService.updateContact).not.toHaveBeenCalled();
            });
        });
    });

    describe('GET /contacts', () => {
        it('REQ: returns 200 with active contacts and forwards account scope', async () => {
            const res = await request(app).get('/contacts');

            expect(res.status).toBe(200);
            expect(res.body.message_key).toBe('success.contacts_fetched');
            expect(contactsService.listContacts).toHaveBeenCalledWith(
                expect.objectContaining({ account_id: ACTIVE_ACCOUNT_ID })
            );
        });

        it('REQ: forwards phone and name query parameters to the service', async () => {
            await request(app).get('/contacts?phone=0991234567&name=Ali');

            expect(contactsService.listContacts).toHaveBeenCalledWith(
                expect.objectContaining({
                    account_id: ACTIVE_ACCOUNT_ID,
                    phone: '0991234567',
                    name: 'Ali',
                })
            );
        });

        it('REQ: forwards external_id query parameter to the service', async () => {
            await request(app).get('/contacts?external_id=ext-001');

            expect(contactsService.listContacts).toHaveBeenCalledWith(
                expect.objectContaining({
                    account_id: ACTIVE_ACCOUNT_ID,
                    external_id: 'ext-001',
                })
            );
        });

        it('REQ: returns 409 when the service raises contact_duplicate_external_id', async () => {
            contactsService.listContacts.mockRejectedValue(new Error('contact_duplicate_external_id'));

            const res = await request(app).get('/contacts?external_id=ext-001');

            expect(res.status).toBe(409);
            expect(res.body.message_key).toBe('validation.contact_duplicate_external_id');
        });

        it('REQ: rejects an invalid phone search parameter', async () => {
            const res = await request(app).get('/contacts?phone=12345');
            expect(res.status).toBe(400);
            expect(res.body.message).toBe('validation_failed');
        });
    });

    describe('PATCH /contacts/:id', () => {
        it('REQ: returns 200 with updated contact', async () => {
            const res = await request(app)
                .patch(`/contacts/${CONTACT_ID}`)
                .send({ name: 'Ali Updated' });

            expect(res.status).toBe(200);
            expect(res.body.message_key).toBe('success.contact_updated');
            expect(res.body.data.name).toBe('Ali Updated');
        });

        it('REQ: returns 409 when phone change collides with another contact', async () => {
            contactsService.updateContact.mockRejectedValue(new Error('contact_duplicate_phone'));

            const res = await request(app)
                .patch(`/contacts/${CONTACT_ID}`)
                .send({ phone_number: '0991111111' });

            expect(res.status).toBe(409);
            expect(res.body.message_key).toBe('validation.contact_duplicate_phone');
        });

        it('REQ: returns 404 when contact is not found in the active account', async () => {
            contactsService.updateContact.mockRejectedValue(new Error('contact_not_found'));

            const res = await request(app)
                .patch(`/contacts/${CONTACT_ID}`)
                .send({ name: 'X' });

            expect(res.status).toBe(404);
            expect(res.body.message_key).toBe('validation.contact_not_found');
        });

        it('REQ: rejects unsupported update fields', async () => {
            const res = await request(app)
                .patch(`/contacts/${CONTACT_ID}`)
                .send({ unknown_field: 'x' });

            expect(res.status).toBe(400);
        });
    });

    describe('address-memory response shape', () => {
        const validPayload = { name: 'Ali', phone_number: '0991234567' };

        it('REQ: POST /contacts response exposes city_id, area, and address as null when the contact has none', async () => {
            const res = await request(app).post('/contacts').send(validPayload);

            expect(res.status).toBe(201);
            expect(res.body.data).toMatchObject({
                city_id: null,
                area: null,
                address: null,
            });
            // The fields must be present in the payload (not just falsy/missing).
            expect(Object.prototype.hasOwnProperty.call(res.body.data, 'city_id')).toBe(true);
            expect(Object.prototype.hasOwnProperty.call(res.body.data, 'area')).toBe(true);
            expect(Object.prototype.hasOwnProperty.call(res.body.data, 'address')).toBe(true);
        });

        it('REQ: POST /contacts response exposes the saved city_id, area, and address when present', async () => {
            contactsService.createContact.mockResolvedValue(MOCK_CONTACT_WITH_ADDRESS);

            const res = await request(app).post('/contacts').send({
                ...validPayload,
                city_id: '507f1f77bcf86cd799439030',
                area: 'Mezzeh',
                address: 'Bldg 5, Apt 3',
            });

            expect(res.status).toBe(201);
            expect(res.body.data).toMatchObject({
                city_id: '507f1f77bcf86cd799439030',
                area: 'Mezzeh',
                address: 'Bldg 5, Apt 3',
            });
        });

        it('REQ: GET /contacts response items expose city_id, area, and address (null and non-null both round-trip)', async () => {
            contactsService.listContacts.mockResolvedValue([MOCK_CONTACT, MOCK_CONTACT_WITH_ADDRESS]);

            const res = await request(app).get('/contacts');

            expect(res.status).toBe(200);
            expect(res.body.data).toHaveLength(2);
            expect(res.body.data[0]).toMatchObject({ city_id: null, area: null, address: null });
            expect(res.body.data[1]).toMatchObject({
                city_id: '507f1f77bcf86cd799439030',
                area: 'Mezzeh',
                address: 'Bldg 5, Apt 3',
            });
        });

        it('REQ: PATCH /contacts/:id response exposes the updated address-memory fields', async () => {
            contactsService.updateContact.mockResolvedValue(MOCK_CONTACT_WITH_ADDRESS);

            const res = await request(app)
                .patch(`/contacts/${CONTACT_ID}`)
                .send({
                    city_id: '507f1f77bcf86cd799439030',
                    area: 'Mezzeh',
                    address: 'Bldg 5, Apt 3',
                });

            expect(res.status).toBe(200);
            expect(res.body.data).toMatchObject({
                city_id: '507f1f77bcf86cd799439030',
                area: 'Mezzeh',
                address: 'Bldg 5, Apt 3',
            });
        });
    });

    describe('DELETE /contacts/:id', () => {
        it('REQ: returns 200 and triggers soft-delete', async () => {
            const res = await request(app).delete(`/contacts/${CONTACT_ID}`);

            expect(res.status).toBe(200);
            expect(res.body.message_key).toBe('success.contact_deleted');
            expect(contactsService.deleteContact).toHaveBeenCalledWith({
                id: CONTACT_ID,
                account_id: ACTIVE_ACCOUNT_ID,
            });
        });

        it('REQ: returns 404 when target contact is not found in the active account', async () => {
            contactsService.deleteContact.mockRejectedValue(new Error('contact_not_found'));

            const res = await request(app).delete(`/contacts/${CONTACT_ID}`);

            expect(res.status).toBe(404);
            expect(res.body.message_key).toBe('validation.contact_not_found');
        });
    });
});
