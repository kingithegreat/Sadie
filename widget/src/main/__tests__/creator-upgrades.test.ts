import { CREATOR_AUTOMATION_TEMPLATES } from '../../shared/automation-templates';
import { DEFAULT_VOICE_WAKE_HOTKEY, matchVoiceShortcut } from '../../shared/voice-shortcuts';

describe('Creator Automation Templates', () => {
  test('ships all 4 ready-to-enable creator templates with valid triggers', () => {
    expect(CREATOR_AUTOMATION_TEMPLATES).toHaveLength(4);
    const ids = new Set(CREATOR_AUTOMATION_TEMPLATES.map((t) => t.id));
    expect(ids.size).toBe(4);
    for (const tpl of CREATOR_AUTOMATION_TEMPLATES) {
      expect(tpl.name.length).toBeGreaterThan(4);
      expect(tpl.instructions.length).toBeGreaterThan(20);
      if (tpl.trigger === 'schedule') {
        expect(tpl.scheduleMinutes).toBeGreaterThanOrEqual(60);
      }
    }
  });
});

describe('Hands-Free Voice Command Shortcuts', () => {
  test('exports Ctrl+Shift+V as default voice wake hotkey', () => {
    expect(DEFAULT_VOICE_WAKE_HOTKEY).toBe('Ctrl+Shift+V');
  });

  test('matches Streetlight Radio start & open commands', () => {
    expect(matchVoiceShortcut('Start Streetlight Radio')?.type).toBe('radio_start');
    expect(matchVoiceShortcut('open my radio station please')?.type).toBe('radio_open');
  });

  test('matches hardware, viral clip exports, failover, and beat commands', () => {
    expect(matchVoiceShortcut('check my GPU hardware specs')?.type).toBe('hardware_inspect');
    expect(matchVoiceShortcut('show rendered shorts')?.type).toBe('clip_list');
    expect(matchVoiceShortcut('check AI failover providers')?.type).toBe('failover_status');
    expect(matchVoiceShortcut('make a late night hip hop beat')?.type).toBe('music_beat');
  });

  test('returns null for normal general conversation', () => {
    expect(matchVoiceShortcut('What is the capital of New Zealand?')).toBeNull();
    expect(matchVoiceShortcut('')).toBeNull();
  });
});
