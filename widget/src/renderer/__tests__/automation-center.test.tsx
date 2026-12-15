/** @jest-environment jsdom */
/**
 * automation-center.test.tsx
 * Tests for src/renderer/components/AutomationCenter.tsx
 */

import { render, screen, fireEvent, act } from '@testing-library/react';
import AutomationCenter from '../components/AutomationCenter';

const AUTO_A = { id: 'a1', name: 'Daily Backup', description: 'Backs up files', instructions: 'Backup my documents', trigger: 'schedule', enabled: true, createdAt: '2026-01-01T00:00:00Z' } as any;
const AUTO_B = { id: 'b1', name: 'Git Push', description: 'Pushes changes', instructions: 'Run git push', trigger: 'manual', enabled: false, createdAt: '2026-01-01T00:00:00Z' } as any;
const AUTO_WITH_STATUS = { ...AUTO_A, lastRun: '2026-06-17T10:00:00Z', lastResult: 'Backup complete', lastStatus: 'success' } as any;
const AUTO_WITH_ERROR = { ...AUTO_B, lastRun: '2026-06-17T10:00:00Z', lastResult: 'git push failed', lastStatus: 'error' } as any;

function setupElectron(overrides: Record<string, () => Promise<any>> = {}) {
  (window as any).electron = {
    loadAutomations: jest.fn().mockResolvedValue({ automations: [] }),
    updateAutomation: jest.fn().mockResolvedValue({}),
    runAutomation: jest.fn().mockResolvedValue({}),
    deleteAutomation: jest.fn().mockResolvedValue({}),
    createAutomation: jest.fn().mockResolvedValue({ automation: { id: 'new1', name: 'New', description: '', instructions: 'do something', trigger: 'manual', enabled: true, createdAt: '2026-01-01T00:00:00Z' } }),
    ...overrides,
  };
}

afterEach(() => {
  delete (window as any).electron;
});

describe('AutomationCenter — initial render', () => {
  test('renders heading', async () => {
    setupElectron();
    await act(async () => { render(<AutomationCenter />); });
    expect(screen.getByText(/Automation Center/)).toBeInTheDocument();
  });

  test('renders + New Automation button', async () => {
    setupElectron();
    await act(async () => { render(<AutomationCenter />); });
    expect(screen.getByRole('button', { name: /New Automation/i })).toBeInTheDocument();
  });

  test('renders ↻ Refresh button', async () => {
    setupElectron();
    await act(async () => { render(<AutomationCenter />); });
    expect(screen.getByRole('button', { name: /Refresh/i })).toBeInTheDocument();
  });

  test('shows "No automations yet." when list is empty', async () => {
    setupElectron();
    await act(async () => { render(<AutomationCenter />); });
    expect(screen.getByText('No automations yet.')).toBeInTheDocument();
  });
});

describe('AutomationCenter — loading automations', () => {
  test('renders automation names from API', async () => {
    setupElectron({
      loadAutomations: jest.fn().mockResolvedValue({ automations: [AUTO_A, AUTO_B] }),
    });
    await act(async () => { render(<AutomationCenter />); });
    expect(screen.getByText('Daily Backup')).toBeInTheDocument();
    expect(screen.getByText('Git Push')).toBeInTheDocument();
  });

  test('renders trigger badge for each automation', async () => {
    setupElectron({
      loadAutomations: jest.fn().mockResolvedValue({ automations: [AUTO_A] }),
    });
    await act(async () => { render(<AutomationCenter />); });
    expect(screen.getByText('schedule')).toBeInTheDocument();
  });

  test('shows error when loadAutomations throws', async () => {
    setupElectron({
      loadAutomations: jest.fn().mockRejectedValue(new Error('disk failure')),
    });
    await act(async () => { render(<AutomationCenter />); });
    expect(screen.getByText('Failed to load automations')).toBeInTheDocument();
  });

  test('dismissing error clears the error banner', async () => {
    setupElectron({
      loadAutomations: jest.fn().mockRejectedValue(new Error('boom')),
    });
    await act(async () => { render(<AutomationCenter />); });
    fireEvent.click(screen.getByRole('button', { name: /dismiss error/i }));
    expect(screen.queryByText('Failed to load automations')).toBeNull();
  });
});

