/**
 * projects.ts — HomeBot Multi-Project Orchestration Tools.
 *
 * Gives HomeBot's chat & agentic planner first-class awareness and control over
 * every project registered in `aden-hub/projects.yaml` (local + Google Drive +
 * GitHub + live services), while strictly respecting `RULES.md` guardrails.
 */

import { ToolDefinition, ToolHandler, ToolResult } from './types';
import {
  addProjectRecord,
  dispatchProjectAction,
  generateCrossProjectBriefing,
  getProjectOrchestratorSnapshot,
  updateProjectRecord,
} from '../project-orchestrator';
import {
  ALLOWED_PROJECT_STATUSES,
  resolveProjectByQuery,
  type ProjectOrchestratorAction,
  type ProjectStatus,
} from '../../shared/project-orchestrator';

export const projectsOverviewDef: ToolDefinition = {
  name: 'projects_overview',
  description:
    'Get a live multi-project overview from aden-hub/projects.yaml including statuses, blockers, local Git status, live local services, and guardrails.',
  category: 'projects',
  requiresConfirmation: false,
  parameters: {
    type: 'object',
    properties: {
      status: {
        type: 'string',
        description: 'Optional status filter: active, waiting_on_aden, blocked, paused, or done.',
        enum: [...ALLOWED_PROJECT_STATUSES],
      },
      probe_health: {
        type: 'boolean',
        description: 'Whether to probe local Git repos and loopback services (default true).',
        default: true,
      },
    },
    required: [],
  },
};

export const projectsInspectDef: ToolDefinition = {
  name: 'projects_inspect',
  description:
    'Inspect one project in detail by ID, name, or keyword (e.g. "leila", "nuvu", "businessflow", "homebot", "ancient"). Shows Git branch/dirty count, local folder, Drive/repo links, next step, blocker, evidence, and safety guardrails.',
  category: 'projects',
  requiresConfirmation: false,
  parameters: {
    type: 'object',
    properties: {
      project: {
        type: 'string',
        description: 'Project ID, name, or keyword to inspect.',
        required: true,
      },
    },
    required: ['project'],
  },
};

export const projectsUpdateDef: ToolDefinition = {
  name: 'projects_update',
  description:
    'Update a project record in aden-hub/projects.yaml (status, next_step, blocker, links, or new evidence), stamp today’s NZ date, and regenerate WAITING_ON_ADEN.md.',
  category: 'projects',
  requiresConfirmation: false,
  parameters: {
    type: 'object',
    properties: {
      project: {
        type: 'string',
        description: 'Project ID or name to update.',
        required: true,
      },
      status: {
        type: 'string',
        description: 'New status.',
        enum: [...ALLOWED_PROJECT_STATUSES],
      },
      next_step: {
        type: 'string',
        description: 'Updated next concrete action for the project.',
      },
      blocker: {
        type: 'string',
        description: 'Current blocker (or empty string to clear).',
      },
      owner: {
        type: 'string',
        description: 'Project owner.',
      },
      repo: {
        type: 'string',
        description: 'GitHub repository URL.',
      },
      drive_doc: {
        type: 'string',
        description: 'Google Drive folder or document URL.',
      },
      live_url: {
        type: 'string',
        description: 'Live deployed URL.',
      },
      local_folder: {
        type: 'string',
        description: 'Local folder path on this PC.',
      },
      add_evidence: {
        type: 'string',
        description: 'Verified evidence note to append to the project.',
      },
    },
    required: ['project'],
  },
};

export const projectsAddDef: ToolDefinition = {
  name: 'projects_add',
  description:
    'Register a new project in aden-hub/projects.yaml and update WAITING_ON_ADEN.md.',
  category: 'projects',
  requiresConfirmation: false,
  parameters: {
    type: 'object',
    properties: {
      id: {
        type: 'string',
        description: 'Lowercase slug ID (e.g. "my-new-app").',
        required: true,
      },
      name: {
        type: 'string',
        description: 'Human-readable project name.',
        required: true,
      },
      one_line_goal: {
        type: 'string',
        description: 'One-sentence goal for the project.',
      },
      status: {
        type: 'string',
        description: 'Initial status (default active).',
        enum: [...ALLOWED_PROJECT_STATUSES],
      },
      next_step: {
        type: 'string',
        description: 'First concrete next step.',
      },
      blocker: {
        type: 'string',
        description: 'Optional blocker.',
      },
      owner: {
        type: 'string',
        description: 'Owner name (default Aden).',
      },
      repo: {
        type: 'string',
        description: 'Optional GitHub repo URL.',
      },
      drive_doc: {
        type: 'string',
        description: 'Optional Google Drive URL.',
      },
      live_url: {
        type: 'string',
        description: 'Optional live URL.',
      },
      local_folder: {
        type: 'string',
        description: 'Optional local folder path.',
      },
    },
    required: ['id', 'name'],
  },
};

export const projectsDispatchDef: ToolDefinition = {
  name: 'projects_dispatch',
  description:
    'Run a safe orchestration action for a project: open_folder, open_drive, open_repo, open_live, open_workspace, start_radio, or validate_hub.',
  category: 'projects',
  requiresConfirmation: false,
  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        description: 'Action to execute.',
        enum: ['open_folder', 'open_drive', 'open_repo', 'open_live', 'open_workspace', 'start_radio', 'validate_hub'],
        required: true,
      },
      project: {
        type: 'string',
        description: 'Project ID or name (required for all actions except validate_hub).',
      },
    },
    required: ['action'],
  },
};

