/**
 * HomeBot Automation Tools
 *
 * Lets the AI create, list, fire, update, and delete Automation Center
 * automations directly from chat, so "set up an automation that does X"
 * can be completed (and test-fired) without opening the Automation Center.
 *
 * Automations are persisted to <userData>/automations.json — the same file
 * the Automation Center IPC handlers use — so anything created here shows
 * up in the UI immediately, and vice versa. The actual execution engine
 * (n8n webhook or local LLM loop) lives in ipc-handlers.ts; it registers
 * itself via registerAutomationRunner() at startup.
 */

import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { ToolDefinition, ToolHandler, ToolResult } from './types';
import {
  createAndActivateWorkflow,
  deleteWorkflow,
  importWorkflow,
  activateWorkflow,
  validateWorkflowJson,
  extractWebhookUrl,
} from '../n8n-api';
import { isWithinHomeDir } from '../utils/home-boundary';
import { automationEditConflict } from '../automation-edit-consistency';

// ---- Persistence (mirrors the Automation Center store in ipc-handlers.ts) ----

interface StoredAutomation {
  id: string;
  name: string;
  description: string;
  instructions: string;
  trigger: 'manual' | 'schedule' | 'file';
  scheduleMinutes?: number;
  /** For trigger="file": the folder watched for new files. */
  watchPath?: string;
  /**
   * For trigger="file": optional filename filter, e.g. "*.csv" or "report*".
   * Matches the file's base name only (never folders), case-insensitively.
   * Absent = any file counts.
   */
  watchPattern?: string;
  n8nWebhookUrl?: string;
  n8nWorkflowId?: string;
  allowN8nAutoDeploy?: boolean;
  enabled: boolean;
  lastRun?: string;
  lastResult?: string;
  lastStatus?: 'success' | 'error';
  createdAt: string;
}

/** Where the shared automation store lives — also read by the file-watch trigger engine. */
export function automationsFilePath(): string {
  try {
    return path.join(app.getPath('userData'), 'automations.json');
  } catch {
    // In test environments app.getPath may not exist
    return path.join(process.env.TEMP || '/tmp', 'homebot-automations.json');
  }
}

