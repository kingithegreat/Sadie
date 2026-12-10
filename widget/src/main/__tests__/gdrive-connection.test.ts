import * as http from 'http';
import {
  GoogleDriveConnection,
  GoogleDriveConnectionError,
  GDRIVE_READONLY_SCOPE,
} from '../integrations/gdrive-connection';
import { detectToolCategories, preProcessIntent } from '../message-router';

const VALID_JSON = JSON.stringify({
  installed: {
    client_id: '1234567890-abc123def456.apps.googleusercontent.com',
    client_secret: 'GOCSPX-test-secret-value',
  },
});

function makeHarness(opts?: { youtubeSecret?: string; online?: boolean }) {
  let stored: string | undefined;
  let online = opts?.online ?? true;
  const requests: Array<{ kind: string; url: string; method?: string }> = [];

  const mockRequest = jest.fn(async (kind: string, params: any) => {
    requests.push({ kind, url: params.url, method: params.method });
    if (kind === 'token') {
      return {
        access_token: 'access-tok-123',
        refresh_token: 'refresh-tok-456',
        expires_in: 3600,
        token_type: 'Bearer',
        scope: GDRIVE_READONLY_SCOPE,
      };
    }
    if (params.url.includes('/drive/v3/about')) {
      return {
        user: {
          displayName: 'Aden Kingi',
          emailAddress: 'aden@example.com',
          photoLink: 'https://lh3.googleusercontent.com/avatar.png',
        },
      };
    }
    if (params.url.includes('/drive/v3/files/doc-1/export')) {
      return { text: 'Leila wears purple angular glasses and a white flower.', truncated: false };
    }
    if (params.url.includes('/drive/v3/files/bin-1?fields=')) {
      return {
        id: 'bin-1',
        name: 'Episode01.mp4',
        mimeType: 'video/mp4',
        size: '42000000',
        webViewLink: 'https://drive.google.com/file/d/bin-1/view',
      };
    }
    if (params.url.includes('/drive/v3/files/doc-1?fields=')) {
      return {
        id: 'doc-1',
        name: 'Leila & Flappy Bible',
        mimeType: 'application/vnd.google-apps.document',
        webViewLink: 'https://docs.google.com/document/d/doc-1/edit',
      };
    }
    if (params.url.includes('/drive/v3/files')) {
      return {
        files: [
          {
            id: 'folder-1',
            name: '01a_Leila_and_Flappy',
            mimeType: 'application/vnd.google-apps.folder',
            webViewLink: 'https://drive.google.com/drive/folders/folder-1',
          },
          {
            id: 'doc-1',
            name: 'Leila & Flappy Bible',
            mimeType: 'application/vnd.google-apps.document',
            webViewLink: 'https://docs.google.com/document/d/doc-1/edit',
          },
        ],
      };
    }
    return {};
  });

  const openBrowser = jest.fn(async (authUrl: string) => {
    const parsed = new URL(authUrl);
    const redirectUri = parsed.searchParams.get('redirect_uri')!;
    const state = parsed.searchParams.get('state')!;
    // Simulate Google redirecting back to our transient loopback callback
    await new Promise<void>((resolve, reject) => {
      const cb = `${redirectUri}?state=${encodeURIComponent(state)}&code=test-auth-code-999`;
      http.get(cb, (res) => {
        res.resume();
        res.on('end', () => resolve());
      }).on('error', reject);
    });
  });

  const conn = new GoogleDriveConnection({
    load: () => stored,
    save: (v) => {
      stored = v;
    },
    loadYouTubeSecret: () => opts?.youtubeSecret,
    assertAccess: () => {
      if (!online) throw new Error('Online disabled');
    },
    openBrowser,
    request: mockRequest,
    timeoutMs: 10_000,
  });

  return {
    conn,
    requests,
    mockRequest,
    openBrowser,
    setOnline: (v: boolean) => {
      online = v;
    },
  };
}

