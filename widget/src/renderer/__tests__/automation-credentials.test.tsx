/** @jest-environment jsdom */
/**
 * Automation Center → Credentials (renderer). Dummy values only.
 */
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { AutomationCredentials } from '../components/AutomationCredentials';

const KINDS = [
  { kind: 'apiKeyHeader', label: 'API key (header)', n8nType: 'httpHeaderAuth', tooltip: 'Header key tooltip text',
    fields: [
      { key: 'headerName', label: 'Header name', secret: false, required: true, input: 'text', defaultValue: 'Authorization', tooltip: 'Header name tooltip', n8nKey: 'name' },
      { key: 'headerValue', label: 'Key / header value', secret: true, required: true, input: 'text', tooltip: 'Header value tooltip', n8nKey: 'value' },
    ] },
  { kind: 'smtp', label: 'SMTP (email sending)', n8nType: 'smtp', tooltip: 'SMTP tooltip text',
    fields: [
      { key: 'host', label: 'SMTP server', secret: false, required: true, input: 'text', tooltip: 'host tooltip', n8nKey: 'host' },
      { key: 'secure', label: 'Use SSL', secret: false, required: false, input: 'checkbox', tooltip: 'ssl tooltip', n8nKey: 'secure' },
      { key: 'password', label: 'Password', secret: true, required: false, input: 'text', tooltip: 'password tooltip', n8nKey: 'password' },
    ] },
  { kind: 'generic', label: 'Other n8n credential type', n8nType: '', tooltip: 'Generic tooltip text', fields: [] },
];

const CONNECTED = {
  id: 'c1', name: 'Weather API', kind: 'apiKeyHeader', n8nType: 'httpHeaderAuth', fields: { headerName: 'X-Key' },
  secretFieldsSet: ['headerValue'], status: 'connected', statusNote: 'n8n test passed: OK', n8nCredentialId: 'n1',
  dirty: false, createdAt: '2026-12-15T00:00:00Z', updatedAt: '2026-12-15T00:00:00Z', testedAt: '2026-12-15T00:00:00Z',
};
const FAILED = { ...CONNECTED, id: 'c2', name: 'Mail', kind: 'smtp', n8nType: 'smtp', fields: { host: 'smtp.example.com' }, secretFieldsSet: ['password'],
  status: 'failed', lastError: 'n8n test failed: connect ECONNREFUSED', statusNote: undefined };
const NEW = { ...CONNECTED, id: 'c3', name: 'Fresh', status: 'not_synced', statusNote: undefined, n8nCredentialId: undefined, testedAt: undefined };

function setup(over: Record<string, any> = {}) {
  const api = {
    automationCredentialsList: jest.fn().mockResolvedValue({
      success: true, credentials: [CONNECTED, FAILED, NEW], kinds: KINDS,
      n8n: { baseUrl: 'http://localhost:5678', hasApiKey: true }, encryptionAvailable: true,
    }),
    automationCredentialSave: jest.fn().mockResolvedValue({ success: true, credential: { ...NEW, name: 'Stripe' } }),
    automationCredentialTest: jest.fn().mockResolvedValue({ success: true, credential: { ...FAILED, status: 'connected', lastError: undefined, statusNote: 'n8n test passed: Connection successful!' } }),
    automationCredentialDelete: jest.fn().mockResolvedValue({ success: true }),
    automationN8nKeySave: jest.fn().mockResolvedValue({ success: true, n8n: { baseUrl: 'http://localhost:5678', hasApiKey: true } }),
    testN8nConnection: jest.fn().mockResolvedValue({ reachable: true, authenticated: true }),
    ...over,
  };
  (window as any).electron = api;
  return api;
}