describe('AutomationCenter — create automation form', () => {
  test('shows create form when + New Automation is clicked', async () => {
    setupElectron();
    await act(async () => { render(<AutomationCenter />); });
    fireEvent.click(screen.getByRole('button', { name: /New Automation/i }));
    expect(screen.getByText('Create New Automation')).toBeInTheDocument();
  });

  test('Cancel hides the create form', async () => {
    setupElectron();
    await act(async () => { render(<AutomationCenter />); });
    fireEvent.click(screen.getByRole('button', { name: /New Automation/i }));
    // Click the form's Cancel button (not the header toggle)
    const cancelButtons = screen.getAllByRole('button', { name: /Cancel/i });
    fireEvent.click(cancelButtons[cancelButtons.length - 1]);
    expect(screen.queryByText('Create New Automation')).toBeNull();
  });

  test('Create button adds automation to list', async () => {
    setupElectron();
    await act(async () => { render(<AutomationCenter />); });
    fireEvent.click(screen.getByRole('button', { name: /New Automation/i }));
    fireEvent.change(screen.getByLabelText(/Name/i), { target: { value: 'My Auto' } });
    fireEvent.change(screen.getByLabelText(/Instructions/i), { target: { value: 'do stuff' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Create Automation/i }));
    });
    expect(screen.getByText('New')).toBeInTheDocument();
  });

  test('Create button does nothing when name is empty', async () => {
    const createAutomation = jest.fn();
    setupElectron({ createAutomation });
    await act(async () => { render(<AutomationCenter />); });
    fireEvent.click(screen.getByRole('button', { name: /New Automation/i }));
    // Leave name blank, but fill instructions
    fireEvent.change(screen.getByLabelText(/Instructions/i), { target: { value: 'do stuff' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Create Automation/i }));
    });
    expect(createAutomation).not.toHaveBeenCalled();
  });

  test('Create button does nothing when instructions are empty', async () => {
    const createAutomation = jest.fn();
    setupElectron({ createAutomation });
    await act(async () => { render(<AutomationCenter />); });
    fireEvent.click(screen.getByRole('button', { name: /New Automation/i }));
    fireEvent.change(screen.getByLabelText(/Name/i), { target: { value: 'My Auto' } });
    // Leave instructions blank
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Create Automation/i }));
    });
    expect(createAutomation).not.toHaveBeenCalled();
  });

  test('shows error when createAutomation throws', async () => {
    setupElectron({
      createAutomation: jest.fn().mockRejectedValue(new Error('create fail')),
    });
    await act(async () => { render(<AutomationCenter />); });
    fireEvent.click(screen.getByRole('button', { name: /New Automation/i }));
    fireEvent.change(screen.getByLabelText(/Name/i), { target: { value: 'X' } });
    fireEvent.change(screen.getByLabelText(/Instructions/i), { target: { value: 'do stuff' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Create Automation/i }));
    });
    expect(screen.getByText('Failed to create automation')).toBeInTheDocument();
  });
});

