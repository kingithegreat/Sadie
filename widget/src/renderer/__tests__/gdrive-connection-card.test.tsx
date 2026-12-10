/**
 * @jest-environment jsdom
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import GoogleDriveConnectionCard from '../components/GoogleDriveConnectionCard';

describe('GoogleDriveConnectionCard', () => {
  test('shows setup controls and 1-click YouTube reuse when available', async () => {
    const reuseMock = jest.fn().mockResolvedValue({
      ok: true,
      status: { configured: true, signedIn: false, busy: false, recentFiles: [], canReuseYouTubeClient: false },
    });
    (window as any).electron = {
      gdriveConnectionStatus: jest.fn().mockResolvedValue({
        ok: true,
        status: { configured: false, signedIn: false, busy: false, recentFiles: [], canReuseYouTubeClient: true },
      }),
      gdriveReuseYouTubeCredentials: reuseMock,
    };

    render(<GoogleDriveConnectionCard />);
    const reuseBtn = await screen.findByRole('button', { name: /Reuse YouTube Google JSON/i });
    fireEvent.click(reuseBtn);

    await waitFor(() => expect(reuseMock).toHaveBeenCalledTimes(1));
  });

  test('shows signed-in account, recent files, and live test search', async () => {
    const searchMock = jest.fn().mockResolvedValue({
      ok: true,
      files: [
        {
          id: 'doc-9',
          name: 'Leila & Flappy — Next Series',
          mimeType: 'application/vnd.google-apps.document',
          webViewLink: 'https://docs.google.com/document/d/doc-9/edit',
        },
      ],
    });
    (window as any).electron = {
      gdriveConnectionStatus: jest.fn().mockResolvedValue({
        ok: true,
        status: {
          configured: true,
          signedIn: true,
          busy: false,
          account: { displayName: 'Aden Kingi', email: 'aden@example.com' },
          recentFiles: [],
          lastChecked: new Date().toISOString(),
        },
      }),
      gdriveSearch: searchMock,
    };

    render(<GoogleDriveConnectionCard />);
    await screen.findByText(/aden@example\.com/i);

    fireEvent.change(screen.getByLabelText('Test search Google Drive'), {
      target: { value: 'Leila' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Search Drive/i }));

    await waitFor(() => expect(searchMock).toHaveBeenCalledWith('Leila', 8));
    await screen.findByText('Leila & Flappy — Next Series');
  });
});
