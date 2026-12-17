#!/usr/bin/env node
// Validates logs/**/*.md and README.md against the data contract (see AGENTS.md).
// Zero dependencies, Node >= 18. Usage: node scripts/validate.mjs [--base <commit>] [repo-root]
// --base: compare keep blocks of changed logs against that commit (CI); default HEAD vs working tree.
// Diagnostics name only the path, line and field: file contents are never echoed.
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, relative, resolve, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

function parseArgs(argv) {
  const args = { base: null, root: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--base' || a.startsWith('--base=')) {
      args.base = a === '--base' ? argv[++i] ?? '' : a.slice('--base='.length);
      if (!args.base || args.base.startsWith('-')) usage('--base 뒤에 기준 커밋(SHA 또는 ref)을 주세요');
    } else if (args.root === null && !a.startsWith('-')) {
      args.root = a;
    } else {
      usage('알 수 없는 인자입니다');
    }
  }
  return args;
}

function usage(message) {
  console.error(`${message}\n사용법: node scripts/validate.mjs [--base <커밋>] [저장소 루트]`);
  process.exit(2);
}

const ARGS = parseArgs(process.argv.slice(2));
const ROOT = resolve(ARGS.root || join(dirname(fileURLToPath(import.meta.url)), '..'));
const LOGS = join(ROOT, 'logs');
const AGENTS = ['claude', 'gpt', 'gemini'];
const SECTIONS = ['타임라인', '오늘의 요약', '할 일', '만난 사람·장소', '메모'];
const README_START = '<!-- recent-logs:start -->';
const README_END = '<!-- recent-logs:end -->';
const KEEP_OPEN = '<!-- keep -->';
const KEEP_CLOSE = '<!-- /keep -->';
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const PATH_RE = /^logs\/(\d{4})\/(\d{2})\/(\d{4})-(\d{2})-(\d{2})\.md$/;
const SECRET_PATTERNS = [
  ['주민등록번호로 보이는 13자리 숫자', /(?<!\d)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])-?[1-8]\d{6}(?!\d)/],
  ['카드번호로 보이는 16자리 숫자', /(?<!\d)\d{4}[- ]?\d{4}[- ]?\d{4}[- ]?\d{4}(?!\d)/],
  ['GitHub 토큰', /\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{30,})/],
  ['API 키', /\b(?:sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35})/],
  ['개인 키', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
];

/* ---------- front matter: the narrow single-line YAML subset ---------- */
// Keep in sync with site/app.js (parseFrontMatter).

const TOP_FIELDS = {
  date: 'date', title: 'quoted', summary: 'quoted', tags: 'list', sources: 'sources', updated_at: 'quoted', updated_by: 'plain',
};
const SOURCE_FIELDS = ['tiro_note', 'title', 'recorded_at'];