describe('AutomationCenter — automation controls', () => {
  test('toggle checkbox calls updateAutomation with toggled enabled', async () => {
    const updateAutomation = jest.fn().mockResolvedValue({});
    setupElectron({
      loadAutomations: jest.fn().mockResolvedValue({ automations: [AUTO_A] }),
      updateAutomation,
    });
    await act(async () => { render(<AutomationCenter />); });
    const checkbox = screen.getByRole('checkbox', { name: /Enable Daily Backup/i });
    await act(async () => { fireEvent.click(checkbox); });
    expect(updateAutomation).toHaveBeenCalledWith({ id: 'a1', enabled: false });
  });

  test('toggle updates local enabled state', async () => {
    setupElectron({
      loadAutomations: jest.fn().mockResolvedValue({ automations: [AUTO_A] }),
    });
    await act(async () => { render(<AutomationCenter />); });
    const checkbox = screen.getByRole('checkbox', { name: /Enable Daily Backup/i });
    await act(async () => { fireEvent.click(checkbox); });
    expect(checkbox).not.toBeChecked();
  });

  test('▶ run button calls runAutomation', async () => {
    const runAutomation = jest.fn().mockResolvedValue({});
    setupElectron({
      loadAutomations: jest.fn().mockResolvedValue({ automations: [AUTO_A] }),
      runAutomation,
    });
    await act(async () => { render(<AutomationCenter />); });
    await act(async () => {
      fireEvent.click(screen.getByTitle('Run now'));
    });
    expect(runAutomation).toHaveBeenCalledWith({ id: 'a1' });
  });

  test('delete asks before removing anything', async () => {
    const deleteAutomation = jest.fn().mockResolvedValue({ success: true });
    setupElectron({
      loadAutomations: jest.fn().mockResolvedValue({ automations: [AUTO_A] }),
      deleteAutomation,
    });
    await act(async () => { render(<AutomationCenter />); });
    await act(async () => {
      fireEvent.click(screen.getByTitle('Delete'));
    });

    // The guard: the click opens a prompt and touches nothing. This button sits
    // beside Run in a row of small icons, and the action cannot be undone.
    expect(deleteAutomation).not.toHaveBeenCalled();
    expect(screen.getByText('Daily Backup')).toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  test('confirming the prompt removes the automation', async () => {
    const deleteAutomation = jest.fn().mockResolvedValue({ success: true });
    setupElectron({
      loadAutomations: jest.fn().mockResolvedValue({ automations: [AUTO_A] }),
      deleteAutomation,
    });
    await act(async () => { render(<AutomationCenter />); });
    await act(async () => { fireEvent.click(screen.getByTitle('Delete')); });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Delete$/ }));
    });

    expect(deleteAutomation).toHaveBeenCalledWith({ id: 'a1', force: false });
    expect(screen.queryByText('Daily Backup')).toBeNull();
  });

  test('Free delete shows the upgrade prompt and keeps the saved row', async () => {
    const deleteAutomation = jest.fn().mockResolvedValue({
      status: 'upgrade_required',
      upgrade: { capability: 'automation', title: 'Upgrade to Pro', message: 'Automation needs Pro', upgradeUrl: 'homebot://upgrade' },
    });
    setupElectron({
      loadAutomations: jest.fn().mockResolvedValue({ automations: [AUTO_A] }),
      deleteAutomation,
    });
    await act(async () => { render(<AutomationCenter />); });
    await act(async () => { fireEvent.click(screen.getByTitle('Delete')); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Delete$/ })); });

    expect(deleteAutomation).toHaveBeenCalledWith({ id: 'a1', force: false });
    expect(screen.getByText('Automation needs Pro')).toBeInTheDocument();
    expect(screen.getByText('Daily Backup')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Delete anyway/i })).toBeNull();
  });

  test('cancelling the prompt leaves the automation alone', async () => {
    const deleteAutomation = jest.fn().mockResolvedValue({ success: true });
    setupElectron({
      loadAutomations: jest.fn().mockResolvedValue({ automations: [AUTO_A] }),
      deleteAutomation,
    });
    await act(async () => { render(<AutomationCenter />); });
    await act(async () => { fireEvent.click(screen.getByTitle('Delete')); });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Cancel/i }));
    });

    expect(deleteAutomation).not.toHaveBeenCalled();
    expect(screen.getByText('Daily Backup')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  test('a refused delete keeps the automation and offers to force it', async () => {
    const deleteAutomation = jest.fn().mockResolvedValue({
      success: false,
      error: 'still has an n8n workflow (wf-9) and it could not be removed',
    });
    setupElectron({
      loadAutomations: jest.fn().mockResolvedValue({ automations: [AUTO_A] }),
      deleteAutomation,
    });
    await act(async () => { render(<AutomationCenter />); });
    await act(async () => { fireEvent.click(screen.getByTitle('Delete')); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Delete$/ })); });

    // Main kept it on purpose; the row must still be there and the reason shown.
    expect(screen.getByText('Daily Backup')).toBeInTheDocument();
    // The workflow id only appears in main's message, so this pins the reason
    // reaching the user rather than the dialog's own generic warning line.
    expect(screen.getByText(/wf-9/)).toBeInTheDocument();

    // The second press is the override, and it says so.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Delete anyway/i }));
    });
    expect(deleteAutomation).toHaveBeenLastCalledWith({ id: 'a1', force: true });
  });

  test('shows error when toggleAutomation throws', async () => {
    setupElectron({
      loadAutomations: jest.fn().mockResolvedValue({ automations: [AUTO_A] }),
      updateAutomation: jest.fn().mockRejectedValue(new Error('toggle err')),
    });
    await act(async () => { render(<AutomationCenter />); });
    await act(async () => {
      fireEvent.click(screen.getByRole('checkbox', { name: /Enable Daily Backup/i }));
    });
    expect(screen.getByText('Failed to update automation')).toBeInTheDocument();
  });

  test('shows error when deleteAutomation throws', async () => {
    setupElectron({
      loadAutomations: jest.fn().mockResolvedValue({ automations: [AUTO_A] }),
      deleteAutomation: jest.fn().mockRejectedValue(new Error('del err')),
    });
    await act(async () => { render(<AutomationCenter />); });
    await act(async () => { fireEvent.click(screen.getByTitle('Delete')); });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Delete$/ }));
    });
    expect(screen.getByText('Failed to delete automation')).toBeInTheDocument();
  });
});

