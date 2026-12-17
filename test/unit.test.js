import { assertBookingCompletion } from '../src/validation.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { financials } from '../src/business.js';
import { prepareLegacy } from '../src/legacy.js';
import { assertTimeOrder, date, feedback, payment, phoneKey, toPaisa } from '../src/validation.js';

test('payment precision and statuses', () => {
  assert.deepEqual(financials(3000, 2000), { total: 30, paid: 20, remaining: 10, paymentStatus: 'partial' });
  assert.equal(financials(3000, 3000).paymentStatus, 'paid');
  assert.equal(financials(3000, 0).paymentStatus, 'unpaid');
  assert.equal(toPaisa(10.01), 1001);
  const base = { bookingId: 'b1', type: 'refund' };
  assert.equal(payment.safeParse({ ...base, amount: 10.019 }).success, false);
  assert.equal(payment.safeParse({ ...base, amount: -2 }).success, false);
  assert.equal(payment.parse({ ...base, amount: '35.70' }).amount, 35.7);
});

test('booking time, real calendar dates and Pakistani phone variants', () => {
  assert.throws(() => assertTimeOrder({ startTime: '20:00', endTime: '19:00' }));
  assert.doesNotThrow(() => assertTimeOrder({ startTime: '19:00', endTime: '20:00' }));
  assert.equal(date.safeParse('2030-02-30').success, false);
  assert.equal(phoneKey('+92 300-1234567'), '03001234567');
});

test('feedback accepts stars from 1 to 5', () => {
  for (const rating of [0, 1.5, 6, '5']) assert.equal(feedback.safeParse({ name: 'Guest', rating }).success, false);
  assert.equal(feedback.parse({ name: 'Guest', rating: 5 }).rating, 5);
});

test('legacy conversion preserves linked IDs and excludes old credentials', () => {
  const data = {
    banquet_admin: { password: 'old-demo-only' },
    banquet_halls: [{ id: 'h1', name: 'Hall', capacity: 100, minGuests: 10, pricePerEvent: 200 }],
    banquet_customers: [{ id: 'c1', name: 'Guest', phone: '03001234567' }],
    banquet_bookings: [{ id: 'b1', reference: 'bk-123', customerName: 'Guest', phone: '+92 3001234567',
      eventType: 'Wedding', hallId: 'h1', eventDate: '2030-03-01', startTime: '18:00', endTime: '20:00',
      guestCount: 30, totalAmount: 200 }],
    banquet_payments: [{ id: 'p1', bookingId: 'b1', type: 'advance', amount: 30.01, date: '2030-02-01' }],
  };
  const tables = prepareLegacy({ data }, [{ type: 'feedback', name: 'Guest', rating: 5, message: 'Nice hall' }]);
  assert.equal(tables.bookings[0].customerId, 'c1');
  assert.equal(tables.bookings[0].reference, 'BK-123');
  assert.equal(tables.payments[0].bookingId, 'b1');
  assert.equal(tables.payments[0].amountPaisa, 3001);
  assert.equal(tables.inbox[0].rating, 5);
  assert.equal(JSON.stringify(tables).includes('old-demo-only'), false);
  assert.throws(() => prepareLegacy({ data: { ...data, banquet_bookings: [] } }), /missing booking/);
});

test('only an existing confirmed booking can be completed on its scheduled day', () => {
  const row = { status: 'confirmed', eventDate: '2030-01-10' };
  assert.throws(() => assertBookingCompletion(row, row.eventDate, '2030-01-05'), /date has not arrived/);
  assert.throws(() => assertBookingCompletion(row, row.eventDate, '2030-01-11'), /scheduled event date/);
  assert.throws(() => assertBookingCompletion({ ...row, status: 'cancelled' }, row.eventDate, row.eventDate), /Confirm this booking/);
  assert.throws(() => assertBookingCompletion(null, row.eventDate, row.eventDate), /Confirm this booking/);
  assert.throws(() => assertBookingCompletion(row, '2030-01-05', '2030-01-05'), /Save the new event date/);
  assert.doesNotThrow(() => assertBookingCompletion(row, row.eventDate, row.eventDate));
});
