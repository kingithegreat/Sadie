import { readFileSync, writeFileSync } from 'node:fs';
const read = file => readFileSync(new URL('../widget/src/renderer/operator/'+file,import.meta.url),'utf8');
const code = [read('desk.js'), read('mount.js')].join('\n').replace(/^import .*;$/gm,'').replace(/^export /gm,'');
writeFileSync(process.argv[2] || 'HomeBot-Operator.html',`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; base-uri 'none'; form-action 'none'"><title>HomeBot | Operator desk</title><style>body{background:#f3f5f6;margin:0}${read('desk.css')}</style><main></main><script type="module">${code}
mountDesk(document.querySelector('main'));</script></html>`);