function readAutomations(): StoredAutomation[] {
  try {
    const file = automationsFilePath();
    if (!fs.existsSync(file)) return [];
    const arr = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    // Back up a corrupt store rather than silently discarding it (a plain
    // return [] would let the next write overwrite recoverable data).
    try {
      const file = automationsFilePath();
      if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`);
    } catch { /* best effort */ }
    console.error('[Automation Tools] automations.json unreadable:', e);
    return [];
  }
}

function writeAutomations(automations: StoredAutomation[]): void {
  // Atomic write (temp file + rename) so a crash can't leave a half-written file.
  const file = automationsFilePath();
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(automations, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

// ---- Execution engine hook ----

export type AutomationRunner = (
  auto: StoredAutomation
) => Promise<{ success: boolean; result?: string; error?: string }>;

let automationRunner: AutomationRunner | null = null;

/**
 * Called once at startup by ipc-handlers.ts to plug in the real execution
 * engine (n8n webhook → cloud LLM → Ollama agentic loop).
 */
export function registerAutomationRunner(runner: AutomationRunner): void {
  automationRunner = runner;
}

// ---- Pro gate ----
// The Automation Center is a Pro feature, so the chat-facing tools that mutate
// or run automations must be fenced too — otherwise a Free user could bypass
// the UI's gate by just asking the assistant. Listing stays open.
let tierProvider: (() => 'free' | 'pro') | null = null;

/** Injected at startup so the chat automation tools share the app's tier. */
export function registerAutomationTierProvider(fn: () => 'free' | 'pro'): void {
  tierProvider = fn;
}

const UPGRADE_MESSAGE =
  'The Automation Center is a HomeBot Pro feature. Ask the user to upgrade in Settings → HomeBot Pro to unlock creating and running automations.';

/** Returns an upgrade-required tool result when the current tier is not Pro. */
function proGate(): ToolResult | null {
  // Fail closed only when we actually know the tier is free. If no provider is
  // wired (e.g. isolated unit tests), don't block — the IPC layer still gates.
  if (tierProvider && tierProvider() !== 'pro') {
    return { success: false, error: UPGRADE_MESSAGE };
  }
  return null;
}

// ---- Lookup helper ----

function findAutomation(
  automations: StoredAutomation[],
  idOrName: string
): { auto?: StoredAutomation; error?: string } {
  const needle = idOrName.trim();
  if (!needle) return { error: 'automation id or name is required' };

  const byId = automations.find(a => a.id === needle);
  if (byId) return { auto: byId };

  const lower = needle.toLowerCase();
  const exact = automations.filter(a => a.name.toLowerCase() === lower);
  if (exact.length === 1) return { auto: exact[0] };

  const partial = automations.filter(a => a.name.toLowerCase().includes(lower));
  if (partial.length === 1) return { auto: partial[0] };
  if (partial.length > 1) {
    return { error: `Multiple automations match "${idOrName}": ${partial.map(a => `"${a.name}" (${a.id})`).join(', ')}. Use the exact id.` };
  }
  return { error: `Automation "${idOrName}" not found. Use list_automations to see what exists.` };
}

function summarize(auto: StoredAutomation) {
  return {
    id: auto.id,
    name: auto.name,
    description: auto.description || undefined,
    trigger: auto.trigger,
    schedule_minutes: auto.trigger === 'schedule' ? auto.scheduleMinutes : undefined,
    watch_path: auto.trigger === 'file' ? auto.watchPath : undefined,
    watch_pattern: auto.trigger === 'file' ? (auto.watchPattern || undefined) : undefined,
    enabled: auto.enabled,
    uses_n8n: !!auto.n8nWebhookUrl,
    last_run: auto.lastRun,
    last_status: auto.lastStatus,
  };
}

/**
 * Validate the folder an automation watches, or say plainly why it cannot
 * work. The same rules the watcher enforces at fire time, applied at save
 * time — a trigger that can never arm must be rejected when it is created,
 * not discovered broken the first time a file lands.
 *
 * The home boundary matches the file tools' posture: HomeBot watches the
 * user's own space, not arbitrary drives or network shares.
 */
export function validateWatchConfig(
  watchPath: string,
  homeDir: string,
): { ok: true; resolved: string } | { ok: false; error: string } {
  const trimmed = String(watchPath || '').trim();
  if (!trimmed) return { ok: false, error: 'watch_path is required when trigger is "file"' };
  let resolved: string;
  try {
    resolved = path.resolve(trimmed);
  } catch {
    return { ok: false, error: `watch_path "${trimmed}" is not a valid path` };
  }
  if (!isWithinHomeDir(resolved, homeDir)) {
    return { ok: false, error: 'The watched folder must be inside your user folder (HomeBot only automates your own files).' };
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    return { ok: false, error: `Folder "${resolved}" does not exist yet. Create it first (or pick an existing one).` };
  }
  if (!stat.isDirectory()) {
    return { ok: false, error: `"${resolved}" is a file, not a folder. Point the trigger at a folder.` };
  }
  return { ok: true, resolved };
}

async function fireAutomation(auto: StoredAutomation): Promise<ToolResult> {
  if (!automationRunner) {
    return {
      success: false,
      error: 'Automation execution engine is not available in this context. The automation was saved — it can be fired from the Automation Center.',
    };
  }
  const outcome = await automationRunner(auto);
  // Persist run status so the Automation Center shows the same result
  try {
    const automations = readAutomations();
    const stored = automations.find(a => a.id === auto.id);
    if (stored) {
      stored.lastRun = new Date().toISOString();
      stored.lastResult = outcome.result || outcome.error || 'Done';
      stored.lastStatus = outcome.success ? 'success' : 'error';
      writeAutomations(automations);
    }
  } catch (e) {
    console.error('[Automation Tools] Failed to persist run status:', e);
  }
  if (!outcome.success) {
    return { success: false, error: outcome.error || 'Automation run failed' };
  }
  return { success: true, result: { id: auto.id, name: auto.name, output: outcome.result } };
}

// ============= TOOL DEFINITIONS =============

export const createAutomationDef: ToolDefinition = {
  name: 'create_automation',
  description:
    'Create a reusable automation in the Automation Center. The instructions are a plain-English prompt ' +
    'HomeBot executes each time the automation runs (using its tools: web search, files, code, etc.). ' +
    'Set run_now=true to fire it immediately after creating, completing the setup in one step. ' +
    'Scheduled automations run automatically at the given interval.',
  category: 'utility',
  parameters: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description: 'Short name for the automation, e.g. "Morning News Summary"',
      },
      instructions: {
        type: 'string',
        description: 'Plain-English prompt describing exactly what the automation should do when it runs',
      },
      description: {
        type: 'string',
        description: 'Optional one-line description of what this automation does',
      },
      trigger: {
        type: 'string',
        description:
          'How the automation runs: "manual" (on demand, default), "schedule" (repeats automatically), ' +
          'or "file" (runs when a new file appears in a watched folder)',
        enum: ['manual', 'schedule', 'file'],
      },
      schedule_minutes: {
        type: 'number',
        description: 'For trigger="schedule": interval in minutes between runs (default 60, e.g. 1440 for daily)',
      },
      watch_path: {
        type: 'string',
        description:
          'For trigger="file": the folder to watch, inside the user folder. The automation runs each time a new file appears there.',
      },
      watch_pattern: {
        type: 'string',
        description:
          'Optional, for trigger="file": filename filter like "*.csv" or "report*". Omit to run for any file.',
      },
      run_now: {
        type: 'boolean',
        description: 'Fire the automation immediately after creating it, so the result confirms the setup works (default false)',
      },
      deploy_to_n8n: {
        type: 'boolean',
        description:
          'Also deploy an n8n workflow for this automation and wire its webhook up, so runs execute through n8n (default false). Requires n8n to be running.',
      },
    },
    required: ['name', 'instructions'],
  },
};

export const listAutomationsDef: ToolDefinition = {
  name: 'list_automations',
  description:
    'List all saved Automation Center automations with their ids, triggers, schedules, and last run status.',
  category: 'utility',
  parameters: {
    type: 'object',
    properties: {},
    required: [],
  },
};

export const runAutomationDef: ToolDefinition = {
  name: 'run_automation',
  description:
    'Fire a saved automation right now by id or name and return its output. ' +
    'Works for both manual and scheduled automations.',
  category: 'utility',
  parameters: {
    type: 'object',
    properties: {
      automation: {
        type: 'string',
        description: 'The automation id (from list_automations/create_automation) or its name',
      },
    },
    required: ['automation'],
  },
};

export const updateAutomationDef: ToolDefinition = {
  name: 'update_automation',
  description:
    'Update a saved automation: enable/disable it, rename it, or change its instructions, trigger, or schedule.',
  category: 'utility',
  parameters: {
    type: 'object',
    properties: {
      automation: {
        type: 'string',
        description: 'The automation id or name to update',
      },
      enabled: {
        type: 'boolean',
        description: 'Enable (true) or disable (false) the automation',
      },
      new_name: {
        type: 'string',
        description: 'New name for the automation',
      },
      description: {
        type: 'string',
        description: 'New description',
      },
      instructions: {
        type: 'string',
        description: 'New plain-English instructions to execute on each run',
      },
      trigger: {
        type: 'string',
        description: 'Change how it runs: "manual", "schedule", or "file" (a watched folder)',
        enum: ['manual', 'schedule', 'file'],
      },
      schedule_minutes: {
        type: 'number',
        description: 'New interval in minutes (for trigger="schedule")',
      },
      watch_path: {
        type: 'string',
        description: 'New folder to watch (for trigger="file")',
      },
      watch_pattern: {
        type: 'string',
        description: 'New filename filter like "*.csv" (for trigger="file"). Empty string clears it.',
      },
    },
    required: ['automation'],
  },
};

export const importN8nWorkflowDef: ToolDefinition = {
  name: 'import_n8n_workflow',
  description:
    'Import a complete n8n workflow (as JSON) into the local n8n instance and optionally activate it. ' +
    'Use this to build custom multi-node workflows beyond the standard automation template. ' +
    'The JSON must have: "name" (string), "nodes" (array — each node needs "id", "name", "type", ' +
    '"typeVersion", "position" [x,y], and "parameters"), "connections" (object keyed by source node ' +
    'name, e.g. {"Webhook": {"main": [[{"node": "NextNode", "type": "main", "index": 0}]]}}), and ' +
    '"settings" ({"executionOrder": "v1"}). Common node types: "n8n-nodes-base.webhook" (trigger; set ' +
    'parameters.httpMethod, parameters.path, parameters.responseMode="responseNode"), ' +
    '"n8n-nodes-base.code" (parameters.jsCode, typeVersion 2), "n8n-nodes-base.httpRequest" ' +
    '(typeVersion 4.2), "n8n-nodes-base.respondToWebhook", "n8n-nodes-base.if", "n8n-nodes-base.scheduleTrigger". ' +
    'Returns the workflow id and its webhook URL (when it has a Webhook node) for test-firing.',
  category: 'utility',
  requiresConfirmation: true,
  parameters: {
    type: 'object',
    properties: {
      workflow_json: {
        type: 'string',
        description: 'The full n8n workflow as a JSON string (name, nodes, connections, settings)',
      },
      activate: {
        type: 'boolean',
        description: 'Activate the workflow after import so triggers/webhooks go live (default true)',
      },
      link_to_automation: {
        type: 'string',
        description:
          'Optional Automation Center automation (id or name) whose runs should call this workflow — its webhook URL is wired into that automation',
      },
    },
    required: ['workflow_json'],
  },
};

export const deleteAutomationDef: ToolDefinition = {
  name: 'delete_automation',
  description: 'Permanently delete a saved automation by id or name, including its linked n8n workflow when one exists.',
  category: 'utility',
  requiresConfirmation: true,
  parameters: {
    type: 'object',
    properties: {
      automation: {
        type: 'string',
        description: 'The automation id or name to delete',
      },
    },
    required: ['automation'],
  },
};

// ============= TOOL HANDLERS =============

export const createAutomationHandler: ToolHandler = async (args): Promise<ToolResult> => {
  try {
    const gated = proGate();
    if (gated) return gated;
    const name = String(args.name || '').trim();
    const instructions = String(args.instructions || '').trim();
    if (!name) return { success: false, error: 'name is required' };
    if (!instructions) return { success: false, error: 'instructions is required' };

    const trigger: 'manual' | 'schedule' | 'file' =
      args.trigger === 'schedule' ? 'schedule'
      : args.trigger === 'file' ? 'file'
      : 'manual';
    let scheduleMinutes: number | undefined;
    if (trigger === 'schedule') {
      scheduleMinutes = Number(args.schedule_minutes) || 60;
      if (scheduleMinutes < 1) return { success: false, error: 'schedule_minutes must be at least 1' };
    }
    let watchPath: string | undefined;
    let watchPattern: string | undefined;
    if (trigger === 'file') {
      const check = validateWatchConfig(String(args.watch_path || ''), app.getPath('home'));
      if (!check.ok) return { success: false, error: check.error };
      watchPath = check.resolved;
      const pattern = String(args.watch_pattern || '').trim();
      if (pattern) {
        if (/[/\\]/.test(pattern)) {
          return { success: false, error: 'watch_pattern matches file names only — no slashes. e.g. "*.csv" or "report*".' };
        }
        watchPattern = pattern;
      }
    }

    const automations = readAutomations();
    const dup = automations.find(a => a.name.toLowerCase() === name.toLowerCase());
    if (dup) {
      return { success: false, error: `An automation named "${dup.name}" already exists (${dup.id}). Use update_automation to change it, or pick another name.` };
    }

    const automation: StoredAutomation = {
      id: `auto-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name,
      description: String(args.description || '').trim(),
      instructions,
      trigger,
      scheduleMinutes,
      watchPath,
      watchPattern,
      allowN8nAutoDeploy: args.deploy_to_n8n === true,
      enabled: true,
      createdAt: new Date().toISOString(),
    };

    // Optional: deploy an n8n workflow now (same path as the UI's
    // "Deploy to n8n" checkbox). Failure is non-fatal — the automation is
    // still created and will run via local tools.
    let n8nWarning: string | undefined;
    if (args.deploy_to_n8n === true) {
      try {
        const wf = await createAndActivateWorkflow({ automationName: name, instructions });
        automation.n8nWebhookUrl = wf.webhookUrl;
        automation.n8nWorkflowId = wf.id;
      } catch (err: any) {
        n8nWarning = `n8n deploy failed: ${err?.message || err}. Automation created without n8n — runs will use local tools.`;
      }
    }

    automations.push(automation);
    writeAutomations(automations);

    const note =
      trigger === 'schedule'
        ? `Scheduled to run every ${scheduleMinutes} minutes; the schedule arms automatically within a minute.`
        : trigger === 'file'
          ? `Armed — it runs when a new file appears in "${watchPath}"${watchPattern ? ` matching ${watchPattern}` : ''}.`
          : 'Run it any time with run_automation or the ▶ button in the Automation Center.';

    if (args.run_now) {
      const runResult = await fireAutomation(automation);
      return {
        success: true,
        result: {
          created: summarize(automation),
          note,
          ...(n8nWarning ? { n8n_warning: n8nWarning } : {}),
          first_run: runResult.success
            ? { status: 'success', output: (runResult.result as any)?.output }
            : { status: 'error', error: runResult.error },
        },
      };
    }

    return { success: true, result: { created: summarize(automation), note, ...(n8nWarning ? { n8n_warning: n8nWarning } : {}) } };
  } catch (err: any) {
    return { success: false, error: `create_automation failed: ${err.message}` };
  }
};

