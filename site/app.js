const API_ORIGIN = 'https://api.github.com';
const STORE = { owner: 'tiroViewer.owner', repo: 'tiroViewer.repo', vault: 'tiroViewer.vault' };
const LEGACY_TOKEN_KEY = 'tiroViewer.token';
const DEFAULT_REPO = 'tiro-daily-log-data';
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
const TOKEN_LIKE_RE = /^(github_pat_|gh[pousr]_)/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LOG_PATH_RE = /^logs\/(\d{4})\/(\d{2})\/(\d{4})-(\d{2})-(\d{2})\.md$/;
const PBKDF2_ITERATIONS = 600000;
const MIN_PASSPHRASE = 8;
const PAGE_SIZE = 31;
const META_CONCURRENCY = 4;
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

const app = document.getElementById('app');
const banner = document.getElementById('mode-banner');
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('tiro-daily-log-viewer') : null;
let renderSeq = 0;
let repoCache = null;
let demoCache = null;

// The token only ever lives here, in this tab's memory.
const session = { owner: '', repo: '', token: '', controller: new AbortController() };

/* ---------- DOM helpers ---------- */

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}

function show(seq, ...nodes) {
  if (seq !== renderSeq) return false;
  app.replaceChildren(...nodes.filter(Boolean));
  return true;
}

function setBanner(text) {
  banner.hidden = !text;
  banner.textContent = text || '';
}

function setNav(name) {
  for (const a of document.querySelectorAll('[data-nav]')) {
    if (a.dataset.nav === name) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

/* ---------- storage, encryption and lock ---------- */

function storageGet(key) {
  try { return localStorage.getItem(key) || ''; } catch { return ''; }
}

function storageRemove(...keys) {
  try { for (const k of keys) localStorage.removeItem(k); } catch { /* storage unavailable */ }
}

function readVault() {
  const owner = storageGet(STORE.owner);
  const repo = storageGet(STORE.repo);
  let vault;
  try { vault = JSON.parse(storageGet(STORE.vault) || 'null'); } catch { vault = null; }
  if (!vault || vault.v !== 1 || !OWNER_RE.test(owner) || !REPO_RE.test(repo)) return null;
  if (!Number.isInteger(vault.iterations) || vault.iterations < PBKDF2_ITERATIONS) return null;
  if (![vault.salt, vault.iv, vault.ct].every((x) => typeof x === 'string' && x)) return null;
  return { owner, repo, vault };
}

const toB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const vaultAad = (owner, repo) => new TextEncoder().encode(`tiro-daily-log-viewer/v1/${owner}/${repo}`);

async function deriveKey(passphrase, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function sealToken(token, passphrase, owner, repo) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt, PBKDF2_ITERATIONS);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: vaultAad(owner, repo) }, key, new TextEncoder().encode(token));
  return { v: 1, kdf: 'PBKDF2-SHA256', cipher: 'AES-GCM', iterations: PBKDF2_ITERATIONS, salt: toB64(salt), iv: toB64(iv), ct: toB64(ct) };
}

async function openVault(stored, passphrase) {
  const { owner, repo, vault } = stored;
  const key = await deriveKey(passphrase, fromB64(vault.salt), vault.iterations);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(vault.iv), additionalData: vaultAad(owner, repo) }, key, fromB64(vault.ct));
  return new TextDecoder().decode(plain);
}

function startSession(owner, repo, token) {
  session.controller.abort();
  session.controller = new AbortController();
  Object.assign(session, { owner, repo, token });
  repoCache = null;
}

function clearMemory() {
  session.controller.abort();
  session.controller = new AbortController();
  Object.assign(session, { owner: '', repo: '', token: '' });
  repoCache = null;
}

function lockEverywhere() {
  clearMemory();
  storageRemove(STORE.owner, STORE.repo, STORE.vault, LEGACY_TOKEN_KEY);
  if (channel) channel.postMessage({ type: 'lock' });
}

function onRemoteLock() {
  clearMemory();
  renderSettings('다른 탭에서 잠가서 이 탭도 잠갔습니다.');
  if (location.hash !== '#/settings') history.replaceState(null, '', '#/settings');
}

if (channel) {
  channel.addEventListener('message', (ev) => { if (ev.data && ev.data.type === 'lock') onRemoteLock(); });
} else {
  window.addEventListener('storage', (ev) => {
    if ((ev.key === STORE.vault || ev.key === null) && !storageGet(STORE.vault)) onRemoteLock();
  });
}

