/**
 * Shared one-click Creator Automation Templates for HomeBot's Automation Center.
 * Pure, Electron-free so both the renderer and Jest unit tests share one source of truth.
 */

export interface CreatorAutomationTemplate {
  id: string;
  icon: string;
  name: string;
  description: string;
  instructions: string;
  trigger: 'manual' | 'schedule';
  scheduleMinutes?: number;
  category: 'creator' | 'studio' | 'productivity';
}

export const CREATOR_AUTOMATION_TEMPLATES: CreatorAutomationTemplate[] = [
  {
    id: 'manual-demo-1', icon: '📋', name: 'Quote Rescue Demo',
    description: 'Fictional quotes • draft only',
    instructions: "Use only this fictional sample. Q1 unpaid NZ$240 age 4 days. Q2 paid NZ$500 age 8 days. Q3 unpaid NZ$180 age 3 days. Q4 unpaid NZ$90 age 1 day. Select unpaid quotes at least 3 days old. Return IDs, total NZD and one friendly follow-up draft. No tools or sending.",
    trigger: 'manual', category: 'productivity',
  },
  {
    id: 'manual-demo-2', icon: '🎧', name: 'Nuvu Intake Demo',
    description: 'Fictional intake • human review only',
    instructions: "Use only this fictional sample. A has documented airplay permission and a complete owner record. B lacks permission. C lacks an owner record. Require both fields to enter human review. Return each ID with REVIEW or HOLD and the missing item. No tools or playback. Never approve or publish.",
    trigger: 'manual', category: 'studio',
  },
  {
    id: 'creator-daily-viral-clip-scout',
    icon: '\u{1F3AC}',
    name: 'Daily Viral Clip Scout',
    description: 'Scans trending topics in your niche, checks Clip Studio exports, and pitches 3 punchy 9:16 clip hooks',
    instructions:
      'Use web_search to find 3 trending stories or clips in my creator niche today, then call clip_list_exports to see what is already rendered in Viral Clip Studio. Reply in chat with 3 ready-to-shoot 9:16 viral short angles, hook lines, and suggested credit attribution.',
    trigger: 'schedule',
    scheduleMinutes: 1440,
    category: 'creator',
  },
  {
    id: 'creator-morning-studio-briefing',
    icon: '\u{1F4FB}',
    name: 'Morning Creator Briefing',
    description: 'Checks Streetlight Radio status, recent Google Drive drafts, and PC hardware readiness every morning',
    instructions:
      'Run radio_station_status to report whether Streetlight Radio is ON AIR, run hardware_profile_inspect to check GPU/RAM/disk health, and run gdrive_search (if connected) to list my 5 most recent creative drafts. Present a tight Morning Creator Briefing in chat.',
    trigger: 'schedule',
    scheduleMinutes: 1440,
    category: 'studio',
  },
  {
    id: 'creator-youtube-packager',
    icon: '\u{1F4E6}',
    name: 'YouTube Package & Thumbnail Kit',
    description: 'Generates 3 high-CTR titles, chapter timestamps, SEO description, and a styled thumbnail from a finished video',
    instructions:
      'Ask me which rendered video path to package (or use the latest path I provide), then call media_create_youtube_package to generate 3 CTR titles, chapter timestamps, SEO tags, and a ready-to-upload thumbnail PNG.',
    trigger: 'manual',
    category: 'creator',
  },
  {
    id: 'creator-weekly-radio-drop',
    icon: '\u{1F3B5}',
    name: 'Weekly Radio & Music Drop Planner',
    description: 'Reviews your HomeBot Music Studio library and Streetlight Radio rotation to plan your next drop',
    instructions:
      'Call music_list_library and radio_station_status. Summarise my current tracks, suggest 2 new instrumental or song concepts for this week, and offer to generate a preview beat in Music Studio.',
    trigger: 'schedule',
    scheduleMinutes: 10080,
    category: 'studio',
  },
];
