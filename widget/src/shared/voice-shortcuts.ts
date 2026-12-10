/**
 * Hands-free voice command shortcut parser for HomeBot.
 *
 * Recognizes high-frequency spoken creator commands triggered via the global
 * voice hotkey (default Ctrl+Shift+V) or microphone input so HomeBot can route
 * them cleanly without ambiguity.
 */

export type VoiceShortcutAction =
  | { type: 'radio_start'; prompt: string }
  | { type: 'radio_open'; prompt: string }
  | { type: 'hardware_inspect'; prompt: string }
  | { type: 'clip_list'; prompt: string }
  | { type: 'failover_status'; prompt: string }
  | { type: 'music_beat'; prompt: string };

export const DEFAULT_VOICE_WAKE_HOTKEY = 'Ctrl+Shift+V';

/**
 * Match a spoken phrase against known hands-free creator voice commands.
 * Returns null for general conversation so normal chat routing handles it.
 */
export function matchVoiceShortcut(transcript: string): VoiceShortcutAction | null {
  const clean = String(transcript || '')
    .toLowerCase()
    .replace(/[^\w\s:.-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return null;

  if (/\b(open|launch|show)\b.*\b(streetlight\s*radio|radio\s*station|my\s*radio)\b/.test(clean)) {
    return {
      type: 'radio_open',
      prompt: 'Open Streetlight Radio in my browser using radio_station_open.',
    };
  }
  if (/\b(start|play|turn\s+on)\b.*\b(streetlight\s*radio|radio\s*station|my\s*radio)\b/.test(clean)) {
    return {
      type: 'radio_start',
      prompt: 'Start Streetlight Radio using radio_station_start and tell me what is playing.',
    };
  }
  if (/\b(check|inspect|show)\b.*\b(my\s+)?(hardware|gpu|vram|pc\s*specs|system\s*tier)\b/.test(clean)) {
    return {
      type: 'hardware_inspect',
      prompt: 'Run hardware_profile_inspect and summarise my PC tier and optimal HomeBot settings.',
    };
  }
  if (/\b(list|show|check)\b.*\b(viral\s*clips?|clip\s*exports?|rendered\s*shorts?)\b/.test(clean)) {
    return {
      type: 'clip_list',
      prompt: 'List my rendered clips using clip_list_exports.',
    };
  }
  if (/\b(check|show)\b.*\b(failover|fallback|backup\s+ai|ai\s+providers?)\b/.test(clean)) {
    return {
      type: 'failover_status',
      prompt: 'Run ai_failover_status and show my primary AI provider and automatic failover chain.',
    };
  }
  if (/\b(make|generate|create)\b.*\b(late[- ]?night|lo[- ]?fi|hip[- ]?hop|trap)\s+(beat|track|instrumental)\b/.test(clean)) {
    return {
      type: 'music_beat',
      prompt: `Generate a music track matching: ${transcript.trim()}`,
    };
  }

  return null;
}
