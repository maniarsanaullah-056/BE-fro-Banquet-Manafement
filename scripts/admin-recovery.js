import { issueRecoveryCode } from '../src/auth.js';
import { config } from '../src/config.js';
import { openDatabase } from '../src/db.js';

try {
  const email = process.argv[2] || process.env.ADMIN_EMAIL;
  if (!email) throw new Error('Pass the admin email after --.');
  const { uri, databaseName } = config();
  const { db, client } = await openDatabase(uri, databaseName);
  try {
    const code = await issueRecoveryCode(db, email);
    console.log('One-time recovery code (expires in 15 minutes):');
    console.log(code);
    console.log('Keep this code private. Enter it on the admin Forgot Password form.');
  } finally {
    await client.close();
  }
} catch (error) {
  console.error('Could not issue recovery code.', error.name === 'MongoServerError' ? error.code : error.message);
  process.exitCode = 1;
}