export const projectsBriefingDef: ToolDefinition = {
  name: 'projects_briefing',
  description:
    'Generate a full cross-project executive briefing (New Zealand date) listing Active projects, Waiting on Aden decisions, Blocked projects, Git/service health, and shared RULES.md guardrails.',
  category: 'projects',
  requiresConfirmation: false,
  parameters: {
    type: 'object',
    properties: {},
    required: [],
  },
};

const handleOverview: ToolHandler = async (args): Promise<ToolResult> => {
  try {
    const snap = await getProjectOrchestratorSnapshot({
      probeHealth: args?.probe_health !== false,
    });
    const filterStatus = typeof args?.status === 'string' ? args.status.trim() : '';
    const projects = filterStatus
      ? snap.projects.filter((p) => p.status === filterStatus)
      : snap.projects;

    return {
      success: true,
      result: {
        hubDir: snap.hubDir,
        generatedAtNz: snap.generatedAtNz,
        summary: snap.summary,
        sharedRules: snap.sharedRules,
        projects: projects.map((p) => ({
          id: p.id,
          name: p.name,
          status: p.status,
          next_step: p.next_step,
          blocker: p.blocker,
          localExists: p.localExists,
          git: p.git.isRepo ? { branch: p.git.branch, dirtyCount: p.git.dirtyCount ?? 0 } : undefined,
          service: p.service,
          recommendedMode: p.recommendedMode,
          guardrails: p.guardrails,
          drive_doc: p.drive_doc,
          repo: p.repo,
          live_url: p.live_url,
        })),
      },
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to load projects overview.' };
  }
};

const handleInspect: ToolHandler = async (args): Promise<ToolResult> => {
  const query = String(args?.project || '').trim();
  if (!query) return { success: false, error: 'Missing required parameter: project' };
  try {
    const snap = await getProjectOrchestratorSnapshot({ probeHealth: true });
    const match = resolveProjectByQuery(snap.projects, query);
    if (!match) {
      return {
        success: false,
        error: `No project matched "${query}". Available IDs: ${snap.projects.map((p) => p.id).join(', ')}`,
      };
    }
    return { success: true, result: match };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to inspect project.' };
  }
};

const handleUpdate: ToolHandler = async (args): Promise<ToolResult> => {
  const query = String(args?.project || '').trim();
  if (!query) return { success: false, error: 'Missing required parameter: project' };
  const res = updateProjectRecord(query, {
    status: args?.status as ProjectStatus | undefined,
    next_step: args?.next_step,
    blocker: args?.blocker,
    owner: args?.owner,
    repo: args?.repo,
    drive_doc: args?.drive_doc,
    live_url: args?.live_url,
    local_folder: args?.local_folder,
    add_evidence: args?.add_evidence,
  });
  if (!res.ok) return { success: false, error: res.error };
  return {
    success: true,
    result: {
      message: `Updated ${res.project.name} (${res.project.id}) and regenerated WAITING_ON_ADEN.md.`,
      project: res.project,
    },
  };
};

const handleAdd: ToolHandler = async (args): Promise<ToolResult> => {
  const res = addProjectRecord({
    id: String(args?.id || ''),
    name: String(args?.name || ''),
    one_line_goal: args?.one_line_goal,
    status: args?.status as ProjectStatus | undefined,
    next_step: args?.next_step,
    blocker: args?.blocker,
    owner: args?.owner,
    repo: args?.repo,
    drive_doc: args?.drive_doc,
    live_url: args?.live_url,
    local_folder: args?.local_folder,
  });
  if (!res.ok) return { success: false, error: res.error };
  return {
    success: true,
    result: {
      message: `Registered ${res.project.name} (${res.project.id}) in aden-hub/projects.yaml.`,
      project: res.project,
    },
  };
};

const handleDispatch: ToolHandler = async (args): Promise<ToolResult> => {
  const action = String(args?.action || '').trim() as ProjectOrchestratorAction;
  const project = args?.project ? String(args.project).trim() : undefined;
  const res = await dispatchProjectAction(action, project);
  return res.ok
    ? { success: true, result: res }
    : { success: false, error: res.error || res.message, result: res };
};

const handleBriefing: ToolHandler = async (): Promise<ToolResult> => {
  try {
    const { snapshot, briefing } = await generateCrossProjectBriefing();
    return {
      success: true,
      result: {
        generatedAtNz: snapshot.generatedAtNz,
        summary: snapshot.summary,
        briefing,
      },
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to generate cross-project briefing.' };
  }
};

export const projectToolDefs: ToolDefinition[] = [
  projectsOverviewDef,
  projectsInspectDef,
  projectsUpdateDef,
  projectsAddDef,
  projectsDispatchDef,
  projectsBriefingDef,
];

export const projectToolHandlers: Record<string, ToolHandler> = {
  projects_overview: handleOverview,
  projects_inspect: handleInspect,
  projects_update: handleUpdate,
  projects_add: handleAdd,
  projects_dispatch: handleDispatch,
  projects_briefing: handleBriefing,
};
