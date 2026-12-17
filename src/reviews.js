import { z } from 'zod';

export const reviewModeration = z.discriminatedUnion('approved', [
  z.object({ approved: z.literal(true), text: z.string().trim().max(2000) }),
  z.object({ approved: z.literal(false) }),
]);

export function redactPublicReview(text = '') {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email hidden]')
    .replace(/(?:\+?\d[\d(). \t-]{6,}\d)(?!\d)/g, (candidate) =>
      candidate.replace(/\D/g, '').length >= 9 ? '[phone hidden]' : candidate)
    .trim();
}

export function publicReview(row) {
  return { id: String(row._id), rating: row.rating, text: redactPublicReview(row.publicReviewText) };
}
