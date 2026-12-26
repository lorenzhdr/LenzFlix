// Start des Dienstes. `node server.mjs --health` prüft einen laufenden Dienst (Healthcheck des Containers).
import { createServer, get } from 'node:http';
import { ConfigError, loadConfig, readHost, readPort } from './src/config.mjs';
import { createHandler } from './src/http.mjs';

function start() {
  const config = loadConfig(process.env);
  // Fremde Fehlertexte können Adressen mit Schlüsseln enthalten, deshalb nie ausgeben.
  const crash = () => { console.error('dienst: unerwarteter Fehler'); process.exit(1); };
  process.on('uncaughtException', crash);
  process.on('unhandledRejection', crash);

  const handler = createHandler({ config });
  const server = createServer({ maxHeaderSize: 8192, headersTimeout: 10000, requestTimeout: 15000, keepAliveTimeout: 30000 }, handler);
  handler.attach(server);
  server.maxConnections = 256;
  server.on('error', (err) => { console.error(`dienst: ${err.code === 'EADDRINUSE' ? 'PORT ist belegt' : 'Start fehlgeschlagen'}`); process.exit(1); });
  server.listen(config.port, config.host, () => console.log(`dienst: bereit auf Port ${config.port}`));

  const stop = () => {
    server.close(() => process.exit(0));
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

function health() {
  const host = readHost(process.env);
  const req = get({ host: host === '0.0.0.0' ? '127.0.0.1' : host, port: readPort(process.env), path: '/healthz', timeout: 3000 }, (res) => {
    res.resume();
    process.exit(res.statusCode === 200 ? 0 : 1);
  });
  req.on('timeout', () => req.destroy());
  req.on('error', () => process.exit(1));
}

try {
  if (process.argv.includes('--health')) health();
  else start();
} catch (err) {
  console.error(err instanceof ConfigError ? `Konfiguration: ${err.message}` : 'dienst: Start fehlgeschlagen');
  process.exit(1);
}
