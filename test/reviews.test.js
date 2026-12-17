import { publicReview } from '../src/reviews.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { createApp } from '../src/app.js';

test('only admin-approved feedback is public; hiding preserves the original inbox record', async (t) => {
  const token = 'c'.repeat(64);
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const rows = [{ _id: 'legacy-feedback', type: 'feedback', rating: 4, name: 'Legacy Guest', message: 'Legacy private note' }];
  const matches = (row, filter) => Object.entries(filter).every(([key, value]) =>
    value?.$in ? value.$in.includes(row[key]) : row[key] === value);
  const inbox = {
    insertOne: async (row) => rows.push(row),
    find(filter = {}, opts = {}) {
      let result = rows.filter((row) => matches(row, filter));
      if (opts.projection) result = result.map(({ _id, rating, publicReviewText, name, publicNameConsent, createdAt }) => ({ _id, rating, publicReviewText, name, publicNameConsent, createdAt }));
      return { sort() { return this; }, limit(n) { result = result.slice(0, n);return this; }, async toArray() { return result; } };
    },
    findOneAndUpdate: async (filter, update) => {
      const row = rows.find((entry) => matches(entry, filter));
      return row ? Object.assign(row, update.$set) : null;
    },
  };
  const db = {
    collection(name) {
      if (name === 'inbox') return inbox;
      if (name === 'sessions') return { findOne: async ({ _id }) => _id === tokenHash ? { adminId: 'admin' } : null };
      if (name === 'admins') return { findOne: async ({ _id }) => _id === 'admin' ? { _id, name: 'Admin' } : null };
      return {};
    },
  };
  const server = createApp({ db }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  const request = async (method, path, body, admin = false) => {
    const response = await fetch(base + path, {
      method, headers: { ...(admin ? { Cookie: 'banquet_session=' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json() };
  };
  const guest = await request('POST', '/customer-inbox/feedback', {
    name: 'Private Guest', rating: 5, message: 'Original text', reviewStatus: 'approved',
  });
  assert.equal(guest.status, 201);
  const id = guest.body.id;
  const message = await request('POST', '/customer-inbox/messages', { name: 'Guest', phone: '03001234567', message: 'Private contact message' });
  assert.equal(message.status, 201);
  assert.deepEqual((await request('GET', '/reviews')).body.reviews, []);
  assert.equal((await request('PATCH', '/admin/reviews/' + id, { approved: true, text: '' })).status, 401);
  assert.equal((await request('PATCH', '/admin/reviews/' + message.body.id, { approved: true, text: '' }, true)).status, 404);
  const pending = (await request('GET', '/customer-inbox', undefined, true)).body.entries.find((row) => row.id === id);
  assert.equal(pending.reviewStatus, 'pending');
  const approval = await request('PATCH', '/admin/reviews/' + id, {
    approved: true, text: 'Great hall. Email guest@example.test or +92 300 1234567',
  }, true);
  assert.equal(approval.status, 200);
  assert.deepEqual((await request('GET', '/reviews')).body.reviews, [{
    id, rating: 5, text: 'Great hall. Email [email hidden] or [phone hidden]', submittedAt: pending.createdAt,
  }]);
  assert.equal((await request('PATCH', '/admin/reviews/' + id, { approved: false }, true)).status, 200);
  assert.deepEqual((await request('GET', '/reviews')).body.reviews, []);
  const hidden = (await request('GET', '/customer-inbox', undefined, true)).body.entries.find((row) => row.id === id);
  assert.equal(hidden.message, 'Original text');
  assert.equal(hidden.name, 'Private Guest');
  assert.equal(hidden.reviewStatus, 'hidden');
  const named = await request('POST', '/customer-inbox/feedback', { name: 'Public Guest', rating: 4, publicNameConsent: true });
  assert.equal(named.status, 201);
  assert.deepEqual((await request('GET', '/reviews')).body.reviews, []);
  const namedApproval = await request('PATCH', '/admin/reviews/' + named.body.id, { approved: true, text: 'Thank you' }, true);
  const [published] = (await request('GET', '/reviews')).body.reviews;
  assert.equal(published.name, 'Public Guest');
  assert.equal(published.submittedAt, namedApproval.body.review.createdAt);

});

test('public metadata requires consent, uses submission time and suppresses contact details in the name', () => {
  const privateReview = { _id: 'r1', name: 'Private Guest', rating: 5, createdAt: '2026-12-16T18:23:00Z', approvedAt: '2026-12-17T05:00:00Z' };
  assert.deepEqual(publicReview(privateReview), { id: 'r1', rating: 5, text: '', submittedAt: '2026-12-16T18:23:00.000Z' });
  assert.equal(publicReview({ ...privateReview, publicNameConsent: true }).name, 'Private Guest');
  assert.equal(publicReview({ ...privateReview, publicNameConsent: true, name: 'guest@example.test' }).name, undefined);
  assert.equal(publicReview({ ...privateReview, publicNameConsent: true, name: '+92 300 1234567' }).name, undefined);
  assert.equal(publicReview({ ...privateReview, createdAt: 'not a date' }).submittedAt, undefined);
});
