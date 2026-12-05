/** Public Google Drive connection state: no client credentials, OAuth URLs or tokens. */
export interface GoogleDriveAccount {
  email: string;
  displayName?: string;
  photoLink?: string;
}

export interface GoogleDriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  size?: string;
  webViewLink?: string;
  isFolder?: boolean;
}

export interface GoogleDriveConnectionStatus {
  configured: boolean;
  signedIn: boolean;
  busy: boolean;
  account?: GoogleDriveAccount;
  recentFiles: GoogleDriveFileItem[];
  lastChecked?: string;
  /** True when a Google Desktop app JSON is already saved for YouTube and can be reused with one click. */
  canReuseYouTubeClient?: boolean;
}

export interface GoogleDriveConnectionReply {
  ok: boolean;
  status?: GoogleDriveConnectionStatus;
  cancelled?: boolean;
  error?: string;
}

export interface GoogleDriveSearchReply {
  ok: boolean;
  files?: GoogleDriveFileItem[];
  error?: string;
}

export interface GoogleDriveFileContent {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  webViewLink?: string;
  content: string;
  truncated: boolean;
  isBinary?: boolean;
}