export const listAutomationsHandler: ToolHandler = async (): Promise<ToolResult> => {
  const automations = readAutomations();
  return {
    success: true,
    result: { count: automations.length, automations: automations.map(summarize) },
  };
};

export const runAutomationHandler: ToolHandler = async (args): Promise<ToolResult> => {
  try {
    const gated = proGate();
    if (gated) return gated;
    const { auto, error } = findAutomation(readAutomations(), String(args.automation || ''));
    if (!auto) return { success: false, error };
    return await fireAutomation(auto);
  } catch (err: any) {
    return { success: false, error: `run_automation failed: ${err.message}` };
  }
};

export const updateAutomationHandler: ToolHandler = async (args): Promise<ToolResult> => {
  try {
    const gated = proGate();
    if (gated) return gated;
    const automations = readAutomations();
    const { auto, error } = findAutomation(automations, String(args.automation || ''));
    if (!auto) return { success: false, error };

    const editConflict = automationEditConflict(auto, {
      name: args.new_name !== undefined && String(args.new_name).trim() ? String(args.new_name).trim() : undefined,
      instructions: args.instructions !== undefined && String(args.instructions).trim() ? String(args.instructions).trim() : undefined,
    });
    if (editConflict) return { success: false, error: editConflict };

    if (args.enabled !== undefined) auto.enabled = !!args.enabled;
    if (args.new_name !== undefined && String(args.new_name).trim()) auto.name = String(args.new_name).trim();
    if (args.description !== undefined) auto.description = String(args.description);
    if (args.instructions !== undefined && String(args.instructions).trim()) auto.instructions = String(args.instructions).trim();
    if (args.trigger !== undefined) {
      const t = String(args.trigger);
      auto.trigger = t === 'schedule' ? 'schedule' : t === 'file' ? 'file' : 'manual';
    }
    if (args.schedule_minutes !== undefined) {
      const mins = Number(args.schedule_minutes);
      if (!mins || mins < 1) return { success: false, error: 'schedule_minutes must be at least 1' };
      auto.scheduleMinutes = mins;
    }
    if (auto.trigger === 'schedule' && !auto.scheduleMinutes) auto.scheduleMinutes = 60;

    // Watched-folder changes are validated the same way as creation — an
    // update must not be able to sneak a trigger past the home boundary or
    // point it at a folder that does not exist.
    if (args.watch_path !== undefined || args.watch_pattern !== undefined || args.trigger === 'file') {
      const candidate = String(args.watch_path ?? auto.watchPath ?? '');
      const check = validateWatchConfig(candidate, app.getPath('home'));
      if (!check.ok) return { success: false, error: check.error };
      auto.watchPath = check.resolved;
      if (args.watch_pattern !== undefined) {
        const pattern = String(args.watch_pattern).trim();
        if (pattern && /[/\\]/.test(pattern)) {
          return { success: false, error: 'watch_pattern matches file names only — no slashes. e.g. "*.csv" or "report*".' };
        }
        auto.watchPattern = pattern || undefined;
      }
    }
    if (auto.trigger !== 'file') {
      // Leaving the file trigger behind drops its config rather than keeping
      // a stale folder on the record.
      auto.watchPath = undefined;
      auto.watchPattern = undefined;
    }

    writeAutomations(automations);
    return { success: true, result: { updated: summarize(auto) } };
  } catch (err: any) {
    return { success: false, error: `update_automation failed: ${err.message}` };
  }
};

