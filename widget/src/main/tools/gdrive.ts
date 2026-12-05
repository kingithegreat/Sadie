/**
 * HomeBot Native Google Drive Tools
 *
 * Read-only Google Drive API v3 tools powered by HomeBot's native OAuth2
 * GoogleDriveConnection (Connect -> Google Drive).
 *
 * Tools:
 *   gdrive_search      — search Google Drive files, folders, Docs, Sheets, Slides
 *   gdrive_list_folder — list files & subfolders inside a Google Drive folder
 *   gdrive_read_file   — read a Google Doc/Sheet/Slides or text file by ID or name
 */

import { ToolDefinition, ToolHandler } from './types';
import {
  getGoogleDriveConnection,
  GoogleDriveConnectionError,
} from '../integrations/gdrive-connection';

export const gdriveSearchDef: ToolDefinition = {
  name: 'gdrive_search',
  description:
    'Search the user\'s connected Google Drive for files, folders, Google Docs, Sheets, or Slides by keyword or name. Leave query empty to list the most recently modified Drive items.',
  category: 'gdrive',
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'Keyword, title, or phrase to search in Google Drive (leave empty for recent files).',
      },
      folder_id: {
        type: 'string',
        description: 'Optional Google Drive folder ID to narrow the search.',
      },
      limit: {
        type: 'number',
        description: 'Maximum number of results to return (1-30, default 15).',
      },
    },
    required: [],
  },
};

export const gdriveListFolderDef: ToolDefinition = {
  name: 'gdrive_list_folder',
  description:
    'List files and subfolders inside a Google Drive folder. Defaults to the root of My Drive if folder_id is omitted.',
  category: 'gdrive',
  parameters: {
    type: 'object',
    properties: {
      folder_id: {
        type: 'string',
        description: 'Google Drive folder ID to list (defaults to "root").',
      },
      limit: {
        type: 'number',
        description: 'Maximum items to return (1-50, default 25).',
      },
    },
    required: [],
  },
};

export const gdriveReadFileDef: ToolDefinition = {
  name: 'gdrive_read_file',
  description:
    'Read the text content of a Google Doc, Google Sheet (as CSV), Google Slides, or text/markdown/JSON/SRT file from Google Drive. Provide file_id (preferred) or file_name to find and read the best match.',
  category: 'gdrive',
  parameters: {
    type: 'object',
    properties: {
      file_id: {
        type: 'string',
        description: 'The Google Drive file ID to read (from gdrive_search or gdrive_list_folder).',
      },
      file_name: {
        type: 'string',
        description: 'Optional file name to search for and read if file_id is not known.',
      },
      max_chars: {
        type: 'number',
        description: 'Maximum characters to return (default 24000, max 60000).',
      },
    },
    required: [],
  },
};

export const gdriveToolDefs: ToolDefinition[] = [
  gdriveSearchDef,
  gdriveListFolderDef,
  gdriveReadFileDef,
];

function formatDriveError(err: unknown): { success: false; error: string; code?: string } {
  if (err instanceof GoogleDriveConnectionError) {
    return {
      success: false,
      error: err.message,
      ...(err.needsSignIn ? { code: 'GDRIVE_NOT_CONNECTED' } : {}),
    };
  }
  return {
    success: false,
    error: (err as Error)?.message || 'Google Drive request failed.',
  };
}

export const gdriveSearchHandler: ToolHandler = async (args, context) => {
  try {
    const drive = getGoogleDriveConnection();
    const files = await drive.searchFiles(String(args.query || ''), {
      folderId: args.folder_id ? String(args.folder_id) : undefined,
      limit: args.limit !== undefined ? Number(args.limit) : 15,
      signal: context.signal,
    });
    return {
      success: true,
      result: {
        query: String(args.query || ''),
        count: files.length,
        files,
      },
    };
  } catch (err) {
    return formatDriveError(err);
  }
};

export const gdriveListFolderHandler: ToolHandler = async (args, context) => {
  try {
    const drive = getGoogleDriveConnection();
    const folderId = args.folder_id ? String(args.folder_id).trim() : 'root';
    const files = await drive.listFolder(folderId || 'root', {
      limit: args.limit !== undefined ? Number(args.limit) : 25,
      signal: context.signal,
    });
    return {
      success: true,
      result: {
        folderId: folderId || 'root',
        count: files.length,
        files,
      },
    };
  } catch (err) {
    return formatDriveError(err);
  }
};

export const gdriveReadFileHandler: ToolHandler = async (args, context) => {
  try {
    const drive = getGoogleDriveConnection();
    let fileId = args.file_id ? String(args.file_id).trim() : '';
    const fileName = args.file_name ? String(args.file_name).trim() : '';

    if (!fileId && !fileName) {
      return {
        success: false,
        error: 'Provide either file_id or file_name to read a file from Google Drive.',
      };
    }

    if (!fileId && fileName) {
      const matches = await drive.searchFiles(fileName, { limit: 5, signal: context.signal });
      const firstFile = matches.find((m) => !m.isFolder) || matches[0];
      if (!firstFile) {
        return {
          success: false,
          error: `No Google Drive file found matching "${fileName}".`,
        };
      }
      fileId = firstFile.id;
    }

    const file = await drive.readFile(fileId, {
      maxChars: args.max_chars !== undefined ? Number(args.max_chars) : 24_000,
      signal: context.signal,
    });

    return {
      success: true,
      result: file,
    };
  } catch (err) {
    return formatDriveError(err);
  }
};

export const gdriveToolHandlers: Record<string, ToolHandler> = {
  gdrive_search: gdriveSearchHandler,
  gdrive_list_folder: gdriveListFolderHandler,
  gdrive_read_file: gdriveReadFileHandler,
};
