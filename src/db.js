import { MongoClient } from 'mongodb';

export async function openDatabase(uri, databaseName) {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 6000 });
  try {
    await client.connect();
    const db = client.db(databaseName);
    await Promise.all([
      db.collection('admins').createIndex({ email: 1 }, { unique: true }),
      db.collection('sessions').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      db.collection('customers').createIndex({ phoneKey: 1 }, { unique: true }),
      db.collection('bookings').createIndex({ reference: 1 }, { unique: true }),
      db.collection('bookings').createIndex({ hallId: 1, eventDate: 1, status: 1 }),
      db.collection('bookings').createIndex({ customerId: 1 }),
      db.collection('payments').createIndex({ bookingId: 1, date: -1 }),
      db.collection('inbox').createIndex({ type: 1, createdAt: -1 }),
      db.collection('inbox').createIndex({ type: 1, reviewStatus: 1, approvedAt: -1, _id: 1 }),
      db.collection('locks').updateOne({ _id: 'business' }, { $setOnInsert: { version: 0 } }, { upsert: true }),
    ]);
    return { client, db };
  } catch (error) {
    await client.close();
    throw error;
  }
}

// Claim the write lock before reading state. A competing transaction retries
// against the committed data, so conflict checks and ledger limits hold.
export async function businessWrite({ client, db }, work) {
  return client.withSession((session) => session.withTransaction(async () => {
    await db.collection('locks').updateOne({ _id: 'business' }, { $inc: { version: 1 } }, { session });
    return work(session);
  }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } }));
}

export function snapshot({ client }, work) {
  return client.withSession((session) => session.withTransaction(() => work(session), { readConcern: { level: 'snapshot' } }));
}

export const asRecord = (doc) => {
  if (!doc) return null;
  const { _id, ...fields } = doc;
  return { id: _id, ...fields };
};
