/**
 * HomeBot Streetlight Radio Chat Tools
 *
 * Lets users check the live Streetlight Radio broadcast status, launch the
 * local station server, or open the full Streetlight Radio web app directly
 * from HomeBot chat.
 *
 * Tools:
 *   radio_station_status — check if Streetlight Radio is live, tracks, channels, and Now Playing
 *   radio_station_start  — start the Streetlight Radio live station server and return its URL
 *   radio_station_open   — start the station if needed and open it in the default browser
 */

import { ToolDefinition, ToolHandler } from './types';
import {
  getRadioStationStatus,
  openRadioStationExternal,
  startRadioStation,
} from '../radio-station';

export const radioStationStatusDef: ToolDefinition = {
  name: 'radio_station_status',
  description:
    'Check if the Streetlight Radio live station server is ON AIR or offline, and report its live URL, track count, channel count, listener count, and currently playing track.',
  category: 'music',
  parameters: {
    type: 'object',
    properties: {},
    required: [],
  },
};

export const radioStationStartDef: ToolDefinition = {
  name: 'radio_station_start',
  description:
    'Start the local Streetlight Radio live broadcast server (or attach cleanly if already running on port 4320) and return the live URL, track count, channel count, and currently playing track.',
  category: 'music',
  parameters: {
    type: 'object',
    properties: {},
    required: [],
  },
};

export const radioStationOpenDef: ToolDefinition = {
  name: 'radio_station_open',
  description:
    'Start the Streetlight Radio live station server if needed and open the full Streetlight Radio web app in the user\'s default browser.',
  category: 'music',
  parameters: {
    type: 'object',
    properties: {},
    required: [],
  },
};

export const radioToolDefs: ToolDefinition[] = [
  radioStationStatusDef,
  radioStationStartDef,
  radioStationOpenDef,
];

function formatNowPlayingSummary(nowPlaying: { title: string; artist: string } | null): string {
  if (!nowPlaying) return 'None';
  return `"${nowPlaying.title}" by ${nowPlaying.artist}`;
}

export const radioStationStatusHandler: ToolHandler = async () => {
  try {
    const status = await getRadioStationStatus();
    return {
      success: true,
      result: {
        ...status,
        message: status.running
          ? `${status.stationName} is ON AIR at ${status.url} (${status.trackCount} tracks across ${status.channelCount} channels). Now playing: ${formatNowPlayingSummary(status.nowPlaying)}.`
          : `${status.stationName} is currently offline${status.available ? ' (ready to start via radio_station_start)' : ` (server.js not found at ${status.radioDir})`}.`,
      },
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Could not check Streetlight Radio status.',
    };
  }
};

export const radioStationStartHandler: ToolHandler = async () => {
  try {
    const status = await startRadioStation();
    return {
      success: true,
      result: {
        ...status,
        message: `${status.stationName} is ON AIR at ${status.url} (${status.trackCount} tracks, ${status.channelCount} channels). Now playing: ${formatNowPlayingSummary(status.nowPlaying)}.`,
      },
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Could not start Streetlight Radio.',
    };
  }
};

export const radioStationOpenHandler: ToolHandler = async () => {
  try {
    const res = await openRadioStationExternal();
    if (!res.ok) {
      return {
        success: false,
        error: res.error || 'Could not open Streetlight Radio.',
      };
    }
    const status = res.status;
    return {
      success: true,
      result: {
        url: res.url,
        status,
        message: `Opened ${status?.stationName || 'Streetlight Radio'} in your browser at ${res.url}.`,
      },
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Could not open Streetlight Radio.',
    };
  }
};

export const radioToolHandlers: Record<string, ToolHandler> = {
  radio_station_status: radioStationStatusHandler,
  radio_station_start: radioStationStartHandler,
  radio_station_open: radioStationOpenHandler,
};
