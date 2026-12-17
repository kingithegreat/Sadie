# Automation Center → Credentials

Users add the logins their automations need inside HomeBot. HomeBot creates
them in n8n itself, so nobody has to open the n8n UI.

## What the user does

1. **Automation Center → 🔑 Credentials → n8n connection**: paste an n8n API
   key once (n8n → Settings → n8n API) and press *Test connection*.
2. **+ Add credential**: pick a type and fill the fields. Secret fields are
   masked. The types are:
   - API key (header) → n8n `httpHeaderAuth`
   - Basic auth → `httpBasicAuth`
   - OAuth2 client id/secret (client-credentials) → `oAuth2Api`
   - SMTP → `smtp`
   - Other n8n credential type: any type name plus your own field list
3. **Test**: HomeBot creates or updates the credential in n8n
   (`POST`/`PATCH /api/v1/credentials`), then runs n8n's own test
   (`POST /api/v1/credentials/{id}/test`). For types n8n can't test, such as
   header and basic auth, HomeBot calls the optional *Test URL* with the
   credential attached. For OAuth2 it asks the token URL for a token instead.
   The status reads **Connected**, **Failed** (with the reason) or
   **Not yet synced**.

## On deploy

`importWorkflow` (n8n-api.ts) runs `wireWorkflowCredentials` for every
workflow HomeBot deploys. Each node `credentials` entry is matched to a
HomeBot credential by **type and name** (case-insensitive). The credential is
synced first if it has never been synced or has changed, and then the n8n id
is written into the node.

- If an entry names a credential HomeBot doesn't have, the deploy stops with
  a message saying exactly what to add.
- If an entry already carries an n8n id and has no HomeBot match, it is left
  alone.

## Where secrets live

| What | Where | Form |
|---|---|---|
| Credential name, type, plain fields, sync status, n8n id | `<userData>/automation-credentials.json` | plain JSON, **no secret values** |
| Secret field values | `user-settings.json` → `_integrationSecrets["n8n-cred.<id>"]` via `saveIntegrationSecret` | Electron `safeStorage` ciphertext (`enc:v1:`) |
| n8n API key | `user-settings.json` → `n8nApiKey` | `safeStorage` ciphertext (`enc:v1:`) |

- Saving **fails closed**: with no OS keychain (or Linux `basic_text`),
  nothing is stored.
- The renderer only ever receives `secretFieldsSet: [...]` and
  `hasApiKey: boolean`.
- n8n REST errors are rebuilt as `N8nApiError` (status plus n8n's message),
  so a logged error can't carry the API key header or the request body.

## Tests

- `widget/src/main/__tests__/automation-credentials.test.ts`: store.
- `widget/src/main/__tests__/automation-credential-sync.test.ts`: sync, test
  and wiring (n8n mocked).
- `widget/src/main/__tests__/automation-credentials-secrets.test.ts`: guards
  for the IPC responses, files on disk, logs, fail-closed behaviour, Free tier
  and git.
- `widget/src/renderer/__tests__/automation-credentials.test.tsx`: UI,
  masking and tooltips.
- `widget/src/main/__tests__/automation-credentials.n8n-live.test.ts`: against
  a **real local n8n in Docker**. Run it with
  `cd widget && bash scripts/n8n-live-credentials-test.sh`, which starts a
  throwaway `n8nio/n8n` container, mints a key with dummy values and removes
  the container afterwards.
