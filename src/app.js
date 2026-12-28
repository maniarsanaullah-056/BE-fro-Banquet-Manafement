import { randomUUID } from 'node:crypto';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { ZodError } from 'zod';
import { auth } from './auth.js';
import { business } from './business.js';
import { asRecord } from './db.js';
import { publicReview, redactPublicReview, reviewModeration } from './reviews.js';
import { ApiError, availability, feedback, id, message, parse, settings, statusUpdate, track } from './validation.js';

export function createApp(connection, { frontendOrigin = 'http://localhost:5173', secureCookie = false } = {}) {
  const { db } = connection;
  const app = express();
  const service = business(connection);
  const { router: authRoutes, requireAdmin } = auth({ db, secureCookie });
  const inbox = db.collection('inbox');
  const json = (action, status = 200) => async (req, res) => res.status(status).json(await action(req));
  const remove = (action) => async (req, res) => {
    await action(req);
    res.status(204).end();
  };
  const key = (req) => parse(id, req.params.id);
  const limit = (max) => rateLimit({
    windowMs: 15 * 60 * 1000, limit: max, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: 'Too many requests. Try again later.' },
  });

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const origin = req.get('origin');
    res.vary('Origin');
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    if (origin && origin !== frontendOrigin) return next(new ApiError(403, 'This website origin is not allowed.'));
    if (origin) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Access-Control-Allow-Credentials', 'true');
      res.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      res.set('Access-Control-Allow-Headers', 'Content-Type');
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  });
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', json(async () => {
    await db.command({ ping: 1 });
    return { status: 'ok', database: 'mongodb' };
  }));
  app.use('/api/auth/login', limit(15));
  app.use('/api/auth/reset-password', limit(10));
  app.use('/api/auth', authRoutes);

  app.get('/api/halls', json(() => service.listHalls(true)));
  app.get('/api/availability', limit(120), json(async (req) => ({
    available: await service.available(parse(availability, req.query)),
  })));
  app.post('/api/bookings', limit(40), json((req) => service.putBooking(req.body, { publicRequest: true }), 201));
  app.post('/api/bookings/track', limit(30), json((req) => service.track(parse(track, req.body))));

  const submitInbox = (type, schema) => json(async (req) => {
    const row = {
      _id: randomUUID(), ...parse(schema, req.body), type, createdAt: new Date().toISOString(),
      ...(type === 'feedback' ? { reviewStatus: 'pending' } : {}),
    };
    await inbox.insertOne(row);
    return { id: row._id };
  }, 201);
  app.post('/api/customer-inbox/messages', limit(30), submitInbox('messages', message));
  app.post('/api/customer-inbox/feedback', limit(30), submitInbox('feedback', feedback));
  app.get('/api/customer-inbox', requireAdmin, json(async () => ({
    entries: (await inbox.find().sort({ createdAt: -1, _id: 1 }).toArray()).map(asRecord),
  })));

  app.get('/api/reviews', limit(120), json(async () => {
    const rows = await inbox.find(
      { type: 'feedback', reviewStatus: 'approved', rating: { $in: [1, 2, 3, 4, 5] } },
      { projection: { rating: 1, publicReviewText: 1, name: 1, publicNameConsent: 1, createdAt: 1 } },
    ).sort({ approvedAt: -1, _id: 1 }).limit(12).toArray();
    return { reviews: rows.map(publicReview) };
  }));

  app.patch('/api/admin/reviews/:id', requireAdmin, json(async (req) => {
    const change = parse(reviewModeration, req.body);
    const filter = { _id: key(req), type: 'feedback', rating: { $in: [1, 2, 3, 4, 5] } };
    const update = change.approved
      ? { reviewStatus: 'approved', publicReviewText: redactPublicReview(change.text), approvedAt: new Date().toISOString() }
      : { reviewStatus: 'hidden' };
    const row = await inbox.findOneAndUpdate(filter, { $set: update }, { returnDocument: 'after' });
    if (!row) throw new ApiError(404, 'Review not found.');
    return { review: asRecord(row) };
  }));

  const admin = express.Router();
  admin.use(requireAdmin);
  admin.get('/bootstrap', json(() => service.bootstrap()));
  admin.get('/reports/summary', json(() => service.reports()));
  admin.get('/invoices/:id', json((req) => service.invoice(key(req))));
  admin.get('/settings', json(() => service.getSettings()));
  admin.patch('/settings', json((req) => service.updateSettings(parse(settings, req.body))));
  admin.post('/halls', json((req) => service.putHall(req.body), 201));
  admin.patch('/halls/:id', json((req) => service.putHall(req.body, key(req))));
  admin.delete('/halls/:id', remove((req) => service.removeHall(key(req))));
  admin.post('/bookings', json((req) => service.putBooking(req.body), 201));
  admin.patch('/bookings/:id', json((req) => service.putBooking(req.body, { id: key(req) })));
  admin.patch('/bookings/:id/status', json((req) => service.putBooking(parse(statusUpdate, req.body), { id: key(req) })));
  admin.delete('/bookings/:id', remove((req) => service.removeBooking(key(req))));
  admin.post('/payments', json((req) => service.addPayment(req.body), 201));
  admin.delete('/payments/:id', remove((req) => service.removePayment(key(req))));
  admin.post('/expenses', json((req) => service.putExpense(req.body), 201));
  admin.patch('/expenses/:id', json((req) => service.putExpense(req.body, key(req))));
  admin.delete('/expenses/:id', remove((req) => service.removeExpense(key(req))));
  app.use('/api/admin', admin);

  app.use((_req, _res, next) => next(new ApiError(404, 'API route not found.')));
  app.use((error, _req, res, _next) => {
    if (error instanceof ZodError) {
      return res.status(400).json({
        error: 'Check the submitted fields.',
        fields: error.issues.map(({ path, message: detail }) => ({ field: path.join('.'), message: detail })),
      });
    }
    if (error instanceof ApiError) return res.status(error.status).json({ error: error.message });
    if (error.code === 11000) return res.status(409).json({ error: 'A record with this unique value already exists.' });
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body.' });
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'The request is too large.' });
    if (error.code === 20) return res.status(503).json({ error: 'Booking and payment writes require a MongoDB replica set.' });
    console.error('API error', error.name, error.code || '');
    return res.status(500).json({ error: 'The server could not complete the request.' });
  });
  return app;
}
