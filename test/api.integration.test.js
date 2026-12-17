import { today } from '../src/validation.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { createApp } from '../src/app.js';
import { createAdmin } from '../src/auth.js';
import { openDatabase } from '../src/db.js';
import { applyLegacy, prepareLegacy } from '../src/legacy.js';

test('Banquet HTTP API against a MongoDB replica set', async (t) => {
  const uri = process.env.MONGODB_TEST_URI;
  assert.ok(uri, 'Set MONGODB_TEST_URI to a MongoDB replica set URI.');
  const connection = await openDatabase(uri, `banquet_test_${randomUUID().replaceAll('-', '')}`);
  t.after(async () => {
    try { await connection.db.dropDatabase(); }
    finally { await connection.client.close(); }
  });
  const server = createApp(connection).listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api`;
  let cookie = '';
  async function request(method, path, { body, admin, headers = {} } = {}) {
    const response = await fetch(base + path, {
      method,
      headers: { ...(admin ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: response.status === 204 ? null : await response.json(), headers: response.headers };
  }

  let hall;
  let booking;
  let refund;
  let finalPayment;
  const publicBooking = {
    customerName: 'Guest', phone: '+92 3001234567', email: 'guest@example.test',
    eventType: 'Wedding', eventDate: '2099-03-12', startTime: '18:00', endTime: '22:00', guestCount: 75,
  };

  await t.test('database health, origin policy and admin session', async () => {
    assert.equal((await request('GET', '/health')).body.database, 'mongodb');
    assert.equal((await request('GET', '/health', { headers: { Origin: 'https://other.example' } })).status, 403);
    assert.equal((await request('GET', '/admin/bootstrap')).status, 401);
    await createAdmin(connection.db, { name: 'Test Admin', email: 'test@example.test' }, 'test-password-only');
    const bad = await request('POST', '/auth/login', { body: { email: 'test@example.test', password: 'incorrect' } });
    assert.equal(bad.status, 401);
    const good = await request('POST', '/auth/login', { body: { email: 'test@example.test', password: 'test-password-only' } });
    assert.equal(good.status, 200);
    assert.ok(good.headers.get('set-cookie').includes('HttpOnly'));
    assert.equal(good.body.admin.passwordHash, undefined);
    cookie = good.headers.get('set-cookie').split(';')[0];
    assert.equal((await request('GET', '/auth/me', { admin: true })).body.admin.email, 'test@example.test');
  });

  await t.test('hall, booking validation, concurrent confirmation and tracking', async () => {
    const created = await request('POST', '/admin/halls', {
      admin: true, body: { name: 'Rose Hall', capacity: 100, minGuests: 10, pricePerEvent: 1000.55, pricingType: 'hour' },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    hall = created.body;
    assert.equal((await request('GET', '/halls')).body[0].id, hall.id);
    const payload = { ...publicBooking, hallId: hall.id, status: 'confirmed', totalAmount: 1 };
    assert.equal((await request('POST', '/bookings', { body: { ...payload, guestCount: 101 } })).status, 400);
    assert.equal((await request('POST', '/bookings', { body: { ...payload, endTime: '15:00' } })).status, 400);
    const slots = [];
    for (let i = 0; i < 2; i += 1) {
      const result = await request('POST', '/bookings', { body: payload });
      assert.equal(result.status, 201, JSON.stringify(result.body));
      assert.equal(result.body.status, 'pending');
      assert.equal(result.body.totalAmount, 1000.55);
      slots.push(result.body);
    }
    const confirmed = await Promise.all(slots.map((row) => request('PATCH', `/admin/bookings/${row.id}/status`, { admin: true, body: { status: 'confirmed' } })));
    assert.deepEqual(confirmed.map((row) => row.status).sort(), [200, 409]);
    booking = confirmed.find((row) => row.status === 200).body;
    const tracked = await request('POST', '/bookings/track', { body: { reference: booking.reference, phone: '03001234567' } });
    assert.equal(tracked.body.booking.status, 'confirmed');
    assert.equal(tracked.body.financials.remaining, 1000.55);
    assert.equal((await request('POST', '/bookings/track', { body: { reference: booking.reference, phone: '03001234568' } })).status, 404);
    const query = new URLSearchParams({ hallId: hall.id, eventDate: publicBooking.eventDate, startTime: '20:00', endTime: '23:00' });
    assert.equal((await request('GET', `/availability?${query}`)).body.available, false);
    query.set('startTime', '22:00');
    assert.equal((await request('GET', `/availability?${query}`)).body.available, true);
    assert.equal((await request('DELETE', `/admin/halls/${hall.id}`, { admin: true })).status, 409);
  });

  await t.test('scheduled-day completion is enforced and preserved in bootstrap', async () => {
    const future = await request('PATCH', `/admin/bookings/${booking.id}/status`, { admin: true, body: { status: 'completed' } });
    assert.equal(future.status, 409);
    assert.match(future.body.error, /date has not arrived/);
    const rescheduleAndComplete = await request('PATCH', `/admin/bookings/${booking.id}`, { admin: true, body: { status: 'completed', eventDate: today() } });
    assert.equal(rescheduleAndComplete.status, 409);
    const event = await request('POST', '/admin/bookings', { admin: true, body: {
      ...publicBooking, hallId: hall.id, status: 'confirmed', eventDate: today(),
    } });
    assert.equal(event.status, 201, JSON.stringify(event.body));
    const completed = await request('PATCH', `/admin/bookings/${event.body.id}/status`, { admin: true, body: { status: 'completed' } });
    assert.equal(completed.status, 200, JSON.stringify(completed.body));
    assert.equal(completed.body.status, 'completed');
    assert.ok(completed.body.completedAt);
    const bootstrap = await request('GET', '/admin/bootstrap', { admin: true });
    assert.equal(bootstrap.body.bookings.find((row) => row.id === event.body.id).status, 'completed');
    const params = new URLSearchParams({ hallId: hall.id, eventDate: today(), startTime: '19:00', endTime: '21:00' });
    assert.equal((await request('GET', `/availability?${params}`)).body.available, false);
  });

  await t.test('decimal payment, refund limits, balance, deletion and reports', async () => {
    const pay = (type, amount) => request('POST', '/admin/payments', { admin: true, body: { bookingId: booking.id, type, amount } });
    const paid = await Promise.all([pay('final', 1000.55), pay('final', 1000.55)]);
    assert.deepEqual(paid.map((row) => row.status).sort(), [201, 409]);
    finalPayment = paid.find((row) => row.status === 201).body.payment;
    assert.equal((await pay('refund', 1000.56)).status, 409);
    const part = await pay('refund', 200.15);
    assert.equal(part.status, 201, JSON.stringify(part.body));
    refund = part.body.payment;
    assert.equal(part.body.financials.paid, 800.4);
    assert.equal(part.body.financials.remaining, 200.15);
    assert.equal((await request('DELETE', `/admin/payments/${finalPayment.id}`, { admin: true })).status, 409);
    assert.equal((await request('DELETE', `/admin/bookings/${booking.id}`, { admin: true })).status, 409);
    const invoice = await request('GET', `/admin/invoices/${booking.id}`, { admin: true });
    assert.equal(invoice.body.payments.length, 2);
    assert.equal(invoice.body.financials.remaining, 200.15);
    const expense = await request('POST', '/admin/expenses', { admin: true, body: { title: 'Lights', category: 'Utilities', amount: 70.1, date: '2099-03-12' } });
    assert.equal(expense.status, 201);
    assert.equal((await request('PATCH', `/admin/expenses/${expense.body.id}`, { admin: true, body: { amount: 75.1 } })).body.amount, 75.1);
    const reports = await request('GET', '/admin/reports/summary', { admin: true });
    assert.equal(reports.body.refunded, 200.15);
    assert.equal(reports.body.netProfit, 725.3);
    assert.equal((await request('DELETE', `/admin/payments/${refund.id}`, { admin: true })).status, 204);
    assert.equal((await request('GET', `/admin/invoices/${booking.id}`, { admin: true })).body.financials.remaining, 0);
    assert.equal((await request('DELETE', `/admin/expenses/${expense.body.id}`, { admin: true })).status, 204);
  });

  await t.test('public messages and ratings, private inbox, settings and logout', async () => {
    assert.equal((await request('POST', '/customer-inbox/messages', { body: { name: 'Guest', phone: '03001234567', message: 'Prices?' } })).status, 201);
    assert.equal((await request('POST', '/customer-inbox/feedback', { body: { name: 'Guest', rating: 6 } })).status, 400);
    assert.equal((await request('POST', '/customer-inbox/feedback', { body: { name: 'Guest', rating: 4 } })).status, 201);
    assert.equal((await request('GET', '/customer-inbox')).status, 401);
    const inbox = await request('GET', '/customer-inbox', { admin: true });
    assert.equal(inbox.body.entries.length, 2);
    assert.equal(inbox.body.entries.find((entry) => entry.rating).rating, 4);
    const changed = await request('PATCH', '/admin/settings', { admin: true, body: { businessName: 'Test Banquet' } });
    assert.equal(changed.body.businessName, 'Test Banquet');
    const state = await request('GET', '/admin/bootstrap', { admin: true });
    assert.equal(state.body.customers.length, 1);
    assert.equal(state.body.bookings.length, 2);
    assert.equal(state.body.settings.businessName, 'Test Banquet');
    const updatePassword = (currentPassword) => request('PATCH', '/auth/password', {
      admin: true, body: { currentPassword, newPassword: 'new-test-password-only' },
    });
    assert.equal((await updatePassword('wrong-old-password')).status, 400);
    assert.equal((await updatePassword('test-password-only')).status, 204);
    assert.equal((await request('POST', '/auth/logout', { admin: true })).status, 204);
    assert.equal((await request('GET', '/auth/me', { admin: true })).status, 401);
    assert.equal((await request('POST', '/auth/login', {
      body: { email: 'test@example.test', password: 'new-test-password-only' },
    })).status, 200);
  });

  await t.test('legacy import uses an empty database and preserves records', async () => {
    const legacy = await openDatabase(uri, `banquet_test_${randomUUID().replaceAll('-', '')}`);
    try {
      const tables = prepareLegacy({ data: { banquet_halls: [{ id: 'hall_old', name: 'Old Hall', capacity: 100, minGuests: 10, pricePerEvent: 300 }] } });
      await applyLegacy(legacy, tables);
      assert.equal((await legacy.db.collection('halls').findOne({ _id: 'hall_old' })).pricePerEvent, 300);
      await assert.rejects(applyLegacy(legacy, tables), /already has records/);
    } finally {
      await legacy.db.dropDatabase();
      await legacy.client.close();
    }
  });
});
