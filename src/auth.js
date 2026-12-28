import { createHash, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Router } from 'express';
import { ApiError, login, parse, passwordChange, passwordReset, profile, email as emailSchema } from './validation.js';

const scrypt = promisify(scryptCallback);
const options = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const lifetime = 8 * 60 * 60 * 1000;
const cookieName = 'banquet_session';
const tokenHash = (token) => createHash('sha256').update(token).digest('hex');

export async function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  const key = await scrypt(password, salt, 64, options);
  return { salt, key: key.toString('hex') };
}

const publicAdmin = ({ _id, name, email, phone }) => ({ id: _id, name, email, phone, role: 'admin' });

export async function createAdmin(db, profileData, password) {
  const fields = parse(profile, profileData);
  if (password.length < 12 || password.length > 128) throw new ApiError(400, 'Use an admin password of 12 to 128 characters.');
  const admin = { _id: randomUUID(), ...fields, passwordHash: await hashPassword(password), createdAt: new Date() };
  await db.collection('admins').insertOne(admin);
  return publicAdmin(admin);
}

/** Only trusted operators with database access can issue recovery codes. */
export async function issueRecoveryCode(db, email) {
  const normalizedEmail = parse(emailSchema, email);
  const code = randomBytes(24).toString('hex');
  const result = await db.collection('admins').updateOne(
    { email: normalizedEmail },
    { $set: { recovery: { hash: tokenHash(code), expiresAt: new Date(Date.now() + 15 * 60 * 1000) } } },
  );
  if (!result.matchedCount) throw new ApiError(404, 'Admin account not found.');
  return code;
}

export async function resetAdminPassword(db, input) {
  const { email, code, newPassword } = parse(passwordReset, input);
  const admins = db.collection('admins');
  const filter = { email, 'recovery.hash': tokenHash(code), 'recovery.expiresAt': { $gt: new Date() } };
  const admin = await admins.findOne(filter);
  if (!admin) throw new ApiError(400, 'Invalid or expired recovery code.');
  const passwordHash = await hashPassword(newPassword);
  const result = await admins.updateOne(
    { ...filter, _id: admin._id, 'recovery.expiresAt': { $gt: new Date() }, 'passwordHash.key': admin.passwordHash.key },
    { $set: { passwordHash, sessionVersion: randomUUID() }, $unset: { recovery: '' } },
  );
  if (!result.matchedCount) throw new ApiError(400, 'Invalid or expired recovery code.');
}

function readSessionToken(req) {
  const cookie = (req.headers.cookie || '').split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${cookieName}=`));
  const token = cookie?.slice(cookieName.length + 1);
  return token && /^[a-f0-9]{64}$/.test(token) ? token : null;
}

export function auth({ db, secureCookie }) {
  const router = Router();
  const admins = db.collection('admins');
  const sessions = db.collection('sessions');
  const cookie = { httpOnly: true, secure: secureCookie, sameSite: 'strict', path: '/' };

  const requireAdmin = async (req, _res, next) => {
    const token = readSessionToken(req);
    if (!token) throw new ApiError(401, 'Sign in as an admin.');
    const id = tokenHash(token);
    const session = await sessions.findOne({ _id: id, expiresAt: { $gt: new Date() } });
    const admin = session && await admins.findOne({ _id: session.adminId });
    if (!admin || (session.sessionVersion ?? null) !== (admin.sessionVersion ?? null)) throw new ApiError(401, 'Sign in as an admin.');
    req.admin = publicAdmin(admin);
    req.sessionId = id;
    next();
  };

  router.post('/login', async (req, res) => {
    const { email, password } = parse(login, req.body);
    const admin = await admins.findOne({ email });
    const stored = admin?.passwordHash ?? { salt: '00000000000000000000000000000000', key: '00'.repeat(64) };
    const result = await hashPassword(password, stored.salt);
    const match = timingSafeEqual(Buffer.from(result.key, 'hex'), Buffer.from(stored.key, 'hex'));
    if (!admin || !match) throw new ApiError(401, 'Invalid email or password.');
    const oldToken = readSessionToken(req);
    if (oldToken) await sessions.deleteOne({ _id: tokenHash(oldToken) });
    const token = randomBytes(32).toString('hex');
    await sessions.insertOne({ _id: tokenHash(token), adminId: admin._id, sessionVersion: admin.sessionVersion ?? null, expiresAt: new Date(Date.now() + lifetime) });
    res.cookie(cookieName, token, { ...cookie, maxAge: lifetime }).json({ admin: publicAdmin(admin) });
  });
  router.post('/reset-password', async (req, res) => {
    await resetAdminPassword(db, req.body);
    res.clearCookie(cookieName, cookie).status(204).end();
  });
  router.get('/me', requireAdmin, (req, res) => res.json({ admin: req.admin }));
  router.patch('/me', requireAdmin, async (req, res) => {
    const data = parse(profile, { ...req.admin, ...req.body });
    const admin = await admins.findOneAndUpdate({ _id: req.admin.id }, { $set: data, $unset: { recovery: '' } }, { returnDocument: 'after' });
    res.json({ admin: publicAdmin(admin) });
  });
  router.patch('/password', requireAdmin, async (req, res) => {
    const { currentPassword, newPassword } = parse(passwordChange, req.body);
    const admin = await admins.findOne({ _id: req.admin.id });
    const current = await hashPassword(currentPassword, admin.passwordHash.salt);
    if (!timingSafeEqual(Buffer.from(current.key, 'hex'), Buffer.from(admin.passwordHash.key, 'hex'))) {
      throw new ApiError(400, 'Current password is incorrect.');
    }
    const result = await admins.updateOne(
      { _id: admin._id, 'passwordHash.key': admin.passwordHash.key },
      { $set: { passwordHash: await hashPassword(newPassword) }, $unset: { recovery: '' } },
    );
    if (!result.matchedCount) throw new ApiError(409, 'Password changed already. Try again.');
    await sessions.deleteMany({ adminId: admin._id, _id: { $ne: req.sessionId } });
    res.status(204).end();
  });
  router.post('/logout', async (req, res) => {
    const token = readSessionToken(req);
    if (token) await sessions.deleteOne({ _id: tokenHash(token) });
    res.clearCookie(cookieName, cookie).status(204).end();
  });
  return { router, requireAdmin };
}
