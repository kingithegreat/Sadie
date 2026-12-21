/**
 * HomeBot Tool System - Type Definitions
 * 
 * Defines the schema for tools that HomeBot can execute locally.
 * Compatible with Ollama's tool calling format.
 */

export interface ToolParameter {
  type: 'string' | 'number' | 'boolean' | 'array' | 'object';
  description: string;
  required?: boolean;
  enum?: string[];
  items?: { type: string };
  default?: any;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, ToolParameter>;
    required: string[];
  };
  // Whether this tool requires user confirmation before execution
  requiresConfirmation?: boolean;
  // Any named permissions this tool requires in addition to its own execution
  // e.g., a report generator may also require `write_file` permission.
  requiredPermissions?: string[];
  // Category for grouping tools
  category?: 'filesystem' | 'system' | 'web' | 'utility' | 'voice' | 'memory' | 'document' | 'communication' | 'vision' | 'crm' | 'media' | 'clips' | 'gdrive' | 'music' | 'projects';
}

export interface ToolCall {
  name: string;
  arguments: Record<string, any>;
}

export interface ToolResult {
  success: boolean;
  result?: any;
  error?: string;
  // Stable main-process denial reason; renderer input cannot supply authority.
  code?: string;
  // For confirmable tools, this indicates the operation is pending user approval
  pendingConfirmation?: boolean;
  confirmationId?: string;
  // Indicates the tool batch requires user permission confirmation before proceeding
  status?: 'needs_confirmation';
  missingPermissions?: string[];
  reason?: string;
}

// Ollama tool format (for API calls)
export interface OllamaTool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, any>;
      required: string[];
    };
  };
}

// OpenAI tool format (for custom APIs)
export interface OpenAITool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, any>;
      required: string[];
    };
  };
}

// Convert our tool definition to Ollama format
export function toOllamaTool(tool: ToolDefinition): OllamaTool {
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters
    }
  };
}

/**
 * Compact variant for small models: strips optional parameters, shortens
 * descriptions, and keeps only the required properties.  This reduces
 * per-tool token cost by ~40-60%, giving the model more room for reasoning.
 */
export function toCompactOllamaTool(tool: ToolDefinition): OllamaTool {
  const requiredSet = new Set(tool.parameters.required);
  const compactProps: Record<string, any> = {};
  for (const [key, val] of Object.entries(tool.parameters.properties)) {
    if (requiredSet.has(key)) {
      // Keep only type + short description (drop enum, default, items)
      compactProps[key] = {
        type: val.type,
        description: val.description.length > 60
          ? val.description.slice(0, 57) + '...'
          : val.description,
      };
    }
  }
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description.length > 80
        ? tool.description.slice(0, 77) + '...'
        : tool.description,
      parameters: {
        type: 'object',
        properties: compactProps,
        required: tool.parameters.required,
      }
    }
  };
}

// Convert our tool definition to OpenAI format (same as Ollama)
export function toOpenAITool(tool: ToolDefinition): OpenAITool {
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters
    }
  };
}

// Anthropic tool format
export interface AnthropicTool {
  name: string;
  description: string;
  input_schema: {
    type: 'object';
    properties: Record<string, any>;
    required: string[];
  };
}

// Convert our tool definition to Anthropic format
export function toAnthropicTool(tool: ToolDefinition): AnthropicTool {
  return {
    name: tool.name,
    description: tool.description,
    input_schema: {
      type: 'object',
      properties: tool.parameters.properties,
      required: tool.parameters.required
    }
  };
}

// Tool execution context - passed to tool handlers
export interface ToolContext {
  // Stop prevents queued tools and post-confirmation work from starting.
  signal?: AbortSignal;
  // Unique ID for this tool execution
  executionId: string;
  // User ID making the request
  userId?: string;
  // Conversation ID
  conversationId?: string;
  // Callback to request user confirmation
  requestConfirmation?: (message: string) => Promise<boolean>;
  // Callback to send progress updates
  onProgress?: (message: string) => void;
  // Transient list of permissions or tool names that are allowed for this execution
  // (used for "allow once" flows during E2E and permission escalation).
  overrideAllowed?: string[];
}

// Type for tool handler functions
export type ToolHandler = (
  args: Record<string, any>,
  context: ToolContext
) => Promise<ToolResult>;

// Registry entry for a tool
export interface RegisteredTool {
  definition: ToolDefinition;
  handler: ToolHandler;
}