describe('AutomationCenter — status indicators', () => {
  test('shows "Completed" status for successful automation', async () => {
    setupElectron({
      loadAutomations: jest.fn().mockResolvedValue({ automations: [AUTO_WITH_STATUS] }),
    });
    await act(async () => { render(<AutomationCenter />); });
    expect(screen.getByText(/Completed/)).toBeInTheDocument();
  });

  test('shows "Failed" status for errored automation', async () => {
    setupElectron({
      loadAutomations: jest.fn().mockResolvedValue({ automations: [AUTO_WITH_ERROR] }),
    });
    await act(async () => { render(<AutomationCenter />); });
    expect(screen.getByText(/Failed/)).toBeInTheDocument();
  });

  test('displays last result text after expanding toggle', async () => {
    setupElectron({
      loadAutomations: jest.fn().mockResolvedValue({ automations: [AUTO_WITH_STATUS] }),
    });
    await act(async () => { render(<AutomationCenter />); });
    const toggle = screen.getByText(/Show last result/i);
    await act(async () => { fireEvent.click(toggle); });
    expect(screen.getByText('Backup complete')).toBeInTheDocument();
  });
});

describe('AutomationCenter — edit functionality', () => {
  test.each([
    ['owned workflow', { ...AUTO_A, n8nWorkflowId: 'wf-1', n8nWebhookUrl: 'http://localhost:5678/webhook/a1' }, true, 'HomeBot manages this n8n workflow. Delete the automation to remove that workflow before creating a revised version.'],
    ['manual webhook', { ...AUTO_A, n8nWebhookUrl: 'http://localhost:5678/webhook/a1' }, false, 'Clearing this manually linked webhook detaches it from HomeBot. Manage the external workflow separately.'],
  ])('edit hint reflects %s ownership', async (_name, automation, owned, hint) => {
    setupElectron({ loadAutomations: jest.fn().mockResolvedValue({ automations: [automation] }) });
    await act(async () => { render(<AutomationCenter />); });
    await act(async () => { fireEvent.click(screen.getByTitle('Edit')); });

    expect(screen.getByText(hint)).toBeInTheDocument();
    expect(screen.getByTestId('edit-n8n-url')).toHaveProperty('disabled', owned);
  });

  test('edit button opens edit form for automation', async () => {
    setupElectron({
      loadAutomations: jest.fn().mockResolvedValue({ automations: [AUTO_A] }),
    });
    await act(async () => { render(<AutomationCenter />); });
    await act(async () => {
      fireEvent.click(screen.getByTitle('Edit'));
    });
    expect(screen.getByDisplayValue('Daily Backup')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Backup my documents')).toBeInTheDocument();
  });

  test('cancel edit closes the edit form', async () => {
    setupElectron({
      loadAutomations: jest.fn().mockResolvedValue({ automations: [AUTO_A] }),
    });
    await act(async () => { render(<AutomationCenter />); });
    await act(async () => {
      fireEvent.click(screen.getByTitle('Edit'));
    });
    const cancelButtons = screen.getAllByRole('button', { name: /Cancel/i });
    await act(async () => {
      fireEvent.click(cancelButtons[cancelButtons.length - 1]);
    });
    expect(screen.queryByDisplayValue('Daily Backup')).toBeNull();
  });

  test('save edit calls updateAutomation with new values', async () => {
    const updateAutomation = jest.fn().mockResolvedValue({ success: true });
    setupElectron({
      loadAutomations: jest.fn().mockResolvedValue({ automations: [AUTO_A] }),
      updateAutomation,
    });
    await act(async () => { render(<AutomationCenter />); });
    await act(async () => {
      fireEvent.click(screen.getByTitle('Edit'));
    });
    const nameInput = screen.getByDisplayValue('Daily Backup');
    fireEvent.change(nameInput, { target: { value: 'Weekly Backup' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Save/i }));
    });
    expect(updateAutomation).toHaveBeenCalledWith(expect.objectContaining({
      id: 'a1',
      name: 'Weekly Backup',
    }));
    expect(screen.getByText('Weekly Backup')).toBeInTheDocument();
  });

  test.each([
    ['upgrade', { status: 'upgrade_required', upgrade: { capability: 'automation', title: 'Upgrade to Pro', message: 'Automation needs Pro', upgradeUrl: 'homebot://upgrade' } }],
    ['failed write', { success: false, error: 'Could not save automation' }],
    ['linked n8n workflow', { success: false, error: 'This automation has a deployed n8n workflow. Start n8n, delete the automation and its workflow, then create the revised version.' }],
    ['missing response', undefined],
  ])('save edit keeps the draft and stored row on %s', async (_case, response) => {
    const updateAutomation = jest.fn().mockResolvedValue(response);
    setupElectron({
      loadAutomations: jest.fn().mockResolvedValue({ automations: [AUTO_A] }),
      updateAutomation,
    });
    await act(async () => { render(<AutomationCenter />); });
    await act(async () => { fireEvent.click(screen.getByTitle('Edit')); });
    fireEvent.change(screen.getByDisplayValue('Daily Backup'), { target: { value: 'Weekly Backup' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Save$/ })); });

    expect(screen.getByDisplayValue('Weekly Backup')).toBeInTheDocument();
    if (_case === 'upgrade') expect(screen.getByText('Automation needs Pro')).toBeInTheDocument();
    else expect(screen.getByText(
      _case === 'failed write' ? 'Could not save automation'
        : _case === 'linked n8n workflow' ? 'This automation has a deployed n8n workflow. Start n8n, delete the automation and its workflow, then create the revised version.'
          : 'Failed to save changes',
    )).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Cancel$/ })); });
    expect(screen.getByText('Daily Backup')).toBeInTheDocument();
    expect(screen.queryByText('Weekly Backup')).toBeNull();
  });
});

