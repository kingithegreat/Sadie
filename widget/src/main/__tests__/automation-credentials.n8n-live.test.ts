/**
 * Automation Center → Credentials against a REAL local n8n (Docker).
 *
 * OPT-IN. Skipped unless HOMEBOT_N8N_LIVE_URL and HOMEBOT_N8N_LIVE_KEY_FILE
 * are set. The script does the setup (throwaway container, dummy owner,
 * minted API key) and tears it down:
 *
 *   cd widget && bash scripts/n8n-live-credentials-test.sh
 *
 * What it proves, end to end, with HomeBot's own code paths and dummy values:
 *   1. a credential saved in HomeBot is created in n8n via /api/v1/credentials
 *   2. deploying a workflow that names it by name wires its n8n id into the node
 *   3. triggering the webhook makes n8n use the (decrypted) credential, and the
 *      run result comes back through the same parser the automation runner uses
 *   4. editing the credential PATCHes n8n — the next run sends the new value
 *   5. the app's generated automation workflow deploys and answers its webhook
 *   6. the dummy secret never lands in the metadata file or the console
 */

const LIVE_URL = process.env.HOMEBOT_N8N_LIVE_URL;
const LIVE_KEY_FILE = process.env.HOMEBOT_N8N_LIVE_KEY_FILE;
const live = !!(LIVE_URL && LIVE_KEY_FILE);
const maybe = live ? describe : describe.skip;

const mockUserData = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'homebot-n8n-live-'));

jest.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: jest.fn(() => mockUserData),
    getAppPath: jest.fn(() => mockUserData),
    getVersion: jest.fn(() => '0.0.0-test'),
  },
  ipcMain: { on: jest.fn(), handle: jest.fn() },
  safeStorage: {
    isEncryptionAvailable: jest.fn(() => true),
    getSelectedStorageBackend: jest.fn(() => 'gnome_libsecret'),
    encryptString: jest.fn((v: string) => Buffer.from('ENC:' + Buffer.from(v).toString('base64'))),
    decryptString: jest.fn((b: Buffer) => {
      const s = b.toString();
      if (!s.startsWith('ENC:')) throw new Error('not ciphertext');
      return Buffer.from(s.slice(4), 'base64').toString();
    }),
  },
  BrowserWindow: { getAllWindows: jest.fn(() => []) },
}));

import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import axios from 'axios';
import { AddressInfo } from 'net';
import { randomBytes } from 'crypto';
import {
  registerN8nConnectionProvider,
  importWorkflow,
  activateWorkflow,
  deleteWorkflow,
  createAndActivateWorkflow,
  waitForWebhookRegistered,
} from '../n8n-api';
import { createCredentialStore, setCredentialStoreForTests, CredentialStore } from '../automation-credentials';
import { testCredential, deleteRemoteCredential } from '../automation-credential-sync';
import { loadIntegrationSecret, saveIntegrationSecret, getSettingsPath } from '../config-manager';
import { homebotWebhookHeaders } from '../webhook-auth';
import { extractN8nRunResult } from '../automation-n8n-result';

jest.setTimeout(120_000);

