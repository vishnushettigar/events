/**
 * POST /api/events/register-team (temple admin, role 2).
 * Auth and Prisma are mocked; no database needed. Run with:
 *   npm run test:unit -- register_team
 */
import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

const prisma = {
  settings: { findUnique: jest.fn() },
  profile: { findMany: jest.fn() },
  mst_event: { findUnique: jest.fn() },
  team_event_registration: { findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn(), create: jest.fn() },
  audit_log: { create: jest.fn() }
};

jest.unstable_mockModule('../src/utils/prismaClient.js', () => ({ default: prisma }));
jest.unstable_mockModule('../src/services/systemService.js', () => ({}));
jest.unstable_mockModule('../src/middleware/auth.js', () => ({
  authenticate: (req, res, next) => {
    req.user = { id: 1, role: 2, temple_id: 7 };
    next();
  },
  requireRole: () => (req, res, next) => next()
}));

const { default: eventRoutes } = await import('../src/routes/eventRoutes.js');

const app = express();
app.use(express.json());
app.use('/api/events', eventRoutes);

const body = (o = {}) => ({ temple_id: 7, event_id: 10, member_user_ids: [1, 2, 3], ...o });

beforeEach(() => {
  Object.values(prisma).forEach(m => Object.values(m).forEach(f => f.mockReset()));
  prisma.settings.findUnique.mockResolvedValue(null);
  prisma.profile.findMany.mockImplementation(async ({ where }) =>
    where.id.in.map(id => ({ id, temple_id: 7 })));
  prisma.mst_event.findUnique.mockResolvedValue({ id: 10, gender: 'MALE', event_type: { type: 'TEAM' } });
  prisma.team_event_registration.findMany.mockResolvedValue([]);
  prisma.team_event_registration.findFirst.mockResolvedValue(null);
  prisma.team_event_registration.create.mockImplementation(async ({ data }) => ({ id: 99, ...data }));
  prisma.audit_log.create.mockResolvedValue({});
});

describe('POST /api/events/register-team', () => {
  test('registers a team for the admin\'s own temple', async () => {
    const res = await request(app).post('/api/events/register-team').send(body());
    expect(res.status).toBe(201);
    expect(res.body.member_user_ids).toBe('1,2,3');
  });

  test('accepts numeric strings for ids', async () => {
    const res = await request(app).post('/api/events/register-team')
      .send(body({ temple_id: '7', event_id: '10', member_user_ids: ['1', '2'] }));
    expect(res.status).toBe(201);
  });

  test('rejects another temple (403) without touching the DB', async () => {
    const res = await request(app).post('/api/events/register-team').send(body({ temple_id: 8 }));
    expect(res.status).toBe(403);
    expect(prisma.team_event_registration.create).not.toHaveBeenCalled();
  });

  test('rejects an empty member list (400)', async () => {
    const res = await request(app).post('/api/events/register-team').send(body({ member_user_ids: [] }));
    expect(res.status).toBe(400);
  });

  test('rejects duplicate members (400)', async () => {
    const res = await request(app).post('/api/events/register-team').send(body({ member_user_ids: [1, 1, 2] }));
    expect(res.status).toBe(400);
    expect(prisma.team_event_registration.create).not.toHaveBeenCalled();
  });

  test('rejects a non-team event (400)', async () => {
    prisma.mst_event.findUnique.mockResolvedValue({ id: 10, gender: 'MALE', event_type: { type: 'INDIVIDUAL' } });
    const res = await request(app).post('/api/events/register-team').send(body());
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/not a team event/);
  });

  test('rejects members already in another team of the same event (409)', async () => {
    prisma.team_event_registration.findMany.mockResolvedValue([{ member_user_ids: '3,4,5' }]);
    const res = await request(app).post('/api/events/register-team').send(body());
    expect(res.status).toBe(409);
  });

  test('the same user may be in teams of different events', async () => {
    // findMany is scoped by event_id, so another event's team never appears;
    // assert the query is scoped that way and registration succeeds.
    const res = await request(app).post('/api/events/register-team').send(body({ event_id: 11 }));
    expect(res.status).toBe(201);
    expect(prisma.team_event_registration.findMany.mock.calls[0][0].where.event_id).toBe(11);
  });

  test('members from another temple are rejected (403)', async () => {
    prisma.profile.findMany.mockResolvedValue([{ id: 1, temple_id: 7 }, { id: 2, temple_id: 7 }, { id: 3, temple_id: 9 }]);
    const res = await request(app).post('/api/events/register-team').send(body());
    expect(res.status).toBe(403);
  });
});
