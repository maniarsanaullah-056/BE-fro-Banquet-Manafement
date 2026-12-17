import { randomBytes, randomUUID } from 'node:crypto';
import { asRecord, businessWrite, snapshot } from './db.js';
import {
  ApiError, assertBookingCompletion, assertTimeOrder, booking, expense, hall, parse, payment, phoneKey, today, toPaisa,
} from './validation.js';

export const bookingRecord = (doc) => {
  const { totalPaisa, phoneKey: ignored, ...fields } = asRecord(doc);
  return { ...fields, totalAmount: totalPaisa / 100 };
};

export const amountRecord = (doc) => {
  const { amountPaisa, ...fields } = asRecord(doc);
  return { ...fields, amount: amountPaisa / 100 };
};

export const financials = (totalPaisa, paidPaisa) => {
  const remainingPaisa = Math.max(0, totalPaisa - paidPaisa);
  return {
    total: totalPaisa / 100,
    paid: paidPaisa / 100,
    remaining: remainingPaisa / 100,
    paymentStatus: paidPaisa <= 0 ? 'unpaid' : remainingPaisa > 0 ? 'partial' : 'paid',
  };
};

const netPaisa = (entries) => entries.reduce((sum, entry) => sum + (entry.type === 'refund' ? -1 : 1) * entry.amountPaisa, 0);
const inPaisa = ({ amount, ...fields }) => ({ ...fields, amountPaisa: toPaisa(amount) });
const dateNow = () => new Date().toISOString();
const overlap = (data, id) => ({
  hallId: data.hallId, eventDate: data.eventDate, status: { $in: ['confirmed', 'completed'] },
  startTime: { $lt: data.endTime }, endTime: { $gt: data.startTime },
  ...(id ? { _id: { $ne: id } } : {}),
});

async function find(collection, id, label, session) {
  const item = await collection.findOne({ _id: id }, { session });
  if (!item) throw new ApiError(404, `${label} not found.`);
  return item;
}