maybe('n8n live (Docker): credentials sync → deploy → webhook → result', () => {
  const apiKey = live ? fs.readFileSync(LIVE_KEY_FILE!, 'utf8').trim() : '';
  const dummyToken = `dummy-live-token-${randomBytes(6).toString('hex')}`;
  const dummyToken2 = `dummy-live-token-${randomBytes(6).toString('hex')}`;
  const credFile = path.join(mockUserData, 'automation-credentials.json');
  let store: CredentialStore;
  let server: http.Server;
  let port = 0;
  const seenTokens: string[] = [];
  const deployed: string[] = [];
  const logged: string[] = [];
  const spies: jest.SpyInstance[] = [];

  beforeAll(async () => {
    for (const m of ['log', 'warn', 'error', 'info'] as const) {
      spies.push(jest.spyOn(console, m).mockImplementation((...args: any[]) => {
        logged.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
      }));
    }
    registerN8nConnectionProvider(() => ({ baseUrl: LIVE_URL!, apiKey }));
    store = createCredentialStore({ filePath: credFile, secrets: { load: loadIntegrationSecret, save: saveIntegrationSecret } });
    setCredentialStoreForTests(store);

    // The "service" the credential is for: echoes the header it was sent,
    // and plays a stub Ollama for the generated automation workflow.
    server = http.createServer((req, res) => {
      if (req.url?.startsWith('/echo')) {
        const token = String(req.headers['x-dummy-token'] || '');
        seenTokens.push(token);
        res.writeHead(token ? 200 : 401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ token }));
        return;
      }
      if (req.url?.startsWith('/api/chat')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: { role: 'assistant', content: 'stub-ollama: automation ran' } }));
        return;
      }
      res.writeHead(404); res.end();
    });
    await new Promise<void>((r) => server.listen(0, '0.0.0.0', () => r()));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    for (const id of deployed) { try { await deleteWorkflow(id); } catch { /* best effort */ } }
    for (const c of store?.list() || []) { try { await deleteRemoteCredential(c); } catch { /* best effort */ } }
    setCredentialStoreForTests(null);
    server?.close();
    spies.forEach((s) => s.mockRestore());
  });

  function echoWorkflow(webhookPath: string) {
    return {
      name: `HomeBot livetest ${webhookPath}`,
      nodes: [
        { id: 'w1', name: 'Webhook', type: 'n8n-nodes-base.webhook', typeVersion: 1.1, position: [0, 0],
          webhookId: webhookPath, parameters: { httpMethod: 'POST', path: webhookPath, responseMode: 'responseNode', options: {} } },
        { id: 'h1', name: 'Call Service', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, position: [300, 0],
          parameters: { method: 'GET', url: `http://host.docker.internal:${port}/echo`, authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth', options: {} },
          // Named, not id'd — HomeBot must resolve it to the synced n8n id.
          credentials: { httpHeaderAuth: { name: 'Live Echo Key' } } },
        { id: 'r1', name: 'Respond', type: 'n8n-nodes-base.respondToWebhook', typeVersion: 1.1, position: [600, 0],
          parameters: { respondWith: 'json', responseBody: '={{ JSON.stringify({ output: "received:" + $json.token }) }}', options: {} } },
      ],
      connections: {
        Webhook: { main: [[{ node: 'Call Service', type: 'main', index: 0 }]] },
        'Call Service': { main: [[{ node: 'Respond', type: 'main', index: 0 }]] },
      },
      settings: { executionOrder: 'v1' },
    };
  }

  async function trigger(webhookPath: string) {
    const res = await axios.post(`${LIVE_URL}/webhook/${webhookPath}`, { message: 'run', automation_id: 'live' },
      { headers: homebotWebhookHeaders({ 'Content-Type': 'application/json' }), timeout: 30_000, validateStatus: () => true });
    return { status: res.status, text: extractN8nRunResult(res.data) };
  }

  test('a saved credential is created in n8n and tested from HomeBot', async () => {
    const saved = store.save({
      name: 'Live Echo Key', kind: 'apiKeyHeader',
      fields: { headerName: 'X-Dummy-Token', testUrl: `http://127.0.0.1:${port}/echo` },
      secrets: { headerValue: dummyToken },
    });
    expect(saved.status).toBe('not_synced');
    const tested = await testCredential(saved.id);
    expect(tested.n8nCredentialId).toBeTruthy();
    expect(tested.status).toBe('connected');
    expect(tested.statusNote).toMatch(/test URL accepted/i);
    const remote = await axios.get(`${LIVE_URL}/api/v1/credentials`, { headers: { 'X-N8N-API-KEY': apiKey } });
    expect(remote.data.data.map((c: any) => c.id)).toContain(tested.n8nCredentialId);
  });

  test('deploy wires the credential by name; the webhook run uses it and the result comes back', async () => {
    const webhookPath = `homebot/livetest/echo-${Date.now().toString(36)}`;
    const id = await importWorkflow(echoWorkflow(webhookPath));
    deployed.push(id);
    await activateWorkflow(id);
    expect(await waitForWebhookRegistered(webhookPath)).toBe(true);
    const wf = await axios.get(`${LIVE_URL}/api/v1/workflows/${id}`, { headers: { 'X-N8N-API-KEY': apiKey } });
    const node = wf.data.nodes.find((n: any) => n.name === 'Call Service');
    expect(node.credentials.httpHeaderAuth.id).toBe(store.findByName('Live Echo Key')!.n8nCredentialId);
    // HomeBot's auth guard was injected as well.
    expect(wf.data.nodes.some((n: any) => /Auth Guard/i.test(n.name))).toBe(true);

    const run = await trigger(webhookPath);
    expect(run.status).toBe(200);
    expect(run.text).toBe(`received:${dummyToken}`);
    expect(seenTokens).toContain(dummyToken);
  });

  test('editing the credential updates n8n in place; the next run sends the new value', async () => {
    const before = store.findByName('Live Echo Key')!;
    store.save({ id: before.id, name: before.name, kind: 'apiKeyHeader', fields: before.fields, secrets: { headerValue: dummyToken2 } });
    expect(store.get(before.id)!.dirty).toBe(true);
    const tested = await testCredential(before.id);
    expect(tested.n8nCredentialId).toBe(before.n8nCredentialId); // PATCH, not a new credential
    expect(tested.dirty).toBe(false);

    const webhookPath = `homebot/livetest/echo2-${Date.now().toString(36)}`;
    const id = await importWorkflow(echoWorkflow(webhookPath));
    deployed.push(id);
    await activateWorkflow(id);
    expect(await waitForWebhookRegistered(webhookPath)).toBe(true);
    const run = await trigger(webhookPath);
    expect(run.text).toBe(`received:${dummyToken2}`);
  });

  test('a workflow naming a credential HomeBot lacks is refused before anything is imported', async () => {
    const wf = echoWorkflow(`homebot/livetest/missing-${Date.now().toString(36)}`);
    (wf.nodes[1] as any).credentials = { httpHeaderAuth: { name: 'Not Added Yet' } };
    await expect(importWorkflow(wf)).rejects.toThrow(/Not Added Yet.*Credentials/);
  });

  test('a failing credential reports the reason (SMTP server that is not there)', async () => {
    const saved = store.save({ name: 'Live Dead SMTP', kind: 'smtp', fields: { host: '127.0.0.1', port: 2, secure: false, user: 'dummy' }, secrets: { password: 'dummy-smtp-password' } });
    const tested = await testCredential(saved.id);
    expect(tested.status).toBe('failed');
    expect(tested.lastError).toMatch(/n8n test failed: .*(ECONNREFUSED|connect)/i);
  });

  test('the generated automation workflow deploys and its webhook returns the run result', async () => {
    // createAndActivateWorkflow points "Call Ollama" at host.docker.internal:11434.
    // Stand in a stub there when the port is free; otherwise skip this check.
    const stub = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: { role: 'assistant', content: 'stub-ollama: automation ran' } }));
    });
    const bound = await new Promise<boolean>((r) => { stub.once('error', () => r(false)); stub.listen(11434, '0.0.0.0', () => r(true)); });
    if (!bound) { console.warn('port 11434 busy — skipping generated-workflow check'); return; }
    try {
      const wf = await createAndActivateWorkflow({ automationName: 'Live Test Automation', instructions: 'Say it ran.' });
      deployed.push(wf.id);
      const res = await axios.post(wf.webhookUrl, { message: 'go', automation_id: 'auto-live', automation_name: 'Live Test Automation' },
        { headers: homebotWebhookHeaders({ 'Content-Type': 'application/json' }), timeout: 60_000, validateStatus: () => true });
      expect(res.status).toBe(200);
      expect(extractN8nRunResult(res.data)).toBe('stub-ollama: automation ran');
      // And the guard really guards: no header, no run.
      const anon = await axios.post(wf.webhookUrl, { message: 'go' }, { timeout: 30_000, validateStatus: () => true });
      expect(anon.status).not.toBe(200);
    } finally {
      stub.close();
    }
  });

  test('no dummy secret reached the metadata file, the settings file in plain text, or the console', () => {
    const meta = fs.readFileSync(credFile, 'utf8');
    const settings = fs.readFileSync(getSettingsPath(), 'utf8');
    for (const secret of [dummyToken, dummyToken2, 'dummy-smtp-password', apiKey]) {
      expect(meta).not.toContain(secret);
      expect(settings).not.toContain(secret);
      expect(logged.join('\n')).not.toContain(secret);
    }
  });
});

if (!live) {
  // Make the skip visible in the run output instead of silently passing.
  test.skip('n8n live (Docker) suite skipped — set HOMEBOT_N8N_LIVE_URL/HOMEBOT_N8N_LIVE_KEY_FILE or run scripts/n8n-live-credentials-test.sh', () => {});
}
