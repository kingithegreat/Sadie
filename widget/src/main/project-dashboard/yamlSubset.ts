/**
 * A deliberately small YAML reader for the aden-hub projects.yaml registry.
 *
 * Supports: block mappings, block sequences (of scalars or mappings), flow
 * sequences of scalars ([a, b]), quoted/plain scalars, null (~ / null / empty),
 * true/false, numbers left as strings, comments, and literal/folded block
 * scalars (| and >). Anchors, tags, multi-docs and flow mappings are not
 * supported and raise a YamlError with a line number instead of guessing.
 *
 * We avoid a YAML dependency on purpose: the registry is a flat list of
 * projects and a bounded parser cannot execute or allocate unbounded types.
 */

export class YamlError extends Error {
  constructor(message: string, public readonly line: number) {
    super(`line ${line}: ${message}`);
    this.name = 'YamlError';
  }
}

export type YamlValue = string | boolean | null | YamlValue[] | { [key: string]: YamlValue };

interface Line { indent: number; text: string; no: number }

function stripComment(raw: string): string {
  let inS = false, inD = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === "'" && !inD) inS = !inS;
    else if (c === '"' && !inS) inD = !inD;
    else if (c === '#' && !inS && !inD && (i === 0 || /\s/.test(raw[i - 1]))) return raw.slice(0, i);
  }
  return raw;
}

function parseScalar(s: string, no: number): YamlValue {
  const t = s.trim();
  if (t === '' || t === '~' || t === 'null' || t === 'Null' || t === 'NULL') return null;
  if (t === 'true' || t === 'True') return true;
  if (t === 'false' || t === 'False') return false;
  if (t.startsWith('"')) {
    if (!t.endsWith('"') || t.length < 2) throw new YamlError('unterminated double-quoted string', no);
    try { return JSON.parse(t) as string; } catch { throw new YamlError('bad escape in double-quoted string', no); }
  }
  if (t.startsWith("'")) {
    if (!t.endsWith("'") || t.length < 2) throw new YamlError('unterminated single-quoted string', no);
    return t.slice(1, -1).replace(/''/g, "'");
  }
  if (t.startsWith('[')) {
    if (!t.endsWith(']')) throw new YamlError('unterminated flow sequence', no);
    const inner = t.slice(1, -1).trim();
    if (!inner) return [];
    return splitFlow(inner, no).map(p => parseScalar(p, no));
  }
  if (t.startsWith('{')) throw new YamlError('flow mappings are not supported', no);
  if (/^[&*!]/.test(t)) throw new YamlError('anchors, aliases and tags are not supported', no);
  return t;
}

function splitFlow(s: string, no: number): string[] {
  const out: string[] = [];
  let cur = '', inS = false, inD = false;
  for (const c of s) {
    if (c === "'" && !inD) inS = !inS;
    if (c === '"' && !inS) inD = !inD;
    if (c === ',' && !inS && !inD) { out.push(cur); cur = ''; continue; }
    if ((c === '[' || c === '{') && !inS && !inD) throw new YamlError('nested flow collections are not supported', no);
    cur += c;
  }
  out.push(cur);
  return out.map(x => x.trim()).filter(x => x.length > 0);
}

/** Split "key: value" respecting quotes; returns null when the line is not a mapping entry. */
function splitKey(text: string): [string, string] | null {
  let inS = false, inD = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'" && !inD) inS = !inS;
    else if (c === '"' && !inS) inD = !inD;
    else if (c === ':' && !inS && !inD && (i === text.length - 1 || text[i + 1] === ' ')) {
      let key = text.slice(0, i).trim();
      if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) key = key.slice(1, -1);
      return [key, text.slice(i + 1).trim()];
    }
  }
  return null;
}