function patUrl(owner) {
  if (!OWNER_RE.test(owner)) return null;
  const params = [
    'name=tiro-daily-log-viewer',
    'description=Read-only%20viewer%20for%20daily%20log',
    `target_name=${encodeURIComponent(owner)}`,
    'expires_in=366',
    'contents=read',
  ];
  return `https://github.com/settings/personal-access-tokens/new?${params.join('&')}`;
}

/* ---------- dates ---------- */

function seoulToday() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

function formatDate(date) {
  const [y, m, d] = date.split('-').map(Number);
  const wd = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${y}년 ${m}월 ${d}일 (${wd})`;
}

function formatDateTime(value) {
  const t = typeof value === 'number' ? value : Date.parse(value);
  if (Number.isNaN(t)) return '';
  return new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date(t));
}

/* ---------- front matter: the narrow single-line YAML subset ---------- */
// Keep in sync with templates/data-repo/scripts/validate.mjs (parseFrontMatter).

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
    if (!kind) { err(lineNo, '알 수 없는 front matter 필드입니다', key.slice(0, 30)); continue; }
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
        if (!SOURCE_FIELDS.includes(hit[1])) { err(ln, '알 수 없는 sources 필드입니다', field.slice(0, 40)); continue; }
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

const str = (v) => (typeof v === 'string' ? v : '');

/* ---------- safe Markdown subset (demo data only) ---------- */

function inline(text) {
  const frag = document.createDocumentFragment();
  const re = /\*\*([^*]+)\*\*|`([^`]+)`/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) frag.append(text.slice(last, m.index));
    frag.append(m[1] !== undefined ? h('strong', null, m[1]) : h('code', null, m[2]));
    last = re.lastIndex;
  }
  if (last < text.length) frag.append(text.slice(last));
  return frag;
}

function renderMarkdownSubset(md) {
  const root = h('div', { class: 'markdown-body' });
  const lines = md.replace(/<!--[\s\S]*?-->/g, '').split('\n');
  let list = null;
  let para = [];
  const flush = () => {
    if (para.length) root.append(h('p', null, inline(para.join(' '))));
    para = [];
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    let m;
    if (!line.trim()) { flush(); list = null; continue; }
    if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) {
      flush(); list = null;
      root.append(h(`h${Math.min(6, Math.max(2, m[1].length))}`, null, inline(m[2])));
      continue;
    }
    if ((m = /^\s*[-*]\s+(.*)$/.exec(line))) {
      flush();
      if (!list) { list = h('ul'); root.append(list); }
      const task = /^\[([ xX])\]\s+(.*)$/.exec(m[1]);
      if (task) {
        list.append(h('li', { class: 'task-list-item' },
          h('input', { type: 'checkbox', disabled: true, checked: task[1] !== ' ', 'aria-label': task[1] !== ' ' ? '완료' : '미완료' }),
          ' ', inline(task[2])));
      } else {
        list.append(h('li', null, inline(m[1])));
      }
      continue;
    }
    if ((m = /^>\s?(.*)$/.exec(line))) { flush(); list = null; root.append(h('blockquote', null, inline(m[1]))); continue; }
    list = null;
    para.push(line.trim());
  }
  flush();
  return root;
}

/* ---------- GitHub-rendered HTML (sanitized by GitHub; trimmed again, images dropped) ---------- */