export const importN8nWorkflowHandler: ToolHandler = async (args): Promise<ToolResult> => {
  try {
    const gated = proGate();
    if (gated) return gated;

    const raw = String(args.workflow_json || '').trim();
    if (!raw) return { success: false, error: 'workflow_json is required' };

    let workflow: any;
    try {
      workflow = JSON.parse(raw);
    } catch (e: any) {
      return { success: false, error: `workflow_json is not valid JSON: ${e.message}` };
    }

    const check = validateWorkflowJson(workflow);
    if (!check.ok) {
      return { success: false, error: `Workflow JSON failed validation: ${check.errors.join('; ')}. Fix these and retry.` };
    }

    // Resolve the automation link BEFORE importing, so a bad reference
    // doesn't leave an orphaned workflow behind in n8n.
    let linked: StoredAutomation | undefined;
    if (args.link_to_automation !== undefined && String(args.link_to_automation).trim()) {
      const { auto, error } = findAutomation(readAutomations(), String(args.link_to_automation));
      if (!auto) return { success: false, error };
      if (auto.n8nWebhookUrl || auto.n8nWorkflowId) {
        return {
          success: false,
          error: `"${auto.name}" is already linked to an n8n workflow. Remove that workflow before linking another one, so the old workflow is not left running.`,
        };
      }
      linked = auto;
    }

    // A linked automation can only call a Webhook. Check this before creating
    // anything remotely, so an invalid link cannot strand an n8n workflow.
    const webhookUrl = extractWebhookUrl(workflow);
    if (linked && !webhookUrl) {
      return {
        success: false,
        error: `Workflow has no Webhook node, so it cannot be linked to automation "${linked.name}". Add an n8n-nodes-base.webhook trigger node.`,
      };
    }

    const workflowId = await importWorkflow(workflow);
    const activate = args.activate !== false;
    try {
      if (activate) await activateWorkflow(workflowId);

      if (linked) {
        const automations = readAutomations();
        const stored = automations.find(a => a.id === linked.id);
        if (!stored) throw new Error(`Automation "${linked.name}" no longer exists; import link was not saved`);
        if (stored.n8nWebhookUrl || stored.n8nWorkflowId) {
          throw new Error(`Automation "${linked.name}" is already linked to an n8n workflow; import link was not saved`);
        }
        stored.n8nWebhookUrl = webhookUrl!;
        stored.n8nWorkflowId = workflowId;
        writeAutomations(automations);
      }
    } catch (err: any) {
      const reason = err?.message || String(err);
      try {
        // Only the ID returned from this import is eligible for rollback.
        await deleteWorkflow(workflowId);
        return { success: false, error: `import_n8n_workflow failed: ${reason}. Newly imported workflow ${workflowId} was removed.` };
      } catch (cleanupErr: any) {
        return {
          success: false,
          error: `import_n8n_workflow failed: ${reason}. Newly imported workflow ${workflowId} may still exist in n8n; inspect or remove that ID manually. Cleanup failed: ${cleanupErr?.message || cleanupErr}`,
        };
      }
    }

    return {
      success: true,
      result: {
        workflow_id: workflowId,
        name: workflow.name,
        activated: activate,
        webhook_url: webhookUrl || undefined,
        linked_automation: linked ? { id: linked.id, name: linked.name } : undefined,
        note: webhookUrl && activate
          ? `Live — test it with a POST to ${webhookUrl}`
          : activate
            ? 'Workflow imported and activated.'
            : 'Workflow imported but NOT activated — activate it in n8n or re-import with activate=true.',
      },
    };
  } catch (err: any) {
    return { success: false, error: `import_n8n_workflow failed: ${err.message}` };
  }
};