export function business(connection) {
  const { db } = connection;
  const halls = db.collection('halls');
  const bookings = db.collection('bookings');
  const customers = db.collection('customers');
  const payments = db.collection('payments');
  const expenses = db.collection('expenses');
  const settings = db.collection('settings');
  const write = (work) => businessWrite(connection, work);
  const paymentHistory = (id, session) => payments.find({ bookingId: id }, { session }).sort({ date: -1, _id: 1 }).toArray();

  const putBooking = (raw, { publicRequest = false, id } = {}) => write(async (session) => {
    const previous = id ? await find(bookings, id, 'Booking', session) : null;
    const data = parse(booking, { ...(previous ? bookingRecord(previous) : {}), ...raw, ...(publicRequest ? { status: 'pending' } : {}) });
    assertTimeOrder(data);
    const completing = data.status === 'completed' && previous?.status !== 'completed';
    if (completing) assertBookingCompletion(previous, data.eventDate);
    if (previous?.status === 'completed' && data.status === 'completed' && data.eventDate !== previous.eventDate) {
      throw new ApiError(409, 'The scheduled date of a completed booking cannot be changed.');
    }
    if ((publicRequest || !previous || data.eventDate !== previous.eventDate) && data.eventDate < today()) {
      throw new ApiError(400, 'Event date cannot be in the past.');
    }
    const selectedHall = await find(halls, data.hallId, 'Hall', session);
    if (!selectedHall.isActive && (!previous || previous.hallId !== data.hallId || (data.status === 'confirmed' && previous.status !== 'confirmed'))) {
      throw new ApiError(409, 'This hall is inactive.');
    }
    const changedCapacity = !previous || previous.hallId !== data.hallId || previous.guestCount !== data.guestCount;
    if (changedCapacity && (data.guestCount < selectedHall.minGuests || data.guestCount > selectedHall.capacity)) {
      throw new ApiError(400, `This hall allows ${selectedHall.minGuests} to ${selectedHall.capacity} guests.`);
    }
    if ((publicRequest || data.status === 'confirmed') && await bookings.findOne(overlap(data, id), { session })) {
      throw new ApiError(409, 'This hall already has a booking for that time.');
    }
    const { totalAmount, ...fields } = data;
    const totalPaisa = toPaisa(publicRequest ? selectedHall.pricePerEvent : totalAmount ?? selectedHall.pricePerEvent);
    if (previous && totalPaisa < netPaisa(await paymentHistory(id, session))) {
      throw new ApiError(409, 'Booking total cannot be lower than the net paid amount.');
    }
    const key = phoneKey(data.phone);
    const details = { name: data.customerName, phone: data.phone, ...(data.email ? { email: data.email } : {}) };
    const newCustomer = { _id: randomUUID(), createdAt: dateNow() };
    const update = publicRequest
      ? { $setOnInsert: { ...newCustomer, ...details } }
      : { $set: details, $setOnInsert: newCustomer };
    const customer = await customers.findOneAndUpdate(
      { phoneKey: key }, update,
      { session, upsert: true, returnDocument: 'after' },
    );
    const doc = {
      ...previous, ...fields,
      _id: id || randomUUID(), reference: previous?.reference || `BK-${data.eventDate.replaceAll('-', '')}-${randomBytes(6).toString('hex').toUpperCase()}`,
      hallName: selectedHall.name, customerId: customer._id, phoneKey: key, totalPaisa,
      createdAt: previous?.createdAt || dateNow(), updatedAt: dateNow(),
      ...(completing ? { completedAt: dateNow() } : {}),
    };
    if (doc.status !== 'completed') delete doc.completedAt;
    await bookings.replaceOne({ _id: doc._id }, doc, { session, upsert: true });
    return bookingRecord(doc);
  });

  const putHall = (raw, id) => write(async (session) => {
    const previous = id ? asRecord(await find(halls, id, 'Hall', session)) : null;
    const data = parse(hall, { ...previous, ...raw });
    if (data.minGuests > data.capacity) throw new ApiError(400, 'Minimum guests cannot exceed capacity.');
    const doc = { ...data, _id: id || randomUUID(), createdAt: previous?.createdAt || dateNow(), updatedAt: dateNow() };
    await halls.replaceOne({ _id: doc._id }, doc, { upsert: true, session });
    if (previous && previous.name !== doc.name) {
      await bookings.updateMany({ hallId: id }, { $set: { hallName: doc.name } }, { session });
    }
    return asRecord(doc);
  });

  return {
    async listHalls(activeOnly = false, session) {
      return (await halls.find(activeOnly ? { isActive: true } : {}, { session }).sort({ name: 1 }).toArray()).map(asRecord);
    },
    putHall,
    removeHall: (id) => write(async (session) => {
      await find(halls, id, 'Hall', session);
      if (await bookings.findOne({ hallId: id }, { session })) throw new ApiError(409, 'Deactivate a hall with booking history.');
      await halls.deleteOne({ _id: id }, { session });
    }),
    async available(query) {
      assertTimeOrder(query);
      const item = await find(halls, query.hallId, 'Hall');
      return item.isActive && !(await bookings.findOne(overlap(query)));
    },
    putBooking,
    removeBooking: (id) => write(async (session) => {
      await find(bookings, id, 'Booking', session);
      if (await payments.findOne({ bookingId: id }, { session })) throw new ApiError(409, 'Bookings with payment history can be cancelled.');
      await bookings.deleteOne({ _id: id }, { session });
    }),
    track: ({ reference, phone }) => snapshot(connection, async (session) => {
      const doc = await bookings.findOne({ reference, phoneKey: phoneKey(phone) }, { session });
      if (!doc) throw new ApiError(404, 'No booking matches this reference and phone number.');
      const { customerId, email, ...publicFields } = bookingRecord(doc);
      const entries = await paymentHistory(doc._id, session);
      return { booking: publicFields, financials: financials(doc.totalPaisa, netPaisa(entries)) };
    }),
    invoice(id) {
      return snapshot(connection, async (session) => {
        const doc = await find(bookings, id, 'Booking', session);
        const entries = await paymentHistory(id, session);
        return {
          booking: bookingRecord(doc), payments: entries.map(amountRecord),
          financials: financials(doc.totalPaisa, netPaisa(entries)), settings: await this.getSettings(session),
        };
      });
    },
    addPayment: (raw) => write(async (session) => {
      const entry = inPaisa(parse(payment, raw));
      const doc = await find(bookings, entry.bookingId, 'Booking', session);
      const paid = netPaisa(await paymentHistory(entry.bookingId, session));
      if (entry.type === 'refund' && entry.amountPaisa > paid) throw new ApiError(409, 'Refund exceeds the available paid amount.');
      if (entry.type !== 'refund' && (doc.status === 'cancelled' || entry.amountPaisa > doc.totalPaisa - paid)) {
        throw new ApiError(409, doc.status === 'cancelled' ? 'This booking is cancelled.' : 'Payment exceeds the remaining balance.');
      }
      const row = { ...entry, _id: randomUUID(), date: entry.date || today(), createdAt: dateNow() };
      await payments.insertOne(row, { session });
      const newPaid = paid + (row.type === 'refund' ? -1 : 1) * row.amountPaisa;
      return { payment: amountRecord(row), financials: financials(doc.totalPaisa, newPaid) };
    }),
    removePayment: (id) => write(async (session) => {
      const row = await find(payments, id, 'Payment', session);
      const rest = (await paymentHistory(row.bookingId, session)).filter((entry) => entry._id !== id);
      if (row.type !== 'refund' && netPaisa(rest) < 0) throw new ApiError(409, 'Delete related refunds before deleting this payment.');
      await payments.deleteOne({ _id: id }, { session });
    }),
    async putExpense(raw, id) {
      const previous = id ? amountRecord(await find(expenses, id, 'Expense')) : null;
      const fields = inPaisa(parse(expense, { ...previous, ...raw }));
      const doc = { _id: id || randomUUID(), ...fields, createdAt: previous?.createdAt || dateNow(), updatedAt: dateNow() };
      const result = await expenses.replaceOne({ _id: doc._id }, doc, { upsert: !id });
      if (id && !result.matchedCount) throw new ApiError(404, 'Expense not found.');
      return amountRecord(doc);
    },
    async removeExpense(id) {
      if (!(await expenses.deleteOne({ _id: id })).deletedCount) throw new ApiError(404, 'Expense not found.');
    },
    async getSettings(session) {
      const row = asRecord(await settings.findOne({ _id: 'business' }, { session }));
      if (!row) return {};
      const { id, ...fields } = row;
      return fields;
    },
    async updateSettings(fields) {
      await settings.updateOne({ _id: 'business' }, { $set: fields }, { upsert: true });
      return this.getSettings();
    },
    bootstrap() {
      return snapshot(connection, async (session) => {
        const hallRows = await this.listHalls(false, session);
        const bookingRows = await bookings.find({}, { session }).sort({ eventDate: 1, startTime: 1 }).toArray();
        const customerRows = await customers.find({}, { session }).sort({ name: 1 }).toArray();
        const paymentRows = await payments.find({}, { session }).sort({ date: -1 }).toArray();
        const expenseRows = await expenses.find({}, { session }).sort({ date: -1 }).toArray();
        return {
          halls: hallRows, bookings: bookingRows.map(bookingRecord),
          customers: customerRows.map((row) => {
            const { phoneKey: ignored, ...record } = asRecord(row);
            return record;
          }),
          payments: paymentRows.map(amountRecord), expenses: expenseRows.map(amountRecord),
          settings: await this.getSettings(session),
        };
      });
    },
    async reports() {
      const data = await this.bootstrap();
      const paid = new Map();
      let received = 0;
      let refunded = 0;
      let expensesTotal = 0;
      for (const item of data.payments) {
        const amount = toPaisa(item.amount);
        if (item.type === 'refund') refunded += amount;
        else received += amount;
        paid.set(item.bookingId, (paid.get(item.bookingId) || 0) + (item.type === 'refund' ? -amount : amount));
      }
      for (const item of data.expenses) expensesTotal += toPaisa(item.amount);
      const outstanding = data.bookings.filter(({ status }) => status !== 'cancelled')
        .reduce((sum, row) => sum + Math.max(0, toPaisa(row.totalAmount) - (paid.get(row.id) || 0)), 0);
      return {
        totalBookings: data.bookings.length, received: received / 100, refunded: refunded / 100,
        expenses: expensesTotal / 100, netProfit: (received - refunded - expensesTotal) / 100,
        outstandingBalance: outstanding / 100,
      };
    },
  };
}