function importGithubHtml(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style,iframe,frame,frameset,object,embed,link,meta,base,form,textarea,select,button,svg,math,template,picture,source,video,audio')
    .forEach((n) => n.remove());
  for (const img of [...doc.querySelectorAll('img')]) {
    const alt = (img.getAttribute('alt') || '').trim();
    const label = doc.createTextNode(alt ? `[이미지: ${alt}]` : '[이미지]');
    const a = img.closest('a');
    if (a && a.textContent.trim() === '' && a.querySelectorAll('img').length === 1) a.replaceWith(label);
    else img.replaceWith(label);
  }
  for (const el of doc.body.querySelectorAll('*')) {
    for (const a of [...el.attributes]) {
      const n = a.name.toLowerCase();
      if (n.startsWith('on') || n.startsWith('data-') || n === 'style' || n === 'srcset' || n === 'src' || n === 'formaction' || n === 'background' || n === 'poster') el.removeAttribute(a.name);
      else if ((n === 'href' || n === 'xlink:href') && !/^(https:|#|mailto:)/i.test(a.value.trim())) el.removeAttribute(a.name);
    }
    if (el.tagName === 'INPUT') {
      if (el.getAttribute('type') !== 'checkbox') el.remove();
      else el.setAttribute('disabled', '');
    } else if (el.tagName === 'A') {
      const href = el.getAttribute('href') || '';
      if (href && !href.startsWith('#')) { el.setAttribute('target', '_blank'); el.setAttribute('rel', 'noopener noreferrer'); }
    }
  }
  const root = h('div', { class: 'markdown-body' });
  root.append(...doc.body.childNodes);
  root.addEventListener('click', (ev) => {
    const a = ev.target.closest('a[href^="#"]');
    if (!a) return;
    ev.preventDefault();
    let id = a.getAttribute('href').slice(1);
    try { id = decodeURIComponent(id); } catch { /* keep raw */ }
    const target = document.getElementById(id) || document.getElementById(`user-content-${id}`);
    if (target) target.scrollIntoView({ behavior: 'smooth' });
  });
  return root;
}

/* ---------- GitHub API ---------- */

class ApiError extends Error {
  constructor(kind, message, status) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

const ERROR_TITLES = {
  auth: '토큰 문제',
  forbidden: '권한 없음',
  notfound: '저장소를 찾을 수 없음',
  empty: '빈 저장소',
  rate: '사용 한도 초과',
  network: '네트워크 오류',
  http: 'GitHub 오류',
  demo: '예시 데이터 오류',
};

async function toApiError(res) {
  let msg = '';
  try { msg = (await res.json()).message || ''; } catch { /* body is not JSON */ }
  const retryAfterRaw = res.headers.get('retry-after');
  const retryAfter = retryAfterRaw === null ? NaN : Number(retryAfterRaw);
  const remaining = res.headers.get('x-ratelimit-remaining');
  if (res.status === 429 || (res.status === 403 && (retryAfterRaw !== null || remaining === '0' || /rate limit/i.test(msg)))) {
    let when = '잠시 후';
    if (Number.isFinite(retryAfter)) {
      when = `${Math.max(1, Math.ceil(retryAfter))}초 뒤에`;
    } else if (remaining === '0') {
      const reset = Number(res.headers.get('x-ratelimit-reset'));
      if (reset) when = `${formatDateTime(reset * 1000)} 이후`;
    }
    return new ApiError('rate', `GitHub API 사용 한도를 넘었습니다. ${when} 다시 시도해 주세요.`, res.status);
  }
  if (res.status === 401) {
    return new ApiError('auth', '토큰이 올바르지 않거나 만료되었습니다. 설정에서 새 토큰을 넣어 주세요.', 401);
  }
  if (res.status === 403) {
    return new ApiError('forbidden', '이 토큰으로는 저장소를 읽을 수 없습니다. 토큰을 만들 때 "Only select repositories"에서 기록 저장소를 골랐는지, Repository permissions의 Contents가 "Read-only"인지 확인해 주세요.', 403);
  }
  if (res.status === 404) {
    return new ApiError('notfound', '저장소나 파일을 찾을 수 없습니다. owner·repo 이름이 맞는지, 토큰에 이 저장소가 선택되어 있는지 확인해 주세요. (비공개 저장소는 권한이 없으면 404로 보입니다.)', 404);
  }
  if (res.status === 409) {
    return new ApiError('empty', '저장소가 비어 있습니다. 첫 기록이 커밋되면 여기에 나타납니다.', 409);
  }
  return new ApiError('http', `GitHub 응답 오류 (${res.status})`, res.status);
}

async function gh(path, { accept = 'application/vnd.github+json', method = 'GET', json } = {}) {
  const { token, controller } = session;
  if (!token) throw new ApiError('aborted', '잠겨 있습니다.');
  const url = new URL(path, API_ORIGIN);
  if (url.origin !== API_ORIGIN) throw new ApiError('http', '허용되지 않은 요청 주소입니다.');
  const headers = {
    Accept: accept,
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (json !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(url.href, {
      method,
      headers,
      body: json === undefined ? undefined : JSON.stringify(json),
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });
  } catch {
    if (controller.signal.aborted) throw new ApiError('aborted', '잠겨 있습니다.');
    throw new ApiError('network', 'GitHub에 연결할 수 없습니다. 인터넷 연결을 확인해 주세요.');
  }
  if (controller.signal.aborted) throw new ApiError('aborted', '잠겨 있습니다.');
  if (!res.ok) throw await toApiError(res);
  return res;
}

const repoBase = () => `/repos/${encodeURIComponent(session.owner)}/${encodeURIComponent(session.repo)}`;
const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');

async function loadRepoIndex(force = false) {
  const key = `${session.owner}/${session.repo}`;
  if (!force && repoCache && repoCache.key === key) return repoCache;
  const info = await (await gh(repoBase())).json();
  const branch = info.default_branch;
  let tree = { tree: [], truncated: false };
  try {
    tree = await (await gh(`${repoBase()}/git/trees/${encodeURIComponent(branch)}?recursive=1`)).json();
  } catch (e) {
    if (!(e.kind === 'empty' || (e.kind === 'notfound' && info.size === 0))) throw e;
  }
  const files = [];
  for (const it of tree.tree || []) {
    if (it.type !== 'blob') continue;
    const m = LOG_PATH_RE.exec(it.path);
    if (!m || m[1] !== m[3] || m[2] !== m[4]) continue;
    files.push({ date: `${m[3]}-${m[4]}-${m[5]}`, path: it.path, sha: it.sha });
  }
  files.sort((a, b) => b.date.localeCompare(a.date));
  repoCache = { key, branch, files, truncated: !!tree.truncated, isPublic: info.private === false, meta: new Map(), shown: PAGE_SIZE };
  return repoCache;
}

function cached(map, key, make) {
  if (!map.has(key)) {
    const p = make();
    p.catch(() => map.delete(key));
    map.set(key, p);
  }
  return map.get(key);
}

const realSource = {
  mode: 'real',
  link: (date) => `#/day/${date}`,
  listLink: '#/',
  index: (force) => loadRepoIndex(force),
  meta: (idx, file) => cached(idx.meta, file.sha, () => gh(
    `${repoBase()}/contents/${encPath(file.path)}?ref=${encodeURIComponent(idx.branch)}`,
    { accept: 'application/vnd.github.raw+json' },
  ).then((r) => r.text()).then(parseFrontMatter)),
  async body(idx, file) {
    const { body, bodyStart } = await this.meta(idx, file);
    if (!bodyStart) return h('p', { class: 'notice warn' }, 'front matter 구분선(---)이 맞지 않아 본문을 표시하지 않습니다.');
    const res = await gh('/markdown', {
      method: 'POST',
      json: { text: body, mode: 'gfm', context: `${session.owner}/${session.repo}` },
    });
    return importGithubHtml(await res.text());
  },
};

async function fetchSame(path) {
  let res;
  try { res = await fetch(path, { cache: 'no-cache' }); } catch { res = null; }
  if (!res || !res.ok) throw new ApiError('demo', '예시 데이터를 불러오지 못했습니다.');
  return res;
}

const demoSource = {
  mode: 'demo',
  link: (date) => `#/demo/${date}`,
  listLink: '#/demo',
  async index() {
    if (!demoCache) {
      const j = await (await fetchSame('sample/index.json')).json();
      const files = (j.dates || []).filter((d) => DATE_RE.test(d)).map((date) => ({ date, path: `sample/${date}.md`, sha: date }));
      files.sort((a, b) => b.date.localeCompare(a.date));
      demoCache = { files, truncated: false, isPublic: false, meta: new Map(), shown: PAGE_SIZE };
    }
    return demoCache;
  },
  meta: (idx, file) => cached(idx.meta, file.sha, () => fetchSame(file.path).then((r) => r.text()).then(parseFrontMatter)),
  async body(idx, file) {
    const { body } = await this.meta(idx, file);
    return renderMarkdownSubset(body);
  },
};

async function pool(items, n, fn) {
  let i = 0;
  const worker = async () => { while (i < items.length) await fn(items[i++]); };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
}

/* ---------- views ---------- */

function loading(text = '불러오는 중…') {
  return h('p', { class: 'loading', role: 'status' }, text);
}

function errorView(err, retry) {
  const kind = err instanceof ApiError ? err.kind : 'http';
  const box = h('section', { class: `notice ${kind === 'empty' ? 'warn' : 'error'}`, role: 'alert' },
    h('h2', null, ERROR_TITLES[kind] || '오류'),
    h('p', null, err instanceof ApiError ? err.message : '알 수 없는 오류가 났습니다.'));
  const row = h('div', { class: 'btn-row' });
  if (['auth', 'forbidden', 'notfound'].includes(kind)) row.append(h('a', { class: 'btn', href: '#/settings' }, '설정 열기'));
  if (retry) row.append(h('button', { type: 'button', class: 'btn secondary', onclick: retry }, '다시 시도'));
  if (row.childNodes.length) box.append(row);
  return box;
}

const isAborted = (err) => err instanceof ApiError && err.kind === 'aborted';

function tagList(tags) {
  if (!Array.isArray(tags) || !tags.length) return null;
  return h('ul', { class: 'tags', 'aria-label': '태그' }, tags.map((t) => h('li', null, str(t))));
}

function sampleBadge(source) {
  return source.mode === 'demo' ? h('span', { class: 'sample-badge' }, '가짜 예시 데이터') : null;
}

function welcomeView() {
  return h('section', null,
    h('h1', null, '하루 기록 뷰어'),
    h('div', { class: 'card' },
      h('p', null, 'Tiro 녹음을 AI가 정리한 하루 기록을, 비공개 GitHub 저장소에서 읽어 보여 주는 개인용 뷰어입니다.'),
      h('p', { class: 'muted' }, '이 사이트에는 개인 데이터가 없습니다. 읽기 전용 토큰을 넣어야 내 기록이 보입니다.'),
      h('div', { class: 'btn-row' },
        h('a', { class: 'btn', href: '#/settings' }, '설정하기'),
        h('a', { class: 'btn secondary', href: '#/demo' }, '예시 보기'))));
}

function renderUnlock(stored) {
  const seq = ++renderSeq;
  setNav('list');
  setBanner('');
  const pass = h('input', { id: 'unlock-pass', type: 'password', autocomplete: 'current-password', required: true });
  const msg = h('div', { 'aria-live': 'polite' });
  const submit = h('button', { type: 'submit', class: 'btn' }, '열기');
  const form = h('form', { class: 'settings card', novalidate: true },
    h('p', null, `${stored.owner}/${stored.repo} 토큰이 암호로 잠겨 있습니다.`),
    h('label', { for: 'unlock-pass' }, '암호'),
    pass,
    h('div', { class: 'btn-row' }, submit, h('a', { class: 'btn secondary', href: '#/settings' }, '설정')));
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!pass.value) return;
    submit.disabled = true;
    msg.replaceChildren(h('p', { class: 'loading', role: 'status' }, '여는 중…'));
    let token;
    try {
      token = await openVault(stored, pass.value);
    } catch {
      pass.value = '';
      submit.disabled = false;
      msg.replaceChildren(h('p', { class: 'notice error', role: 'alert' }, '암호가 맞지 않거나 저장된 값이 손상되었습니다.'));
      return;
    }
    pass.value = '';
    if (seq !== renderSeq) return;
    startSession(stored.owner, stored.repo, token);
    route();
  });
  show(seq, h('h1', null, '잠금 해제'), msg, form);
  pass.focus();
}

async function renderList(source, force = false) {
  const seq = ++renderSeq;
  setNav(source.mode === 'demo' ? 'demo' : 'list');
  setBanner(source.mode === 'demo' ? '예시 모드: 아래 내용은 실제 기록이 아닌 가짜 예시 데이터입니다.' : '');
  show(seq, loading());
  let idx;
  try {
    idx = await source.index(force);
  } catch (err) {
    if (!isAborted(err)) show(seq, errorView(err, () => renderList(source, true)));
    return;
  }
  if (seq !== renderSeq) return;

  const head = h('div', null,
    h('h1', null, source.mode === 'demo' ? '예시 기록 ' : '내 기록 ', sampleBadge(source)));
  const extras = [];
  if (idx.isPublic) {
    extras.push(h('section', { class: 'notice error', role: 'alert' },
      h('h2', null, '저장소가 공개 상태입니다'),
      h('p', null, '이 기록 저장소는 누구나 볼 수 있습니다. GitHub에서 Settings → Danger Zone → Change visibility로 비공개(private)로 바꿔 주세요.')));
  }
  if (idx.truncated) {
    extras.push(h('p', { class: 'notice warn' }, '파일이 너무 많아 GitHub가 목록 일부만 돌려주었습니다. 오래된 기록이 빠졌을 수 있습니다.'));
  }
  if (!idx.files.length) {
    show(seq, head, ...extras, h('section', { class: 'notice warn' },
      h('h2', null, '아직 기록이 없습니다'),
      h('p', null, '저장소에 logs/YYYY/MM/YYYY-MM-DD.md 파일이 생기면 여기에 나타납니다.')),
    h('div', { class: 'btn-row' }, h('button', { type: 'button', class: 'btn secondary', onclick: () => renderList(source, true) }, '새로고침')));
    return;
  }

  const today = seoulToday();
  const visible = idx.files.slice(0, idx.shown);
  const container = h('div');
  let month = '';
  let ul = null;
  const jobs = [];
  for (const file of visible) {
    const ym = file.date.slice(0, 7);
    if (ym !== month) {
      month = ym;
      const [y, m] = ym.split('-').map(Number);
      container.append(h('h2', { class: 'month' }, `${y}년 ${m}월`));
      ul = h('ul', { class: 'day-list' });
      container.append(ul);
    }
    const title = h('p', { class: 'day-title' }, '불러오는 중…');
    const summary = h('p', { class: 'day-summary' });
    const tags = h('div');
    const link = h('a', { class: 'card', href: source.link(file.date) },
      h('div', { class: 'day-date' }, formatDate(file.date), file.date === today ? h('span', { class: 'today' }, '오늘') : null),
      title, summary, tags);
    ul.append(h('li', { class: 'day-item' }, link));
    jobs.push({ file, title, summary, tags });
  }
  const more = idx.files.length > idx.shown
    ? h('div', { class: 'btn-row' }, h('button', {
      type: 'button',
      class: 'btn secondary',
      onclick: () => { idx.shown += PAGE_SIZE; renderList(source); },
    }, `더 보기 (${idx.files.length - idx.shown}개 남음)`))
    : null;
  const refresh = h('div', { class: 'btn-row' },
    h('button', { type: 'button', class: 'btn secondary', onclick: () => renderList(source, true) }, '새로고침'));
  if (!show(seq, head, ...extras, container, more, refresh)) return;

  let firstError = null;
  await pool(jobs, META_CONCURRENCY, async (job) => {
    if (seq !== renderSeq || firstError) return;
    try {
      const { data } = await source.meta(idx, job.file);
      if (seq !== renderSeq) return;
      job.title.textContent = str(data.title) || '(제목 없음 또는 형식 오류)';
      job.summary.textContent = str(data.summary);
      const t = tagList(data.tags);
      if (t) job.tags.replaceWith(t);
    } catch (err) {
      if (isAborted(err)) { firstError = err; return; }
      job.title.textContent = '(불러오지 못함)';
      firstError = err;
    }
  });
  if (firstError && !isAborted(firstError) && seq === renderSeq) app.prepend(errorView(firstError, () => renderList(source, true)));
}

function sourcesView(sources) {
  const list = Array.isArray(sources) ? sources : [];
  if (!list.length) return h('p', { class: 'muted' }, '출처 정보 없음');
  return h('ul', { class: 'sources' }, list.map((src) => h('li', null,
    str(src.title) || '(제목 없는 노트)',
    formatDateTime(str(src.recorded_at)) ? h('span', { class: 'meta' }, ` · ${formatDateTime(str(src.recorded_at))}`) : null,
    str(src.tiro_note) ? h('div', { class: 'meta' }, `노트 ID: ${str(src.tiro_note)}`) : null)));
}

async function renderDay(source, date) {
  const seq = ++renderSeq;
  setNav(source.mode === 'demo' ? 'demo' : 'list');
  setBanner(source.mode === 'demo' ? '예시 모드: 아래 내용은 실제 기록이 아닌 가짜 예시 데이터입니다.' : '');
  show(seq, loading());
  const back = h('p', null, h('a', { href: source.listLink }, '← 목록으로'));
  try {
    const idx = await source.index();
    const pos = idx.files.findIndex((f) => f.date === date);
    if (pos < 0) {
      show(seq, back, h('section', { class: 'notice warn' },
        h('h2', null, '이 날의 기록이 없습니다'),
        h('p', null, `${formatDate(date)} 기록 파일을 찾지 못했습니다.`)));
      return;
    }
    const file = idx.files[pos];
    const [{ data, errors }, body] = await Promise.all([source.meta(idx, file), source.body(idx, file)]);
    if (seq !== renderSeq) return;
    const newer = idx.files[pos - 1];
    const older = idx.files[pos + 1];
    const nav = h('nav', { class: 'day-nav', 'aria-label': '다른 날' },
      older ? h('a', { href: source.link(older.date) }, `← ${formatDate(older.date)}`) : h('span'),
      newer ? h('a', { href: source.link(newer.date) }, `${formatDate(newer.date)} →`) : h('span'));
    const fields = [...new Set(errors.map((e) => e.field || 'front matter'))];
    show(seq,
      back,
      h('article', null,
        h('div', { class: 'day-date' }, formatDate(date), ' ', sampleBadge(source)),
        h('h1', null, str(data.title) || formatDate(date)),
        errors.length ? h('p', { class: 'notice warn' }, `front matter 형식 오류: ${fields.join(', ')}`) : null,
        str(data.summary) ? h('p', null, str(data.summary)) : null,
        tagList(data.tags),
        h('div', { class: 'card' }, body),
        h('section', { class: 'card' },
          h('h2', { class: 'month' }, '출처 (Tiro 노트)'),
          sourcesView(data.sources),
          h('p', { class: 'muted' },
            `마지막 갱신: ${formatDateTime(str(data.updated_at)) || '알 수 없음'}`,
            str(data.updated_by) ? ` · ${str(data.updated_by)}` : ''))),
      nav);
    window.scrollTo(0, 0);
  } catch (err) {
    if (!isAborted(err)) show(seq, back, errorView(err, () => renderDay(source, date)));
  }
}

function renderSettings(flash) {
  const seq = ++renderSeq;
  setNav('settings');
  setBanner('');
  const stored = readVault();
  const unlocked = Boolean(session.token);
  const owner = h('input', {
    id: 'owner', name: 'owner', required: true, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    placeholder: '예: octocat', value: session.owner || (stored && stored.owner) || '',
  });
  const repo = h('input', {
    id: 'repo', name: 'repo', required: true, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    value: session.repo || (stored && stored.repo) || DEFAULT_REPO,
  });
  const token = h('input', {
    id: 'token', name: 'token', type: 'password', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    placeholder: unlocked ? '이 탭에 토큰이 열려 있음 (바꾸려면 새로 입력)' : 'github_pat_…',
  });
  const reveal = h('input', { id: 'reveal', type: 'checkbox', onchange: () => { token.type = reveal.checked ? 'text' : 'password'; } });
  const modeVault = h('input', { id: 'mode-vault', type: 'radio', name: 'mode', value: 'vault', checked: true });
  const modeTab = h('input', { id: 'mode-tab', type: 'radio', name: 'mode', value: 'tab' });
  const pass = h('input', { id: 'pass', type: 'password', autocomplete: 'new-password' });
  const pass2 = h('input', { id: 'pass2', type: 'password', autocomplete: 'new-password' });
  const passBox = h('div', null,
    h('label', { for: 'pass' }, `암호 (${MIN_PASSPHRASE}자 이상)`),
    pass,
    h('p', { class: 'hint' }, '암호는 이 브라우저에 저장하는 토큰을 잠그는 열쇠로, 어디에도 저장·전송되지 않으니 잊으면 토큰을 다시 넣어야 합니다.'),
    h('label', { for: 'pass2' }, '암호 확인'),
    pass2);
  const syncMode = () => { passBox.hidden = !modeVault.checked; };
  modeVault.addEventListener('change', syncMode);
  modeTab.addEventListener('change', syncMode);

  const patSlot = h('span');
  const syncPat = () => {
    const url = patUrl(owner.value.trim());
    patSlot.replaceChildren(url
      ? h('a', { target: '_blank', rel: 'noopener noreferrer', href: url }, 'GitHub에서 읽기 전용 토큰 만들기 ↗')
      : h('span', { class: 'muted' }, '위 owner 칸에 올바른 GitHub 사용자 이름을 넣으면 토큰 만들기 링크가 나타납니다.'));
  };
  owner.addEventListener('input', syncPat);
  syncPat();

  const msg = h('div', { 'aria-live': 'polite' });
  if (flash) msg.append(h('p', { class: 'notice' }, flash));
  const submit = h('button', { type: 'submit', class: 'btn' }, '저장하고 기록 보기');

  const form = h('form', { class: 'settings card', novalidate: true },
    h('label', { for: 'owner' }, '저장소 주인 (owner)'),
    owner,
    h('label', { for: 'repo' }, '기록 저장소 이름 (repo)'),
    repo,
    h('p', { class: 'hint' }, `기본값: ${DEFAULT_REPO}`),
    h('label', { for: 'token' }, '읽기 전용 토큰'),
    token,
    h('p', { class: 'hint' }, h('label', { for: 'reveal', class: 'muted' }, reveal, ' 토큰 보이기')),
    h('fieldset', { class: 'modes' },
      h('legend', null, '토큰 보관 방법'),
      h('label', { for: 'mode-vault', class: 'radio' }, modeVault, ' 암호로 잠가 이 브라우저에 저장'),
      h('label', { for: 'mode-tab', class: 'radio' }, modeTab, ' 저장하지 않고 이 탭에서만 사용 (탭을 닫거나 새로고침하면 사라짐)')),
    passBox,
    h('div', { class: 'btn-row' }, submit));

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const next = { owner: owner.value.trim(), repo: repo.value.trim(), token: token.value.trim() || session.token };
    const vaultMode = modeVault.checked;
    const problems = [];
    if (TOKEN_LIKE_RE.test(next.owner) || TOKEN_LIKE_RE.test(next.repo)) problems.push('owner나 repo 칸에 토큰이 들어간 것 같습니다. 토큰은 "읽기 전용 토큰" 칸에만 넣으세요.');
    else {
      if (!OWNER_RE.test(next.owner)) problems.push('owner는 GitHub 사용자 이름 형식(영문·숫자·하이픈, 39자 이하)이어야 합니다.');
      if (!REPO_RE.test(next.repo)) problems.push('repo 이름은 영문·숫자·. _ - 만 쓸 수 있습니다.');
    }
    if (!next.token) problems.push('토큰을 입력해 주세요.');
    else if (/\s/.test(next.token)) problems.push('토큰에 공백이 들어 있습니다.');
    if (vaultMode) {
      if (pass.value.length < MIN_PASSPHRASE) problems.push(`암호는 ${MIN_PASSPHRASE}자 이상이어야 합니다.`);
      else if (pass.value !== pass2.value) problems.push('암호와 암호 확인이 다릅니다.');
    }
    if (problems.length) {
      msg.replaceChildren(h('div', { class: 'notice error', role: 'alert' }, problems.map((p) => h('p', null, p))));
      return;
    }
    submit.disabled = true;
    try {
      if (vaultMode) {
        msg.replaceChildren(h('p', { class: 'loading', role: 'status' }, '암호화하는 중…'));
        const vault = await sealToken(next.token, pass.value, next.owner, next.repo);
        if (seq !== renderSeq) return;
        localStorage.setItem(STORE.owner, next.owner);
        localStorage.setItem(STORE.repo, next.repo);
        localStorage.setItem(STORE.vault, JSON.stringify(vault));
      } else {
        storageRemove(STORE.owner, STORE.repo, STORE.vault);
      }
    } catch {
      submit.disabled = false;
      msg.replaceChildren(h('p', { class: 'notice error', role: 'alert' }, '이 브라우저에 저장할 수 없습니다 (사생활 보호 모드 등). "이 탭에서만 사용"을 고르세요.'));
      return;
    } finally {
      pass.value = '';
      pass2.value = '';
      token.value = '';
    }
    if (seq !== renderSeq) return;
    startSession(next.owner, next.repo, next.token);
    if (location.hash === '#/') route();
    else location.hash = '#/';
  });

  const lock = h('button', {
    type: 'button',
    class: 'btn danger',
    onclick: () => {
      lockEverywhere();
      renderSettings('잠갔습니다. 열려 있는 다른 탭까지 토큰을 메모리와 이 브라우저에서 모두 지웠습니다.');
    },
  }, '잠그기 (모든 탭에서 지우기)');

  const status = unlocked
    ? `이 탭에서 ${session.owner}/${session.repo} 토큰이 열려 있습니다.`
    : stored ? `${stored.owner}/${stored.repo} 토큰이 암호로 잠겨 저장되어 있습니다.` : '저장된 토큰이 없습니다.';

  show(seq,
    h('h1', null, '설정'),
    msg,
    h('p', { class: 'muted' }, status),
    form,
    h('section', { class: 'card' },
      h('h2', { class: 'month' }, '토큰 만드는 법'),
      h('ol', { class: 'steps' },
        h('li', null, '위에 owner를 먼저 입력한 뒤, 아래 링크를 엽니다. 이름·설명·만료(366일)·Contents 읽기 권한이 미리 채워집니다.'),
        h('li', null, patSlot),
        h('li', null, h('strong', null, 'Repository access에서 "Only select repositories"를 고르고, 기록 저장소(', DEFAULT_REPO, ')만 선택'), '하세요. 이 칸은 링크로 미리 채울 수 없습니다.'),
        h('li', null, 'Repository permissions의 Contents가 "Read-only"인지 확인하고, 다른 권한은 추가하지 않습니다.'),
        h('li', null, '만든 토큰(github_pat_…)을 복사해 위 칸에 붙여 넣고 저장합니다.'))),
    h('section', { class: 'card' },
      h('h2', { class: 'month' }, '보안 안내'),
      h('p', null, '토큰은 평문으로 저장하지 않습니다. 저장할 때는 암호로 암호화(PBKDF2 + AES-GCM)하고, 연 토큰은 이 탭의 메모리에만 두며 api.github.com 요청 헤더로만 보냅니다.'),
      h('p', null, '공용·남의 기기에서는 "이 탭에서만 사용"을 고르고, 다 본 뒤 잠그세요.'),
      h('div', { class: 'btn-row' }, lock)));
}

/* ---------- router ---------- */

function route() {
  const hash = location.hash || '#/';
  if (!hash.startsWith('#/')) return;
  const parts = hash.slice(2).split('/').filter(Boolean);
  if (parts[0] === 'settings') return renderSettings();
  if (parts[0] === 'demo') {
    if (parts[1] && DATE_RE.test(parts[1])) return renderDay(demoSource, parts[1]);
    return renderList(demoSource);
  }
  if (!session.token) {
    const stored = readVault();
    if (stored) return renderUnlock(stored);
    ++renderSeq;
    setNav('list');
    setBanner('');
    return show(renderSeq, welcomeView());
  }
  if (parts[0] === 'day' && parts[1] && DATE_RE.test(parts[1])) return renderDay(realSource, parts[1]);
  return renderList(realSource);
}

storageRemove(LEGACY_TOKEN_KEY);
window.addEventListener('hashchange', route);
route();
