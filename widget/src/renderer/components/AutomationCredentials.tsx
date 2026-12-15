/**
 * Automation Center → Credentials.
 *
 * Add, edit, delete and test the logins automations need (API keys, basic
 * auth, OAuth2 client secrets, SMTP, any other n8n credential type), plus the
 * n8n API key HomeBot uses to create them in n8n. The user never opens n8n.
 *
 * Secrets: typed into masked inputs, sent once to the main process on Save,
 * then cleared from component state. Nothing the main process sends back
 * contains a secret — only which secret fields are set.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  AutomationCredential,
  AutomationCredentialKind,
  AutomationCredentialKindSpec,
  AutomationCredentialFieldSpec,
} from '../../shared/types';
import '../styles/automation-credentials.css';

type Props = {
  /** Called when a Pro-gated call came back blocked (the parent shows its upgrade modal). */
  onUpgradeRequired?: (blocked: any) => void;
};

const STATUS_LABEL: Record<AutomationCredential['status'], string> = {
  connected: 'Connected',
  failed: 'Failed',
  not_synced: 'Not yet synced',
};

const STATUS_TOOLTIP: Record<AutomationCredential['status'], string> = {
  connected: 'HomeBot saved this credential in n8n and the last test passed.',
  failed: 'The last sync or test failed — the reason is shown under the name.',
  not_synced: 'Saved on this PC only. It is created in n8n when you press Test or when an automation that uses it deploys.',
};

interface GenericRow { key: string; secret: boolean; value: string }

function isBlocked(r: any): boolean {
  return r?.status === 'upgrade_required';
}

function fmtTime(iso?: string): string {
  if (!iso) return '';
  try { return new Date(iso).toLocaleString(); } catch { return iso; }
}