export const deleteAutomationHandler: ToolHandler = async (args): Promise<ToolResult> => {
  const blocked = proGate();
  if (blocked) return blocked;
  try {
    const automations = readAutomations();
    const { auto, error } = findAutomation(automations, String(args.automation || ''));
    if (!auto) return { success: false, error };

    // Older chat-created records saved only the webhook URL. We cannot infer
    // the workflow's ID from that URL, and deleting the record would hide a
    // workflow that may keep running in n8n.
    if (auto.n8nWebhookUrl && !auto.n8nWorkflowId) {
      return {
        success: false,
        error: `"${auto.name}" has an n8n webhook but no saved workflow ID. The automation was kept because HomeBot cannot safely remove that workflow. Find and remove it in n8n first, then remove the HomeBot record from the Automation Center.`,
      };
    }
    if (auto.n8nWorkflowId) {
      try {
        await deleteWorkflow(auto.n8nWorkflowId);
      } catch (err: any) {
        return {
          success: false,
          error: `"${auto.name}" still has an n8n workflow (${auto.n8nWorkflowId}) that could not be removed: ${err?.message || err}. The automation was kept so the workflow is not left running without a HomeBot record. Start n8n and try again.`,
        };
      }
    }
    writeAutomations(automations.filter(a => a.id !== auto.id));
    return { success: true, result: { deleted: { id: auto.id, name: auto.name } } };
  } catch (err: any) {
    return { success: false, error: `delete_automation failed: ${err.message}` };
  }
};