function readQuoted(raw) {
  let i = 1;
  while (i < raw.length) {
    if (raw[i] === '\\') { i += 2; continue; }
    if (raw[i] === '"') break;
    i++;
  }
  if (i >= raw.length) return { error: '큰따옴표가 같은 줄에서 닫히지 않았습니다 (값은 한 줄로 씁니다)' };
  const rest = raw.slice(i + 1);
  if (rest.trim() && !/^\s+#/.test(rest)) return { error: '닫는 큰따옴표 뒤에 다른 글자가 있습니다' };
  try {
    return { value: JSON.parse(raw.slice(0, i + 1)) };
  } catch {
    return { error: '큰따옴표 문자열 안의 이스케이프(\\)가 잘못되었습니다' };
  }
}

function readPlain(raw) {
  const v = raw.replace(/\s+#.*$/, '').trim();
  return v;
}

function readList(raw) {
  if (!raw.startsWith('[')) return { error: '[a, b] 형식의 한 줄 목록이어야 합니다' };
  const items = [];
  let cur = '';
  let i = 1;
  let closed = false;
  for (; i < raw.length; i++) {
    const c = raw[i];
    if (c === '"') {
      const q = readQuotedPrefix(raw.slice(i));
      if (q === null) return { error: '목록 안 큰따옴표가 닫히지 않았습니다' };
      cur += raw.slice(i, i + q);
      i += q - 1;
      continue;
    }
    if (c === ',') { items.push(cur); cur = ''; continue; }
    if (c === ']') { closed = true; break; }
    cur += c;
  }
  if (!closed) return { error: '목록이 같은 줄에서 ]로 닫히지 않았습니다 (값은 한 줄로 씁니다)' };
  const rest = raw.slice(i + 1);
  if (rest.trim() && !/^\s+#/.test(rest)) return { error: '목록 ] 뒤에 다른 글자가 있습니다' };
  if (items.length === 0 && cur.trim() === '') return { value: [] };
  items.push(cur);
  const out = [];
  for (const it of items) {
    const t = it.trim();
    if (!t) return { error: '목록에 빈 항목이 있습니다' };
    if (t.startsWith('"')) {
      const q = readQuoted(t);
      if (q.error) return q;
      out.push(q.value);
    } else if (/[[\]{}"#:]/.test(t)) {
      return { error: '목록 항목에 쓸 수 없는 문자가 있습니다 (필요하면 큰따옴표로 감싸세요)' };
    } else {
      out.push(t);
    }
  }
  return { value: out };
}

function readQuotedPrefix(s) {
  let i = 1;
  while (i < s.length) {
    if (s[i] === '\\') { i += 2; continue; }
    if (s[i] === '"') return i + 1;
    i++;
  }
  return null;
}

function readValue(kind, raw) {
  if (/^[|>][-+0-9]*(\s+#.*)?$/.test(raw)) return { error: '여러 줄 문자열(|, >)은 쓸 수 없습니다. 값은 한 줄로 씁니다' };
  if (kind === 'quoted') {
    if (!raw.startsWith('"')) return { error: '값을 큰따옴표로 감싸야 합니다' };
    return readQuoted(raw);
  }
  if (kind === 'list') return readList(raw);
  if (raw.startsWith('"') || raw.startsWith("'")) return { error: '이 필드는 따옴표 없이 씁니다' };
  return { value: readPlain(raw) };
}

function parseFrontMatter(text) {
  const src = String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = src.split('\n');
  const errors = [];
  const err = (line, message, field) => errors.push({ line, message, field });
  if (lines[0] !== '---') {
    err(1, '파일 첫 줄이 front matter 시작(---)이 아닙니다');
    return { data: {}, errors, body: src, bodyStart: 0 };
  }
  const end = lines.indexOf('---', 1);
  if (end < 0) {
    err(1, 'front matter 끝(---)이 없습니다');
    return { data: {}, errors, body: src, bodyStart: 0 };
  }
  const data = {};
  let i = 1;
  while (i < end) {
    const line = lines[i];
    const lineNo = i + 1;
    i++;
    if (line.trim() === '' || line.startsWith('#')) continue;
    const m = /^([a-z_]+):(?:[ \t]+(.*))?$/.exec(line);
    if (!m) {
      err(lineNo, /^\s/.test(line)
        ? '들여쓴 줄은 sources 항목 안에서만 씁니다 (값은 한 줄로 씁니다)'
        : 'front matter 줄은 "필드: 값" 형식이어야 합니다');
      continue;
    }
    const key = m[1];
    const raw = (m[2] || '').trim();
    const kind = TOP_FIELDS[key];
    if (!kind) { err(lineNo, '알 수 없는 front matter 필드입니다', '알 수 없는 키'); continue; }
    if (Object.hasOwn(data, key)) { err(lineNo, '필드가 두 번 나옵니다', key); continue; }
    if (kind === 'sources') {
      if (raw && !raw.startsWith('#')) err(lineNo, 'sources는 다음 줄부터 "  - tiro_note:" 항목으로 씁니다', key);
      const items = [];
      let cur = null;
      while (i < end && (lines[i].startsWith(' ') || lines[i].trim() === '')) {
        const l = lines[i];
        const ln = i + 1;
        i++;
        if (l.trim() === '') continue;
        const first = /^ {2}- ([a-z_]+):(?:[ \t]+(.*))?$/.exec(l);
        const next = /^ {4}([a-z_]+):(?:[ \t]+(.*))?$/.exec(l);
        const hit = first || next;
        if (!hit || (next && !cur)) { err(ln, 'sources 항목은 "  - tiro_note:" 다음 줄에 4칸 들여쓴 "title:", "recorded_at:"으로 씁니다', 'sources'); continue; }
        if (first) {
          if (hit[1] !== 'tiro_note') err(ln, 'sources 항목은 tiro_note로 시작해야 합니다', 'sources');
          cur = {};
          items.push(cur);
        }
        const field = `sources.${hit[1]}`;
        if (!SOURCE_FIELDS.includes(hit[1])) { err(ln, '알 수 없는 sources 필드입니다', 'sources.알 수 없는 키'); continue; }
        if (Object.hasOwn(cur, hit[1])) { err(ln, '필드가 두 번 나옵니다', field); continue; }
        const r = readValue('quoted', (hit[2] || '').trim());
        if (r.error) err(ln, r.error, field);
        else cur[hit[1]] = r.value;
      }
      data.sources = items;
      continue;
    }
    if (!raw || raw.startsWith('#')) { err(lineNo, '값이 비어 있습니다 (값은 한 줄로 씁니다)', key); continue; }
    const r = readValue(kind, raw);
    if (r.error) err(lineNo, r.error, key);
    else data[key] = r.value;
  }
  return { data, errors, body: lines.slice(end + 1).join('\n'), bodyStart: end + 1 };
}

/* ---------- helpers ---------- */

const problems = [];
const report = (file, message, line, field) => problems.push({ file, message, line, field });

function seoulDate(ms) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(ms));
}

function isRealDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

const isIso = (v) => typeof v === 'string' && ISO_RE.test(v) && !Number.isNaN(Date.parse(v));
const nonEmptyString = (v) => typeof v === 'string' && v.trim() !== '';

function scanSecrets(rel, lines, offset = 0) {
  lines.forEach((line, idx) => {
    for (const [label, re] of SECRET_PATTERNS) {
      if (re.test(line)) report(rel, `${label}가 있습니다. [가림]으로 바꾸세요`, idx + 1 + offset);
    }
  });
}

// Blank out HTML comments (an unclosed one hides the rest of the file) but keep line
// structure, so hidden text cannot count as headings or section content.
function maskComments(text) {
  return text.replace(/<!--[\s\S]*?(?:-->|$)/g, (c) => c.replace(/[^\n]/g, ' '));
}

function keepBlocks(text) {
  return text.replace(/\r\n?/g, '\n').match(/<!-- keep -->[\s\S]*?<!-- \/keep -->/g) || [];
}

/* ---------- checks ---------- */

function checkLog(rel, text, today) {
  const err = (msg, line, field) => report(rel, msg, line, field);
  const m = PATH_RE.exec(rel);
  let fileDate = null;
  if (!m) err('경로가 logs/YYYY/MM/YYYY-MM-DD.md 형식이 아닙니다');
  else if (m[1] !== m[3] || m[2] !== m[4]) err('폴더의 연·월과 파일 이름의 연·월이 다릅니다');
  else if (!isRealDate(`${m[3]}-${m[4]}-${m[5]}`)) err('파일 이름이 존재하지 않는 날짜입니다');
  else {
    fileDate = `${m[3]}-${m[4]}-${m[5]}`;
    if (fileDate > today) err('미래 날짜 파일입니다 (Asia/Seoul 기준)');
  }

  const { data, errors, body, bodyStart } = parseFrontMatter(text);
  const src = String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  scanSecrets(rel, src.split('\n'));
  for (const e of errors) err(e.message, e.line, e.field);
  if (errors.some((e) => e.line === 1 && !e.field)) return;

  const failed = new Set(errors.map((e) => e.field).filter(Boolean));
  const need = (field, ok, message) => {
    if (failed.has(field)) return;
    if (!Object.hasOwn(data, field)) err('필수 필드가 없습니다', null, field);
    else if (!ok(data[field])) err(message, null, field);
  };
  need('date', (v) => typeof v === 'string' && isRealDate(v), 'date는 따옴표 없는 실제 날짜 YYYY-MM-DD여야 합니다');
  if (fileDate && typeof data.date === 'string' && isRealDate(data.date) && data.date !== fileDate) err('date가 파일 이름 날짜와 다릅니다', null, 'date');
  need('title', nonEmptyString, 'title은 비어 있지 않은 문자열이어야 합니다');
  need('summary', nonEmptyString, 'summary는 비어 있지 않은 문자열이어야 합니다');
  need('updated_at', isIso, 'updated_at은 시간대가 붙은 ISO 8601 시각이어야 합니다 (예: 2026-12-18T23:10:00+09:00)');
  need('updated_by', (v) => AGENTS.includes(v), `updated_by는 ${AGENTS.join(' | ')} 중 하나여야 합니다`);
  if (Object.hasOwn(data, 'tags') && !failed.has('tags') && !(Array.isArray(data.tags) && data.tags.every(nonEmptyString))) {
    err('tags는 [a, b] 형식 목록이어야 합니다', null, 'tags');
  }
  if (!Object.hasOwn(data, 'sources') || data.sources.length === 0) {
    if (!failed.has('sources')) err('sources에 Tiro 노트가 1개 이상 있어야 합니다 (노트가 없는 날은 파일을 만들지 않습니다)', null, 'sources');
  } else {
    data.sources.forEach((s, idx) => {
      const n = idx + 1;
      for (const k of SOURCE_FIELDS) {
        if (failed.has(`sources.${k}`)) continue;
        if (!nonEmptyString(s[k])) err(`sources ${n}번째 항목에 값이 없습니다`, null, `sources.${k}`);
      }
      if (nonEmptyString(s.recorded_at)) {
        if (!isIso(s.recorded_at)) err(`sources ${n}번째 항목은 시간대가 붙은 ISO 8601 시각이어야 합니다`, null, 'sources.recorded_at');
        else if (fileDate && seoulDate(Date.parse(s.recorded_at)) !== fileDate) err(`sources ${n}번째 녹음 시작 날짜(Asia/Seoul)가 파일 날짜와 다릅니다`, null, 'sources.recorded_at');
      }
    });
  }

  const bodyLines = maskComments(body).split('\n');
  const headings = [];
  let fence = null;
  bodyLines.forEach((line, idx) => {
    const lineNo = bodyStart + idx + 1;
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      return;
    }
    if (fence) return;
    if (/^ {0,3}#(\s|$)/.test(line)) { err('본문에 # 제목을 쓰지 않습니다 (섹션은 ## 5개만)', lineNo); return; }
    if (/^ {0,3}##(\s|$)/.test(line)) {
      const exact = SECTIONS.find((s) => line.trimEnd() === `## ${s}`);
      headings.push({ title: exact || null, idx, lineNo });
      if (!exact) err('## 제목은 5개 섹션 이름 중 하나와 정확히 같은 한 줄이어야 합니다', lineNo);
      return;
    }
    const prev = idx > 0 ? bodyLines[idx - 1] : '';
    if (/^ {0,3}(=+|-{2,})\s*$/.test(line) && prev.trim() && !/^ {0,3}([-*+>#|]|\d+[.)])/.test(prev)) {
      err('밑줄(=== 또는 ---) 방식 제목은 쓰지 않습니다', lineNo);
    }
  });
  const titles = headings.map((x) => x.title);
  if (titles.length !== SECTIONS.length || titles.some((t, k) => t !== SECTIONS[k])) {
    err(`## 섹션은 정확히 이 순서여야 합니다: ${SECTIONS.join(' → ')}`);
  } else {
    headings.forEach((hd, k) => {
      const stop = k + 1 < headings.length ? headings[k + 1].idx : bodyLines.length;
      if (!bodyLines.slice(hd.idx + 1, stop).join('\n').trim()) {
        err('섹션이 비어 있습니다. 내용이 없으면 "- 없음"이라고 쓰세요', hd.lineNo);
      }
    });
  }

  const memo = headings.find((x) => x.title === '메모');
  const rawBody = body.split('\n');
  let open = null;
  rawBody.forEach((line, idx) => {
    const lineNo = bodyStart + idx + 1;
    const t = line.trim();
    if (t === KEEP_OPEN) {
      if (open !== null) err('<!-- keep --> 블록이 중첩되었습니다', lineNo);
      if (!memo || idx < memo.idx) err('<!-- keep --> 블록은 ## 메모 섹션 안에만 둡니다', lineNo);
      open = lineNo;
    } else if (t === KEEP_CLOSE) {
      if (open === null) err('짝이 없는 <!-- /keep --> 가 있습니다', lineNo);
      open = null;
    } else if (/<!--\s*\/?keep\s*-->/.test(t)) {
      err('keep 표시는 한 줄에 <!-- keep --> 또는 <!-- /keep --> 만 단독으로 씁니다', lineNo);
    }
  });
  if (open !== null) err('<!-- keep --> 블록이 <!-- /keep --> 로 닫히지 않았습니다', open);
}

function checkReadme() {
  const path = join(ROOT, 'README.md');
  if (!existsSync(path)) return;
  const text = readFileSync(path, 'utf8');
  scanSecrets('README.md', text.replace(/\r\n?/g, '\n').split('\n'));
  const s = text.split(README_START).length - 1;
  const e = text.split(README_END).length - 1;
  if (s !== 1 || e !== 1 || text.indexOf(README_START) > text.indexOf(README_END)) {
    report('README.md', `최근 기록 표시 ${README_START} 와 ${README_END} 가 각각 한 번씩, 이 순서로 있어야 합니다`);
  }
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
}

// A changed log whose version at the base commit has keep blocks must carry them over
// unchanged (line endings normalised to LF, so autocrlf checkouts compare equal).
// Without --base the base is HEAD, i.e. uncommitted changes are checked.
function checkKeepPreserved(base) {
  const where = base === null ? 'HEAD' : '기준 커밋(--base)';
  let top;
  try {
    top = resolve(git(['rev-parse', '--show-toplevel']).trim());
  } catch {
    if (base !== null) { report('git', '--base 비교에는 git 저장소가 필요합니다'); return null; }
    return 'git 저장소가 아니어서 keep 보존 검사는 건너뜁니다';
  }
  let sha;
  try {
    sha = git(['rev-parse', '--verify', `${base ?? 'HEAD'}^{commit}`]).trim();
  } catch {
    if (base !== null) { report('git', '--base로 준 기준 커밋을 찾을 수 없습니다 (checkout 깊이 fetch-depth를 확인하세요)'); return null; }
    return '커밋이 없어 keep 보존 검사는 건너뜁니다';
  }
  const changed = git(['diff', '--name-only', '-z', sha, '--', 'logs']).split('\0').filter(Boolean);
  for (const fromTop of changed) {
    const full = join(top, fromTop);
    const rel = relative(ROOT, full).split(sep).join('/');
    if (!rel.endsWith('.md')) continue;
    let before;
    try { before = keepBlocks(git(['show', `${sha}:${fromTop}`])); } catch { continue; }
    if (!before.length) continue;
    if (!existsSync(full)) { report(rel, `${where}에 사람이 쓴 <!-- keep --> 구간이 있던 파일이 삭제되었습니다`); continue; }
    const after = keepBlocks(readFileSync(full, 'utf8'));
    before.forEach((block, k) => {
      if (after[k] !== block) report(rel, `${where}에 있던 ${k + 1}번째 <!-- keep --> 구간이 바뀌었거나 사라졌습니다. 글자 그대로 옮겨 쓰세요`);
    });
  }
  return null;
}

// Seed files copied from the template must have the owner placeholder replaced by the real GitHub ID.
// The placeholder is assembled at runtime so a blanket find-and-replace over the seed cannot break this check.
const OWNER_PLACEHOLDER = ['__', 'OWNER', '__'].join('');
function checkPlaceholders() {
  for (const name of ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'README.md']) {
    const path = join(ROOT, name);
    if (!existsSync(path)) continue;
    const lines = readFileSync(path, 'utf8').replace(/\r\n?/g, '\n').split('\n');
    const hits = lines.map((l, idx) => (l.includes(OWNER_PLACEHOLDER) ? idx + 1 : 0)).filter(Boolean);
    if (hits.length) {
      report(name, `템플릿 자리표시자 ${OWNER_PLACEHOLDER}가 ${hits.length}곳 남아 있습니다. 실제 GitHub 아이디로 바꾸세요 (치환하지 않은 템플릿은 일부러 이 검사에 실패합니다)`, hits[0]);
    }
  }
}

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

function main() {
  let count = 0;
  let note = null;
  if (!existsSync(LOGS) || !statSync(LOGS).isDirectory()) {
    report('logs/', 'logs/ 폴더가 없습니다');
  } else {
    const today = seoulDate(Date.now());
    for (const full of walk(LOGS)) {
      const rel = relative(ROOT, full).split(sep).join('/');
      if (rel === 'logs/.gitkeep') continue;
      if (!rel.endsWith('.md')) { report(rel, 'logs/ 아래에는 기록(.md) 파일만 둡니다'); continue; }
      count++;
      checkLog(rel, readFileSync(full, 'utf8'), today);
    }
    checkReadme();
    note = checkKeepPreserved(ARGS.base);
  }
  checkPlaceholders();
  if (note) console.log(`참고: ${note}`);
  if (!problems.length) {
    console.log(`검사 통과: 기록 파일 ${count}개`);
    return 0;
  }
  const byFile = new Map();
  for (const p of problems) {
    if (!byFile.has(p.file)) byFile.set(p.file, []);
    byFile.get(p.file).push(p);
  }
  console.error(`검사 실패: 문제 ${problems.length}개\n`);
  for (const [file, list] of byFile) {
    console.error(file);
    for (const p of list) {
      const where = [p.line ? `${p.line}행` : '', p.field ? `[${p.field}]` : ''].filter(Boolean).join(' ');
      console.error(`  ${where ? `${where}: ` : ''}${p.message}`);
    }
  }
  console.error('\n규칙: AGENTS.md · 고친 뒤 다시 실행하세요: node scripts/validate.mjs [--base <커밋>]');
  return 1;
}

process.exitCode = main();
