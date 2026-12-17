export function config(env = process.env) {
  if (!env.MONGODB_URI) throw new Error('Set MONGODB_URI in .env.');
  const port = Number(env.PORT || 5000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be between 1 and 65535.');
  const frontendOrigin = new URL(env.FRONTEND_ORIGIN || 'http://localhost:5173').origin;
  return {
    uri: env.MONGODB_URI,
    databaseName: env.MONGODB_DB || 'banquet',
    host: env.HOST || '127.0.0.1',
    port,
    frontendOrigin,
    secureCookie: env.COOKIE_SECURE === 'true',
  };
}
