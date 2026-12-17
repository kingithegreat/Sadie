/**
 * IPC for Automation Center → Credentials.
 *
 * Contract with the renderer: responses carry credential METADATA only —
 * names, types, non-secret fields, which secret fields are set, sync status.
 * No handler here ever returns a secret value or the n8n API key; the key is
 * reported as `hasApiKey: boolean`. The guard test
 * (automation-credentials-secrets.test.ts) serialises every response and
 * checks for the dummy secrets.
 */

import { ipcMain, safeStorage } from 'electron';
import { gatedAutomationHandler } from '../../../src/handlers/automationCenter';
import type { TierProvider } from '../../../src/handlers/featureGate';
import { getSettings, saveSettings } from './config-manager';
import { n8nConnectionSummary } from './n8n-api';
import {
  CREDENTIAL_KINDS,
  CredentialValidationError,
  SaveCredentialInput,
  getCredentialStore,
} from './automation-credentials';
import { deleteRemoteCredential, testCredential } from './automation-credential-sync';

export const CREDENTIAL_CHANNELS = {
  list: 'homebot:automation-credentials-list',
  save: 'homebot:automation-credentials-save',
  remove: 'homebot:automation-credentials-delete',
  test: 'homebot:automation-credentials-test',
  n8nKey: 'homebot:automation-credentials-n8n-key',
} as const;

function fail(err: any, fallback: string) {
  const message = err instanceof CredentialValidationError || err?.message ? String(err.message) : fallback;
  return { success: false as const, error: message.slice(0, 500) };
}

function n8nStatus() {
  return n8nConnectionSummary();
}

/** True only when the OS can encrypt for real (not Linux's basic_text). */
function canEncrypt(): boolean {
  try {
    if (!safeStorage.isEncryptionAvailable()) return false;
    if (process.platform === 'linux' && (safeStorage as any).getSelectedStorageBackend?.() === 'basic_text') return false;
    return true;
  } catch { return false; }
}

export function registerAutomationCredentialHandlers(getTier: TierProvider): void {
  // Listing stays open (like load-automations) so Free users see the panel.
  ipcMain.handle(CREDENTIAL_CHANNELS.list, async () => {
    try {
      return {
        success: true,
        credentials: getCredentialStore().list(),
        kinds: Object.values(CREDENTIAL_KINDS),
        n8n: n8nStatus(),
        encryptionAvailable: canEncrypt(),
      };
    } catch (err: any) {
      return { ...fail(err, 'Could not load credentials.'), credentials: [], kinds: Object.values(CREDENTIAL_KINDS), n8n: n8nStatus(), encryptionAvailable: canEncrypt() };
    }
  });

  ipcMain.handle(CREDENTIAL_CHANNELS.save, gatedAutomationHandler(CREDENTIAL_CHANNELS.save, getTier, async (_e, input: SaveCredentialInput) => {
    try {
      if (!canEncrypt()) {
        return { success: false, error: 'This PC cannot encrypt saved secrets (no OS keychain), so HomeBot will not store them. Nothing was saved.' };
      }
      const credential = getCredentialStore().save(input || ({} as SaveCredentialInput));
      return { success: true, credential };
    } catch (err: any) {
      return fail(err, 'Could not save the credential.');
    }
  }));

  ipcMain.handle(CREDENTIAL_CHANNELS.remove, gatedAutomationHandler(CREDENTIAL_CHANNELS.remove, getTier, async (_e, data: { id: string; force?: boolean }) => {
    try {
      const store = getCredentialStore();
      const cred = store.get(String(data?.id ?? ''));
      if (!cred) return { success: false, error: 'That credential no longer exists.' };
      let warning: string | undefined;
      try {
        await deleteRemoteCredential(cred);
      } catch (err: any) {
        if (!data?.force) {
          return {
            success: false,
            remoteFailed: true,
            error: `"${cred.name}" is still saved in n8n and could not be removed there: ${err?.message || err}. ` +
              'It was kept so n8n is not left holding a credential HomeBot cannot see. Start n8n and try again, or remove it from HomeBot only.',
          };
        }
        warning = `Removed "${cred.name}" from HomeBot, but n8n still has its copy (${err?.message || err}).`;
      }
      store.remove(cred.id);
      return { success: true, warning };
    } catch (err: any) {
      return fail(err, 'Could not delete the credential.');
    }
  }));

  ipcMain.handle(CREDENTIAL_CHANNELS.test, gatedAutomationHandler(CREDENTIAL_CHANNELS.test, getTier, async (_e, data: { id: string }) => {
    try {
      const credential = await testCredential(String(data?.id ?? ''));
      return { success: credential.status === 'connected', credential };
    } catch (err: any) {
      return fail(err, 'Could not test the credential.');
    }
  }));

  /** Save or clear the n8n API key. Stored in Settings.n8nApiKey, which is encrypted at rest. */
  ipcMain.handle(CREDENTIAL_CHANNELS.n8nKey, gatedAutomationHandler(CREDENTIAL_CHANNELS.n8nKey, getTier, async (_e, data: { apiKey?: string; clear?: boolean; baseUrl?: string }) => {
    try {
      const current = getSettings();
      const next: any = { ...current };
      if (typeof data?.baseUrl === 'string' && data.baseUrl.trim()) {
        const url = data.baseUrl.trim().replace(/\/+$/, '');
        if (!/^https?:\/\//i.test(url)) return { success: false, error: 'The n8n address must start with http:// or https://.' };
        next.n8nUrl = url;
      }
      if (data?.clear) {
        next.n8nApiKey = '';
      } else if (typeof data?.apiKey === 'string' && data.apiKey.trim()) {
        if (!canEncrypt()) {
          return { success: false, error: 'This PC cannot encrypt saved secrets (no OS keychain), so HomeBot will not store the API key.' };
        }
        next.n8nApiKey = data.apiKey.trim();
      }
      saveSettings(next);
      return { success: true, n8n: n8nStatus() };
    } catch (err: any) {
      return fail(err, 'Could not save the n8n connection.');
    }
  }));
}
