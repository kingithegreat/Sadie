import { useCallback, useEffect, useState } from 'react';
import type {
  GoogleDriveConnectionReply,
  GoogleDriveConnectionStatus,
  GoogleDriveFileItem,
} from '../../shared/gdrive-connection';

/** Native Google Drive connector in Connect and Settings. Keys never enter React. */
export default function GoogleDriveConnectionCard() {
  const [status, setStatus] = useState<GoogleDriveConnectionStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [showGuide, setShowGuide] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<GoogleDriveFileItem[] | null>(null);
  const [searching, setSearching] = useState(false);

  const load = useCallback(async () => {
    try {
      const reply = await window.electron?.gdriveConnectionStatus?.();
      if (reply?.ok && reply.status) {
        setStatus(reply.status);
        setError('');
      } else if (reply) {
        setStatus(null);
        setError(reply.error || 'Google Drive connection is unavailable.');
      }
    } catch {
      setStatus(null);
      setError('Could not load the saved Google Drive connection.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!status?.busy) return;
    const timer = window.setInterval(() => {
      void load();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [status?.busy, load]);

  const act = async (
    operation: (() => Promise<GoogleDriveConnectionReply>) | undefined,
    success?: string,
  ) => {
    if (!operation) {
      setError('This HomeBot version does not support native Google Drive connections.');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const reply = await operation();
      if (reply.status) setStatus(reply.status);
      if (!reply.ok) setError(reply.error || 'The Google Drive connection could not be completed.');
      else if (!reply.cancelled && success) setNotice(success);
    } catch {
      setError('The Google Drive connection could not be completed. Try again.');
    } finally {
      setBusy(false);
      void load();
    }
  };

  const runTestSearch = async () => {
    if (!window.electron?.gdriveSearch) return;
    setSearching(true);
    setError('');
    try {
      const res = await window.electron.gdriveSearch(searchQuery.trim(), 8);
      if (res.ok && Array.isArray(res.files)) {
        setSearchResults(res.files);
      } else {
        setError(res.error || 'Google Drive search failed.');
      }
    } catch {
      setError('Google Drive search failed. Try again.');
    } finally {
      setSearching(false);
    }
  };

  const working = busy || !!status?.busy;
  const visibleFiles = searchResults ?? status?.recentFiles ?? [];

  return (
    <section
      className={status?.signedIn ? 'cnx-card cnx-card-connected gdrive-card' : 'cnx-card gdrive-card'}
      aria-label="Google Drive connection"
    >
      <div className="cnx-card-head">
        <span className="cnx-name">Google Drive</span>
        <span className="cnx-cost cnx-cost-free-key">Google sign-in · Read-only</span>
        <span className="cnx-expand-hint">
          {working
            ? 'Working…'
            : status?.signedIn
              ? 'Signed in'
              : status?.configured
                ? 'Ready to sign in'
                : 'Setup needed'}
        </span>
      </div>

      <p className="cnx-reach">
        Search folders and read your Google Docs, Sheets, Slides, and text files directly from Chat,
        Media Studio, and Automations. Read-only access — HomeBot never edits or deletes Drive files.
      </p>

      {error && (
        <p className="cnx-notice cnx-notice-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="cnx-notice" role="status">
          {notice}
        </p>
      )}

      {status?.signedIn && status.account && (
        <p className="cnx-cost-note">
          Signed in as{' '}
          <strong>
            {status.account.displayName
              ? `${status.account.displayName} (${status.account.email})`
              : status.account.email}
          </strong>
          {status.lastChecked ? ` · Last checked ${new Date(status.lastChecked).toLocaleString()}` : ''}
        </p>
      )}

      {status?.signedIn && (
        <div className="cnx-form" style={{ marginTop: 8 }}>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input
              type="text"
              className="setting-input"
              placeholder="Test search your Drive (e.g. Leila and Flappy)…"
              aria-label="Test search Google Drive"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void runTestSearch();
              }}
              style={{ flex: 1 }}
            />
            <button
              type="button"
              className="button"
              disabled={searching || working}
              onClick={() => void runTestSearch()}
            >
              {searching ? 'Searching…' : 'Search Drive'}
            </button>
          </div>

          {visibleFiles.length > 0 && (
            <ul className="youtube-channels" aria-label="Google Drive files">
              {visibleFiles.map((file) => (
                <li key={file.id}>
                  <span>{file.isFolder ? '📁 ' : '📄 '}</span>
                  {file.webViewLink ? (
                    <a href={file.webViewLink} target="_blank" rel="noreferrer">
                      {file.name}
                    </a>
                  ) : (
                    <span>{file.name}</span>
                  )}
                </li>
              ))}
            </ul>
          )}

          {searchResults && searchResults.length === 0 && (
            <p className="cnx-cost-note">No matching Drive files found for &ldquo;{searchQuery}&rdquo;.</p>
          )}
        </div>
      )}

      <div className="cnx-form">
        {!status?.configured && (
          <>
            <p className="cnx-form-hint">
              Import a Google Desktop app OAuth JSON from Google Cloud (free). HomeBot encrypts it
              with Windows secure storage on this PC.
            </p>
            <div className="youtube-actions">
              <button
                type="button"
                className="button cnx-connect-btn"
                disabled={working || !status}
                onClick={() =>
                  void act(
                    window.electron?.gdriveImportCredentials,
                    'Google Desktop app JSON saved. Click Sign in with Google next.',
                  )
                }
              >
                Choose Google JSON
              </button>
              {status?.canReuseYouTubeClient && (
                <button
                  type="button"
                  className="button"
                  disabled={working}
                  onClick={() =>
                    void act(
                      window.electron?.gdriveReuseYouTubeCredentials,
                      'Reused your YouTube Google Desktop app JSON. Make sure Google Drive API is enabled, then click Sign in with Google.',
                    )
                  }
                >
                  Reuse YouTube Google JSON
                </button>
              )}
              <button
                type="button"
                className="button"
                onClick={() => setShowGuide((prev) => !prev)}
              >
                {showGuide ? 'Hide setup steps' : '3-step setup guide'}
              </button>
            </div>

            {showGuide && (
              <ol
                className="cnx-cost-note"
                style={{ paddingLeft: 18, marginTop: 8, lineHeight: 1.5 }}
              >
                <li>
                  Open{' '}
                  <a
                    href="https://console.cloud.google.com/apis/library/drive.googleapis.com"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Google Cloud → Google Drive API
                  </a>{' '}
                  and click <strong>Enable</strong>.
                </li>
                <li>
                  Open{' '}
                  <a
                    href="https://console.cloud.google.com/apis/credentials"
                    target="_blank"
                    rel="noreferrer"
                  >
                    APIs &amp; Services → Credentials
                  </a>
                  , click <strong>Create Credentials → OAuth client ID → Desktop app</strong>, and
                  download the JSON file (and add your Gmail under OAuth consent screen → Test users).
                </li>
                <li>
                  Click <strong>Choose Google JSON</strong> above, pick that file, then click{' '}
                  <strong>Sign in with Google</strong>.
                </li>
              </ol>
            )}
          </>
        )}

        {status?.configured && (
          <>
            <p className="cnx-form-hint">
              {status.signedIn
                ? 'Ready in Chat! Try asking HomeBot: "Check my Google Drive for Leila and Flappy" or "Read my series bible doc from Drive".'
                : 'Sign-in opens your browser so you can choose your Google account and approve read-only Drive access. Online access must be enabled in Settings.'}
            </p>
            <div className="youtube-actions">
              <button
                type="button"
                className="button"
                disabled={working}
                onClick={() =>
                  void act(
                    window.electron?.gdriveConnect,
                    'Google Drive connected! You can now ask HomeBot to search and read your Drive files in Chat.',
                  )
                }
              >
                {status.signedIn ? 'Reconnect Google account' : 'Sign in with Google'}
              </button>
              {status.signedIn && (
                <button
                  type="button"
                  className="button"
                  disabled={working}
                  onClick={() =>
                    void act(window.electron?.gdriveRefresh, 'Google Drive access verified.')
                  }
                >
                  Check connection
                </button>
              )}
              <button
                type="button"
                className="button"
                disabled={working}
                onClick={() => {
                  setSearchResults(null);
                  void act(
                    window.electron?.gdriveRemove,
                    'Saved Google Drive credentials and sign-in removed from this PC.',
                  );
                }}
              >
                Remove from HomeBot
              </button>
            </div>
            <a
              className="cnx-where"
              href="https://myaccount.google.com/connections"
              target="_blank"
              rel="noreferrer"
            >
              Manage or remove permission in your Google account
            </a>
          </>
        )}

        {working && (
          <button
            type="button"
            className="button cnx-connect-btn"
            onClick={() => void act(window.electron?.gdriveCancel)}
          >
            Cancel sign-in
          </button>
        )}
      </div>
    </section>
  );
}
