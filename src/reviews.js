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
  const submitted = typeof row.createdAt === 'string' || row.createdAt instanceof Date ? new Date(row.createdAt) : null;
  const name = typeof row.name === 'string' ? row.name.trim() : '';
  const showName = row.publicNameConsent === true && name && redactPublicReview(name) === name;
  return {
    id: String(row._id),
    rating: row.rating,
    text: redactPublicReview(row.publicReviewText),
    ...(showName ? { name } : {}),
    ...(submitted && Number.isFinite(submitted.getTime()) ? { submittedAt: submitted.toISOString() } : {}),
  };
}
