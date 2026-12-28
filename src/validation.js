import { z } from 'zod';

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const parse = (schema, input) => schema.parse(input);
const required = (max = 120) => z.string().trim().min(1).max(max);
const optional = (max = 2000) => z.string().trim().max(max).default('');
const list = z.array(required(200)).max(50).default([]);
export const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
const optionalEmail = z.union([email, z.literal('')]).default('');
export const phoneKey = (value) => {
  const clean = value.replace(/[\s()-]/g, '');
  return /^(\+92|0092)3\d{9}$/.test(clean) ? clean.replace(/^(\+92|0092)/, '0') : clean;
};
const phone = required(35).refine((value) => /^\+?\d{10,15}$/.test(phoneKey(value)), 'Enter a valid phone number.');
export const id = required(120).regex(/^[a-zA-Z0-9_-]+$/);
export const date = z.iso.date();
export const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm time.');
const integer = z.union([z.number(), required(20).transform(Number)]).pipe(z.number().int().positive().max(100_000));
export const toPaisa = (value) => Math.round(Number(value) * 100);
const money = z.union([z.number(), required(24).regex(/^\d+(\.\d{1,2})?$/).transform(Number)])
  .pipe(z.number().min(0).max(1_000_000_000))
  .refine((value) => Math.abs(value * 100 - toPaisa(value)) < 0.0001, 'Use at most two decimal places.');
const positiveMoney = money.refine((value) => value > 0, 'Amount must be greater than zero.');

export const hall = z.object({
  name: required(), description: optional(), capacity: integer, minGuests: integer,
  pricePerEvent: money, pricePerHour: money.default(0), pricingType: z.enum(['event', 'hour']).default('event'),
  image: optional(1_400_000), gallery: z.array(required(2000)).max(50).default([]),
  facilities: list, cateringOptions: list, decorationOptions: list, seatingArrangements: list,
  isActive: z.boolean().default(true), featured: z.boolean().default(false),
});

export const bookingStatus = z.enum(['pending', 'confirmed', 'cancelled', 'completed']);
export const booking = z.object({
  customerName: required(), phone, email: optionalEmail, eventType: required(), hallId: id,
  eventDate: date, startTime: time, endTime: time, guestCount: integer, totalAmount: money.optional(),
  foodRequirements: optional(), cateringRequirements: optional(), decorationRequirements: optional(),
  stageRequirements: optional(), parkingRequirements: optional(), specialInstructions: optional(),
  additionalFacilities: list, status: bookingStatus.default('pending'),
});

export const track = z.object({ reference: required().toUpperCase(), phone });
export const availability = z.object({ hallId: id, eventDate: date, startTime: time, endTime: time });
export const statusUpdate = z.object({ status: bookingStatus });

export const payment = z.object({
  bookingId: id, amount: positiveMoney, type: z.enum(['advance', 'partial', 'final', 'payment', 'refund']).default('payment'),
  method: required(60).default('Cash'), date: date.optional(), reference: optional(120), notes: optional(),
});
export const expense = z.object({
  title: required(), category: required(80), amount: positiveMoney, date, description: optional(),
});
export const message = z.object({ name: required(), phone, email: optionalEmail, message: required(2000) });
export const feedback = z.object({
  name: required(), rating: z.number().int().min(1).max(5), message: optional(),
  publicNameConsent: z.boolean().default(false),
});
export const login = z.object({ email, password: z.string().min(1).max(128) });
export const passwordReset = z.object({
  email, code: z.string().trim().regex(/^[a-f0-9]{48}$/i).transform((value) => value.toLowerCase()),
  newPassword: z.string().min(12).max(128),
});
export const passwordChange = z.object({
  currentPassword: z.string().min(1).max(128), newPassword: z.string().min(12).max(128),
});
export const profile = z.object({ name: required(), email, phone: optional(35) });
export const settings = z.object({
  businessName: optional(150), tagline: optional(250), address: optional(500), phone: optional(120),
  email: optionalEmail, website: optional(500), currency: optional(12),
}).partial();

export const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Karachi' }).format(new Date());
export function assertTimeOrder({ startTime, endTime }) {
  if (endTime <= startTime) throw new ApiError(400, 'End time must be after start time.');
}

export function assertBookingCompletion(previous, eventDate, currentDate = today()) {
  if (previous?.status !== 'confirmed') throw new ApiError(409, 'Confirm this booking before marking it completed.');
  if (previous.eventDate !== eventDate) throw new ApiError(409, 'Save the new event date before marking this booking completed.');
  if (eventDate > currentDate) throw new ApiError(409, 'This booking cannot be completed yet. Its event date has not arrived.');
  if (eventDate !== currentDate) throw new ApiError(409, 'A booking can only be marked completed on its scheduled event date.');
}