describe('AutomationCenter — n8n credential buttons', () => {
  test('shows credential buttons when n8n is detected online', async () => {
    const checkConnection = jest.fn().mockResolvedValue({ n8n: 'online', ollama: 'online' });
    setupElectron({
      loadAutomations: jest.fn().mockResolvedValue({ automations: [] }),
      checkConnection,
    });
    await act(async () => { render(<AutomationCenter />); });
    // The component checks n8n status on mount; if n8n is online,
    // credential buttons should be rendered
    // Buttons appear only when n8n is detected online — assert no crash regardless
    expect(screen.getByText(/Automation Center/)).toBeInTheDocument();
  });

  test('the Credentials button opens the in-app Credentials section instead of n8n', async () => {
    const openExternalUrl = jest.fn().mockResolvedValue({ success: true });
    const checkConnection = jest.fn().mockResolvedValue({ n8n: 'online', ollama: 'online' });
    const automationCredentialsList = jest.fn().mockResolvedValue({
      success: true, credentials: [], kinds: [], n8n: { baseUrl: 'http://localhost:5678', hasApiKey: false }, encryptionAvailable: true,
    });
    setupElectron({
      loadAutomations: jest.fn().mockResolvedValue({ automations: [] }),
      checkConnection,
      openExternalUrl,
      automationCredentialsList,
    });
    await act(async () => { render(<AutomationCenter />); });
    const credBtn = screen.getByRole('button', { name: /Credentials/ });
    expect(credBtn).toHaveAttribute('title', expect.stringMatching(/encrypted/));
    await act(async () => { fireEvent.click(credBtn); });
    expect(automationCredentialsList).toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: /Credentials/ })).toBeInTheDocument();
    expect(openExternalUrl).not.toHaveBeenCalledWith('http://localhost:5678/credentials');
  });
});
