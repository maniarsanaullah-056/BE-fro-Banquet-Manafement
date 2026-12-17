import { readFile } from 'node:fs/promises';
import { config } from '../src/config.js';
import { openDatabase } from '../src/db.js';
import { applyLegacy, prepareLegacy } from '../src/legacy.js';

try {
  const args = process.argv.slice(2);
  const backupPath = args[0];
  const sqliteIndex = args.indexOf('--sqlite');
  if (!backupPath || backupPath.startsWith('--') || (sqliteIndex >= 0 && !args[sqliteIndex + 1])) {
    throw new Error('Usage: npm run import:legacy -- backup.json [--sqlite inbox.sqlite] [--apply]');
  }
  const backup = JSON.parse(await readFile(backupPath, 'utf8'));
  let inbox = [];
  if (sqliteIndex >= 0) {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(args[sqliteIndex + 1], { readOnly: true });
    try {
      inbox = db.prepare('SELECT type, name, phone, email, message, rating, createdAt FROM customer_inbox').all();
    } finally {
      db.close();
    }
  }
  const tables = prepareLegacy(backup, inbox);
  const counts = Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, rows.length]));
  if (args.includes('--apply')) {
    const { uri, databaseName } = config();
    const connection = await openDatabase(uri, databaseName);
    try {
      await applyLegacy(connection, tables);
      console.log('Import completed.', counts);
    } finally {
      await connection.client.close();
    }
  } else {
    console.log('Dry run passed. No records written.', counts);
  }
} catch (error) {
  console.error('Import failed.', error.issues?.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ') || error.message);
  process.exitCode = 1;
}
