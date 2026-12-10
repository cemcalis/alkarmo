// Testler her çalıştırmada ayrı, geçici PostgreSQL veritabanını kullanır.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const dir = fs.mkdtempSync(path.resolve('data/verify-'));
async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
const port = await freePort(), dbPort = await freePort();
let server, exited = false;
async function run(args, env = {}) {
  const child = spawn(process.execPath, args, { stdio: 'inherit', env: { ...process.env, ...env } });
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${args.join(' ')} başarısız (${code})`)));
  });
}
try {
  await run(['scripts/build-server.mjs']);
  server = spawn(process.execPath, ['scripts/local.mjs'], { stdio: 'inherit', env: { ...process.env,
    LOCAL_DATA_DIR: dir, LOCAL_DB_PORT: String(dbPort), PORT: String(port),
    REQUIRE_ADMIN_2FA: '1', LOCAL_QUICK_ACCESS: '0', TCMB_ENABLED: '0', JOBS_ENABLED: '0',
  } });
  server.on('exit', () => { exited = true; });
  let ready = false;
  for (let i = 0; i < 120; i++) {
    if (exited) throw new Error('Test sunucusu kapandı.');
    try { ready = (await fetch(`http://localhost:${port}/api/health`)).ok; } catch {}
    if (ready) break;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  if (!ready) throw new Error('Test sunucusu zamanında başlamadı.');
  const credentials = JSON.parse(fs.readFileSync(path.join(dir, 'credentials.json')));
  await run(['scripts/run-tests.mjs']);
  await run(['--test', 'test/reporting.test.mjs']);
  const bin = await import(`@embedded-postgres/${process.platform}-${process.arch}`);
  await run(['--test', '--test-concurrency=1', 'test/server.test.mjs'], {
    TEST_DATABASE_URL: `postgres://postgres:${credentials.password}@127.0.0.1:${dbPort}/postgres`,
    PG_DUMP_PATH: path.join(path.dirname(bin.postgres), 'pg_dump'),
  });
  if (!process.argv.includes('--api-only')) await run(['test/e2e.mjs'], { BASE_URL: `http://localhost:${port}`, SETUP_TOKEN: credentials.setupToken });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (server && !exited) {
    const stopped = new Promise(resolve => server.once('exit', resolve));
    server.kill('SIGTERM');
    await stopped;
  }
  fs.rmSync(dir, { recursive: true, force: true });
}
