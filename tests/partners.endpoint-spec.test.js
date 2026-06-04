const express = require('express');
const request = require('supertest');

const ACTIVE_ACCOUNT_ID = '507f1f77bcf86cd799439012';
const ACTIVE_USER_ID = '507f1f77bcf86cd799439001';
const PARTNER_ID = '507f1f77bcf86cd799439010';
const CITY_ID = '507f1f77bcf86cd799439030';
const LINKED_ACCOUNT_ID = '507f1f77bcf86cd799439040';

let mockAccountRoles;
let mockSkipAccountContext;

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
  req.user = { user_id: ACTIVE_USER_ID };
  next();
});

jest.mock('../src/middleware/requireAccountContext', () => (req, res, next) => {
  if (mockSkipAccountContext) {
    return res.status(400).json({ message_key: 'account_context.missing_account_id' });
  }
  req.account = { _id: ACTIVE_ACCOUNT_ID, account_type: 'customer', is_active: true };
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

jest.mock('../src/modules/partners/partners.service', () => ({
  createPartner: jest.fn(),
  listPartners: jest.fn(),
  getPartnerById: jest.fn(),
  updatePartner: jest.fn(),
  deletePartner: jest.fn(),
  buildPartnersDisplayContext: jest.fn(),
}));

const partnersService = require('../src/modules/partners/partners.service');
const partnersRoutes = require('../src/modules/partners/partners.routes');

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/partners', partnersRoutes);
  return app;
}

const MOCK_PARTNER = {
  _id: PARTNER_ID,
  account_id: ACTIVE_ACCOUNT_ID,
  name: 'Acme',
  phone_number: '+963991234567',
  city_id: null,
  linked_account_id: null,
  is_active: true,
  is_deleted: false,
  created_by: ACTIVE_USER_ID,
};

const LINKED_PARTNER = {
  _id: PARTNER_ID,
  account_id: ACTIVE_ACCOUNT_ID,
  name: 'Local Nickname',
  phone_number: '+963991234567',
  city_id: null,
  linked_account_id: LINKED_ACCOUNT_ID,
  is_active: true,
  is_deleted: false,
  created_by: ACTIVE_USER_ID,
};

// Mirrors the real controller wiring: the serializer projects `official`,
// `linked_account`, retired phone (null for linked), and `coverage.cities`
// from the hydration context the service builds. The test context builder
// hydrates a linked account name + served cities so the endpoint assertions
// can exercise the locked response shape without a DB.
function buildTestContext(partners) {
  const accountsByLinkedAccountId = new Map([
    [LINKED_ACCOUNT_ID, { _id: LINKED_ACCOUNT_ID, name: 'Official Logistics Co' }],
  ]);
  const coverageCitiesByPartnerId = new Map();
  for (const partner of partners) {
    if (partner.linked_account_id) {
      coverageCitiesByPartnerId.set(String(partner._id), [
        { id: CITY_ID, name: 'Damascus', name_ar: 'دمشق' },
      ]);
    } else if (partner.city_id) {
      coverageCitiesByPartnerId.set(String(partner._id), [
        { id: String(partner.city_id), name: 'Hama', name_ar: 'حماة' },
      ]);
    } else {
      coverageCitiesByPartnerId.set(String(partner._id), []);
    }
  }
  return { accountsByLinkedAccountId, coverageCitiesByPartnerId, locale: undefined };
}

describe('Partners endpoint requirements (spec suite)', () => {
  let app;

  beforeEach(() => {
    app = buildApp();
    jest.clearAllMocks();
    mockAccountRoles = ['admin'];
    mockSkipAccountContext = false;
    partnersService.createPartner.mockResolvedValue(MOCK_PARTNER);
    partnersService.listPartners.mockResolvedValue([MOCK_PARTNER]);
    partnersService.getPartnerById.mockResolvedValue(MOCK_PARTNER);
    partnersService.updatePartner.mockResolvedValue({ ...MOCK_PARTNER, name: 'Acme Updated' });
    partnersService.deletePartner.mockResolvedValue(undefined);
    partnersService.buildPartnersDisplayContext.mockImplementation(async (partners) =>
      buildTestContext(Array.isArray(partners) ? partners : [partners]),
    );
  });

  describe('account context and role enforcement', () => {
    it('REQ: 400 when active account context is missing', async () => {
      mockSkipAccountContext = true;
      const res = await request(app).get('/partners');
      expect(res.status).toBe(400);
    });

    it('REQ: 403 when active account role is not admin or operations', async () => {
      mockAccountRoles = ['driver'];
      const res = await request(app).get('/partners');
      expect(res.status).toBe(403);
    });

    it('REQ: operations role can list partners', async () => {
      mockAccountRoles = ['operations'];
      const res = await request(app).get('/partners');
      expect(res.status).toBe(200);
    });
  });

  describe('POST /partners', () => {
    it('REQ: returns 201 with partner data', async () => {
      const res = await request(app)
        .post('/partners')
        .send({ name: 'Acme', phone_number: '0991234567' });

      expect(res.status).toBe(201);
      expect(res.body.message_key).toBe('success.partner_created');
      expect(res.body.data).toMatchObject({ name: 'Acme' });
    });

    it('REQ: forwards account_id from req.account._id', async () => {
      await request(app).post('/partners').send({ name: 'Acme', phone_number: '0991234567' });

      expect(partnersService.createPartner).toHaveBeenCalledWith(
        expect.objectContaining({ account_id: ACTIVE_ACCOUNT_ID }),
      );
    });

    it('REQ: forwards created_by from req.user.user_id', async () => {
      await request(app).post('/partners').send({ name: 'Acme', phone_number: '0991234567' });

      expect(partnersService.createPartner).toHaveBeenCalledWith(
        expect.objectContaining({ created_by: ACTIVE_USER_ID }),
      );
    });

    it('REQ: rejects invalid phone', async () => {
      const res = await request(app)
        .post('/partners')
        .send({ name: 'Acme', phone_number: '12345' });

      expect(res.status).toBe(400);
      expect(res.body.message).toBe('validation_failed');
      expect(res.body.errors[0].message_key).toBe('validation.partner_phone_invalid');
      expect(partnersService.createPartner).not.toHaveBeenCalled();
    });

    it('REQ: rejects request without phone_number', async () => {
      const res = await request(app).post('/partners').send({ name: 'Acme' });

      expect(res.status).toBe(400);
      expect(res.body.message).toBe('validation_failed');
      expect(res.body.errors[0].field).toBe('phone_number');
      expect(res.body.errors[0].message_key).toBe('validation.partner_phone_invalid');
      expect(partnersService.createPartner).not.toHaveBeenCalled();
    });

    it('REQ: rejects phone_number: null', async () => {
      const res = await request(app).post('/partners').send({ name: 'Acme', phone_number: null });

      expect(res.status).toBe(400);
      expect(res.body.message).toBe('validation_failed');
      expect(res.body.errors[0].field).toBe('phone_number');
      expect(res.body.errors[0].message_key).toBe('validation.partner_phone_invalid');
      expect(partnersService.createPartner).not.toHaveBeenCalled();
    });

    it('REQ: rejects empty phone_number string', async () => {
      const res = await request(app).post('/partners').send({ name: 'Acme', phone_number: '' });

      expect(res.status).toBe(400);
      expect(res.body.message).toBe('validation_failed');
      expect(res.body.errors[0].field).toBe('phone_number');
      expect(res.body.errors[0].message_key).toBe('validation.partner_phone_invalid');
      expect(partnersService.createPartner).not.toHaveBeenCalled();
    });

    it('REQ: rejects whitespace-only phone_number', async () => {
      const res = await request(app).post('/partners').send({ name: 'Acme', phone_number: '   ' });

      expect(res.status).toBe(400);
      expect(res.body.message).toBe('validation_failed');
      expect(res.body.errors[0].field).toBe('phone_number');
      expect(res.body.errors[0].message_key).toBe('validation.partner_phone_invalid');
      expect(partnersService.createPartner).not.toHaveBeenCalled();
    });

    it('REQ: returns 409 for partner_duplicate_phone', async () => {
      partnersService.createPartner.mockRejectedValue(new Error('partner_duplicate_phone'));

      const res = await request(app)
        .post('/partners')
        .send({ name: 'Acme', phone_number: '0991234567' });

      expect(res.status).toBe(409);
      expect(res.body.message_key).toBe('validation.partner_duplicate_phone');
    });

    it('REQ: rejects client-supplied account_id', async () => {
      const res = await request(app)
        .post('/partners')
        .send({ name: 'Acme', phone_number: '0991234567', account_id: 'something' });

      expect(res.status).toBe(400);
    });

    it('REQ: rejects client-supplied linked_account_id on create', async () => {
      const res = await request(app).post('/partners').send({
        name: 'Acme',
        phone_number: '0991234567',
        linked_account_id: LINKED_ACCOUNT_ID,
      });

      expect(res.status).toBe(400);
    });

    it('REQ: rejects client-supplied created_by', async () => {
      const res = await request(app)
        .post('/partners')
        .send({ name: 'Acme', phone_number: '0991234567', created_by: 'other' });

      expect(res.status).toBe(400);
    });
  });

  describe('GET /partners', () => {
    it('REQ: returns active non-deleted partners by default', async () => {
      const res = await request(app).get('/partners');

      expect(res.status).toBe(200);
      expect(res.body.message_key).toBe('success.partners_fetched');
      expect(partnersService.listPartners).toHaveBeenCalledWith(
        expect.objectContaining({
          account_id: ACTIVE_ACCOUNT_ID,
          include_inactive: false,
        }),
      );
    });

    it('REQ: forwards include_inactive', async () => {
      await request(app).get('/partners?include_inactive=true');

      expect(partnersService.listPartners).toHaveBeenCalledWith(
        expect.objectContaining({ include_inactive: true }),
      );
    });

    it('REQ: forwards phone', async () => {
      await request(app).get('/partners?phone=0991234567');

      expect(partnersService.listPartners).toHaveBeenCalledWith(
        expect.objectContaining({ phone: '0991234567' }),
      );
    });

    it('REQ: forwards name', async () => {
      await request(app).get('/partners?name=Acme');

      expect(partnersService.listPartners).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Acme' }),
      );
    });

    it('REQ: forwards city_id', async () => {
      await request(app).get(`/partners?city_id=${CITY_ID}`);

      expect(partnersService.listPartners).toHaveBeenCalledWith(
        expect.objectContaining({ city_id: CITY_ID }),
      );
    });

    it('REQ: forwards linked_account_id', async () => {
      await request(app).get(`/partners?linked_account_id=${LINKED_ACCOUNT_ID}`);

      expect(partnersService.listPartners).toHaveBeenCalledWith(
        expect.objectContaining({ linked_account_id: LINKED_ACCOUNT_ID }),
      );
    });
  });

  describe('GET /partners/:id', () => {
    it('REQ: returns partner in active account', async () => {
      const res = await request(app).get(`/partners/${PARTNER_ID}`);

      expect(res.status).toBe(200);
      expect(res.body.message_key).toBe('success.partner_fetched');
      expect(res.body.data).toMatchObject({ name: 'Acme' });
      expect(partnersService.getPartnerById).toHaveBeenCalledWith({
        id: PARTNER_ID,
        account_id: ACTIVE_ACCOUNT_ID,
      });
    });

    it('REQ: returns 404 for partner_not_found', async () => {
      partnersService.getPartnerById.mockRejectedValue(new Error('partner_not_found'));

      const res = await request(app).get(`/partners/${PARTNER_ID}`);

      expect(res.status).toBe(404);
      expect(res.body.message_key).toBe('validation.partner_not_found');
    });
  });

  describe('PATCH /partners/:id', () => {
    it('REQ: updates partner', async () => {
      const res = await request(app)
        .patch(`/partners/${PARTNER_ID}`)
        .send({ name: 'Acme Updated' });

      expect(res.status).toBe(200);
      expect(res.body.message_key).toBe('success.partner_updated');
      expect(res.body.data.name).toBe('Acme Updated');
    });

    it('REQ: rejects linked_account_id on the generic account-scoped update', async () => {
      // linked_account_id is operator-admin-only. The generic
      // PATCH /partners/:id surface must reject it with a 400.
      const res = await request(app)
        .patch(`/partners/${PARTNER_ID}`)
        .send({ linked_account_id: LINKED_ACCOUNT_ID });

      expect(res.status).toBe(400);
      expect(partnersService.updatePartner).not.toHaveBeenCalled();
    });

    it('REQ: rejects null linked_account_id on the generic account-scoped update', async () => {
      const res = await request(app)
        .patch(`/partners/${PARTNER_ID}`)
        .send({ linked_account_id: null });

      expect(res.status).toBe(400);
      expect(partnersService.updatePartner).not.toHaveBeenCalled();
    });

    it('REQ: rejects unsupported fields', async () => {
      const res = await request(app).patch(`/partners/${PARTNER_ID}`).send({ unknown_field: 'x' });

      expect(res.status).toBe(400);
    });

    it('REQ: returns 409 for partner_duplicate_phone', async () => {
      partnersService.updatePartner.mockRejectedValue(new Error('partner_duplicate_phone'));

      const res = await request(app)
        .patch(`/partners/${PARTNER_ID}`)
        .send({ phone_number: '0991111111' });

      expect(res.status).toBe(409);
      expect(res.body.message_key).toBe('validation.partner_duplicate_phone');
    });

    it('REQ: returns 404 for partner_not_found', async () => {
      partnersService.updatePartner.mockRejectedValue(new Error('partner_not_found'));

      const res = await request(app).patch(`/partners/${PARTNER_ID}`).send({ name: 'X' });

      expect(res.status).toBe(404);
      expect(res.body.message_key).toBe('validation.partner_not_found');
    });

    it('REQ: allows clearing the nickname (name) on a linked partner', async () => {
      partnersService.updatePartner.mockResolvedValue({ ...LINKED_PARTNER, name: '' });

      const res = await request(app).patch(`/partners/${PARTNER_ID}`).send({ name: '' });

      expect(res.status).toBe(200);
      // service received the clear; route validation did not reject empty name
      expect(partnersService.updatePartner).toHaveBeenCalledWith(
        expect.objectContaining({ update: { name: '' } }),
      );
      // A cleared nickname projects as null (not ''), so a missing nickname is
      // unambiguous and clients show only the official name.
      expect(res.body.data.name).toBeNull();
    });

    it('REQ: returns validation.partner_linked_phone_not_editable for a linked phone mutation', async () => {
      partnersService.updatePartner.mockRejectedValue(
        new Error('partner_linked_phone_not_editable'),
      );

      const res = await request(app)
        .patch(`/partners/${PARTNER_ID}`)
        .send({ phone_number: '0991111111' });

      expect(res.status).toBe(400);
      expect(res.body.message_key).toBe('validation.partner_linked_phone_not_editable');
    });
  });

  describe('SHA-110 locked response shape', () => {
    it('REQ: off-platform partner exposes official:null, linked_account:null, real phone, coverage.cities', async () => {
      const res = await request(app).get('/partners');

      expect(res.status).toBe(200);
      const partner = res.body.data[0];
      expect(partner.official).toBeNull();
      expect(partner.linked_account).toBeNull();
      expect(partner.phone_number).toBe('+963991234567');
      expect(partner.coverage).toEqual({ cities: expect.any(Array) });
    });

    it('REQ: linked partner exposes official indicator, linked_account identity, null phone, and served coverage', async () => {
      partnersService.listPartners.mockResolvedValue([LINKED_PARTNER]);

      const res = await request(app).get('/partners');

      expect(res.status).toBe(200);
      const partner = res.body.data[0];
      // official indicator present + consistent with the service-route concept
      expect(partner.official).toEqual({ key: 'official', label: expect.any(String) });
      // account-owned official identity, separate from the local nickname
      expect(partner.linked_account).toEqual({
        id: LINKED_ACCOUNT_ID,
        name: 'Official Logistics Co',
      });
      expect(partner.name).toBe('Local Nickname');
      // phone retired once linked
      expect(partner.phone_number).toBeNull();
      // coverage from the linked account's served cities
      expect(partner.coverage.cities).toEqual([
        { id: CITY_ID, name: 'Damascus', name_ar: 'دمشق' },
      ]);
    });
  });

  describe('DELETE /partners/:id', () => {
    it('REQ: soft deletes partner', async () => {
      const res = await request(app).delete(`/partners/${PARTNER_ID}`);

      expect(res.status).toBe(200);
      expect(res.body.message_key).toBe('success.partner_deleted');
      expect(partnersService.deletePartner).toHaveBeenCalledWith({
        id: PARTNER_ID,
        account_id: ACTIVE_ACCOUNT_ID,
      });
    });

    it('REQ: returns 404 for partner_not_found', async () => {
      partnersService.deletePartner.mockRejectedValue(new Error('partner_not_found'));

      const res = await request(app).delete(`/partners/${PARTNER_ID}`);

      expect(res.status).toBe(404);
      expect(res.body.message_key).toBe('validation.partner_not_found');
    });
  });

  describe('GET /partners/customer-shipment-candidates (removed)', () => {
    const FROM_CITY_ID = '507f1f77bcf86cd7994390a1';
    const TO_CITY_ID = '507f1f77bcf86cd7994390a2';

    it('REQ: the endpoint is no longer routable', async () => {
      // The route was removed; the surviving `/partners/:id` GET
      // captures the path with an invalid id, so the response is a
      // 400 from the partnerId validator. Either way, the dedicated
      // customer-shipment-candidates flow is gone.
      const res = await request(app)
        .get('/partners/customer-shipment-candidates')
        .query({ from_city_id: FROM_CITY_ID, to_city_id: TO_CITY_ID });
      expect([400, 404]).toContain(res.status);
    });
  });
});
