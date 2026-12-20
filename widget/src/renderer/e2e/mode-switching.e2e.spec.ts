import { test, expect } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { closeElectronApp } from './helpers/closeApp';
import { launchElectronApp } from './launchElectron';
import { waitForAppReady } from './helpers/appReady';

function makeTempProfile() {
  const base = path.join(os.tmpdir(), `homebot-e2e-modes-${Date.now()}`);
  if (fs.existsSync(base)) fs.rmSync(base, { recursive: true, force: true });
  fs.mkdirSync(base, { recursive: true });
  return base;
}

function seedConfig(dir: string) {
  const confDir = path.join(dir, 'config');
  // These UI scenarios do not need external MCP processes on startup.
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config', 'mcp-servers.json'), JSON.stringify({ servers: [] }));
  fs.writeFileSync(
    path.join(confDir, 'user-settings.json'),
    JSON.stringify({
      firstRun: false,
      telemetryEnabled: true,
      permissions: { delete_file: false },
      n8nUrl: 'http://localhost:5678',
      widgetHotkey: 'Ctrl+Shift+Space',
      alwaysOnTop: true,
      theme: 'dark',
    }, null, 2),
    'utf-8'
  );
}

test.describe('Mode switching', () => {
  // Was "all four modes" and clicked a Web button. Web mode went with the Web
  // Services panel, so this timed out for 30s on a locator that could never
  // resolve — the whole e2e workflow has been red ever since. Kept pointed at
  // modes that actually exist; add a case here when a mode is added.
  test('switches between modes', async () => {
    const tmp = makeTempProfile();
    seedConfig(tmp);
    const { app, page } = await launchElectronApp({ HOMEBOT_E2E: '1', NODE_ENV: 'test' }, tmp);
    await waitForAppReady(page);

    // Default mode is chat — the chat mode button should be active
    const chatBtn = page.locator('button.mode-btn', { hasText: 'Chat' });
    await expect(chatBtn).toHaveClass(/active/);

    // Switch to Automation mode
    const autoBtn = page.locator('button.mode-btn', { hasText: 'Automation' });
    await autoBtn.click();
    await expect(autoBtn).toHaveClass(/active/);
    await expect(chatBtn).not.toHaveClass(/active/);

    const more = page.getByRole('button', { name: 'More tools' });
    for (const button of [
      page.locator('button.mode-btn', { hasText: 'Image' }),
      page.locator('button.mode-btn', { hasText: 'Docs' }),
    ]) {
      await more.click();
      const name = (await button.innerText()).trim();
      await button.click();
      await expect(more).toHaveClass(/active/);
      await expect(more).toContainText(name);
      await expect(more).toHaveAttribute('aria-expanded', 'false');
      await expect(autoBtn).not.toHaveClass(/active/);
    }
    await chatBtn.click();
    await expect(chatBtn).toHaveClass(/active/);
    await expect(more).not.toContainText('Docs');

    await closeElectronApp(app);
  });

  test('chat mode shows message input', async () => {
    const tmp = makeTempProfile();
    seedConfig(tmp);
    const { app, page } = await launchElectronApp({ HOMEBOT_E2E: '1', NODE_ENV: 'test' }, tmp);
    await waitForAppReady(page);

    // In chat mode, the message input should be visible
    const input = page.getByLabel('Message HomeBot');
    await expect(input).toBeVisible();

    // Switch to Image mode — chat input should disappear
    await page.getByRole('button', { name: 'More tools' }).click();
    await page.getByRole('button', { name: 'Image', exact: true }).click();
    await expect(input).toHaveCount(0);

    // Switch back to Chat — input should reappear
    await page.locator('button.mode-btn', { hasText: 'Chat' }).click();
    await expect(page.getByLabel('Message HomeBot')).toBeVisible();

    await closeElectronApp(app);
  });
});