export function parseYamlSubset(src: string, maxBytes = 512 * 1024): YamlValue {
  if (src.length > maxBytes) throw new YamlError(`file larger than ${maxBytes} bytes`, 1);
  const rawLines = src.replace(/^\uFEFF/, '').split(/\r?\n/);
  const lines: Line[] = [];
  const blockRaw: string[] = rawLines;
  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    if (/^\s*---\s*$/.test(raw)) {
      if (lines.length) throw new YamlError('multiple documents are not supported', i + 1);
      continue;
    }
    if (/\t/.test(raw.match(/^\s*/)![0])) throw new YamlError('tabs are not allowed for indentation', i + 1);
    const text = stripComment(raw).trimEnd();
    if (!text.trim()) continue;
    lines.push({ indent: text.length - text.trimStart().length, text: text.trim(), no: i + 1 });
  }
  let pos = 0;

  function readBlockScalar(style: string, parentIndent: number, afterLineNo: number): string {
    // Consume raw lines after afterLineNo that are more indented than parentIndent (or blank).
    const collected: string[] = [];
    let rawIdx = afterLineNo; // 0-based index of next raw line
    let blockIndent = -1;
    while (rawIdx < blockRaw.length) {
      const r = blockRaw[rawIdx];
      if (!r.trim()) { collected.push(''); rawIdx++; continue; }
      const ind = r.length - r.trimStart().length;
      if (ind <= parentIndent) break;
      if (blockIndent < 0) blockIndent = ind;
      collected.push(r.slice(Math.min(blockIndent, ind)));
      rawIdx++;
    }
    while (collected.length && !collected[collected.length - 1]) collected.pop();
    // Skip the parsed lines that belong to the block scalar.
    while (pos < lines.length && lines[pos].no <= rawIdx) pos++;
    return style.startsWith('|') ? collected.join('\n') : collected.join(' ').replace(/\s+/g, ' ').trim();
  }

  function parseValueAfterKey(rest: string, indent: number, no: number): YamlValue {
    if (rest === '|' || rest === '>' || /^[|>][+-]?$/.test(rest)) return readBlockScalar(rest, indent, no);
    if (rest !== '') return parseScalar(rest, no);
    // Nested block on following lines?
    if (pos < lines.length && lines[pos].indent > indent) return parseBlock(lines[pos].indent);
    // A sequence may sit at the same indent as its key ("key:\n- a").
    if (pos < lines.length && lines[pos].indent === indent && lines[pos].text.startsWith('- ')) return parseBlock(indent);
    return null;
  }

  function parseBlock(indent: number): YamlValue {
    const first = lines[pos];
    if (first.text === '-' || first.text.startsWith('- ')) {
      const arr: YamlValue[] = [];
      while (pos < lines.length && lines[pos].indent === indent && (lines[pos].text === '-' || lines[pos].text.startsWith('- '))) {
        const ln = lines[pos];
        const rest = ln.text === '-' ? '' : ln.text.slice(2).trim();
        const itemIndent = indent + 2;
        pos++;
        if (rest === '') {
          arr.push(pos < lines.length && lines[pos].indent > indent ? parseBlock(lines[pos].indent) : null);
          continue;
        }
        const kv = splitKey(rest);
        if (kv && !rest.startsWith('"') && !rest.startsWith("'") && !rest.startsWith('[')) {
          // Mapping item: "- key: value" plus following keys at itemIndent (or the actual column).
          const obj: Record<string, YamlValue> = {};
          const col = ln.indent + (ln.text.length - rest.length);
          obj[kv[0]] = parseValueAfterKey(kv[1], col, ln.no);
          if (pos < lines.length && lines[pos].indent > indent) {
            const contIndent = lines[pos].indent;
            if (contIndent !== col && contIndent !== itemIndent) throw new YamlError('inconsistent indentation in list item', lines[pos].no);
            const more = parseBlock(contIndent);
            if (!more || typeof more !== 'object' || Array.isArray(more)) throw new YamlError('expected more keys in list item', ln.no);
            for (const [k, v] of Object.entries(more)) {
              if (k in obj) throw new YamlError(`duplicate key "${k}"`, ln.no);
              obj[k] = v;
            }
          }
          arr.push(obj);
        } else {
          arr.push(parseScalar(rest, ln.no));
        }
      }
      if (pos < lines.length && lines[pos].indent > indent) throw new YamlError('unexpected indentation', lines[pos].no);
      return arr;
    }
    const obj: Record<string, YamlValue> = {};
    while (pos < lines.length && lines[pos].indent === indent) {
      const ln = lines[pos];
      if (ln.text.startsWith('- ')) throw new YamlError('a list item cannot follow mapping keys at the same level', ln.no);
      const kv = splitKey(ln.text);
      if (!kv) throw new YamlError(`expected "key: value", got "${ln.text.slice(0, 40)}"`, ln.no);
      if (kv[0] in obj) throw new YamlError(`duplicate key "${kv[0]}"`, ln.no);
      pos++;
      obj[kv[0]] = parseValueAfterKey(kv[1], indent, ln.no);
    }
    if (pos < lines.length && lines[pos].indent > indent) throw new YamlError('unexpected indentation', lines[pos].no);
    return obj;
  }

  if (!lines.length) return null;
  const root = parseBlock(lines[0].indent);
  if (pos < lines.length) throw new YamlError('unexpected content (check indentation)', lines[pos].no);
  return root;
}
