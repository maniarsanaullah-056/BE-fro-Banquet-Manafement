import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createAdmin, issueRecoveryCode } from '../src/auth.js';
import { openDatabase } from '../src/db.js';

test('one-time password recovery, expiry, rotation, and session invalidation', async (t) => {
  const uri = process.env.MONGODB_TEST_URI || process.env.MONGODB_URI;
  assert.ok(uri, 'Set MONGODB_TEST_URI or MONGODB_URI.');
  const name = 'bqrec_' + randomUUID().replaceAll('-', '');
  const connection = await openDatabase(uri, name);
  const { db, client } = connection;
  const server = createApp(connection).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    try { await db.dropDatabase(); } finally { await client.close(); }
  });
  const base = 'http://127.0.0.1:' + server.address().port + '/api/auth';
  const email = 'recovery@example.test';
  const password = 'original-strong-password';
  const changed = 'replacement-strong-password';
  await createAdmin(db, { name: 'Recovery Test', email }, password);
  const request = (path, data, cookie) => fetch(base + path, {
    method: data ? 'POST' : 'GET',
    headers: { ...(data ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    ...(data ? { body: JSON.stringify(data) } : {}),
  });
  const login = await request('/login', { email, password });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await request('/me', undefined, cookie)).status, 200);
  const initial = await issueRecoveryCode(db, email);
  const code = await issueRecoveryCode(db, email);
  assert.notEqual(initial, code);
  const record = await db.collection('admins').findOne({ email });
  assert.notEqual(record.recovery.hash, code);
  assert.equal(record.recovery.hash.length, 64);
  const reset = (code, newPassword = changed, target = email) => request('/reset-password', { email: target, code, newPassword });
  assert.equal((await reset(initial)).status, 400);
  assert.equal((await reset(code, 'short')).status, 400);
  assert.equal((await reset(code, changed, 'other@example.test')).status, 400);
  await db.collection('admins').updateOne({ email }, { $set: { 'recovery.expiresAt': new Date(0) } });
  assert.equal((await reset(code)).status, 400);
  const latest = await issueRecoveryCode(db, email);
  const responses = await Promise.all([reset(latest), reset(latest)]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [204, 400]);
  assert.equal((await reset(latest)).status, 400);
  assert.equal((await request('/me', undefined, cookie)).status, 401);
  assert.equal((await request('/login', { email, password })).status, 401);
  assert.equal((await request('/login', { email, password: changed })).status, 200);
  assert.equal((await db.collection('admins').findOne({ email })).recovery, undefined);
});
