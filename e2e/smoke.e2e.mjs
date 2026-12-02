// Duman testi: uygulama geçici bir profille açılır, sahte Ollama'ya bir mesaj gönderir ve yanıtı sohbette görür.
// Çalıştır: npm run test:e2e (önce vite build). Gerçek profile (%APPDATA%/sagent) dokunmaz.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';
import { startFakeOllama } from './fake-ollama.mjs';

const root = path.resolve(import.meta.dirname, '..');
const EXPECTED = 'E2E_OK';

test('app opens and answers a message', { timeout: 120_000 }, async () => {
  const fake = await startFakeOllama(`${EXPECTED} merhaba`);
  const profile = await mkdtemp(path.join(tmpdir(), 'sagent-e2e-profile-'));
  const project = await mkdtemp(path.join(tmpdir(), 'sagent-e2e-project-'));
  let app;
  try {
    await writeFile(path.join(project, 'README.md'), '# e2e\n');
    await writeFile(
      path.join(profile, 'sagent_settings.json'),
      JSON.stringify({
        apiProvider: 'ollama',
        localPort: fake.port,
        apiModel: 'fake:latest',
        lastProjectPath: project,
        autocomplete: false,
        unloadOtherModels: false,
        notificationsEnabled: false,
      }),
    );
    const env = { ...process.env };
    delete env.VITE_DEV_SERVER_URL;
    delete env.ELECTRON_RUN_AS_NODE;
    app = await _electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: root, env });
    app.process().stdout?.on('data', d => process.stdout.write(`[app] ${d}`));
    app.process().stderr?.on('data', d => process.stderr.write(`[app] ${d}`));

    const page = await app.firstWindow();
    await page.locator('textarea').first().fill('selam');
    await page.locator('button.b.pri').click();
    await page.locator('.assistant-text', { hasText: EXPECTED }).waitFor({ timeout: 30_000 });
    assert.ok(
      fake.requests.some(r => r === 'POST /api/chat'),
      fake.requests.join(', '),
    );
  } finally {
    await app?.close().catch(() => {});
    await fake.close();
    await rm(profile, { recursive: true, force: true });
    await rm(project, { recursive: true, force: true });
  }
});