describe('AutomationCredentials', () => {
  test('shows each credential with its status: connected, failed with reason, not yet synced', async () => {
    setup();
    await act(async () => { render(<AutomationCredentials />); });
    expect(screen.getByText('Connected')).toBeInTheDocument();
    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(screen.getByText('Not yet synced')).toBeInTheDocument();
    expect(screen.getByText(/connect ECONNREFUSED/)).toBeInTheDocument();
    expect(screen.getAllByText(/headerValue saved/).length).toBeGreaterThan(0);
  });

  test('every button, input and select has a hover tooltip', async () => {
    setup();
    await act(async () => { render(<AutomationCredentials />); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Add credential/ })); });
    const controls = [...document.querySelectorAll('button, input, select')];
    expect(controls.length).toBeGreaterThan(10);
    const missing = controls.filter((el) => !(el.getAttribute('title') || '').trim()).map((el) => el.outerHTML.slice(0, 80));
    expect(missing).toEqual([]);
  });

  test('secret fields are masked; saving sends them once and clears them from the form', async () => {
    const api = setup();
    await act(async () => { render(<AutomationCredentials />); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Add credential/ })); });
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Stripe' } });
    const secret = screen.getByLabelText(/Key \/ header value/) as HTMLInputElement;
    expect(secret.type).toBe('password');
    fireEvent.change(secret, { target: { value: 'dummy-renderer-secret' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Save credential/ })); });
    expect(api.automationCredentialSave).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Stripe', kind: 'apiKeyHeader', secrets: { headerValue: 'dummy-renderer-secret' },
    }));
    // Form closed, nothing secret left in the DOM.
    expect(document.body.innerHTML).not.toContain('dummy-renderer-secret');
  });

  test('editing keeps saved secrets unless retyped (placeholder says so; empty is not sent)', async () => {
    const api = setup();
    await act(async () => { render(<AutomationCredentials />); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Edit Weather API' })); });
    const secret = screen.getByLabelText(/Key \/ header value/) as HTMLInputElement;
    expect(secret.value).toBe('');
    expect(secret.placeholder).toMatch(/saved — leave empty to keep it/);
    expect(screen.getByLabelText(/^Type/)).toBeDisabled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Save changes/ })); });
    expect(api.automationCredentialSave).toHaveBeenCalledWith(expect.objectContaining({ id: 'c1', secrets: {} }));
  });

  test('Test updates the status in place', async () => {
    const api = setup();
    await act(async () => { render(<AutomationCredentials />); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Test Mail' })); });
    expect(api.automationCredentialTest).toHaveBeenCalledWith({ id: 'c2' });
    expect(screen.getByText(/Connection successful/)).toBeInTheDocument();
    expect(screen.queryByText('Failed')).not.toBeInTheDocument();
  });

  test('delete asks first, and offers "HomeBot only" when n8n cannot be reached', async () => {
    const api = setup({
      automationCredentialDelete: jest.fn()
        .mockResolvedValueOnce({ success: false, remoteFailed: true, error: 'n8n unreachable' })
        .mockResolvedValueOnce({ success: true, warning: 'n8n still has its copy' }),
    });
    await act(async () => { render(<AutomationCredentials />); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete Weather API' })); });
    const dialog = screen.getByRole('alertdialog');
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' })); });
    expect(api.automationCredentialDelete).toHaveBeenLastCalledWith({ id: 'c1', force: false });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Remove from HomeBot only/ })); });
    expect(api.automationCredentialDelete).toHaveBeenLastCalledWith({ id: 'c1', force: true });
    expect(screen.getByText(/still has its copy/)).toBeInTheDocument();
  });

  test('n8n API key: masked, saved through the main process, cleared after, and Test checks the saved key', async () => {
    const api = setup();
    await act(async () => { render(<AutomationCredentials />); });
    const key = screen.getByLabelText(/n8n API key/) as HTMLInputElement;
    expect(key.type).toBe('password');
    expect(key.placeholder).toMatch(/saved/);
    fireEvent.change(key, { target: { value: 'dummy-n8n-key' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save connection' })); });
    expect(api.automationN8nKeySave).toHaveBeenCalledWith({ apiKey: 'dummy-n8n-key', baseUrl: 'http://localhost:5678' });
    expect(key.value).toBe('');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Test connection' })); });
    expect(api.testN8nConnection).toHaveBeenCalledWith({});
    expect(screen.getByText(/API key works/)).toBeInTheDocument();
  });

  test('generic type: field rows with a secret toggle; secret values are masked', async () => {
    const api = setup();
    await act(async () => { render(<AutomationCredentials />); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Add credential/ })); });
    fireEvent.change(screen.getByLabelText(/^Type/), { target: { value: 'generic' } });
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'GitHub' } });
    fireEvent.change(screen.getByLabelText(/n8n credential type/), { target: { value: 'githubApi' } });
    fireEvent.change(screen.getByLabelText('Field 1 name'), { target: { value: 'accessToken' } });
    const v = screen.getByLabelText('Field 1 value') as HTMLInputElement;
    expect(v.type).toBe('password');
    fireEvent.change(v, { target: { value: 'dummy-gh' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Save credential/ })); });
    expect(api.automationCredentialSave).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'generic', n8nType: 'githubApi', genericFields: [{ key: 'accessToken', secret: true }], secrets: { accessToken: 'dummy-gh' }, fields: {},
    }));
  });

  test('no OS keychain → warning, and Add is disabled', async () => {
    setup({ automationCredentialsList: jest.fn().mockResolvedValue({ success: true, credentials: [], kinds: KINDS, n8n: { baseUrl: 'x', hasApiKey: false }, encryptionAvailable: false }) });
    await act(async () => { render(<AutomationCredentials />); });
    expect(screen.getByText(/no working OS keychain/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Add credential/ })).toBeDisabled();
  });

  test('a Free-tier block is handed to the parent for the upgrade prompt', async () => {
    const onUpgradeRequired = jest.fn();
    setup({ automationCredentialTest: jest.fn().mockResolvedValue({ status: 'upgrade_required', upgrade: {} }) });
    await act(async () => { render(<AutomationCredentials onUpgradeRequired={onUpgradeRequired} />); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Test Mail' })); });
    expect(onUpgradeRequired).toHaveBeenCalled();
  });
});