export const AutomationCredentials: React.FC<Props> = ({ onUpgradeRequired }) => {
  const [credentials, setCredentials] = useState<AutomationCredential[]>([]);
  const [kinds, setKinds] = useState<AutomationCredentialKindSpec[]>([]);
  const [n8n, setN8n] = useState<{ baseUrl: string; hasApiKey: boolean }>({ baseUrl: 'http://localhost:5678', hasApiKey: false });
  const [encryptionAvailable, setEncryptionAvailable] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // n8n connection form
  const [n8nUrlInput, setN8nUrlInput] = useState('');
  const [n8nKeyInput, setN8nKeyInput] = useState('');
  const [n8nBusy, setN8nBusy] = useState(false);
  const [n8nCheck, setN8nCheck] = useState<string | null>(null);

  // credential form
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<AutomationCredential | null>(null);
  const [formKind, setFormKind] = useState<AutomationCredentialKind>('apiKeyHeader');
  const [formName, setFormName] = useState('');
  const [formFields, setFormFields] = useState<Record<string, string | boolean>>({});
  const [formSecrets, setFormSecrets] = useState<Record<string, string>>({});
  const [formN8nType, setFormN8nType] = useState('');
  const [genericRows, setGenericRows] = useState<GenericRow[]>([{ key: '', secret: true, value: '' }]);
  const [saving, setSaving] = useState(false);

  const [testingId, setTestingId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<AutomationCredential | null>(null);
  const [deleteNeedsForce, setDeleteNeedsForce] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await window.electron?.automationCredentialsList?.();
      if (r) {
        setCredentials(r.credentials || []);
        setKinds(r.kinds || []);
        if (r.n8n) { setN8n(r.n8n); setN8nUrlInput((prev) => prev || r.n8n.baseUrl); }
        setEncryptionAvailable(r.encryptionAvailable !== false);
        if (!r.success && r.error) setError(r.error);
      }
    } catch {
      setError('Could not load credentials.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const kindSpec = useMemo(() => kinds.find((k) => k.kind === formKind), [kinds, formKind]);

  const resetForm = useCallback(() => {
    setFormOpen(false);
    setEditing(null);
    setFormName('');
    setFormFields({});
    setFormSecrets({});
    setFormN8nType('');
    setGenericRows([{ key: '', secret: true, value: '' }]);
  }, []);

  const openAdd = () => {
    resetForm();
    setFormKind('apiKeyHeader');
    setFormOpen(true);
    setError(null);
  };

  const openEdit = (c: AutomationCredential) => {
    setEditing(c);
    setFormKind(c.kind);
    setFormName(c.name);
    const f: Record<string, string | boolean> = {};
    for (const [k, v] of Object.entries(c.fields)) f[k] = typeof v === 'boolean' ? v : String(v);
    setFormFields(f);
    setFormSecrets({});
    setFormN8nType(c.kind === 'generic' ? c.n8nType : '');
    setGenericRows(c.kind === 'generic'
      ? (c.genericFields || []).map((g) => ({ key: g.key, secret: g.secret, value: g.secret ? '' : String(c.fields[g.key] ?? '') }))
      : [{ key: '', secret: true, value: '' }]);
    setFormOpen(true);
    setError(null);
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      const payload: any = { id: editing?.id, name: formName, kind: formKind };
      if (formKind === 'generic') {
        payload.n8nType = formN8nType;
        const rows = genericRows.filter((r) => r.key.trim());
        payload.genericFields = rows.map((r) => ({ key: r.key.trim(), secret: r.secret }));
        payload.fields = Object.fromEntries(rows.filter((r) => !r.secret).map((r) => [r.key.trim(), r.value]));
        payload.secrets = Object.fromEntries(rows.filter((r) => r.secret && r.value).map((r) => [r.key.trim(), r.value]));
      } else {
        payload.fields = formFields;
        payload.secrets = formSecrets;
      }
      const r = await window.electron?.automationCredentialSave?.(payload);
      if (isBlocked(r)) { onUpgradeRequired?.(r); return; }
      if (!r?.success) { setError(r?.error || 'Could not save the credential.'); return; }
      setNotice(`Saved "${r.credential?.name}". Press Test to create it in n8n and check it works.`);
      resetForm();
      await load();
    } catch {
      setError('Could not save the credential.');
    } finally {
      // Secrets never outlive the save attempt in renderer state.
      setFormSecrets({});
      setGenericRows((rows) => rows.map((row) => (row.secret ? { ...row, value: '' } : row)));
      setSaving(false);
    }
  };

  const handleTest = async (c: AutomationCredential) => {
    setTestingId(c.id);
    setError(null);
    try {
      const r = await window.electron?.automationCredentialTest?.({ id: c.id });
      if (isBlocked(r)) { onUpgradeRequired?.(r); return; }
      if (r?.credential) setCredentials((prev) => prev.map((x) => (x.id === c.id ? r.credential! : x)));
      else if (r?.error) setError(r.error);
    } catch {
      setError('Could not test the credential.');
    } finally {
      setTestingId(null);
    }
  };

  const confirmDelete = async (force = false) => {
    if (!pendingDelete) return;
    try {
      const r = await window.electron?.automationCredentialDelete?.({ id: pendingDelete.id, force });
      if (isBlocked(r)) { onUpgradeRequired?.(r); return; }
      if (!r?.success) {
        if (r?.remoteFailed) { setDeleteNeedsForce(true); setError(r.error || null); return; }
        setError(r?.error || 'Could not delete the credential.');
      } else if (r.warning) {
        setNotice(r.warning);
      }
      setPendingDelete(null);
      setDeleteNeedsForce(false);
      await load();
    } catch {
      setError('Could not delete the credential.');
    }
  };

  const saveN8n = async (clear = false) => {
    setN8nBusy(true);
    setN8nCheck(null);
    setError(null);
    try {
      const r = await window.electron?.automationN8nKeySave?.(clear ? { clear: true } : { apiKey: n8nKeyInput, baseUrl: n8nUrlInput });
      if (isBlocked(r)) { onUpgradeRequired?.(r); return; }
      if (!r?.success) { setError(r?.error || 'Could not save the n8n connection.'); return; }
      if (r.n8n) setN8n(r.n8n);
      setNotice(clear ? 'n8n API key removed.' : 'n8n connection saved.');
    } catch {
      setError('Could not save the n8n connection.');
    } finally {
      setN8nKeyInput('');
      setN8nBusy(false);
    }
  };

  const checkN8n = async () => {
    setN8nBusy(true);
    setN8nCheck(null);
    try {
      // No arguments: tests the SAVED address and key in the main process.
      const r = await window.electron?.testN8nConnection?.({});
      if (!r) setN8nCheck('Could not run the check.');
      else if (!r.reachable) setN8nCheck(`✕ ${r.error || 'n8n is not reachable.'}`);
      else if (r.authenticated === null) setN8nCheck('n8n is running, but no API key is saved yet.');
      else if (r.authenticated) setN8nCheck('✓ n8n is running and the API key works.');
      else setN8nCheck(`✕ ${r.error || 'The API key was rejected.'}`);
    } catch {
      setN8nCheck('Could not run the check.');
    } finally {
      setN8nBusy(false);
    }
  };

  const renderField = (spec: AutomationCredentialFieldSpec) => {
    const id = `cred-field-${spec.key}`;
    if (spec.secret) {
      const isSet = !!editing?.secretFieldsSet.includes(spec.key);
      return (
        <div className="form-group" key={spec.key}>
          <label htmlFor={id} title={spec.tooltip}>{spec.label}{spec.required ? ' *' : ''} <span className="cred-lock" aria-hidden="true">🔒</span></label>
          <input
            id={id}
            type="password"
            autoComplete="new-password"
            spellCheck={false}
            value={formSecrets[spec.key] || ''}
            onChange={(e) => setFormSecrets((s) => ({ ...s, [spec.key]: e.target.value }))}
            placeholder={isSet ? '•••••••• saved — leave empty to keep it' : (spec.placeholder || '')}
            title={`${spec.tooltip}${isSet ? ' A value is saved; type a new one only to replace it.' : ''}`}
          />
        </div>
      );
    }
    if (spec.input === 'checkbox') {
      return (
        <div className="form-group cred-checkbox" key={spec.key}>
          <label htmlFor={id} title={spec.tooltip}>
            <input
              id={id}
              type="checkbox"
              checked={formFields[spec.key] === undefined ? !!spec.defaultValue : !!formFields[spec.key]}
              onChange={(e) => setFormFields((f) => ({ ...f, [spec.key]: e.target.checked }))}
              title={spec.tooltip}
            />
            {' '}{spec.label}
          </label>
        </div>
      );
    }
    if (spec.input === 'select') {
      return (
        <div className="form-group" key={spec.key}>
          <label htmlFor={id} title={spec.tooltip}>{spec.label}</label>
          <select
            id={id}
            value={String(formFields[spec.key] ?? spec.defaultValue ?? '')}
            onChange={(e) => setFormFields((f) => ({ ...f, [spec.key]: e.target.value }))}
            title={spec.tooltip}
          >
            {(spec.options || []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
      );
    }
    return (
      <div className="form-group" key={spec.key}>
        <label htmlFor={id} title={spec.tooltip}>{spec.label}{spec.required ? ' *' : ''}</label>
        <input
          id={id}
          type={spec.input === 'number' ? 'number' : 'text'}
          value={String(formFields[spec.key] ?? '')}
          onChange={(e) => setFormFields((f) => ({ ...f, [spec.key]: e.target.value }))}
          placeholder={spec.placeholder || (spec.defaultValue !== undefined ? String(spec.defaultValue) : '')}
          title={spec.tooltip}
        />
      </div>
    );
  };

  return (
    <section className="automation-credentials" aria-labelledby="automation-credentials-title">
      <div className="cred-section-head">
        <h2 id="automation-credentials-title" title="Logins your automations use. HomeBot keeps them encrypted on this PC and creates them in n8n for you.">🔑 Credentials</h2>
        <p className="form-hint">API keys and logins for the services your automations call. Stored encrypted on this PC; HomeBot creates them in n8n when an automation deploys — no need to open n8n.</p>
      </div>

      {!encryptionAvailable && (
        <div className="automation-error" role="alert" title="Electron safeStorage reports no OS keychain. HomeBot refuses to store secrets in plain text.">
          <span>This PC has no working OS keychain, so HomeBot will not save secrets here. Credentials can be viewed but not added.</span>
        </div>
      )}
      {error && (
        <div className="automation-error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss error" title="Dismiss this message">✕</button>
        </div>
      )}
      {notice && (
        <div className="cred-notice" role="status">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss this message">✕</button>
        </div>
      )}

      {/* n8n connection */}
      <div className="automation-create-form cred-n8n" aria-label="n8n connection">
        <h3 title="HomeBot uses n8n's API key to create, update and test credentials and workflows in your n8n.">n8n connection</h3>
        <div className="cred-n8n-row">
          <div className="form-group">
            <label htmlFor="cred-n8n-url" title="Where your n8n runs. The default local install is http://localhost:5678.">n8n address</label>
            <input
              id="cred-n8n-url"
              type="text"
              value={n8nUrlInput}
              onChange={(e) => setN8nUrlInput(e.target.value)}
              placeholder="http://localhost:5678"
              title="Where your n8n runs. The default local install is http://localhost:5678."
            />
          </div>
          <div className="form-group">
            <label htmlFor="cred-n8n-key" title="Create one once in n8n under Settings → n8n API. HomeBot keeps it encrypted and only sends it to your n8n.">n8n API key <span className="cred-lock" aria-hidden="true">🔒</span></label>
            <input
              id="cred-n8n-key"
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              value={n8nKeyInput}
              onChange={(e) => setN8nKeyInput(e.target.value)}
              placeholder={n8n.hasApiKey ? '•••••••• saved — leave empty to keep it' : 'Paste the key from n8n → Settings → n8n API'}
              title="Create one once in n8n under Settings → n8n API. HomeBot keeps it encrypted and only sends it to your n8n."
            />
          </div>
        </div>
        <div className="form-actions">
          <button type="button" className="btn-primary" onClick={() => saveN8n(false)} disabled={n8nBusy || (!n8nKeyInput.trim() && !n8nUrlInput.trim())}
            title="Save the n8n address and, if you typed one, the API key (encrypted).">Save connection</button>
          <button type="button" className="btn-secondary" onClick={checkN8n} disabled={n8nBusy}
            title="Check that n8n answers at the saved address and that the saved API key is accepted.">Test connection</button>
          {n8n.hasApiKey && (
            <button type="button" className="btn-secondary" onClick={() => saveN8n(true)} disabled={n8nBusy}
              title="Forget the saved n8n API key on this PC. Credentials already in n8n stay there.">Remove key</button>
          )}
          <span className={`cred-pill ${n8n.hasApiKey ? 'cred-pill-ok' : 'cred-pill-idle'}`}
            title={n8n.hasApiKey ? 'An n8n API key is saved (encrypted).' : 'No n8n API key saved — credentials cannot be created in n8n yet.'}>
            {n8n.hasApiKey ? 'API key saved' : 'No API key'}
          </span>
        </div>
        {n8nCheck && <p className="form-hint cred-check" role="status">{n8nCheck}</p>}
      </div>

      <div className="automation-actions">
        <button type="button" className="btn-primary" onClick={formOpen ? resetForm : openAdd} disabled={!encryptionAvailable && !formOpen}
          title={formOpen ? 'Close the form without saving.' : 'Add an API key, login, OAuth2 client, SMTP server or other n8n credential.'}>
          {formOpen ? '✕ Cancel' : '+ Add credential'}
        </button>
        <button type="button" className="btn-secondary" onClick={load} disabled={loading} title="Reload the credential list and statuses.">↻ Refresh</button>
      </div>

      {formOpen && (
        <div className="automation-create-form cred-form" aria-label={editing ? 'Edit credential' : 'Add credential'}>
          <h3>{editing ? `Edit “${editing.name}”` : 'Add credential'}</h3>
          <div className="form-group">
            <label htmlFor="cred-kind" title="The kind of login. Each becomes the matching n8n credential type.">Type</label>
            <select
              id="cred-kind"
              value={formKind}
              disabled={!!editing}
              onChange={(e) => { setFormKind(e.target.value as AutomationCredentialKind); setFormFields({}); setFormSecrets({}); }}
              title={editing ? 'The type of a saved credential cannot change — delete it and add a new one.' : (kindSpec?.tooltip || 'The kind of login.')}
            >
              {kinds.map((k) => <option key={k.kind} value={k.kind} title={k.tooltip}>{k.label}</option>)}
            </select>
            {kindSpec && <span className="form-hint">{kindSpec.tooltip}</span>}
          </div>
          <div className="form-group">
            <label htmlFor="cred-name" title="Workflows find credentials by this name, so use the same name a workflow asks for.">Name *</label>
            <input
              id="cred-name"
              type="text"
              value={formName}
              onChange={(e) => setFormName(e.target.value)}
              placeholder="e.g. Weather API"
              title="Workflows find credentials by this name, so use the same name a workflow asks for."
            />
          </div>

          {formKind === 'generic' ? (
            <>
              <div className="form-group">
                <label htmlFor="cred-n8n-type" title="The n8n credential type name, e.g. githubApi, telegramApi, slackApi. It is shown in n8n's docs for each node.">n8n credential type *</label>
                <input
                  id="cred-n8n-type"
                  type="text"
                  value={formN8nType}
                  disabled={!!editing}
                  onChange={(e) => setFormN8nType(e.target.value)}
                  placeholder="githubApi"
                  title="The n8n credential type name, e.g. githubApi, telegramApi, slackApi. It is shown in n8n's docs for each node."
                />
              </div>
              <div className="cred-generic">
                <span className="form-hint">Fields, using the names n8n expects for that type (e.g. accessToken, server).</span>
                {genericRows.map((row, i) => (
                  <div className="cred-generic-row" key={i}>
                    <input
                      type="text"
                      aria-label={`Field ${i + 1} name`}
                      value={row.key}
                      onChange={(e) => setGenericRows((rows) => rows.map((r, j) => (j === i ? { ...r, key: e.target.value } : r)))}
                      placeholder="field name"
                      title="The n8n field name for this value (letters, digits and _)."
                    />
                    <input
                      type={row.secret ? 'password' : 'text'}
                      autoComplete={row.secret ? 'new-password' : 'off'}
                      aria-label={`Field ${i + 1} value`}
                      value={row.value}
                      onChange={(e) => setGenericRows((rows) => rows.map((r, j) => (j === i ? { ...r, value: e.target.value } : r)))}
                      placeholder={row.secret && editing?.secretFieldsSet.includes(row.key) ? '•••••••• saved' : 'value'}
                      title={row.secret ? 'Secret value — masked and stored encrypted. Leave empty to keep a saved value.' : 'Plain value, stored as-is.'}
                    />
                    <label className="cred-secret-toggle" title="Tick for anything secret (tokens, passwords). Secret values are masked and encrypted.">
                      <input
                        type="checkbox"
                        checked={row.secret}
                        onChange={(e) => setGenericRows((rows) => rows.map((r, j) => (j === i ? { ...r, secret: e.target.checked, value: '' } : r)))}
                        title="Tick for anything secret (tokens, passwords). Secret values are masked and encrypted."
                      /> secret
                    </label>
                    <button type="button" className="btn-icon" aria-label={`Remove field ${i + 1}`} title="Remove this field."
                      onClick={() => setGenericRows((rows) => rows.filter((_, j) => j !== i))}>✕</button>
                  </div>
                ))}
                <button type="button" className="btn-secondary" onClick={() => setGenericRows((rows) => [...rows, { key: '', secret: false, value: '' }])}
                  title="Add another field for this credential.">+ Add field</button>
              </div>
            </>
          ) : (
            (kindSpec?.fields || []).map(renderField)
          )}

          <div className="form-actions">
            <button type="button" className="btn-primary" onClick={handleSave} disabled={saving || !formName.trim()}
              title="Save on this PC (secrets encrypted). It is created in n8n when you press Test or an automation deploys.">
              {saving ? 'Saving…' : editing ? 'Save changes' : 'Save credential'}
            </button>
            <button type="button" className="btn-secondary" onClick={resetForm} title="Close the form without saving.">Cancel</button>
          </div>
        </div>
      )}

      {pendingDelete && (
        <div className="automation-confirm-backdrop" role="presentation" onClick={() => { setPendingDelete(null); setDeleteNeedsForce(false); }}>
          <div className="automation-confirm" role="alertdialog" aria-modal="true" aria-labelledby="cred-confirm-title" onClick={(e) => e.stopPropagation()}>
            <h3 id="cred-confirm-title">Delete “{pendingDelete.name}”?</h3>
            <p>{pendingDelete.n8nCredentialId
              ? 'This removes it from HomeBot and from n8n. Automations that use it will stop being able to log in.'
              : 'This removes it from HomeBot. It was never created in n8n.'}</p>
            <div className="form-actions">
              {deleteNeedsForce ? (
                <button type="button" className="btn-primary btn-danger" onClick={() => confirmDelete(true)}
                  title="n8n could not be reached. Remove it from HomeBot only; n8n keeps its copy.">Remove from HomeBot only</button>
              ) : (
                <button type="button" className="btn-primary btn-danger" onClick={() => confirmDelete(false)}
                  title="Delete the credential here and in n8n.">Delete</button>
              )}
              <button type="button" className="btn-secondary" onClick={() => { setPendingDelete(null); setDeleteNeedsForce(false); }}
                title="Keep the credential.">Cancel</button>
            </div>
          </div>
        </div>
      )}

      <div className="cred-list" aria-label="Saved credentials">
        {loading ? (
          <p className="form-hint">Loading credentials…</p>
        ) : credentials.length === 0 ? (
          <div className="cred-empty" title="Credentials you add appear here with their n8n status.">
            <p>No credentials yet.</p>
            <p className="form-hint">Add the API keys and logins your automations need. A workflow that names a credential gets it wired in automatically when it deploys.</p>
          </div>
        ) : credentials.map((c) => {
          const kindLabel = kinds.find((k) => k.kind === c.kind)?.label || c.kind;
          return (
            <div className="automation-card cred-card" key={c.id} data-testid={`credential-${c.id}`}>
              <div className="cred-card-main">
                <div className="cred-card-title">
                  <h3 title={`n8n type: ${c.n8nType}${c.n8nCredentialId ? ` · n8n id ${c.n8nCredentialId}` : ''}`}>{c.name}</h3>
                  <span className="schedule-badge" title={`Becomes an n8n "${c.n8nType}" credential.`}>{kindLabel}</span>
                  <span className={`cred-pill cred-pill-${c.status}`} title={STATUS_TOOLTIP[c.status]}>{STATUS_LABEL[c.status]}</span>
                </div>
                <p className="cred-card-detail">
                  {Object.entries(c.fields).filter(([k]) => k !== 'testUrl').slice(0, 3).map(([k, v]) => `${k}: ${String(v)}`).join(' · ')}
                  {c.secretFieldsSet.length > 0 && <span title="Secret fields that have a saved (encrypted) value. The values are never shown."> · 🔒 {c.secretFieldsSet.join(', ')} saved</span>}
                </p>
                {c.status === 'failed' && c.lastError && <p className="cred-error" title="Why the last sync or test failed.">⚠ {c.lastError}</p>}
                {c.status !== 'failed' && c.statusNote && <p className="cred-note" title="Result of the last sync or test.">{c.statusNote}</p>}
                {(c.testedAt || c.syncedAt) && (
                  <p className="cred-when" title="When HomeBot last tested this credential or saved it to n8n.">
                    {c.testedAt ? `Tested ${fmtTime(c.testedAt)}` : `Synced ${fmtTime(c.syncedAt)}`}
                  </p>
                )}
              </div>
              <div className="automation-card-actions">
                <button type="button" className="btn-secondary" onClick={() => handleTest(c)} disabled={testingId !== null}
                  aria-label={`Test ${c.name}`}
                  title="Create or update it in n8n, then check it works (n8n's own test, or the Test URL / token URL when n8n has none).">
                  {testingId === c.id ? 'Testing…' : 'Test'}
                </button>
                <button type="button" className="btn-icon" onClick={() => openEdit(c)} aria-label={`Edit ${c.name}`}
                  title="Change the name or values. Secret fields stay as saved unless you type a new value.">✏️</button>
                <button type="button" className="btn-icon btn-danger" onClick={() => { setPendingDelete(c); setDeleteNeedsForce(false); }}
                  aria-label={`Delete ${c.name}`} title="Delete this credential from HomeBot and from n8n.">🗑</button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};

export default AutomationCredentials;
