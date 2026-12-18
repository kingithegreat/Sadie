// Local rules only. Drafts never invoke IPC, a model or an external service.
export const packs = [
  ['quotes', 'Quote rescue', 'Sales assistant', 'Quote ID | NZD | days old | open, won or lost',
   'Q1 | 240 | 4 | open\nQ2 | 500 | 8 | won\nQ3 | 180 | 3 | open\nQ4 | 90 | 1 | open'],
  ['intake', 'Track intake', 'Station reviewer', 'Track | airplay permission | owner recorded (yes, no or unknown)',
   'Track A | yes | yes\nTrack B | no | yes\nTrack C | yes | unknown'],
  ['reception', 'Enquiry reply', 'Receptionist', 'First name | service | preferred time',
   'Sam | interior detail | Friday afternoon'],
  ['creator', 'Release checklist', 'Creator producer', 'Title | master ready | captions ready | rights reviewed (yes, no or unknown)',
   'Studio session | yes | no | unknown'],
  ['projects', 'Daily priorities', 'Project coordinator', 'Project | priority P0 to P3 | next action | blocker or -',
   'HomeBot | P0 | Verify installer | Windows test\nBusinessFlow | P1 | Draft interview questions | -\nNuvu | P1 | Review track records | missing approvals'],
  ['health', 'Run diagnostics', 'Support assistant', 'Automation | success, error or unknown | result',
   'Morning digest | success | Done.\nClip export | error | Ollama offline\nIntake | success | 3 records checked']
];

const money = cents => 'NZ$' + (cents / 100).toFixed(2);
export function evaluate(id, input) {
  const pack = packs.find(p => p[0] === id);
  if (!pack || !input.trim() || input.length > 12000) throw Error('Enter 1 to 12,000 characters.');
  const seen = new Set();
  const lines = input.trim().split(/\r?\n/);
  if (lines.length > 100) throw Error('Use at most 100 rows per batch.');
  const rows = lines.map((line, i) => {
    const fields = line.split('|').map(x => x.trim());
    const [name, a, b, c] = fields;
    const bad = () => { throw Error('Check row ' + (i + 1) + '. ' + pack[3]); };
    if (fields.length !== (['projects','quotes','creator'].includes(id) ? 4 : 3) ||
        fields.some(x => !x || x.length > 500)) bad();
    if (seen.has(name.toLowerCase())) throw Error('Duplicate first column on row ' + (i + 1));
    seen.add(name.toLowerCase());
    if (id === 'quotes' && (!/^\d{1,8}(\.\d{1,2})?$/.test(a) || !/^\d{1,5}$/.test(b) || !['open','won','lost'].includes(c))) bad();
    if (id === 'projects' && !/^P[0-3]$/.test(a)) bad();
    if (id === 'health' && !['success','error','unknown'].includes(a)) bad();
    if (['intake','creator'].includes(id) && fields.slice(1).some(x => !['yes','no','unknown'].includes(x))) bad();
    return fields;
  });
  if (id === 'quotes') {
    const due = rows.filter(([, , days, state]) => state === 'open' && Number(days) >= 3);
    const total = due.reduce((sum, [, amount]) => sum + Math.round(Number(amount) * 100), 0);
    return [due.length + ' to follow up • ' + money(total) + ' quoted, not collected',
      ...due.map(([name]) => name + ' — Hi, just checking whether you had any questions about quote ' + name + '. Would you like me to hold a time for you?')].join('\n\n');
  }
  if (id === 'projects') rows.sort((x,y) => x[1].localeCompare(y[1]));
  return rows.map(([name,a,b,c]) => {
    if (id === 'intake' || id === 'creator') {
      const labels = id === 'intake' ? ['permission','owner record'] : ['master','captions','rights review'];
      const gaps = labels.filter((_,i) => [a,b,c][i] !== 'yes');
      return name + (gaps.length ? ' • HOLD — check ' + gaps.join(', ') : ' • REVIEW — human decision required');
    }
    if (id === 'reception') return 'Hi ' + name + ', thanks for asking about ' + a + '. I’ll check availability for ' + b + '. Is there anything else we should know before confirming?';
    if (id === 'projects') return a + ' • ' + name + ' — ' + b + (c === '-' ? '' : ' • Blocked by ' + c);
    return diagnosis(name, a, b);
  }).join('\n\n');
}

export function diagnosis(name, state, result) {
  const text = (result || '').trim();
  if (state === 'error') return name + ' • Check ' + (/ollama|backend/i.test(text) ? 'model availability' : /timeout/i.test(text) ? 'service availability and partial side effects' : 'the last error before retrying');
  if (state !== 'success') return name + ' • No confirmed run';
  if (!text || /^(done[.!]?|no response from model|automation completed but produced no output\.)$/i.test(text)) return name + ' • Verify missing output';
  return name + ' • Output recorded. Verify its content.';
}
