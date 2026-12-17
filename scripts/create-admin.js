import { createAdmin } from '../src/auth.js';
import { config } from '../src/config.js';
import { openDatabase } from '../src/db.js';

try {
  const { ADMIN_NAME, ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_PHONE } = process.env;
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD) throw new Error('Set ADMIN_EMAIL and ADMIN_PASSWORD before creating an admin.');
  const { uri, databaseName } = config();
  const connection = await openDatabase(uri, databaseName);
  try {
    const admin = await createAdmin(connection.db, { name: ADMIN_NAME || 'Banquet Admin', email: ADMIN_EMAIL, phone: ADMIN_PHONE || '' }, ADMIN_PASSWORD);
    console.log(`Admin created for ${admin.email}.`);
  } finally {
    await connection.client.close();
  }
} catch (error) {
  console.error(error.code === 11000 ? 'This admin email already exists.' : `Creation failed. ${error.name === 'MongoServerError' ? error.code : error.message}`);
  process.exitCode = 1;
}