// ============= EXPORTS =============

/**
 * Fire one saved automation by id through the registered engine, from OUTSIDE
 * the chat tool layer — this is what the file-watch trigger engine in
 * scheduler.ts calls when a watched folder produces a file. Reads the record
 * fresh (the store is shared with the UI and IPC, and may have changed since
 * the watcher armed), so a deleted or disabled automation does not fire.
 *
 * Returns whether it ran; the run status is persisted onto the record either
 * way, exactly as manual and scheduled runs are.
 */
export async function fireAutomationById(
  id: string,
  detail?: Record<string, unknown>,
): Promise<{ fired: boolean; success?: boolean; error?: string }> {
  const auto = readAutomations().find(a => a.id === id);
  if (!auto || !auto.enabled) return { fired: false, error: 'automation missing or disabled' };
  if (!automationRunner) {
    return { fired: false, error: 'execution engine unavailable' };
  }
  const outcome = await automationRunner(auto);
  try {
    const automations = readAutomations();
    const stored = automations.find(a => a.id === id);
    if (stored) {
      stored.lastRun = new Date().toISOString();
      stored.lastResult =
        outcome.result || outcome.error || (detail?.fileName ? `Triggered by ${String(detail.fileName)}` : 'Done');
      stored.lastStatus = outcome.success ? 'success' : 'error';
      writeAutomations(automations);
    }
  } catch (e) {
    console.error('[Automation Tools] Failed to persist trigger-run status:', e);
  }
  return { fired: true, success: outcome.success, error: outcome.error };
}

export const automationToolDefs: ToolDefinition[] = [
  createAutomationDef,
  listAutomationsDef,
  runAutomationDef,
  updateAutomationDef,
  deleteAutomationDef,
  importN8nWorkflowDef,
];

export const automationToolHandlers: Record<string, ToolHandler> = {
  create_automation: createAutomationHandler,
  list_automations: listAutomationsHandler,
  run_automation: runAutomationHandler,
  update_automation: updateAutomationHandler,
  delete_automation: deleteAutomationHandler,
  import_n8n_workflow: importN8nWorkflowHandler,
};