describe('GoogleDriveConnection', () => {
  test('imports Desktop app JSON, completes PKCE OAuth connect, and exposes account + recent files', async () => {
    const { conn, openBrowser } = makeHarness();

    expect(conn.status()).toMatchObject({ configured: false, signedIn: false, recentFiles: [] });

    const imported = conn.importClient(VALID_JSON);
    expect(imported.configured).toBe(true);
    expect(imported.signedIn).toBe(false);

    const connected = await conn.connect();
    expect(openBrowser).toHaveBeenCalledTimes(1);
    expect(connected.signedIn).toBe(true);
    expect(connected.account?.email).toBe('aden@example.com');
    expect(connected.account?.displayName).toBe('Aden Kingi');
    expect(connected.recentFiles).toHaveLength(2);
    expect(connected.recentFiles[0].isFolder).toBe(true);
  });

  test('can reuse an existing YouTube Desktop app client JSON with one click', () => {
    const ytSecret = JSON.stringify({
      version: 1,
      client: {
        id: '9876543210-yt.apps.googleusercontent.com',
        secret: 'GOCSPX-yt-secret',
      },
    });
    const { conn } = makeHarness({ youtubeSecret: ytSecret });
    expect(conn.status().canReuseYouTubeClient).toBe(true);

    const afterReuse = conn.reuseYouTubeClient();
    expect(afterReuse.configured).toBe(true);
    expect(afterReuse.canReuseYouTubeClient).toBe(false);
  });

  test('rejects invalid Desktop app JSON', () => {
    const { conn } = makeHarness();
    expect(() => conn.importClient('{"installed":{"client_id":"not-google"}}')).toThrow(
      GoogleDriveConnectionError,
    );
  });

  test('searchFiles, listFolder, and readFile export Google Docs and describe binary files safely', async () => {
    const { conn, requests } = makeHarness();
    conn.importClient(VALID_JSON);
    await conn.connect();

    const found = await conn.searchFiles("Leila's Bible", { limit: 10 });
    expect(found).toHaveLength(2);
    const searchReq = requests.find((r) => r.url.includes('Leila'));
    expect(searchReq?.url).toContain('Leila%5C%27s');

    const listed = await conn.listFolder('folder-1');
    expect(listed).toHaveLength(2);

    const doc = await conn.readFile('doc-1');
    expect(doc.name).toBe('Leila & Flappy Bible');
    expect(doc.content).toContain('purple angular glasses');
    expect(doc.isBinary).toBeUndefined();

    const video = await conn.readFile('bin-1');
    expect(video.isBinary).toBe(true);
    expect(video.content).toContain('video/mp4');
    expect(video.content).toContain('https://drive.google.com/file/d/bin-1/view');
  });

  test('blocks requests when Online access is disabled', async () => {
    const { conn, setOnline } = makeHarness({ online: false });
    conn.importClient(VALID_JSON);
    await expect(conn.connect()).rejects.toThrow(/Online access/i);

    setOnline(true);
    await conn.connect();
    setOnline(false);
    await expect(conn.searchFiles('Leila')).rejects.toThrow(/Online access/i);
  });

  test('remove clears saved credentials and tokens', async () => {
    const { conn } = makeHarness();
    conn.importClient(VALID_JSON);
    await conn.connect();
    expect(conn.status().signedIn).toBe(true);

    const cleared = conn.remove();
    expect(cleared.configured).toBe(false);
    expect(cleared.signedIn).toBe(false);
  });
});

describe('Google Drive intent routing', () => {
  test('detectToolCategories selects gdrive for Drive & Google Docs prompts', () => {
    expect(detectToolCategories('check my drive and repos')).toContain('gdrive');
    expect(detectToolCategories('search Google Drive for Leila and Flappy')).toContain('gdrive');
    expect(detectToolCategories('read my google doc script')).toContain('gdrive');
  });

  test('preProcessIntent does not hijack Media Studio planning or Google Drive search prompts', async () => {
    const mediaPlan = await preProcessIntent(
      'Help me plan and create a new video in Media Studio step by step. Ask me what the video is about.',
    );
    expect(mediaPlan).toBeNull();

    const driveSearch = await preProcessIntent('find Leila and Flappy files on my Google Drive');
    expect(driveSearch).toBeNull();
  });
});
