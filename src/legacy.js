import { randomUUID } from 'node:crypto';
import { businessWrite } from './db.js';
import { ApiError, assertTimeOrder, booking, expense, feedback, hall, id, message, parse, payment, phoneKey, settings, toPaisa } from './validation.js';

const timestamp = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : new Date().toISOString();
const recordId = (row) => parse(id, row.id);

export function prepareLegacy(backup, sqliteEntries = []) {
  const data = backup?.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ApiError(400, 'Use a Banquet Settings JSON backup.');
  const getRows = (key) => {
    const rows = data[`banquet_${key}`] ?? [];
    if (!Array.isArray(rows)) throw new ApiError(400, `Invalid backup collection: ${key}.`);
    return rows;
  };
  const tables = { halls: [], customers: [], bookings: [], payments: [], expenses: [], inbox: [], settings: [] };
  for (const row of getRows('halls')) {
    tables.halls.push({ ...parse(hall, row), _id: recordId(row), createdAt: timestamp(row.createdAt) });
  }
  const byHall = new Map(tables.halls.map((row) => [row._id, row]));
  const byPhone = new Map();
  const addCustomer = (row) => {
    if (typeof row.phone !== 'string' || !row.phone.trim()) throw new ApiError(400, 'A legacy customer has no phone number.');
    const key = phoneKey(row.phone.trim());
    const previous = byPhone.get(key);
    if (previous) return previous;
    const doc = {
      _id: row.id ? recordId(row) : randomUUID(), phoneKey: key, phone: row.phone.trim(),
      name: String(row.name || row.customerName || '').trim(), email: String(row.email || '').trim(), createdAt: timestamp(row.createdAt),
    };
    byPhone.set(key, doc);
    tables.customers.push(doc);
    return doc;
  };
  for (const row of getRows('customers')) addCustomer(row);
  for (const row of getRows('bookings')) {
    const { totalAmount, ...fields } = parse(booking, row);
    assertTimeOrder(fields);
    const bookedHall = byHall.get(fields.hallId);
    if (!bookedHall || totalAmount === undefined || typeof row.reference !== 'string' || !row.reference.trim()) {
      throw new ApiError(400, `Booking ${row.id} has a missing hall, total, or reference.`);
    }
    const customer = addCustomer(fields);
    tables.bookings.push({
      ...fields, _id: recordId(row), reference: row.reference.trim().toUpperCase(),
      hallName: row.hallName || bookedHall.name, customerId: customer._id,
      phoneKey: customer.phoneKey, totalPaisa: toPaisa(totalAmount), createdAt: timestamp(row.createdAt),
    });
  }
  const bookingIds = new Set(tables.bookings.map((row) => row._id));
  for (const row of getRows('payments')) {
    const { amount, ...fields } = parse(payment, row);
    if (!bookingIds.has(fields.bookingId) || !fields.date) throw new ApiError(400, `Payment ${row.id} has a missing booking or date.`);
    tables.payments.push({ ...fields, _id: recordId(row), amountPaisa: toPaisa(amount), createdAt: timestamp(row.createdAt) });
  }
  for (const row of getRows('expenses')) {
    const { amount, ...fields } = parse(expense, row);
    tables.expenses.push({ ...fields, _id: recordId(row), amountPaisa: toPaisa(amount), createdAt: timestamp(row.createdAt) });
  }
  for (const row of [...getRows('contact_messages').map((entry) => ({ ...entry, type: 'messages' })), ...sqliteEntries]) {
    if (!['feedback', 'messages'].includes(row.type)) throw new ApiError(400, 'Unknown legacy inbox entry type.');
    tables.inbox.push({
      ...parse(row.type === 'feedback' ? feedback : message, row), _id: randomUUID(),
      type: row.type, createdAt: timestamp(row.createdAt),
    });
  }
  if (data.banquet_settings) tables.settings.push({ _id: 'business', ...parse(settings, data.banquet_settings) });
  for (const [name, rows] of Object.entries(tables)) {
    if (new Set(rows.map((row) => row._id)).size !== rows.length) throw new ApiError(400, `Duplicate record IDs in ${name}.`);
  }
  if (new Set(tables.bookings.map((row) => row.reference)).size !== tables.bookings.length) {
    throw new ApiError(400, 'Duplicate booking references in backup.');
  }
  return tables;
}

export async function applyLegacy(connection, tables) {
  await businessWrite(connection, async (session) => {
    for (const [name, rows] of Object.entries(tables)) {
      const collection = connection.db.collection(name);
      if (await collection.findOne({}, { session })) throw new ApiError(409, `Import needs an empty business database. ${name} already has records.`);
      if (rows.length) await collection.insertMany(rows, { session });
    }
  });
}
