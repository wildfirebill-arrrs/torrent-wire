import path from 'node:path';
import { createApp } from './app';

const rawPort = process.env.PORT?.trim();
const port = Number.parseInt(rawPort && rawPort !== '0' ? rawPort : '8787', 10);
const host = process.env.HOST?.trim() || '127.0.0.1';
const dataDirRaw = process.env.TORRENT_WIRE_DATA_DIR?.trim() || process.env.WIRE_DATA_DIR?.trim();
const dataDir = dataDirRaw ? path.resolve(dataDirRaw) : undefined;

if (!Number.isFinite(port) || port < 1 || port > 65535) {
  console.error('PORT must be a number between 1 and 65535.');
  process.exit(1);
}

const context = createApp(dataDir ? { dataDir } : {});

const server = context.app.listen(port, host, () => {
  console.log(`Torrent Wire is running at http://${host}:${port}`);
  console.log(`Data folder: ${context.store.dataDir}`);
  const { autoRefresh, refreshIntervalMinutes } = context.store.config.settings;
  console.log(
    autoRefresh
      ? `Feed refresh interval: every ${refreshIntervalMinutes} minute${refreshIntervalMinutes === 1 ? '' : 's'}.`
      : 'Auto refresh is off. Use Refresh now to update the wire.',
  );
});

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${port} is already in use. Set PORT to a free port and try again.`);
  } else {
    console.error(`Server error: ${error.message}`);
  }
  process.exit(1);
});

context.start();

let shuttingDown = false;
async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close();
  await context.stop();
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown();
});

process.on('SIGTERM', () => {
  void shutdown();
});
