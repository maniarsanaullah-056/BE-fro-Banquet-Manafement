import { once } from 'node:events';
import { createApp } from './app.js';
import { config } from './config.js';
import { openDatabase } from './db.js';

try {
  const settings = config();
  const connection = await openDatabase(settings.uri, settings.databaseName);
  const server = createApp(connection, settings).listen(settings.port, settings.host);
  try {
    await once(server, 'listening');
  } catch (error) {
    await connection.client.close();
    throw error;
  }
  console.log(`Banquet API listening on http://${settings.host}:${settings.port}`);
  const stop = () => server.close(() => {
    connection.client.close().catch(() => { process.exitCode = 1; });
  });
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
} catch (error) {
  console.error('Banquet API could not start.', error.name, error.code || '', error.name === 'Error' ? error.message : '');
  process.exitCode = 1;
}
