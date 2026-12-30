/**
 * dsh-plugin-keeper — Host half（Node 侧）。
 *
 * 职责：
 * - 盘点当前 profile 的插件：读 profile package.json 的 dependencies（spec 天然记录来源）
 *   + 每个包自己的 package.json（版本、dsh 元数据），汇成快照给浏览器半区。
 * - 官方包（dsh / @deepseek-ai/*）只标记，不做任何写操作。
 * - M1：一键检查更新——npm registry /latest 与 GitHub releases→tags 双通道，
 *   engines.dsh 兼容预判，结果持久化到 $DSH_HOME/plugin-keeper.json。
 * - 忽略更新：双粒度（本次版本 / 整个插件），清单单独落在
 *   $DSH_HOME/plugin-keeper-ignored.json（不进导出、不进 settings）。
 * - 代理：页签里配置 http(s) 代理后，检查更新（GitHub API + npm registry）与
 *   GitHub 安装都走它；留空则跟随系统 HTTP(S)_PROXY / NO_PROXY / git 配置。
 *   账号/密码是独立字段，host 半区按 RFC 3986 编码组装 userinfo，密码不回浏览器。
 * - GitHub 安装地址归一化见 github-spec.js（带/不带 github: 前缀统一收敛）。
 *
 * 依赖解析：@deepseek-ai/dsh-typert-protocol 走 peerDependencies（^0.2.0-rc.2），
 * 宿主 ResolutionRouter 会把它路由到安装域的同一份副本，保证类标记一致。
 * undici / semver 是本插件自己的 dependencies，装在插件目录 node_modules。
 */

import { readFile, writeFile, chmod, copyFile, mkdir, readdir, rm, stat, realpath } from 'node:fs/promises';
import { loadQueueFile, saveQueueFile } from './install-queue-store.js';
import { readFileSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join, dirname, basename, isAbsolute, normalize, sep } from 'node:path';
import { homedir } from 'node:os';
import { request } from 'undici';
import { gt, satisfies, valid } from 'semver';
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import {
  dispatcherFor,
  normalizeProxyUrl,
  composeProxyUrl,
  splitProxyCredentials,
  proxyEnvOverlay,
  probeDispatcher,
  probeDispatcherDirect,
  directDispatcherFor,
  isGithubHost,
  applyInstallProxy,
  releaseInstallProxy,
  gitProxyArgs,
  setPnpmCommand,
  setContextVerified,
} from './proxy-policy.js';
import { normalizeGithubSpec as parseGithubSpec, tryNormalizeGithubSpec, githubRepoKey } from './github-spec.js';
import { CONNECT_FAIL_RE, isConnectFailureText, isInstallConnectFailure } from './install-fallback.js';
import {
  createExport,
  discoverHomeConfig,
  parsePatchRow,
  splitPatchRows,
} from './export.js';
import { EXPORT_DIR_NAME } from './export.js';
import {
  IMPORT_DIR_NAME,
  MAX_IMPORT_BYTES,
  analyzeImportPackage,
  applyPatchConfig,
  cleanupImportStage,
  stageImportPackage,
} from './import.js';

// 与 @deepseek-ai/dsh-typert-protocol 内部常量同值（该包不再导出 ./remote-methods
// 子路径，但协议仍是这个字符串键 + {version:1, methods:[...]} 结构；宿主自己的
// dsh-repeat-tool-reminder / dsh-tmux-context 也直接硬编码同一常量）。
const REMOTE_METHOD_DESCRIPTOR = '@deepseek-ai/dsh-typert-protocol/remote-methods';

/** 给原型打 Remote 方法标记（等价于 TS 装饰器编译产物） */
function markRemoteMethods(prototype, methods) {
  Object.defineProperty(prototype, REMOTE_METHOD_DESCRIPTOR, {
    configurable: true,
    value: Object.freeze({
      version: 1,
      methods: Object.freeze(
        methods.map((m) => Object.freeze({ method: m, invocation: Object.freeze({ kind: 'direct' }) })),
      ),
    }),
  });
}

/** 模块级桥：由 apply 设置，Service 构造时取用（cordis 类插件实例化只传 ctx）。 */
let serviceBridge = null; // { profile } | null

/** 宿主 pluginManager 实例引用（apply 注入后捕获）；原地升级复用它的 runPnpm 跑 pnpm。 */
let pluginManagerRef = null;

/** 官方包判定：dsh 本体与 @deepseek-ai scope。 */
function isOfficial(name) {
  return name === 'dsh' || name.startsWith('@deepseek-ai/');
}

/**
 * 把 profile package.json 里的依赖 spec 解析成来源分组。
 * npm 范围（^1.2.3 / ~2.0 / 1.2.3 / latest…）= npm；github:… = GitHub；
 * file:/link:/workspace: = 本地；http(s):// 直链归入 GitHub 组（同为远端仓库分发）。
 */
export function parseSource(spec) {
  if (typeof spec !== 'string' || spec === '') return { kind: 'unknown', spec: String(spec ?? '') };
  if (/^(file|link|workspace):/.test(spec)) return { kind: 'local', spec };
  // 带/不带 github: 前缀、完整 URL、SSH、.git、#ref 都收敛成 owner/repo + ref
  const g = tryNormalizeGithubSpec(spec);
  if (g) return { kind: 'github', spec, repo: `${g.owner}/${g.repo}`, ref: g.ref };
  if (/^https?:/i.test(spec)) return { kind: 'github', spec, repo: spec };
  return { kind: 'npm', spec };
}

/**
 * 本地来源（file:/link:）spec → 插件源码目录绝对路径。
 * `file:/abs` 按绝对路径；其余（`file:./x`、`file:../x`、`file:x`、`link:…`）
 * 相对 profile dir 解析。scheme 大小写与 parseSource 同口径（区分，npm spec 惯例小写）。
 * workspace: 指向 monorepo 包、无法从 spec 定位，返回 null。
 */
function localSpecPath(spec, dir) {
  const m = /^(file|link):(.+)$/.exec(String(spec ?? ''));
  if (!m || !dir) return null;
  const rest = m[2].trim();
  if (isAbsolute(rest)) return normalize(rest);
  return normalize(join(dir, rest.replace(/^\.\//, '')));
}

/**
 * 本地插件的「插件所在路径」：spec 解析出的源码目录存在则用之；
 * 否则（workspace: 或 spec 路径已挪走）回退到 node_modules 安装位 symlink
 * 的真实目标；两者都拿不到返回 null（前端不显示图标）。
 */
async function localPluginPath(name, source, dir) {
  const fromSpec = localSpecPath(source?.spec, dir);
  if (fromSpec) {
    try {
      const s = await stat(fromSpec);
      if (s.isDirectory()) return fromSpec;
    } catch { /* spec 路径不存在，走回退 */ }
  }
  if (dir) {
    try {
      return await realpath(join(dir, 'node_modules', ...name.split('/')));
    } catch { /* 未安装 */ }
  }
  return null;
}

async function readJsonSafe(path, errors) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (e) {
    errors?.push({ path, message: e?.message ?? String(e) });
    return null;
  }
}

// ---------- 导出：配置抽取 ----------

/** 读文件（不存在返回 null，不记错）。 */
async function readFileSafe(path) {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return null;
  }
}

/**
 * 从 profile 的 patch 文档里抽出「属于这些插件的 config 片段」。
 *
 * 精确口径：patch 行里的 `name:` 与插件包名相等才算命中（不是模糊匹配 ——
 * 模糊匹配会把「配置属于别的插件」这种错配写进导出包，比漏配更难查）。
 *
 * @returns {Array<{rel: string, kind: 'patch', plugin: string, path: string, text: string, id: string|null}>}
 */
function collectPatchConfig(patchText, plugins) {
  const names = new Set(plugins.map((p) => p.name));
  const out = [];
  for (const row of splitPatchRows(patchText)) {
    const parsed = parsePatchRow(row);
    if (parsed.name === null || !names.has(parsed.name)) continue;
    if (parsed.config === null) continue;
    const rel = `patch/${parsed.name}.yml`;
    out.push({
      rel,
      kind: 'patch',
      plugin: parsed.name,
      path: null, // 片段是内存文本，落盘时另写
      text: parsed.config,
      id: parsed.id,
    });
  }
  return out;
}

/**
 * 读插件自述声明的 dsh.dataDirs（配置目录）。
 * 契约见 dsh-config-manager 的 docs/spec/plugin-data-declaration.md：
 *   { "dsh": { "dataDirs": [ { "path": ".my-plugin", "role": "config" } ] } }
 * 形状不认识就跳过（绝不猜路径）。
 */
async function readDeclaredDataDirs(plugin) {
  const out = [];
  const manifestPath = plugin.installedPath
    ? join(plugin.installedPath, 'package.json')
    : null;
  if (manifestPath === null) return out;
  const raw = await readJsonSafe(manifestPath);
  const declared = raw?.dsh?.dataDirs;
  if (!Array.isArray(declared)) return out;
  for (const item of declared) {
    if (item === null || typeof item !== 'object') continue;
    const rel = typeof item.path === 'string' ? item.path.trim() : '';
    // 只接受 POSIX 相对路径（拒绝绝对路径 / .. / 空段）
    if (rel === '' || rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) continue;
    if (rel.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) continue;
    const abs = join(homedir(), rel);
    let sizeBytes = 0;
    try {
      const st = await stat(abs);
      sizeBytes = st.size;
    } catch {
      continue; // 目录不存在 → 跳过
    }
    out.push({ rel, role: item.role === 'assets' ? 'assets' : 'config', sizeBytes });
  }
  return out;
}

// ---------- 导入：包读取与豁免表 ----------

/** 导入暂存目录（相对 $DSH_HOME）。 */
function importsRootOf() {
  const home = serviceBridge?.profile?.home
    || process.env.DSH_HOME
    || join(homedir(), '.dsh');
  return join(home, IMPORT_DIR_NAME);
}

/**
 * 读导入批次里的包字节。
 * @returns {Promise<Buffer|null>}
 */
async function readImportBuffer(home, id) {
  if (!/^[\w.-]+$/.test(id)) return null;
  try {
    const data = await readFile(join(home, IMPORT_DIR_NAME, id, 'package.zip'));
    return data;
  } catch {
    return null;
  }
}

/**
 * 读 profile 的兼容豁免表（compatibility.json）。
 *
 * 口径与宿主 readProfileCompatibility 一致：键必须是精确的 `<pkg>@<version>`，
 * 值必须是 DSH 精确版本数组；不认识的记录**忽略**（不猜）。
 */
function readProfileExemptions(profileDir) {
  const out = {};
  if (!profileDir) return out;
  let text;
  try {
    text = readFileSync(join(profileDir, 'compatibility.json'), 'utf8');
  } catch {
    return out;
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return out;
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [key, versions] of Object.entries(value)) {
    const at = key.lastIndexOf('@');
    if (at <= 0) continue;
    if (!Array.isArray(versions)) continue;
    if (!versions.every((v) => typeof v === 'string')) continue;
    out[key] = versions;
  }
  return out;
}

// ---------- 状态文件（$DSH_HOME/plugin-keeper.json）----------

// 宿主进程/插件宿主半的启动时刻：用于判断「需重启」是否已被真实的整机重启满足。
// process.uptime() 是进程存活秒数，反推得到本进程启动时间点（每次整机重启都会前移），
// 拿不到时返回 null（前端据此退回旧行为）。
function hostBootTimeOf() {
  try {
    const up = typeof process.uptime === 'function' ? process.uptime() : null;
    if (typeof up === 'number' && Number.isFinite(up)) return Date.now() - up * 1000;
  } catch { /* 忽略 */ }
  return null;
}

function statePathOf() {
  const home = serviceBridge?.profile?.home
    || process.env.DSH_HOME
    || join(homedir(), '.dsh');
  return join(home, 'plugin-keeper.json');
}

const STATE_DEFAULT = Object.freeze({
  proxyUrl: '',
  proxyUser: '',
  proxyPass: '',
  // 「在设置页也显示插件运维」：默认关（插件页 Tab 常驻，设置页不重复出现）。
  showInSettings: false,
  // 「进入时默认折叠分组」：默认关（分组默认展开）。
  collapseGroupsByDefault: false,
  // 「进入时默认勾选只看可更新」：默认关（进入时不过滤）。
  onlyUpdatableByDefault: false,
  // 「进入时默认检查更新」：默认关（进入时不自动发检查请求）。
  checkOnEnter: false,
  // 「启动时自动检查更新」：默认开（每次打开 dsh 后台检查一次，有更新弹提示）。
  autoCheckOnBoot: true,
  // 「检查更新周期」：单位小时，默认 6，最小 1（启动时另有一次独立检查）。
  checkIntervalHours: 6,
  // 安装走哪个 npm 源：'' = 跟随 pnpm 自身配置；其余为具体 registry URL。
  installRegistry: '',
  lastCheck: null,
  lastBatch: null,
});

/** 安装源：'' = 跟随 pnpm；否则必须是 http(s) 地址。非法值一律回落成 ''。 */
export function normalizeInstallRegistry(value) {
  if (typeof value !== 'string') return '';
  const v = value.trim();
  if (!v) return '';
  return /^https?:\/\/\S+$/i.test(v) ? v : '';
}

/** 检查更新周期（小时）：默认 6，最小 1，上限 720；非法值回落默认。 */
export function normalizeCheckInterval(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 6;
  return Math.min(720, Math.max(1, Math.round(n)));
}

/** 对外可见的设置：密码永不返回浏览器，只给一个 hasProxyPass 标记。 */
export function publicProxySettings(state) {
  return {
    proxyUrl: state?.proxyUrl ?? '',
    proxyUser: state?.proxyUser ?? '',
    hasProxyPass: Boolean(state?.proxyPass),
    showInSettings: state?.showInSettings === true,
    collapseGroupsByDefault: state?.collapseGroupsByDefault === true,
    onlyUpdatableByDefault: state?.onlyUpdatableByDefault === true,
    checkOnEnter: state?.checkOnEnter === true,
    autoCheckOnBoot: state?.autoCheckOnBoot !== false,
    checkIntervalHours: normalizeCheckInterval(state?.checkIntervalHours),
    installRegistry: state?.installRegistry ?? '',
  };
}

async function readState() {
  const raw = await readJsonSafe(statePathOf());
  const user = typeof raw?.proxyUser === 'string' ? raw.proxyUser : '';
  const pass = typeof raw?.proxyPass === 'string' ? raw.proxyPass : '';
  // 旧配置 / 用户直接粘的带 userinfo 地址 → 就地迁移成三个字段，
  // 下次 writeState 落盘即为拆分后的形态，凭据不再散落两处。
  const split = splitProxyCredentials(typeof raw?.proxyUrl === 'string' ? raw.proxyUrl : '');
  return {
    proxyUrl: split.proxyUrl,
    proxyUser: user || split.proxyUser,
    proxyPass: pass || split.proxyPass,
    // 缺字段 = 旧状态文件 → 按默认（false）处理，不当成 true
    showInSettings: raw?.showInSettings === true,
    collapseGroupsByDefault: raw?.collapseGroupsByDefault === true,
    onlyUpdatableByDefault: raw?.onlyUpdatableByDefault === true,
    checkOnEnter: raw?.checkOnEnter === true,
    autoCheckOnBoot: raw?.autoCheckOnBoot !== false,
    checkIntervalHours: normalizeCheckInterval(raw?.checkIntervalHours),
    installRegistry: normalizeInstallRegistry(raw?.installRegistry),
    lastCheck: raw?.lastCheck && typeof raw.lastCheck === 'object' ? raw.lastCheck : null,
    lastBatch: raw?.lastBatch && typeof raw.lastBatch === 'object' ? raw.lastBatch : null,
  };
}

async function writeState(state) {
  const path = statePathOf();
  await writeFile(path, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  // mode 只在新建时生效；历史文件是 644，含凭据时必须显式收紧
  await chmod(path, 0o600).catch(() => {});
}

// ---------- 忽略更新清单（独立状态文件） ----------

const IGNORED_FILE = 'plugin-keeper-ignored.json';

function ignoredPathOf() {
  const home = serviceBridge?.profile?.home
    || process.env.DSH_HOME
    || join(homedir(), '.dsh');
  return join(home, IGNORED_FILE);
}

/** 读清单：坏文件 / 缺字段 / 非法条目一律按空处理，逐条校验后才信任。 */
async function readIgnored() {
  const raw = await readJsonSafe(ignoredPathOf());
  const src = raw?.items && typeof raw.items === 'object' && !Array.isArray(raw.items) ? raw.items : {};
  const items = {};
  for (const [name, v] of Object.entries(src)) {
    if (!name || !v || typeof v !== 'object') continue;
    const mode = v.mode === 'plugin' ? 'plugin' : v.mode === 'version' ? 'version' : null;
    if (!mode) continue;
    items[name] = {
      mode,
      version: mode === 'version' && typeof v.version === 'string' && v.version ? v.version : null,
      at: typeof v.at === 'string' ? v.at : new Date(0).toISOString(),
    };
  }
  return { version: 1, items };
}

async function writeIgnored(data) {
  const path = ignoredPathOf();
  await writeFile(path, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await chmod(path, 0o600).catch(() => {});
}

// ---------- 时间台账（$DSH_HOME/plugin-keeper-times.json）----------
// 记录每个插件的安装/更新时间，供前端「按安装/更新时间排序」。三条入账路径：
// ① 盘点播种：首次见到的插件名，用安装目录 mtime 近似 installedAt（pnpm add 会重建目录，
//    mtime ≈ 安装时间；本地链接插件也适用）。
// ② 更新落账：updateBundleInPlace 成功后 recordUpdate() 写 updatedAt/updatedVersion。
// ③ 版本漂移检测：盘点发现版本 ≠ 台账锚定版本且不是本插件自己的更新 → 外部变更
//    （手动 pnpm add / 其他工具），记 versionChangedAt 并重新锚定。

const TIMES_FILE = 'plugin-keeper-times.json';

function timesPathOf() {
  const home = serviceBridge?.profile?.home
    || process.env.DSH_HOME
    || join(homedir(), '.dsh');
  return join(home, TIMES_FILE);
}

async function readTimes() {
  const raw = await readJsonSafe(timesPathOf());
  const plugins = raw?.plugins && typeof raw.plugins === 'object' && !Array.isArray(raw.plugins) ? raw.plugins : {};
  return { version: 1, plugins };
}

async function writeTimes(data) {
  const path = timesPathOf();
  await writeFile(path, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await chmod(path, 0o600).catch(() => {});
}

/** 更新落账（updateBundleInPlace 成功后调用）：写 updatedAt/updatedVersion，失败不影响主流程。 */
async function recordUpdate(name, version) {
  try {
    const data = await readTimes();
    const map = data.plugins;
    const rec = map[name] && typeof map[name] === 'object' ? { ...map[name] } : {};
    const at = new Date().toISOString();
    rec.updatedAt = at;
    rec.updatedVersion = typeof version === 'string' ? version : rec.updatedVersion ?? null;
    if (!rec.installedAt) rec.installedAt = at; // 台账缺失兜底：以本次更新时间当作锚点
    if (!rec.installedVersion) rec.installedVersion = rec.updatedVersion;
    map[name] = rec;
    await writeTimes(data);
  } catch (e) {
    console.log(`[dsh-plugin-keeper] recordUpdate(${name}) failed: ${String(e?.message ?? e)}`);
  }
}

// ---------- 更新说明预览（release notes）----------
// 「检测到有更新 → 行内更新说明按钮 → 悬浮气泡展示」的数据源：
// ① GitHub Releases（GitHub 来源取 source.repo；npm 来源取 package.json repository 归一的 owner/repo）；
// ② 包内 CHANGELOG.md 对应版本小节兜底（零网络）；
// 都拿不到 → found:false（前端显示「未提供说明」，不猜不编）。
// 结果按 `${name}@${version}` 落盘 $DSH_HOME/plugin-keeper-notes.json：
// 拿到正文的按版本不可变、永久缓存；没拿到的只缓存 6 小时（作者可能后补 release）；
// GitHub 请求异常（限流/网络）不落缓存，直接把原因抛回前端，保留「重试」。

const NOTES_FILE = 'plugin-keeper-notes.json';
const NOTES_NEG_TTL_MS = 6 * 60 * 60 * 1000;

function notesPathOf() {
  const home = serviceBridge?.profile?.home
    || process.env.DSH_HOME
    || join(homedir(), '.dsh');
  return join(home, NOTES_FILE);
}

async function readNotes() {
  const raw = await readJsonSafe(notesPathOf());
  const notes = raw?.notes && typeof raw.notes === 'object' && !Array.isArray(raw.notes) ? raw.notes : {};
  return { version: 1, notes };
}

async function writeNotes(data) {
  const path = notesPathOf();
  await writeFile(path, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await chmod(path, 0o600).catch(() => {});
}

/** CHANGELOG.md 版本小节抽取：宽松匹配 `## [0.3.13]` / `## v0.3.13` / `## 0.3.13 (日期)` 等标题形态。 */
function extractChangelogSection(text, ver) {
  const esc = String(ver).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const headRe = new RegExp(`^#{1,4}\\s+\\[?v?${esc}\\]?(\\(|\\s|$|[)）:：_\\-])`, 'i');
  const levelRe = /^(#{1,4})\s+/;
  const lines = String(text ?? '').split(/\r?\n/);
  let start = -1;
  let level = 2;
  for (let i = 0; i < lines.length; i++) {
    if (headRe.test(lines[i])) {
      start = i;
      level = lines[i].match(levelRe)?.[1]?.length ?? 2;
      break;
    }
  }
  if (start < 0) return null;
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    const m = lines[i].match(levelRe);
    if (m && m[1].length <= level) break; // 撞到同级/更高级标题即小节结束
    out.push(lines[i]);
  }
  const body = out.join('\n').trim();
  return body || null;
}

/** GitHub Releases 按 tag 匹配：v{ver} → {ver} → 全量列表逐条 stripV 比对（容忍 tag 带前缀/后缀）。 */
async function fetchReleaseFromGithub(repo, ver, opts) {
  const headers = { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };
  const reqOpts = { ...opts, headers };
  const base = `https://api.github.com/repos/${repo}/releases`;
  for (const tag of [`v${ver}`, String(ver)]) {
    const r = await fetchJson(`${base}/tags/${encodeURIComponent(tag)}`, reqOpts);
    if (!r.notFound && r.json && typeof r.json === 'object') return r.json;
  }
  const list = await fetchJson(`${base}?per_page=30`, reqOpts);
  if (!list.notFound && Array.isArray(list.json)) {
    const hit = list.json.find((rel) => {
      const tag = stripV(typeof rel?.tag_name === 'string' ? rel.tag_name : '');
      return tag === ver || tag.endsWith(`-${ver}`);
    });
    if (hit) return hit;
  }
  return null;
}

/** GitHub tag 文案兜底：作者只打 tag 不发 Release 时，读 annotated tag 的 message（lightweight tag 退到 commit message）。 */
async function fetchTagMessageFromGithub(repo, ver, opts) {
  const headers = { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };
  const reqOpts = { ...opts, headers };
  const base = `https://api.github.com/repos/${repo}`;
  const readTag = async (tag) => {
    const r = await fetchJson(`${base}/git/ref/tags/${encodeURIComponent(tag)}`, reqOpts);
    if (r.notFound || !r.json?.object?.sha) return null;
    const { sha, type } = r.json.object;
    const detail = type === 'tag'
      ? await fetchJson(`${base}/git/tags/${encodeURIComponent(sha)}`, reqOpts)
      : type === 'commit'
        ? await fetchJson(`${base}/git/commits/${encodeURIComponent(sha)}`, reqOpts)
        : null;
    const raw = detail?.json?.message;
    if (typeof raw !== 'string') return null;
    // annotated tag 常带 PGP 签名块，展示时裁掉
    const body = raw.replace(/-----BEGIN PGP SIGNATURE-----[\s\S]*$/i, '').trim();
    if (body) return { tag, body, url: `https://github.com/${repo}/tree/${encodeURIComponent(tag)}` };
    return null;
  };
  for (const tag of [`v${ver}`, String(ver)]) {
    const hit = await readTag(tag);
    if (hit) return hit;
  }
  // 候选名带前后缀时，再从 tags 列表兜底匹配
  const list = await fetchJson(`${base}/tags?per_page=100`, reqOpts);
  if (!list.notFound && Array.isArray(list.json)) {
    for (const t of list.json) {
      const name = typeof t?.name === 'string' ? t.name : '';
      if ((stripV(name) === ver || stripV(name).endsWith(`-${ver}`))
        && name !== `v${ver}` && name !== String(ver)) {
        const hit = await readTag(name);
        if (hit) return hit;
      }
    }
  }
  return null;
}

/**
 * 拉取某插件待更新版本的发布说明。input: { name, version? }
 * version 缺省时退回宿主 lastCheck 里该插件的最新版本（要求先检查过更新）。
 */
async function fetchReleaseNotesCore(input) {
  const name = typeof input?.name === 'string' ? input.name : '';
  const verIn = typeof input?.version === 'string' ? stripV(input.version) : '';
  if (!name) throw new Error('没有指定插件');

  const { plugins } = await collectInventory();
  const plugin = plugins.find((p) => p.name === name);
  if (!plugin || plugin.official) throw new Error('插件不存在或为官方插件');
  const kind = plugin.source?.kind;
  if (kind !== 'npm' && kind !== 'github') throw new Error(`来源 ${kind ?? '(未知)'} 不支持更新说明`);

  let ver = verIn;
  if (!ver) {
    const c = (await readState()).lastCheck?.results?.[name];
    ver = c?.status === 'update' && typeof c.latest === 'string' ? stripV(c.latest) : '';
  }
  if (!ver) throw new Error('没有可用的目标版本（请先检查更新）');

  const cacheKey = `${name}@${ver}`;
  const cache = await readNotes();
  const hit = cache.notes[cacheKey];
  if (hit?.found === true) return { ok: true, name, version: ver, cached: true, ...hit };
  if (hit?.found === false && typeof hit.fetchedAt === 'string'
    && Date.now() - Date.parse(hit.fetchedAt) < NOTES_NEG_TTL_MS) {
    return { ok: true, name, version: ver, cached: true, ...hit };
  }

  const state = await readState();
  const proxyUrl = composeProxyUrl(state.proxyUrl, state.proxyUser, state.proxyPass);
  // 同一批请求共享选项：代理确认不可达后自动转为直连，避免逐个请求重复等代理超时
  const netOpts = { proxyUrl };

  // ① GitHub Releases（npm 来源从 package.json repository 归一；拿不到仓库则直接走 ②）
  const repo = kind === 'github' ? repoOf(plugin) : (githubRepoKey(plugin.repoUrl ?? '') ?? '');
  let githubErr = null;
  let rel = null;
  if (/^[^/]+\/[^/]+$/.test(repo)) {
    try {
      rel = await fetchReleaseFromGithub(repo, ver, netOpts);
    } catch (e) {
      githubErr = e; // 异常不吞：若 CHANGELOG 也没有，把原因抛回前端（不落负缓存）
    }
  }
  const body = typeof rel?.body === 'string' ? rel.body.trim() : '';
  if (rel && body) {
    const rec = {
      found: true,
      source: 'release',
      title: typeof rel.name === 'string' ? rel.name : '',
      tag: typeof rel.tag_name === 'string' ? rel.tag_name : null,
      url: typeof rel.html_url === 'string' ? rel.html_url : null,
      body,
      fetchedAt: new Date().toISOString(),
    };
    await withStateLock(async () => {
      const latest = await readNotes();
      latest.notes[cacheKey] = rec;
      await writeNotes(latest);
    });
    return { ok: true, name, version: ver, cached: false, ...rec };
  }

  // ② GitHub tag 文案兜底（作者只打 tag 不发 Release，如 dsh-image-lightbox-plus）
  if (/^[^/]+\/[^/]+$/.test(repo)) {
    try {
      const tg = await fetchTagMessageFromGithub(repo, ver, netOpts);
      if (tg) {
        const rec = {
          found: true,
          source: 'tag',
          title: '',
          tag: tg.tag,
          url: tg.url,
          body: tg.body,
          fetchedAt: new Date().toISOString(),
        };
        await withStateLock(async () => {
          const latest = await readNotes();
          latest.notes[cacheKey] = rec;
          await writeNotes(latest);
        });
        return { ok: true, name, version: ver, cached: false, ...rec };
      }
    } catch (e) {
      if (!githubErr) githubErr = e;
    }
  }

  // ③ 包内 CHANGELOG.md 兜底（零网络）
  try {
    const md = await readFile(join(plugin.installedPath, 'CHANGELOG.md'), 'utf8');
    const section = extractChangelogSection(md, ver);
    if (section) {
      const rec = {
        found: true,
        source: 'changelog',
        title: '',
        tag: null,
        url: null,
        body: section,
        fetchedAt: new Date().toISOString(),
      };
      await withStateLock(async () => {
        const latest = await readNotes();
        latest.notes[cacheKey] = rec;
        await writeNotes(latest);
      });
      return { ok: true, name, version: ver, cached: false, ...rec };
    }
  } catch { /* 包内没有 CHANGELOG.md */ }

  if (githubErr) throw githubErr;

  // ④ 都没有：负缓存 6 小时（作者可能后补 release），前端显示「未提供说明」
  const neg = {
    found: false,
    source: null,
    note: repo ? 'no-release' : 'no-repo',
    fetchedAt: new Date().toISOString(),
  };
  await withStateLock(async () => {
    const latest = await readNotes();
    latest.notes[cacheKey] = neg;
    await writeNotes(latest);
  });
  return { ok: true, name, version: ver, cached: false, ...neg };
}

/**
 * 盘点播种 + 版本漂移检测：就地给每个 plugin 挂上 p.times（浏览器排序用），
 * 并按需播种/落账写盘。任何失败都不影响盘点主流程。
 */
async function reconcileTimes(plugins) {
  try {
    const data = await readTimes();
    const map = data.plugins;
    let dirty = false;
    const now = new Date().toISOString();
    for (const p of plugins) {
      const rec = map[p.name];
      if (!rec || typeof rec !== 'object') {
        // ① 播种：安装目录 mtime ≈ 安装时间；拿不到退化为当前时间
        let installedAt = now;
        try {
          const st = await stat(p.installedPath);
          if (st?.mtime instanceof Date && !Number.isNaN(st.mtime.getTime())) installedAt = st.mtime.toISOString();
        } catch { /* ignore */ }
        map[p.name] = { installedAt, installedVersion: p.version ?? null };
        dirty = true;
      } else {
        if (p.version && rec.installedVersion && p.version !== rec.installedVersion && rec.updatedVersion !== p.version) {
          // ③ 版本漂移：外部改动（更新落账路径已提前改锚，不会走到这）
          rec.versionChangedAt = now;
          rec.versionChangedFrom = rec.installedVersion;
          rec.versionChangedTo = p.version;
          rec.installedVersion = p.version;
          dirty = true;
        } else if (p.version && rec.installedVersion !== p.version) {
          rec.installedVersion = p.version; // 静默重锚（版本号缺失等边界）
          dirty = true;
        }
      }
      const cur = map[p.name];
      p.times = {
        installedAt: typeof cur.installedAt === 'string' ? cur.installedAt : null,
        updatedAt: typeof cur.updatedAt === 'string' ? cur.updatedAt : null,
        versionChangedAt: typeof cur.versionChangedAt === 'string' ? cur.versionChangedAt : null,
      };
    }
    // 孤儿清理：已卸载插件的条目随盘点顺带落盘
    const live = new Set(plugins.map((p) => p.name));
    for (const k of Object.keys(map)) {
      if (!live.has(k)) { delete map[k]; dirty = true; }
    }
    if (dirty) await writeTimes(data);
  } catch (e) {
    console.log(`[dsh-plugin-keeper] reconcileTimes failed: ${String(e?.message ?? e)}`);
  }
}

// ---------- 后台安装队列（P2）----------
// 为什么要宿主半排队：并发 pnpm 对同一 profile 危险（与原地升级/导入互踩），浏览器关掉
// 面板/切页签后安装也要继续跑。队列落盘到 $DSH_HOME/plugin-keeper-install-queue.json：
// 重启后历史记录（尤其失败项）仍保留，只有用户手动「移除」才消失；重启前未跑完的条目
// 统一落成「因 dsh 重启中断」，不会自动重跑。串行 worker：同一时刻只跑一个 installBundle。

const NPM_SPEC_RE = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*(@[^/\s@]+)?$/;
const INSTALL_QUEUE_ACTIVE = new Set(['queued', 'running']);

const installQueue = []; // {id,name,spec,status,requestId,queuedAt,startedAt,finishedAt,error,code,application,target}
let installQueueSeq = 0;
let installWorkerActive = false;

function queueItemsView() {
  return installQueue.map((it) => ({ ...it }));
}

/** 安装队列历史落盘路径（与 plugin-keeper.json 同目录）。 */
function queuePathOf() {
  const home = serviceBridge?.profile?.home
    || process.env.DSH_HOME
    || join(homedir(), '.dsh');
  return join(home, 'plugin-keeper-install-queue.json');
}

let installQueueLoadPromise = null;

/** 把队列整体写盘（委托 install-queue-store：临时文件 + rename 原子替换）。 */
async function persistInstallQueue() {
  try {
    await saveQueueFile(queuePathOf(), installQueue);
  } catch (e) {
    console.log(`[dsh-plugin-keeper] persist install queue failed: ${String(e?.message ?? e)}`);
  }
}

/** 首次访问队列时从盘上恢复历史；重启前未跑完的条目落成「中断失败」，不自动重跑。 */
function loadInstallQueue() {
  if (!installQueueLoadPromise) {
    installQueueLoadPromise = (async () => {
      const items = await loadQueueFile(queuePathOf());
      if (items.length === 0) return;
      for (const it of items) {
        installQueue.push(it);
        const m = /^q(\d+)$/.exec(it.id);
        if (m) installQueueSeq = Math.max(installQueueSeq, Number(m[1]));
      }
      // 把归一化后的状态写回（中断条目已落成 failed）
      await persistInstallQueue();
    })();
  }
  return installQueueLoadPromise;
}

function friendlyInstallError(e) {
  const msg = String(e?.message ?? e);
  if (/already-installed/i.test(msg)) return '该插件已安装（如需更新请用行内「更新」）';
  if (/network|ETIMEDOUT|ECONN|ENOTFOUND|fetch failed/i.test(msg)) return `网络异常：${msg}`;
  return msg;
}

/** 把宿主 installBundle 的 failure 结果（application:'failed' 时的 r.error）翻成用户可读原因。 */
function describeInstallFailure(error) {
  const code = typeof error?.code === 'string' ? error.code : null;
  if (code === 'operation-error') {
    const line = summarizeInstallOutput(String(error?.diagnostic ?? ''));
    return { code: 'install-failed', message: line ? `安装失败：${line}` : '安装失败（pnpm 未给出明确原因）' };
  }
  if (code === 'incompatible-version') {
    const list = Array.isArray(error?.incompatible) ? error.incompatible : [];
    const detail = list.map((p) => `${p?.name ?? '?'}${p?.version ? '@' + p.version : ''}`).join('、');
    return { code, message: `版本不兼容，无法安装：${detail || '与当前 dsh 运行时不匹配'}（可授权版本豁免或换兼容版本）` };
  }
  if (code === 'not-bundle') return { code, message: '该包不是 DSH 插件（package.json 缺少 dsh.bundle 声明）' };
  if (code === 'already-installed') return { code, message: '该插件已在 profile 依赖中（重复安装被宿主拒绝，如需升级请用「更新」）' };
  if (code === 'ambiguous-install') return { code, message: '安装结果不明确（依赖表里新增了 0 个或多个包），已回滚' };
  if (code === 'invalid-spec') return { code, message: '安装地址/包名格式非法' };
  if (code === 'unsupported-platform') return { code, message: '该插件不支持当前平台' };
  if (code === 'unexpected-package') return { code, message: '装上的包与预期版本不符，已回滚' };
  return { code: code ?? 'install-failed', message: code ? `安装失败（${code}）` : '安装失败（未知原因）' };
}

/** 从 pnpm/宿主输出里挑一行最能说明问题的话（网络/registry/peer/权限等），截断避免撑爆 UI。 */
function summarizeInstallOutput(raw) {
  const lines = String(raw ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return '';
  const re = /(ERR_PNPM_\w+|EAI_AGAIN|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ERR_SOCKET|socket hang up|fetch failed|ETARGET|E404|E401|E403|404 Not Found|401 Unauthorized|403 Forbidden|peer dep|unmet peer|proxy|TLS|self-signed|certificate)/i;
  const hit = [...lines].reverse().find((l) => re.test(l));
  const pick = hit ?? lines[lines.length - 1];
  return pick.length > 240 ? pick.slice(0, 240) + '…' : pick;
}

/** 台账补记安装：新装 → installedAt/updatedAt=now+锚版本；已有台账 → 走更新落账。 */
async function recordInstall(name, version) {
  try {
    const data = await readTimes();
    const prev = data.plugins[name];
    if (prev && typeof prev === 'object') {
      await recordUpdate(name, version);
      return;
    }
    const at = new Date().toISOString();
    data.plugins[name] = {
      installedAt: at,
      installedVersion: typeof version === 'string' ? version : null,
      updatedAt: at,
      updatedVersion: typeof version === 'string' ? version : null,
    };
    await writeTimes(data);
  } catch (e) {
    console.log(`[dsh-plugin-keeper] recordInstall(${name}) failed: ${String(e?.message ?? e)}`);
  }
}

/** 串行 worker：循环吃队头，直到没有 queued 项。任何单项失败不影响后续。 */
async function pumpInstallQueue() {
  if (installWorkerActive) return;
  installWorkerActive = true;
  try {
    for (;;) {
      const item = installQueue.find((it) => it.status === 'queued');
      if (!item) break;
      item.status = 'running';
      item.startedAt = new Date().toISOString();
      await persistInstallQueue();
      item.requestId = `dpkq-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
      try {
        let r;
        try {
          r = await pluginManagerRef?.installBundle(item.spec, { enabled: true, requestId: item.requestId, ...(item.registry ? { registry: item.registry } : {}) });
        } catch (e1) {
          // 连接/代理类失败 → 摘代理直连兜底重试一次（面板代理坏了也能装）
          const effective = isConnectError(e1) ? await effectiveProxyUrl() : '';
          if (!effective) throw e1;
          console.log(`[dsh-plugin-keeper] install ${item.name} 代理失败，摘代理直连兜底重试`);
          const retryId = `dpkq-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
          item.requestId = retryId;
          try {
            r = await withDirectProxyRelease(() => pluginManagerRef?.installBundle(item.spec, { enabled: true, requestId: retryId, ...(item.registry ? { registry: item.registry } : {}) }));
          } catch (e2) {
            // 直连这一趟其实装上了（半成功/已存在）→ 按成功处理
            const meta2 = await readJsonSafe(join(serviceBridge?.profile?.dir ?? '', 'node_modules', ...item.name.split('/'), 'package.json'));
            if (typeof meta2?.version === 'string') {
              r = { application: 'restart', target: item.name };
            } else {
              const connectFail = isConnectError(e2);
              const err = new Error(connectFail ? 'GitHub 直连与代理均不通，请检查网络或代理设置' : friendlyInstallError(e2));
              err.code = connectFail ? 'unreachable' : (typeof e2?.code === 'string' ? e2.code : null);
              throw err;
            }
          }
        }
        // 关键修复：宿主 installBundle 失败时**不抛异常**，而是返回 application:'failed'。
        // 所以「代理失败 → 直连兜底」必须在结果态也判一次，否则死代理下永远不触发直连（兜底形同虚设）。
        if (r?.application === 'failed' && isInstallConnectFailure(r)) {
          const effective = await effectiveProxyUrl();
          if (effective) {
            console.log(`[dsh-plugin-keeper] install ${item.name} 代理失败（结果态 ${r?.error?.code ?? '?'}），摘代理直连兜底重试`);
            const retryId = `dpkq-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
            item.requestId = retryId;
            try {
              r = await withDirectProxyRelease(() => pluginManagerRef?.installBundle(item.spec, { enabled: true, requestId: retryId, ...(item.registry ? { registry: item.registry } : {}) }));
            } catch (e2) {
              const meta2 = await readJsonSafe(join(serviceBridge?.profile?.dir ?? '', 'node_modules', ...item.name.split('/'), 'package.json'));
              if (typeof meta2?.version === 'string') {
                r = { application: 'restart', target: item.name };
              } else {
                r = { application: 'failed', error: { code: 'operation-error', diagnostic: String(e2?.message ?? e2) } };
              }
            }
          }
        }
        item.application = typeof r?.application === 'string' ? r.application : null;
        item.target = typeof r?.target === 'string' ? r.target : item.name;
        if (item.application === 'cancelled') {
          item.status = 'cancelled';
        } else if (item.application === 'failed') {
          // 宿主 installBundle 失败时不抛异常，而是返回 application:'failed' + error；
          // 之前忽略它 → 真实原因（网络/版本不兼容等）被下面「读不到包」的通用文案掩盖。
          const d = describeInstallFailure(r?.error);
          item.status = 'failed';
          item.error = d.message;
          item.code = d.code;
        } else {
          const meta = await readJsonSafe(join(
            serviceBridge?.profile?.dir ?? '',
            'node_modules',
            ...item.name.split('/'),
            'package.json',
          ));
          const installed = typeof meta?.version === 'string' ? meta.version : null;
          if (!installed) {
            // 装完却读不到包 → 安装没有真正完成（或 pm 缺失），按失败处理而不是假成功
            item.status = 'failed';
            item.error = '安装后未在 profile 中找到该包（安装可能未完成）';
          } else {
            item.installedVersion = installed;
            await recordInstall(item.name, installed); // 时间台账：安装落账（失败不影响队列）
            item.status = 'done';
          }
        }
      } catch (e) {
        if (/cancel/i.test(String(e?.message ?? e)) || e?.code === 'cancelled') {
          item.status = 'cancelled';
        } else {
          item.status = 'failed';
          item.error = friendlyInstallError(e);
          item.code = typeof e?.code === 'string' ? e.code : null;
        }
      }
      item.finishedAt = new Date().toISOString();
      item.requestId = null; // 已结束，清掉以免 cancel 再打宿主
      await persistInstallQueue();
    }
  } finally {
    installWorkerActive = false;
  }
}

/**
 * 惰性清理，返回「本次真正生效」的映射（不写盘，删除留到下次写操作顺带落盘）：
 * - 已卸载插件的孤儿条目；
 * - 按版本忽略、但远端锚点已变成别的版本（或已装到该版本）的条目 —— 自动恢复提醒。
 * 检查失败 / 无锚点时不清理，避免一次网络抖动把用户的忽略决定抹掉。
 */
function effectiveIgnored(ignored, plugins, checks) {
  const names = new Set(plugins.map((p) => p.name));
  const out = {};
  for (const [name, item] of Object.entries(ignored?.items ?? {})) {
    if (!names.has(name)) continue;
    const c = checks?.[name];
    if (item.mode === 'version' && c && c.status !== 'error'
      && c.status !== 'unknown-version' && c.status !== 'no-release') {
      if (c.status === 'latest') continue;
      if (c.latest && String(c.latest) !== String(item.version)) continue;
    }
    out[name] = item;
  }
  return out;
}

// 状态文件读改写互斥：所有 lastCheck/lastBatch/proxyUrl 的"读→合并→写"走同一条
// promise 链。否则并发写（批量上报 vs 检查更新 vs 改代理）会整文件覆盖互相抹写。
let stateQueue = Promise.resolve();
function withStateLock(fn) {
  const run = stateQueue.then(fn, fn); // 前序失败不阻断后续写入
  stateQueue = run.catch(() => {});
  return run;
}

// ---------- 当前 dsh 版本（兼容预判用）----------

let dshVersionCache;
function probeDshVersion() {
  if (dshVersionCache !== undefined) return dshVersionCache;
  try {
    // macOS brew node：/opt/homebrew/bin/node → /opt/homebrew/lib/node_modules/@deepseek-ai/dsh
    const p = join(dirname(process.execPath), '..', 'lib', 'node_modules', '@deepseek-ai', 'dsh', 'package.json');
    dshVersionCache = JSON.parse(readFileSync(p, 'utf8'))?.version ?? null;
  } catch {
    dshVersionCache = null;
  }
  return dshVersionCache;
}

// ---------- HTTP（undici；代理策略见 proxy-policy.js）----------

// 配了代理 → 所有请求（含 npm registry）走 ProxyAgent；
// 留空 → EnvHttpProxyAgent 跟随系统 HTTP(S)_PROXY / NO_PROXY。
// dispatcherFor 由 proxy-policy.js 提供并按 proxyUrl 缓存；undici v7 起
// request 不再收 maxRedirections，重定向拦截器在策略模块里挂到 dispatcher 上。

// ---- GitHub API 认证（提升限流额度 60/h → 5000/h）----
// 优先顺序：环境变量 GITHUB_TOKEN/GH_TOKEN → `gh auth token`（本机已登录 gh 时自动取）。
// 结果缓存（成功缓存较久，失败短缓存，避免每次检查都 spawn gh）。全部失败返回 null（匿名请求）。
let ghTokenCache = { value: undefined, expires: 0 };

function tokenFromEnv() {
  const t = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim();
  return t || null;
}

function tokenFromGhCli(timeoutMs = 5000) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } };
    let child;
    try {
      child = spawn('gh', ['auth', 'token'], { stdio: ['ignore', 'pipe', 'ignore'], env: process.env });
    } catch { return resolve(null); }
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    const timer = setTimeout(() => { try { child.kill('SIGTERM'); } catch { /* 已退出 */ } done(null); }, timeoutMs);
    child.on('error', () => done(null));
    child.on('close', (code) => {
      const t = out.trim();
      done(code === 0 && /^[A-Za-z0-9_]{20,}$/.test(t) ? t : null);
    });
  });
}

/** 取 GitHub token（可能为 null）。缓存：成功 10 分钟，失败 30 秒。 */
async function resolveGithubToken() {
  const now = Date.now();
  if (ghTokenCache.value !== undefined && now < ghTokenCache.expires) return ghTokenCache.value;
  let token = tokenFromEnv();
  if (!token) token = await tokenFromGhCli();
  ghTokenCache = { value: token, expires: now + (token ? 10 * 60 * 1000 : 30 * 1000) };
  return token;
}

/** 清空 token 缓存（设置页改了 token 或重新探测时调用）。 */
function resetGithubTokenCache() { ghTokenCache = { value: undefined, expires: 0 }; }

/**
 * GET JSON。404 返回 {notFound:true}（调用方按降级语义处理），4xx/5xx 抛错。
 * 4xx/5xx 的响应体可能是 {"message":"Not Found"} —— 转成错误信息带上。
 * GitHub 请求自动附加认证 token（若可得），把匿名 60 次/小时提升到 5000 次/小时。
 */
async function fetchJson(url, opts = {}) {
  const { headers = {}, timeoutMs = 8000 } = opts;
  const isGithub = isGithubHost(url);
  let authHeader = {};
  if (isGithub) {
    const token = await resolveGithubToken();
    if (token) authHeader = { authorization: `Bearer ${token}` };
  }
  const reqHeaders = { 'user-agent': 'dsh-plugin-keeper', accept: 'application/json', ...headers, ...authHeader };
  const attempt = (dispatcher, ms) => request(url, {
    dispatcher,
    headers: reqHeaders,
    signal: AbortSignal.timeout(ms),
  });
  let res;
  try {
    res = await attempt(opts.noProxy ? directDispatcherFor(url) : dispatcherFor(url, opts.proxyUrl), timeoutMs);
  } catch (e) {
    // 智能降级：GitHub 请求经面板代理失败（典型：TUN/透明代理环境下双重代理导致
    // 连接超时或 TLS 握手不稳）→ 用直连再试一次。npm registry 本就走直连，
    // 失败多半是 registry 不可达，不再重试。
    // 连接类 / 超时类错误 → 视为「代理不可达」，值得用直连重试一次：
    // - UND_ERR_CONNECT_TIMEOUT / UND_ERR_SOCKET：undici 连接层
    // - ECONNREFUSED / ECONNRESET / socket hang up：代理端口拒绝或重置
    // - AbortSignal.timeout 触发的 DOMException（name=TimeoutError/AbortError，code=23，
    //   消息常为 "The operation was aborted due to timeout"）：连接挂了把整次请求拖到超时
    const isConnErr = e?.code === 'UND_ERR_CONNECT_TIMEOUT' || e?.code === 'UND_ERR_SOCKET'
      || e?.code === 23 || e?.name === 'TimeoutError' || e?.name === 'AbortError'
      || /UND_ERR_CONNECT_TIMEOUT|Connect Timeout|TLS|ECONNREFU|ECONNRESET|socket hang up|aborted due to timeout|timed out/i.test(String(e?.message ?? e));
    if (!isGithub || !isConnErr) throw e;
    opts.noProxy = true; // 同批后续 GitHub 请求直接直连，不再反复等代理超时
    res = await attempt(directDispatcherFor(url), Math.max(timeoutMs, 15000));
  }
  const code = res.statusCode;
  if (code === 404) {
    res.body.dump().catch(() => {});
    return { notFound: true };
  }
  if (code >= 400) {
    let hint = '';
    try {
      const j = await res.body.json();
      if (j?.message) hint = `: ${j.message}`;
    } catch { /* 忽略响应体解析失败 */ }
    throw new Error(`HTTP ${code}${code === 403 || code === 429 ? '（GitHub API 限流：匿名仅 60 次/小时；已自动尝试读取本机 gh 登录 token，若未生效可先 gh auth login 或稍后重试）' : ''}${hint}`);
  }
  return { json: await res.body.json() };
}

/**
 * 并发映射：固定 worker 数消费下标队列，结果按输入顺序返回。
 * 异常在 fn 内捕获（与旧 runPool 同约定：调用方负责兜底）。
 */
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

/** 检查结果计数：update / latest / error / other。 */
function countResults(results) {
  const counts = { update: 0, latest: 0, error: 0, other: 0 };
  for (const r of Object.values(results ?? {})) {
    if (r.status === 'update') counts.update += 1;
    else if (r.status === 'latest') counts.latest += 1;
    else if (r.status === 'error') counts.error += 1;
    else counts.other += 1;
  }
  return counts;
}

// ---------- 代理策略应用（幂等，多个入口共用） ----------

let lastProxyStatus = { ok: false, verified: false, reason: 'not-applied', mode: 'unknown' };
let loggedProxyMode = null;

/** 按落盘的三个字段组装代理 URL 并应用安装通道；检查通道由 dispatcherFor 按同值懒切换。 */
async function applyProxyPolicy(stateOverride) {
  let state;
  try {
    state = stateOverride ?? await readState();
  } catch (e) {
    lastProxyStatus = { ok: false, verified: false, reason: `state-read-failed: ${e?.message ?? e}`, mode: 'unknown' };
    return lastProxyStatus;
  }
  const effective = composeProxyUrl(state.proxyUrl, state.proxyUser, state.proxyPass);
  const applied = applyInstallProxy(serviceBridge?.profile, effective);
  // 不把含凭据的 URL 放进状态：它会经 snapshot 返回浏览器
  lastProxyStatus = {
    ok: applied.ok,
    verified: applied.verified ?? false,
    reason: applied.reason ?? null,
    mode: effective ? (state.proxyUser ? 'proxy-with-auth' : 'proxy') : 'system-default',
  };
  // 只在档位变化时打点：启动期一条，便于从宿主日志确认凭据是否真的被采用
  if (loggedProxyMode !== lastProxyStatus.mode) {
    loggedProxyMode = lastProxyStatus.mode;
    console.log(`[dsh-plugin-keeper] proxy policy: mode=${loggedProxyMode} ok=${lastProxyStatus.ok} verified=${lastProxyStatus.verified}`);
  }
  return lastProxyStatus;
}

function proxyStatus() {
  return { ...lastProxyStatus };
}

// ---------- 安装/更新通道的「代理失败 → 直连兜底」 ----------

// CONNECT_FAIL_RE 等由 install-fallback.js 提供（纯函数，便于单测）。

/** 一次 pnpm add 的结果是否属「连接/代理」类失败（值得摘代理直连重试）。 */
function isConnectFailure(r) {
  if (!r) return false;
  if (r.exitCode === 0 && r.timedOut !== true) return false;
  if (r.timedOut === true) return true;
  if (r.kind === 'network' || r.kind === 'timeout') return true;
  return CONNECT_FAIL_RE.test(String(r?.output ?? r?.error ?? ''));
}

/** 抛出的错误是否属「连接/代理」类（installBundle 失败路径用）。 */
function isConnectError(e) {
  const code = typeof e?.code === 'string' ? e.code : '';
  if (code === 'network' || code === 'timeout') return true;
  return CONNECT_FAIL_RE.test(String(e?.message ?? e));
}

/** 当前配置的生效代理 URL；未配置返回 ''。 */
async function effectiveProxyUrl() {
  try {
    const state = await readState();
    return composeProxyUrl(state.proxyUrl, state.proxyUser, state.proxyPass);
  } catch {
    return '';
  }
}

/**
 * 摘掉面板代理、以直连跑一段安装逻辑，跑完 finally 必按落盘配置恢复代理策略。
 * 只用于连接类失败后的兜底重试（安装/更新已串行，不会与别的安装并发改 env）。
 */
async function withDirectProxyRelease(run) {
  releaseInstallProxy(serviceBridge?.profile);
  try {
    return await run();
  } finally {
    try { await applyProxyPolicy(); } catch { /* 恢复失败不影响本次结果判定 */ }
  }
}

// ---------- 代理连通性测试（host 半区，凭据绝不回浏览器） ----------

/** git / undici 的错误里可能带 http://user:pass@host —— 一律脱敏并截断。 */
function redactProxyText(value) {
  return String(value ?? '')
    .replace(/:\/\/[^@\s/]*@/g, '://***@')
    .replace(/\s+/g, ' ')
    .slice(0, 300);
}

async function probeHttp(url, dispatcher, timeoutMs = 8000) {
  const t0 = Date.now();
  try {
    const res = await request(url, {
      dispatcher,
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'user-agent': 'dsh-plugin-keeper', accept: 'application/json' },
    });
    await res.body.dump();
    return { ok: res.statusCode < 500, status: res.statusCode, ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: redactProxyText(e?.message ?? e) };
  }
}

// 连通性测试的并发闸门：连点会堆出多个 git 子进程，越等越慢。
// 窗口自过期（30s），即使某次调用异常没清理也不会永久锁住。
let activeTestProxy = 0;

/** 跑一条 git 命令并收集输出（诊断用，不改任何配置）。 */
function runGit(args, timeoutMs = 5000) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const child = spawn('git', args, {
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const done = (v) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } };
    const timer = setTimeout(() => { child.kill('SIGTERM'); done({ code: null, stdout, stderr: 'timeout' }); }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => done({ code: null, stdout, stderr: String(e?.message ?? e) }));
    child.on('close', (code) => done({ code, stdout, stderr }));
  });
}

/**
 * 诊断：git 版本 + 系统 git 配置里遗留的 http.proxy。
 * 用户看到的「连到 33210」通常就是这里的值 —— 面板会显示它，并说明已被面板代理覆盖。
 */
async function gitDiagnostics() {
  const [ver, proxy] = await Promise.all([
    runGit(['--version']),
    runGit(['config', '--get', 'http.proxy']),
  ]);
  const version = (ver.stdout || '').trim();
  const systemProxy = redactProxyText((proxy.stdout || '').trim());
  return {
    version: version || null,
    systemProxy: systemProxy || null,
  };
}

function probeGit(proxyUrl, timeoutMs = 12000) {
  const baseEnv = {
    ...process.env,
    PATH: process.env.PATH,
    GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never',
    LC_ALL: 'C',
  };
  const repoUrl = 'https://github.com/octocat/Hello-World';
  // 代理地址直接写进命令行参数：优先级最高，不看 ~/.gitconfig，也不看 GIT_CONFIG_* env
  // （老 git 不认那套 env 写法）。不改用户任何全局配置。
  const proxyArgs = [...gitProxyArgs(proxyUrl), '-c', 'credential.helper=', 'ls-remote', '--', repoUrl, 'HEAD'];
  // 直连兜底：TUN/系统级透明代理环境里，再做一层显式 HTTP 代理是「双重代理」，
  // TLS 握手极不稳定。此时显式清空代理（空值覆盖 ~/.gitconfig 残留的陈旧代理，
  // 如已失效的 33210 端口），让 git 走系统透明代理直连，反而稳。
  const directArgs = ['-c', 'http.proxy=', '-c', 'http.https://github.com/.proxy=', '-c', 'credential.helper=', 'ls-remote', '--', repoUrl, 'HEAD'];
  const proxyEnv = proxyUrl ? { ...baseEnv, ...proxyEnvOverlay(proxyUrl) } : baseEnv;
  const directEnv = { ...baseEnv, ...proxyEnvOverlay('', {}) };

  const runOnce = (args, env, ms) => new Promise((resolve) => {
    const t0 = Date.now();
    let timedOut = false;
    let settled = false;
    const child = spawn('git', args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const done = (extra) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killFallback);
      resolve({ ms: Date.now() - t0, ...extra });
    };
    // 超时后必须立即 resolve，不能干等 close：git kill 后其 remote-https helper 子进程
    // 仍继承着 stdout/stderr 管道，Node 的 'close' 事件要等所有 stdio 关闭才触发 ——
    // 某些网络卡死场景下会拖到几十秒甚至一直不来（这就是「测试卡一分钟」的真因）。
    // 所以超时 → SIGTERM，1.5s 后再 SIGKILL，并**在 SIGKILL 时兜底 resolve**，
    // 保证最坏耗时 = ms + 1.5s，绝不无限等待。
    let killTimer = null;
    let killFallback = null;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGTERM'); } catch { /* 已退出 */ }
      killFallback = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* 已退出 */ }
        // 兜底：不再等 close，直接报告超时
        done({ ok: false, timedOut: true, error: `git 检查超时（${ms}ms），网络或代理较慢` });
      }, 1500);
      killTimer = killFallback;
    }, ms);
    child.on('error', (e) => done({ ok: false, error: redactProxyText(e?.message ?? e) }));
    child.on('close', (code) => {
      if (code === 0 && /^[0-9a-f]{40}\s+HEAD/.test(stdout.trim())) done({ ok: true });
      else if (timedOut) done({ ok: false, timedOut: true, error: `git 检查超时（${ms}ms），网络或代理较慢` });
      else done({ ok: false, error: redactProxyText(stderr.trim() || stdout.trim() || `git exit ${code}`) });
    });
  });
  return (async () => {
    // 0) 未配置面板代理（跟随系统）：直接用「清残留直连」测。裸 git 会撞 ~/.gitconfig
    //    里残留的旧代理段（如失效端口）而必然失败，无谓等待，直接走清残留的直连。
    if (!proxyUrl) {
      const d = await runOnce(directArgs, directEnv, Math.max(timeoutMs, 30000));
      return { ...d, systemDefault: true };
    }
    // 1) 先按面板代理测
    const first = await runOnce(proxyArgs, proxyEnv, timeoutMs);
    if (first.ok) return first;
    // 2) 代理未超时的「快速失败」（如 TLS 握手立刻报错）→ 重试一次代理，偶发握手失败重试常能过。
    //    若已超时则不再重试：直接进直连兜底，避免久等（这是「卡一分钟」的主因）。
    let last = first;
    if (!first.timedOut) {
      const second = await runOnce(proxyArgs, proxyEnv, timeoutMs);
      last = { ...second, ms: first.ms + second.ms, retried: true };
      if (second.ok) return last;
    }
    // 3) 智能降级：代理不通 → 回退「直连覆盖残留」再测一次。
    //    适配 TUN/透明代理环境（面板代理会与系统代理叠加成双重代理而失败）。
    //    直连经系统透明代理实测 8~18s，给更宽的超时，避免把慢但可用的直连误杀。
    const direct = await runOnce(directArgs, directEnv, Math.max(timeoutMs, 30000));
    if (direct.ok) return { ...direct, ms: last.ms + direct.ms, viaDirect: true };
    // 两种都失败：优先回报直连结果（更接近真实网络状态），并保留代理侧错误
    return { ...direct, ms: last.ms + direct.ms, attemptedProxy: true, proxyError: last.error };
  })();
}

// ---------- 检查更新 ----------

function repoOf(plugin) {
  const repo = plugin.source?.repo ?? '';
  // parseSource 已统一成 owner/repo；这里只兜底旧快照里的 URL 形态
  return githubRepoKey(repo) ?? repo.replace(/\.git$/i, '');
}

function stripV(s) {
  return typeof s === 'string' ? s.replace(/^v/i, '').trim() : s;
}

/**
 * 单包检查。返回 { status, latest?, note? }：
 * latest / update / incompatible / no-release / unknown-version / error
 */
async function checkOne(plugin, { proxyUrl }, dshVersion) {
  const kind = plugin.source?.kind;
  const installed = valid(plugin.version ?? undefined);
  if (kind === 'npm') {
    const { notFound, json } = await fetchJson(`https://registry.npmjs.org/${plugin.name}/latest`, { proxyUrl });
    if (notFound) return { status: 'no-release', note: 'registry 上没有该包' };
    const latest = valid(stripV(json?.version) ?? undefined);
    if (!latest || !installed) return { status: 'unknown-version', latest: json?.version ?? null };
    if (!gt(latest, installed)) return { status: 'latest', latest };
    const range = typeof json?.engines?.dsh === 'string' ? json.engines.dsh : null;
    if (range && dshVersion && !satisfies(dshVersion, range, { includePrerelease: true })) {
      return { status: 'incompatible', latest, note: `需 dsh ${range}` };
    }
    return { status: 'update', latest };
  }
  if (kind === 'github') {
    const repo = repoOf(plugin);
    if (!/^[^/]+\/[^/]+$/.test(repo)) return { status: 'unknown-version', note: `无法识别仓库：${repo || plugin.source?.spec}` };
    const headers = { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };
    let r = await fetchJson(`https://api.github.com/repos/${repo}/releases/latest`, { proxyUrl, headers });
    if (r.notFound) r = await fetchJson(`https://api.github.com/repos/${repo}/tags?per_page=1`, { proxyUrl, headers });
    if (r.notFound) return { status: 'no-release', note: '仓库没有 release/tag' };
    const tag = Array.isArray(r.json) ? r.json?.[0]?.name : r.json?.tag_name;
    const latest = valid(stripV(tag) ?? undefined);
    if (!latest || !installed) return { status: 'unknown-version', latest: tag ?? null };
    // release/tag 侧拿不到 engines.dsh（除非二次取包内容），GitHub 来源不做兼容预判
    if (!gt(latest, installed)) return { status: 'latest', latest };
    return { status: 'update', latest, tag };
  }
  return { status: 'unknown-version', note: `来源 ${kind} 不支持检查` };
}

/**
 * 单个来源分组的检查：组内并发（npm 8 / github 3），异常归一为 error 结果。
 * 返回 { results, checked }；checked = 本组实际发起检查的包数。
 */
async function checkGroupInternal(kind, plugins, state, dshVersion) {
  const targets = plugins.filter((p) => !p.official && p.source?.kind === kind);
  const limit = kind === 'npm' ? 8 : 3;
  const results = {};
  await mapLimit(targets, limit, async (p) => {
    try {
      results[p.name] = await checkOne(p, state, dshVersion);
    } catch (e) {
      // note 附带 e.code/e.name 前缀（如 TimeoutError/UND_ERR_CONNECT_TIMEOUT），
      // 客户端据此识别连接类失败并提示代理问题
      const msg = e?.message ?? String(e);
      const tag = e?.code ?? e?.name;
      results[p.name] = { status: 'error', note: tag ? `${tag} ${msg}` : msg };
    }
  });
  return { results, checked: targets.length };
}

// ---------- 盘点（snapshot 与 checkUpdates 共用）----------

/** 去引号（'x' / "x" → x）。 */
function stripQuotes(v) {
  return String(v ?? '').trim().replace(/^['"]|['"]$/g, '');
}

/**
 * 读取 profile `cordis.patch.yml` 里 `- insert:` 无条件插入条目的包名集合。
 * 这些插件不靠 bundle 选中也会常驻运行（如 railist / composer-tray），
 * 展示时应视为「运行中」，且它们的更新只能走不卸载的原地升级。
 */
async function patchInsertedNames() {
  const set = new Set();
  const patchPath = serviceBridge?.profile?.patchPath;
  if (!patchPath) return set;
  let text;
  try { text = await readFile(patchPath, 'utf8'); } catch { return set; }
  let inInsert = false;
  let insertIndent = -1;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    const trimmed = line.trim();
    const indent = line.length - line.trimStart().length;
    if (!inInsert) {
      if (/^-\s*insert:\s*$/.test(trimmed)) { inInsert = true; insertIndent = indent; }
      continue;
    }
    // 回到同级/更浅的顶层序列项即结束 insert 块
    if (/^-\s+\S/.test(trimmed) && indent <= insertIndent) { inInsert = false; }
    else {
      const m = /^name:\s*(.+)$/.exec(trimmed);
      if (m) set.add(stripQuotes(m[1]));
    }
  }
  return set;
}

/**
 * 从 package.json 提取可直接点开的仓库 / 主页地址。
 * 归一化 git+https / git@host:owner/repo.git / #readme 后缀等写法。
 */
function repoUrlOf(meta) {
  const raw = typeof meta?.repository === 'string' ? meta.repository : meta?.repository?.url;
  const homepage = typeof meta?.homepage === 'string' ? meta.homepage : null;
  let url = String(raw ?? homepage ?? '').trim();
  if (!url) return null;
  url = url.replace(/^git\+/, '').replace(/\.git(#.*)?$/, '').replace(/#.*$/, '');
  const ssh = /^git@([^:]+):(.+)$/.exec(url);
  if (ssh) url = `https://${ssh[1]}/${ssh[2]}`;
  if (!/^https?:\/\//.test(url)) return null;
  return url;
}

async function collectInventory() {
  const errors = [];
  const dir = serviceBridge?.profile?.dir ?? null;
  const profileName = serviceBridge?.profile?.name ?? null;
  const started = new Set(Array.isArray(serviceBridge?.profile?.startedBundles)
    ? serviceBridge.profile.startedBundles : []);
  const inserted = await patchInsertedNames();
  if (!dir) return { errors, profileName, plugins: [], started };

  const pkg = await readJsonSafe(join(dir, 'package.json'), errors);
  const deps = pkg?.dependencies ?? {};
  const entries = Object.entries(deps).filter(([name]) => name !== 'dsh'); // 宿主本体不是插件

  // 组内并发读包元数据：串行时每个包一次 readFile（+本地路径 stat/realpath），
  // 慢盘上会线性放大；并发后整轮盘点与包数基本无关。
  const plugins = (await mapLimit(entries, 8, async ([name, spec]) => {
    const meta = await readJsonSafe(join(dir, 'node_modules', ...name.split('/'), 'package.json'), errors);
    if (!meta || !meta.dsh) return null; // 没有 dsh 元数据的依赖不是插件（react、cordis 之类）
    const source = parseSource(spec);
    return {
      name,
      version: typeof meta.version === 'string' ? meta.version : null,
      description: typeof meta.description === 'string' ? meta.description : null,
      official: isOfficial(name),
      // patch insert 的插件不靠 bundle 选中也在跑 —— 视为已启动，避免误显示「已停用」
      started: started.has(name) || inserted.has(name),
      externallyLoaded: inserted.has(name),
      source,
      // 本地插件附「插件所在路径」（打开图标 hover/复制用），其余来源恒为 null
      localPath: source.kind === 'local' ? await localPluginPath(name, source, dir) : null,
      // 安装位目录（导出打包用；本地源优先用 localPath —— 那才是真实源码）
      installedPath: join(dir, 'node_modules', ...name.split('/')),
      hasClient: Boolean(meta.dsh?.client),
      hasPatch: Boolean(meta.dsh?.bundle?.patch),
      repoUrl: repoUrlOf(meta),
    };
  })).filter(Boolean);

  // 官方在前，同组内按名字排序，浏览器渲染顺序稳定
  plugins.sort((a, b) => (a.official === b.official
    ? a.name.localeCompare(b.name)
    : a.official ? -1 : 1));

  return { errors, profileName, plugins, started };
}

// ---------- 批量操作快照（M2）----------

const BATCH_OPS = new Set(['update', 'enable', 'disable', 'uninstall']);

/** 快照根目录：$DSH_HOME/plugin-keeper-backups/ */
function backupsRootOf() {
  const home = serviceBridge?.profile?.home
    || process.env.DSH_HOME
    || join(homedir(), '.dsh');
  return join(home, 'plugin-keeper-backups');
}

/**
 * 批量操作前备份 profile 配置（package.json + cordis.patch.yml）。
 * 每次一个目录，manifest.json 记录原路径→快照文件映射；保留最近 10 份。
 */
async function prepareBatchSnapshot(op) {
  const profile = serviceBridge?.profile ?? {};
  const id = `${new Date().toISOString().replace(/[:.]/g, '-')}-${op}`;
  const dir = join(backupsRootOf(), id);
  await mkdir(dir, { recursive: true });
  const sources = [];
  if (profile.dir) sources.push(join(profile.dir, 'package.json'));
  if (profile.patchPath) sources.push(profile.patchPath);
  const files = [];
  for (const src of sources) {
    const dest = join(dir, basename(src));
    try {
      await copyFile(src, dest);
    } catch {
      // 源文件不存在（新建 profile / 缺 package.json）不算失败 ——
      // 快照能备多少备多少，缺的那份本来就不存在，恢复时也无从破坏。
      continue;
    }
    files.push({ from: src, to: dest });
  }
  const manifest = { id, at: new Date().toISOString(), op, profile: profile.name ?? null, files };
  await writeFile(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  try {
    const entries = (await readdir(backupsRootOf())).sort();
    while (entries.length > 10) {
      const victim = entries.shift();
      if (victim && victim !== id) await rm(join(backupsRootOf(), victim), { recursive: true, force: true });
    }
  } catch { /* 清理失败不影响主流程 */ }
  return manifest;
}

/** 按快照 id 把备份文件复制回原位（id 白名单字符，杜绝路径穿越）。 */
async function restoreBatchSnapshot(id) {
  if (typeof id !== 'string' || !/^[\w.-]+$/.test(id)) throw new Error('非法快照 id');
  const dir = join(backupsRootOf(), id);
  const manifest = await readJsonSafe(join(dir, 'manifest.json'));
  if (!manifest || !Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new Error(`快照不存在或已损坏：${id}`);
  }
  const restored = [];
  for (const f of manifest.files) {
    await copyFile(f.to, f.from);
    restored.push(f.from);
  }
  return { id, op: manifest.op ?? null, at: manifest.at ?? null, restored };
}

/**
 * 把 pnpm 失败归一化成稳定错误码（只回传码，不回传原文，避免泄漏内部信息）。
 * 浏览器半区再按码本地化成人话。
 */
function classifyPnpmFailure(r) {
  const kind = typeof r?.kind === 'string' ? r.kind : '';
  const kindMap = {
    network: 'network', timeout: 'network',
    'not-found': 'not-found', 'no-matching-version': 'not-found',
    incompatible: 'incompatible', 'incompatible-version': 'incompatible',
  };
  if (kindMap[kind]) return kindMap[kind];
  const text = String(r?.output ?? r?.error ?? '').toLowerCase();
  if (/minimumreleaseage|minimum release age|too new|release age/.test(text)) return 'blocked';
  if (/econn|etimedout|enotfound|eai_again|network|proxy|tunnel|socket hang up|fetch failed|\b50[234]\b/.test(text)) return 'network';
  if (/not found|\b404\b|no matching version|etarget|no version/.test(text)) return 'not-found';
  if (/engines|incompatible|peer dep|unsupported engine/.test(text)) return 'incompatible';
  return 'unknown';
}

/** 兜底：宿主 runPnpm 不可用时自己 spawn 一次 pnpm add（继承当前 env）。 */
function spawnPnpmAdd(spec, cwd, command) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command || 'pnpm', ['add', spec, '--save-exact'], { cwd, env: process.env });
    } catch (e) {
      resolve({ exitCode: 1, output: String(e?.message ?? e) });
      return;
    }
    let out = '';
    child.stdout?.on('data', (d) => { out += d; });
    child.stderr?.on('data', (d) => { out += d; });
    child.on('error', (e) => resolve({ exitCode: 1, output: `${out}${String(e?.message ?? e)}` }));
    child.on('close', (code) => resolve({ exitCode: typeof code === 'number' ? code : 1, output: out }));
  });
}

/**
 * 运行态 RPC 服务：浏览器半区经 ctx.remote['dsh-plugin-keeper'] 调用。
 */
export class PluginKeeperService extends TypertRemoteService {
  static inject = [];

  constructor(ctx) {
    super(ctx, 'PluginKeeperService', { namespace: 'dsh-plugin-keeper' });
    if (!serviceBridge) throw new Error('dsh-plugin-keeper: service bridge missing');
  }

  /**
   * 来源分组盘点快照（附带上次检查结果）。只读：碰的文件只有 profile
   * package.json、node_modules/<name>/package.json 与自己的状态文件。
   */
  /** 更新落账（updateBundleInPlace 内部调用；挂到服务上便于自检脚本直接驱动）。 */
  recordUpdate(name, version) {
    return recordUpdate(name, version);
  }

  async snapshot() {
    const t0 = Date.now();
    const { errors, profileName, plugins, started } = await collectInventory();
    await reconcileTimes(plugins); // 时间台账：播种/漂移检测/挂 p.times（失败不影响盘点）
    const t1 = Date.now();
    const state = await readState();
    const ignoredRaw = await readIgnored();
    await applyProxyPolicy(state);
    const t2 = Date.now();
    const checks = state.lastCheck?.results ?? {};
    // 惰性 GC 只作用于本次返回给浏览器的映射：孤儿 / 失效条目不额外写盘
    const ignored = effectiveIgnored(ignoredRaw, plugins, checks);
    for (const p of plugins) {
      p.check = checks[p.name] ?? null;
      p.ignored = ignored[p.name] ? { ...ignored[p.name] } : null;
    }
    // 打点：区分「读盘慢」与「状态文件慢」，用于定位开页签的等待来源
    console.debug(`[dsh-plugin-keeper] snapshot inventory=${t1 - t0}ms state=${t2 - t1}ms plugins=${plugins.length}`);
    return {
      ok: true,
      profileName,
      pluginCount: plugins.length,
      startedBundles: [...started],
      plugins,
      errors,
      ignored,
      lastCheckAt: state.lastCheck?.at ?? null,
      lastBatch: state.lastBatch,
      hostBootAt: hostBootTimeOf(),
      settings: publicProxySettings(state),
      proxy: proxyStatus(),
      generatedAt: new Date().toISOString(),
    };
  }

  /**
   * 按来源分组检查更新（npm / github 两组各自独立）。
   * 组内并发：npm 组 8（registry 无严格限流），github 组 3（API 限流 + 代理）。
   * 各组互不阻塞：npm 组慢/失败不影响 github 组出结果。
   */
  async checkGroup(input) {
    const kind = typeof input?.kind === 'string' ? input.kind : '';
    if (kind !== 'npm' && kind !== 'github') throw new Error(`不支持的分组：${kind || '(空)'}`);
    const { plugins } = await collectInventory();
    const state = await readState();
    const dshVersion = probeDshVersion();
    const effectiveState = { ...state, proxyUrl: composeProxyUrl(state.proxyUrl, state.proxyUser, state.proxyPass) };
    const { results, checked } = await checkGroupInternal(kind, plugins, effectiveState, dshVersion);
    const at = new Date().toISOString();
    await withStateLock(async () => {
      const latest = await readState();
      const prev = latest.lastCheck ?? {};
      await writeState({
        ...latest,
        lastCheck: {
          at,
          byGroup: { ...(prev.byGroup ?? {}), [kind]: at },
          // 合并而非覆盖：只查一组时保留另一组的历史结果
          results: { ...(prev.results ?? {}), ...results },
        },
      });
    });
    return { ok: true, kind, at, checked, counts: countResults(results), results };
  }

  /** 一键检查更新：npm+GitHub 两组并行检查，结果落盘（保留兼容入口）。 */
  async checkUpdates() {
    const { plugins } = await collectInventory();
    const state = await readState();
    const dshVersion = probeDshVersion();
    const effectiveState = { ...state, proxyUrl: composeProxyUrl(state.proxyUrl, state.proxyUser, state.proxyPass) };
    const groups = await Promise.all(['npm', 'github']
      .map((kind) => checkGroupInternal(kind, plugins, effectiveState, dshVersion)));
    const results = Object.assign({}, ...groups.map((g) => g.results));
    const at = new Date().toISOString();
    await withStateLock(async () => {
      const latest = await readState();
      await writeState({ ...latest, lastCheck: { at, results } });
    });
    return {
      ok: true,
      at,
      dshVersion,
      checked: groups.reduce((n, g) => n + g.checked, 0),
      counts: countResults(results),
      results,
    };
  }

  async getSettings() {
    const state = await readState();
    return {
      ok: true,
      hostBootAt: hostBootTimeOf(),
      lastCheckAt: state.lastCheck?.at ?? null,
      ...publicProxySettings(state),
    };
  }

  /** 更新说明预览：行内「更新说明」按钮的数据源（GitHub Releases 优先，包内 CHANGELOG 兜底，落盘缓存）。 */
  async fetchReleaseNotes(input) {
    return fetchReleaseNotesCore(input);
  }

  /**
   * 设置 / 恢复「忽略更新」。mode:
   *   'version' = 只忽略本次检查到的新版本（远端换版本自动恢复提醒）
   *   'plugin'  = 忽略整个插件，直到手动恢复
   *    null     = 恢复（删除条目）
   * name / names 二选一；names 供「忽略所选 / 恢复全部」批量用。
   * version 只从宿主 lastCheck 取，不接受前端传值（防伪造 / 防过期锚点）。
   * 与 lastCheck 共用 withStateLock：并发检查更新与忽略设置不会互相抹写。
   */
  async setIgnoredUpdates(input) {
    const mode = input?.mode ?? null;
    if (mode !== null && mode !== 'version' && mode !== 'plugin') {
      throw new Error(`不支持的忽略粒度：${String(mode)}`);
    }
    const names = Array.isArray(input?.names)
      ? [...new Set(input.names.filter((n) => typeof n === 'string' && n))]
      : (typeof input?.name === 'string' && input.name ? [input.name] : []);
    if (!names.length) throw new Error('没有指定插件');

    const { plugins } = await collectInventory();
    // 只有 npm / GitHub 来源的非官方插件可忽略（官方只读、本地无远端版本锚点）
    const ignorable = new Set(plugins
      .filter((p) => !p.official && (p.source?.kind === 'npm' || p.source?.kind === 'github'))
      .map((p) => p.name));

    return withStateLock(async () => {
      const state = await readState();
      const checks = state.lastCheck?.results ?? {};
      const current = await readIgnored();
      // 写入前先做一次惰性 GC：失效条目与孤儿条目随本次写盘一起清掉
      const items = effectiveIgnored(current, plugins, checks);
      const changed = [];
      const skipped = [];
      const at = new Date().toISOString();
      for (const name of names) {
        if (!ignorable.has(name)) { skipped.push(name); continue; }
        if (mode === null) {
          if (!items[name]) continue;
          delete items[name];
          changed.push(name);
          continue;
        }
        const c = checks[name];
        const version = mode === 'version' && c?.status === 'update' && typeof c.latest === 'string'
          ? c.latest : null;
        if (mode === 'version' && !version) { skipped.push(name); continue; }
        const prev = items[name];
        if (prev && prev.mode === mode && String(prev.version ?? '') === String(version ?? '')) continue;
        items[name] = { mode, version, at };
        changed.push(name);
      }
      const next = { version: 1, items };
      const gcCount = Object.keys(current.items ?? {}).length;
      if (changed.length || gcCount !== Object.keys(items).length) await writeIgnored(next);
      // 返回平铺映射（与 snapshot().ignored 同形），前端直接按包名覆盖每行
      return { ok: true, ignored: items, changed, skipped };
    });
  }

  // ---------- 后台安装队列（P2）RPC ----------

  /**
   * 入队一个安装请求：npm 包名（可带 @版本）或 GitHub 形态（owner/repo、URL、github: 前缀，可带 #ref）。
   * 先做快查（已装/已在队列），再交给串行 worker；GitHub spec 在此归一，worker 直接喂 installBundle。
   */
  async installEnqueue(input) {
    await loadInstallQueue();
    const raw = typeof input?.name === 'string' ? input.name.trim() : '';
    if (!raw || raw.startsWith('-')) return { ok: false, code: 'bad-name', error: '请输入 npm 包名、GitHub 地址或本地路径' };
    let name = null;
    let spec = null;
    let githubKey = null;
    let localKey = null;
    if (NPM_SPEC_RE.test(raw)) {
      name = raw.split('@').slice(0, raw.startsWith('@') ? 2 : 1).join('@');
      spec = raw;
    } else {
      // 路径形态（/、~/、./、../、盘符、file:/link:）不进 GitHub 归一，直接走本地分支
      const looksLikePath = /^(\/|~\/|\.{1,2}\/|[a-zA-Z]:[\\/]|file:|link:)/.test(raw);
      const g = looksLikePath ? null : tryNormalizeGithubSpec(raw);
      if (g) {
        name = g.spec;
        spec = g.spec;
        githubKey = `${g.owner}/${g.repo}`;
      } else {
        // 本地目录 / .tgz：归一成 link:/file: spec（同 normalizeLocalSpec 口径）
        const loc = await this.normalizeLocalSpec({ raw });
        if (!loc?.ok) {
          return { ok: false, code: 'bad-name', error: '不是合法的 npm 包名、GitHub 地址或本地路径' };
        }
        name = loc.name ?? loc.spec;
        spec = loc.spec;
        localKey = loc.spec.replace(/^(file|link):/i, '');
      }
    }
    // 已在队列（同名排队/安装中 → 拒绝重复入队）
    const dup = installQueue.find((it) => it.name === name && INSTALL_QUEUE_ACTIVE.has(it.status));
    if (dup) return { ok: false, code: 'queued', error: `${name} 已在队列中` };
    // 已装同名包（采集快照即可，不必全量盘点）：提示走行内更新；GitHub 按 owner/repo、本地按安装路径比对
    try {
      const { plugins } = await collectInventory();
      const inst = githubKey
        ? plugins.find((p) => p.source?.kind === 'github' && (p.source?.repo ?? '') === githubKey)
        : (localKey
          ? plugins.find((p) => (p.localPath ?? '') === localKey || p.name === name)
          : plugins.find((p) => p.name === name));
      if (inst) {
        return { ok: false, code: 'already-installed', error: `${inst.name}@${inst.version ?? ''} 已安装（如需更新请用行内「更新」）` };
      }
    } catch { /* 盘点失败不拦入队，让 installBundle 自己报错 */ }
    // 安装源快照：入队那一刻的配置（之后改设置不影响已在队列的条目）
    const state = await readState().catch(() => STATE_DEFAULT);
    const registry = normalizeInstallRegistry(typeof input?.registry === 'string' ? input.registry : state.installRegistry);
    installQueueSeq += 1;
    const item = {
      id: `q${installQueueSeq}`,
      name,
      spec,
      registry: registry || null,
      status: 'queued',
      requestId: null,
      queuedAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      error: null,
      code: null,
      application: null,
      target: null,
      installedVersion: null,
    };
    installQueue.push(item);
    await persistInstallQueue();
    void pumpInstallQueue().catch(() => {});
    return { ok: true, item: { ...item } };
  }

  /** 队列当前状态（前端 1.5s 轮询用；条目少，直接全量回）。 */
  async installQueueState() {
    await loadInstallQueue();
    return { ok: true, items: queueItemsView(), running: installQueue.some((it) => INSTALL_QUEUE_ACTIVE.has(it.status)) };
  }

  /** 取消：排队中直接标记；安装中调 pm.cancelInstall(requestId)（结果事件回来后置 cancelled）。 */
  async installQueueCancel(input) {
    await loadInstallQueue();
    const id = typeof input?.id === 'string' ? input.id : '';
    const item = installQueue.find((it) => it.id === id);
    if (!item) return { ok: false, code: 'not-found' };
    if (item.status === 'queued') {
      item.status = 'cancelled';
      item.finishedAt = new Date().toISOString();
      await persistInstallQueue();
      return { ok: true, item: { ...item } };
    }
    if (item.status === 'running' && item.requestId) {
      try {
        await pluginManagerRef?.cancelInstall(item.requestId);
        return { ok: true, item: { ...item } }; // cancelled 状态由 pumpInstallQueue 的 catch 分支落
      } catch (e) {
        return { ok: false, code: 'cancel-failed', error: friendlyInstallError(e) };
      }
    }
    return { ok: false, code: 'not-cancellable' };
  }

  /** 移除：只允许清理已结束的条目（done/failed/cancelled）。 */
  async installQueueRemove(input) {
    await loadInstallQueue();
    const id = typeof input?.id === 'string' ? input.id : '';
    const idx = installQueue.findIndex((it) => it.id === id);
    if (idx < 0) return { ok: false, code: 'not-found' };
    if (INSTALL_QUEUE_ACTIVE.has(installQueue[idx].status)) return { ok: false, code: 'not-removable' };
    installQueue.splice(idx, 1);
    await persistInstallQueue();
    return { ok: true };
  }

  /** 重试：失败/取消的条目重置回队尾，重新拉起 worker。 */
  async installQueueRetry(input) {
    await loadInstallQueue();
    const id = typeof input?.id === 'string' ? input.id : '';
    const item = installQueue.find((it) => it.id === id);
    if (!item) return { ok: false, code: 'not-found' };
    if (item.status !== 'failed' && item.status !== 'cancelled') return { ok: false, code: 'not-retryable' };
    item.status = 'queued';
    item.error = null;
    item.code = null;
    item.startedAt = null;
    item.finishedAt = null;
    item.queuedAt = new Date().toISOString();
    await persistInstallQueue();
    void pumpInstallQueue().catch(() => {});
    return { ok: true, item: { ...item } };
  }

  /** GitHub 安装地址归一化的唯一入口；顺便在安装前同步一次代理策略。 */
  async normalizeGithubSpec(input) {
    await applyProxyPolicy();
    try {
      return { ok: true, ...parseGithubSpec(input?.raw ?? input) };
    } catch (e) {
      return { ok: false, error: String(e?.message ?? e) };
    }
  }

  /**
   * 本地安装地址归一化：把用户输入的路径变成宿主 installBundle 认的 spec。
   * - 目录 → link:<绝对路径>（软链，改完源码重启 dsh web 即生效）
   * - 压缩包 → file:<绝对路径>
   * - 显式写了 file:/link: 前缀就照用
   * 同时做两道体检：目录里得有 package.json，main 指向的文件得存在（否则装完也不能用）。
   */
  async normalizeLocalSpec(input) {
    await applyProxyPolicy();
    const raw = String(input?.raw ?? '').trim();
    if (!raw) return { ok: false, error: '请填写本地路径' };
    const matched = /^(file|link):(.*)$/i.exec(raw);
    const typed = matched ? matched[1].toLowerCase() : '';
    const rawPath = (matched ? matched[2] : raw).trim();
    if (!rawPath) return { ok: false, error: '请填写本地路径' };
    if (!isAbsolute(rawPath)) return { ok: false, error: '必须是绝对路径' };
    const path = rawPath.length > 1 ? rawPath.replace(/[\\/]+$/, '') : rawPath;
    let info = null;
    try {
      info = await stat(path);
    } catch {
      return { ok: false, error: `路径不存在：${path}` };
    }
    if (!info.isDirectory() && !/\.(tgz|tar\.gz)$/i.test(path)) {
      return { ok: false, error: '只支持目录或 .tgz / .tar.gz 压缩包' };
    }
    const spec = info.isDirectory()
      ? `${typed || 'link'}:${path}`
      : `${typed || 'file'}:${path}`;
    const result = { ok: true, spec, kind: info.isDirectory() ? 'dir' : 'tarball', name: null, warning: null };
    if (!info.isDirectory()) return result;
    let pkg = null;
    try {
      pkg = JSON.parse(await readFile(join(path, 'package.json'), 'utf8'));
    } catch {
      return { ok: false, error: '该目录没有 package.json，不是一个 npm 包' };
    }
    result.name = typeof pkg.name === 'string' ? pkg.name : null;
    const main = typeof pkg.main === 'string' && pkg.main ? pkg.main : 'index.js';
    const mainPath = join(path, main);
    if (!existsSync(mainPath)) {
      result.warning = `package.json 的 main 指向 ${main}，但文件不存在（可能还没构建）`;
    }
    return result;
  }

  /**
   * 测试代理连通性：按输入框里的即时值（不保存、不落盘）验证三条真实链路。
   * 密码为空 = 沿用落盘密码；返回值不含任何凭据。
   */
  async testProxy(input) {
    const startedAt = Date.now();
    // 诊断用：只打字段名，不打值，凭据绝不进日志
    console.log(`[dsh-plugin-keeper] testProxy called: inputFields=[${Object.keys(input ?? {}).join(',')}]`);
    if (activeTestProxy && startedAt - activeTestProxy < 30000) {
      const waited = Math.round((startedAt - activeTestProxy) / 1000);
      return { ok: false, error: `上一次连通性测试仍在进行（已 ${waited}s），请等它结束` };
    }
    activeTestProxy = startedAt;
    const done = (r) => {
      activeTestProxy = 0;
      console.log(`[dsh-plugin-keeper] testProxy done: ${Date.now() - startedAt}ms`);
      return r;
    };
    let state;
    try {
      state = await readState();
    } catch (e) {
      return done({ ok: false, error: `读取配置失败：${String(e?.message ?? e)}` });
    }
    const candidate = { ...state };
    try {
      if (typeof input?.proxyUrl === 'string') {
        const split = splitProxyCredentials(normalizeProxyUrl(input.proxyUrl));
        candidate.proxyUrl = split.proxyUrl;
        if (split.proxyUser) { candidate.proxyUser = split.proxyUser; candidate.proxyPass = split.proxyPass; }
      }
    } catch (e) {
      return done({ ok: false, error: String(e?.message ?? e) });
    }
    if (typeof input?.proxyUser === 'string') candidate.proxyUser = input.proxyUser.trim();
    if (typeof input?.proxyPass === 'string' && input.proxyPass !== '') candidate.proxyPass = input.proxyPass;
    if (!candidate.proxyUser) candidate.proxyPass = '';
    const effective = composeProxyUrl(candidate.proxyUrl, candidate.proxyUser, candidate.proxyPass);
    // 只测「配置代理 → GitHub」的两条链路：检查更新走 GitHub API，安装走 git 远程。
    // 代理只对 GitHub 生效，npm registry 不参与本测试。
    const proxyDispatcher = probeDispatcher(effective);
    const t0 = Date.now();
    // API 检查：先按面板代理测，失败则回退直连兜底（同 git 的智能降级策略）。
    const apiCheck = (async () => {
      const viaProxy = await probeHttp('https://api.github.com/rate_limit', proxyDispatcher);
      if (viaProxy.ok) return { ...viaProxy, viaProxy: true };
      const directDispatcher = probeDispatcherDirect();
      try {
        const viaDirect = await probeHttp('https://api.github.com/rate_limit', directDispatcher);
        return viaDirect.ok ? { ...viaDirect, viaDirect: true, ms: viaProxy.ms + viaDirect.ms } : viaProxy;
      } finally {
        try { await Promise.resolve(directDispatcher.close?.()); } catch { /* 关闭失败不影响结果 */ }
      }
    })();
    const [api, gitCheck, gitInfo] = await Promise.all([
      apiCheck,
      probeGit(effective),
      gitDiagnostics(),
    ]);
    try { await Promise.resolve(proxyDispatcher.close?.()); } catch { /* 关闭失败不影响结果 */ }
    const checks = [
      { id: 'githubApi', ...api },
      { id: 'gitRemote', ...gitCheck },
    ];
    // 只回显 host:port，绝不带 userinfo
    let proxyHost = '';
    try { proxyHost = effective ? new URL(effective).host : ''; } catch { /* 保持空 */ }
    return done({
      ok: checks[0].ok === true,
      // proxyOk 专门表示「代理本身是否真的能到 GitHub」：api 靠直连兜底成功时 viaDirect=true → proxyOk=false，
      // 前端据此把顶部从「代理可用」改成「代理不可用 · 直连可用」，不再假绿。
      proxyOk: api.ok === true && api.viaDirect !== true,
      gitProxyOk: gitCheck.ok === true && gitCheck.viaDirect !== true,
      installOk: checks[1].ok === true,
      mode: effective ? (candidate.proxyUser ? 'proxy-with-auth' : 'proxy') : 'system-default',
      proxyHost,
      elapsedMs: Date.now() - t0,
      checks,
      git: gitInfo,
    });
  }

  /**
   * 保存设置：
   *  - proxyUrl：'' = 跟随系统代理；填 host:port 自动补 http://
   *  - proxyUser / proxyPass：HTTP Basic 凭据。密码传空串 = 保持原值（不回显）；
   *    账号清空 = 取消认证，同时清掉密码。地址里直接粘 userinfo 会自动拆分。
   *  - showInSettings：是否在设置页也显示本插件
   *  - collapseGroupsByDefault：进入时是否默认折叠所有分组
   *  - onlyUpdatableByDefault：进入时是否默认勾选「只看可更新」
   *  - checkOnEnter：进入时是否默认检查更新
   * 只更新显式传入的字段（点开关不会清空代理）；保存后立即应用策略。
   */
  async saveSettings(input) {
    const has = (k) => Object.hasOwn(input ?? {}, k);
    let proxyUrl = null;
    let proxyUser = null;
    let proxyPass = null;
    if (has('proxyUrl')) {
      const split = splitProxyCredentials(normalizeProxyUrl(input.proxyUrl));
      proxyUrl = split.proxyUrl;
      // 用户直接粘了带 userinfo 的完整地址 → 同步拆到独立字段
      if (split.proxyUser) { proxyUser = split.proxyUser; proxyPass = split.proxyPass; }
    }
    if (has('proxyUser')) proxyUser = String(input.proxyUser ?? '').trim();
    if (has('proxyPass')) {
      const v = String(input.proxyPass ?? '');
      if (v !== '') proxyPass = v;
    }
    const clearCredentials = has('proxyUser') && proxyUser === '';
    const showInSettings = typeof input?.showInSettings === 'boolean' ? input.showInSettings : null;
    const collapseGroupsByDefault = typeof input?.collapseGroupsByDefault === 'boolean' ? input.collapseGroupsByDefault : null;
    const onlyUpdatableByDefault = typeof input?.onlyUpdatableByDefault === 'boolean' ? input.onlyUpdatableByDefault : null;
    const checkOnEnter = typeof input?.checkOnEnter === 'boolean' ? input.checkOnEnter : null;
    const autoCheckOnBoot = typeof input?.autoCheckOnBoot === 'boolean' ? input.autoCheckOnBoot : null;
    const checkIntervalHours = input?.checkIntervalHours === undefined || input?.checkIntervalHours === null ? null : normalizeCheckInterval(input.checkIntervalHours);
    const installRegistry = typeof input?.installRegistry === 'string' ? normalizeInstallRegistry(input.installRegistry) : null;
    await withStateLock(async () => {
      const state = await readState();
      await writeState({
        ...state,
        ...(proxyUrl === null ? {} : { proxyUrl }),
        ...(proxyUser === null ? {} : { proxyUser }),
        ...(proxyPass === null ? {} : { proxyPass }),
        ...(clearCredentials ? { proxyPass: '' } : {}),
        ...(showInSettings === null ? {} : { showInSettings }),
        ...(collapseGroupsByDefault === null ? {} : { collapseGroupsByDefault }),
        ...(onlyUpdatableByDefault === null ? {} : { onlyUpdatableByDefault }),
        ...(checkOnEnter === null ? {} : { checkOnEnter }),
        ...(autoCheckOnBoot === null ? {} : { autoCheckOnBoot }),
        ...(checkIntervalHours === null ? {} : { checkIntervalHours }),
        ...(installRegistry === null ? {} : { installRegistry }),
      });
    });
    const latest = await readState();
    await applyProxyPolicy(latest);
    return { ok: true, ...publicProxySettings(latest) };
  }

  /**
   * 批量操作前备份 profile 配置。op ∈ update|enable|disable|uninstall；
   * 只落备份目录与自己的状态文件，真正的安装/启停由浏览器半区调官方
   * pluginManager 服务执行（本插件不碰 pnpm）。
   */
  async prepareBatch(input) {
    const op = typeof input?.op === 'string' ? input.op : '';
    if (!BATCH_OPS.has(op)) throw new Error(`不支持的操作：${op || '(空)'}`);
    await applyProxyPolicy();
    const manifest = await prepareBatchSnapshot(op);
    await withStateLock(async () => {
      const state = await readState();
      await writeState({ ...state, lastBatch: { id: manifest.id, at: manifest.at, op: manifest.op } });
    });
    return { ok: true, id: manifest.id, op: manifest.op, at: manifest.at, files: manifest.files };
  }

  /**
   * 导入预演：解包 → 兼容性预检 → 冲突检测，返回给弹框展示。
   *
   * 输入是导出包的文件名（浏览器把文件传到宿主半的导入暂存目录后，
   * 用本方法给出的 id 引用）。这里只读不写 —— 真正的安装与配置写入
   * 由 executeImport 在用户确认策略后执行。
   */
  async planImport(input) {
    const id = typeof input?.id === 'string' ? input.id : '';
    if (!/^[\w.-]+$/.test(id)) return { ok: false, error: '非法的导入批次 id' };
    const home = serviceBridge?.profile?.home ?? process.env.DSH_HOME ?? join(homedir(), '.dsh');
    const buffer = await readImportBuffer(home, id);
    if (buffer === null) return { ok: false, error: '导入包不存在或已被清理' };

    const { plugins } = await collectInventory();
    const exemptions = readProfileExemptions(serviceBridge?.profile?.dir ?? '');
    try {
      const analysis = await analyzeImportPackage(buffer, {
        profileDir: serviceBridge?.profile?.dir ?? '',
        home,
        runtimeVersion: probeDshVersion() ?? '0.0.0',
        exemptions,
        installed: plugins.map((p) => ({ name: p.name, version: p.version })),
        satisfies: (v, r) => satisfies(v, r, { includePrerelease: true }),
      });
      return { ok: true, id, ...analysis };
    } catch (e) {
      return { ok: false, error: String(e?.message ?? e) };
    }
  }

  /**
   * 执行导入：按用户选定的策略装插件 + 写配置。
   *
   * 策略（每个冲突项独立选）：
   *  - 插件（同名已装）：'replace' 卸本机再装包内 tarball / 'keep' 跳过 / 'skip-incompatible' 跳过不兼容
   *  - 配置（patch / 独立文件）：'import' 以导出包为准 / 'keep' 以本机为准
   *
   * 覆盖动作前先做 profile 快照（prepareBatchSnapshot），可一键恢复。
   */
  async executeImport(input) {
    const id = typeof input?.id === 'string' ? input.id : '';
    if (!/^[\w.-]+$/.test(id)) return { ok: false, error: '非法的导入批次 id' };
    const home = serviceBridge?.profile?.home ?? process.env.DSH_HOME ?? join(homedir(), '.dsh');
    const profileDir = serviceBridge?.profile?.dir ?? '';
    const buffer = await readImportBuffer(home, id);
    if (buffer === null) return { ok: false, error: '导入包不存在或已被清理' };

    const { plugins } = await collectInventory();
    const exemptions = readProfileExemptions(profileDir);
    const runtimeVersion = probeDshVersion() ?? '0.0.0';
    let analysis;
    try {
      analysis = await analyzeImportPackage(buffer, {
        profileDir,
        home,
        runtimeVersion,
        exemptions,
        installed: plugins.map((p) => ({ name: p.name, version: p.version })),
        satisfies: (v, r) => satisfies(v, r, { includePrerelease: true }),
      });
    } catch (e) {
      return { ok: false, error: String(e?.message ?? e) };
    }

    // 暂存 tarball（官方 installBundle 要求绝对路径的 file: spec）
    const staged = await stageImportPackage(buffer, home, id);
    const pluginStrategies = new Map(
      (Array.isArray(input?.pluginStrategies) ? input.pluginStrategies : [])
        .filter((s) => s && typeof s.name === 'string')
        .map((s) => [s.name, typeof s.strategy === 'string' ? s.strategy : 'keep']),
    );
    const configStrategies = new Map(
      (Array.isArray(input?.configStrategies) ? input.configStrategies : [])
        .filter((s) => s && typeof s.rel === 'string')
        .map((s) => [s.rel, typeof s.strategy === 'string' ? s.strategy : 'keep']),
    );

    const results = [];
    let snapshot = null;
    const needSnapshot = analysis.config.some((c) => configStrategies.get(c.rel) === 'import');
    if (needSnapshot) {
      snapshot = await prepareBatchSnapshot('import');
      await withStateLock(async () => {
        const state = await readState();
        await writeState({ ...state, lastBatch: { id: snapshot.id, at: snapshot.at, op: 'import' } });
      });
    }

    // ---- 插件 ----
    for (const p of analysis.plugins) {
      const strategy = pluginStrategies.get(p.name) ?? 'keep';
      if (strategy === 'keep') {
        results.push({ name: p.name, op: 'import', status: 'skipped', note: '按策略保留本机版本' });
        continue;
      }
      if (!p.hasTarball) {
        results.push({ name: p.name, op: 'import', status: 'failed', note: '导出包里没有该插件的 tarball' });
        continue;
      }
      if (p.compatibility.status === 'incompatible') {
        results.push({
          name: p.name,
          op: 'import',
          status: 'skipped',
          note: `不兼容：${p.compatibility.note}`,
        });
        continue;
      }
      if (p.integrityOk === false) {
        results.push({ name: p.name, op: 'import', status: 'failed', note: 'tarball 完整性校验失败（sha256 不符）' });
        continue;
      }
      const tarballPath = staged.tarballs.get(p.tarball);
      if (tarballPath === undefined) {
        results.push({ name: p.name, op: 'import', status: 'failed', note: 'tarball 暂存失败' });
        continue;
      }
      results.push({
        name: p.name,
        op: 'import',
        status: 'ok',
        note: `待安装（${p.version ?? '?'}）· ${tarballPath}`,
        tarballPath,
        version: p.version,
      });
    }

    // ---- 配置 ----
    // profile.patchPath 是宿主的权威路径（PROFILE_PATCH_FILENAME）；缺了再按约定拼。
    const patchPath = serviceBridge?.profile?.patchPath ?? join(profileDir, 'cordis.patch.yml');
    let patchText = await readFileSafe(patchPath);
    let patchChanged = false;
    for (const c of analysis.config) {
      const strategy = configStrategies.get(c.rel) ?? 'keep';
      if (strategy !== 'import') {
        results.push({ name: c.rel, op: 'config', status: 'skipped', note: '按策略保留本机配置' });
        continue;
      }
      if (c.kind === 'patch') {
        if (patchText === null) {
          results.push({ name: c.rel, op: 'config', status: 'failed', note: '读不到 profile 的 cordis.patch.yml' });
          continue;
        }
        const applied = applyPatchConfig(patchText, {
          pluginName: c.plugin,
          patchId: c.patchId ?? c.localId ?? null,
          newConfig: c.importedText,
        });
        patchText = applied.text;
        patchChanged = applied.changed;
        results.push({
          name: c.rel,
          op: 'config',
          status: 'ok',
          note: `profile 配置${applied.action === 'inserted' ? '新增' : '已替换'}`,
        });
      } else {
        try {
          await mkdir(dirname(c.localPath), { recursive: true });
          await writeFile(c.localPath, c.importedText, 'utf8');
          results.push({ name: c.rel, op: 'config', status: 'ok', note: '已写入独立配置文件' });
        } catch (e) {
          results.push({ name: c.rel, op: 'config', status: 'failed', note: String(e?.message ?? e) });
        }
      }
    }
    if (patchChanged && patchText !== null) {
      try {
        await writeFile(patchPath, patchText, 'utf8');
      } catch (e) {
        results.push({ name: 'cordis.patch.yml', op: 'config', status: 'failed', note: String(e?.message ?? e) });
      }
    }

    return {
      ok: true,
      id,
      results,
      snapshotId: snapshot?.id ?? null,
      tarballs: Object.fromEntries(staged.tarballs),
      runtimeVersion,
    };
  }

  /**
   * 导出预演：列出「将导出哪些插件 + 哪些配置」，供弹框确认。
   *
   * 返回三类配置候选（都要在弹框里如实列出，用户可逐项取消）：
   *  - patch：profile cordis.patch.yml 里该插件的 config 片段（精确，按 name 匹配）
   *  - home：$DSH_HOME 顶层的独立配置文件/目录（启发式，带置信度）
   *  - declared：插件自述声明的 dsh.dataDirs（本机暂无插件声明，接口先备好）
   */
  async planExport(input) {
    const names = Array.isArray(input?.names) ? input.names.filter((n) => typeof n === 'string') : [];
    const { plugins, profileName } = await collectInventory();
    const byName = new Map(plugins.map((p) => [p.name, p]));
    const targets = names.map((n) => byName.get(n)).filter((p) => p && !p.official);

    const home = serviceBridge?.profile?.home ?? process.env.DSH_HOME ?? join(homedir(), '.dsh');
    const patchPath = serviceBridge?.profile?.patchPath ?? join(serviceBridge?.profile?.dir ?? '', 'cordis.patch.yml');
    const patchText = await readFileSafe(patchPath);
    const patchItems = patchText === null ? [] : collectPatchConfig(patchText, targets);

    const homeItems = await discoverHomeConfig(home, targets.map((p) => p.name));
    const declaredItems = [];
    for (const p of targets) {
      const declared = await readDeclaredDataDirs(p);
      for (const d of declared) {
        declaredItems.push({
          rel: d.rel,
          kind: 'dir',
          plugin: p.name,
          path: join(homedir(), d.rel),
          sizeBytes: d.sizeBytes,
          role: d.role,
          source: 'declared',
        });
      }
    }

    return {
      ok: true,
      profileName,
      plugins: targets.map((p) => ({
        name: p.name,
        version: p.version,
        spec: p.source?.spec ?? '',
        sourceKind: p.source?.kind ?? 'unknown',
        localPath: p.localPath,
        hasConfig: patchItems.some((i) => i.plugin === p.name)
          || homeItems.some((i) => i.plugin === p.name)
          || declaredItems.some((i) => i.plugin === p.name),
      })),
      config: {
        patch: patchItems,
        home: homeItems.map((i) => ({
          rel: i.rel,
          kind: i.kind,
          plugin: i.plugin,
          path: i.path,
          sizeBytes: i.sizeBytes,
          score: i.score,
          suspicious: i.suspicious,
          source: 'home',
        })),
        declared: declaredItems,
      },
      warnings: [],
    };
  }

  /**
   * 执行导出：把所选插件打成 zip（可选带配置），落到 $DSH_HOME/plugin-keeper-exports/。
   * 返回产物路径与文件名，浏览器再走 loopback 路由下载。
   */
  async exportPlugins(input) {
    const names = Array.isArray(input?.names) ? input.names.filter((n) => typeof n === 'string') : [];
    const includeConfig = input?.includeConfig === true;
    const configRels = Array.isArray(input?.configRels) ? input.configRels.filter((r) => typeof r === 'string') : [];
    const { plugins, profileName } = await collectInventory();
    const byName = new Map(plugins.map((p) => [p.name, p]));
    const targets = names.map((n) => byName.get(n)).filter((p) => p && !p.official);
    if (targets.length === 0) return { ok: false, error: '没有可导出的插件（官方插件不参与导出）' };

    const home = serviceBridge?.profile?.home ?? process.env.DSH_HOME ?? join(homedir(), '.dsh');
    const patchPath = serviceBridge?.profile?.patchPath ?? join(serviceBridge?.profile?.dir ?? '', 'cordis.patch.yml');
    const configItems = [];
    if (includeConfig && configRels.length > 0) {
      const patchText = await readFileSafe(patchPath);
      const patchItems = patchText === null ? [] : collectPatchConfig(patchText, targets);
      const homeItems = await discoverHomeConfig(home, targets.map((p) => p.name));
      const allow = new Set(configRels);
      for (const item of patchItems) {
        if (!allow.has(item.rel)) continue;
        configItems.push({ rel: item.rel, kind: 'patch', plugin: item.plugin, path: null, text: item.text });
      }
      for (const item of homeItems) {
        if (!allow.has(item.rel)) continue;
        if (item.suspicious) continue; // 疑似凭据：即使勾选也不带走
        configItems.push({ rel: item.rel, kind: item.kind, plugin: item.plugin, path: item.path });
      }
    }

    const result = await createExport({
      home,
      profileName,
      dshVersion: probeDshVersion(),
      plugins: targets,
      configItems,
    });
    if (!result.ok) return { ok: false, error: result.error ?? '导出失败' };
    return {
      ok: true,
      id: result.id,
      filename: result.filename,
      sizeBytes: result.sizeBytes,
      manifest: result.manifest,
      warnings: result.warnings,
    };
  }

  /**
   * 把某次批量前的配置快照复制回原位（恢复后需重启生效）。
   * 快照被消费后清除 lastBatch：恢复入口随之消失，客户端恢复 effect 不会弹回旧台账。
   */
  async restoreBatch(input) {
    const r = await restoreBatchSnapshot(typeof input?.id === 'string' ? input.id : '');
    await withStateLock(async () => {
      const state = await readState();
      await writeState({ ...state, lastBatch: null });
    });
    return { ok: true, ...r };
  }

  /**
   * 批量执行结束后由浏览器半区上报结果台账，落盘到 lastBatch（含 results/counts），
   * 供页面切换/重开后恢复展示与「需重启」提醒。id 须与 prepareBatch 写入的一致，
   * 防止过期报告覆盖新一轮批量。
   */
  async reportBatch(input) {
    const op = typeof input?.op === 'string' ? input.op : '';
    const id = typeof input?.id === 'string' ? input.id : '';
    if (!BATCH_OPS.has(op)) throw new Error(`不支持的操作：${op || '(空)'}`);
    // 结果形状白名单：status 限合法值，note/name 限字符串并截断，防脏数据入库失真
    const STATUS_OK = new Set(['ok', 'restart', 'failed', 'skipped']);
    const results = Array.isArray(input?.results)
      ? input.results
        .filter((r) => r && typeof r === 'object' && typeof r.name === 'string' && STATUS_OK.has(r.status))
        .slice(0, 500)
        .map((r) => ({
          name: r.name.slice(0, 200),
          op: typeof r.op === 'string' ? r.op.slice(0, 20) : '',
          status: r.status,
          note: typeof r.note === 'string' ? r.note.slice(0, 500) : '',
        }))
      : [];
    const raw = input?.counts && typeof input.counts === 'object' ? input.counts : {};
    const clamp = (v) => (Number.isFinite(v) ? Math.max(0, Math.trunc(v)) : 0);
    const counts = {
      ok: clamp(raw.ok),
      restart: clamp(raw.restart),
      fail: clamp(raw.fail),
      skip: clamp(raw.skip),
    };
    let mismatch = false;
    await withStateLock(async () => {
      const state = await readState();
      if (state.lastBatch?.id !== id) {
        mismatch = true; // 已有更新的批量记录，忽略过期上报
        return;
      }
      await writeState({ ...state, lastBatch: { id, at: state.lastBatch?.at ?? null, op, results, counts } });
    });
    if (mismatch) return { ok: false, error: 'batch id mismatch（已有更新的批量记录，忽略本次上报）' };
    return { ok: true, id, op, count: results.length };
  }

  /**
   * 原地升级（自愈式）：直接 `pnpm add 包@版本 --save-exact`，不卸载、不碰 bundles。
   *
   * 为什么不用宿主 installBundle/updateBundle：installBundle 对已装包抛 already-installed；
   * updateBundle 在 HMR 下先 removeBundle → 对 patch insert 的双登记插件恒 bundle-in-use。
   * 二者都会失败并留下「依赖在、已停用」的半卸载坏态。原地 pnpm add 只改版本，最稳。
   *
   * 失败自动回滚 package.json + pnpm-lock.yaml（并重试一次），保证不残留坏态；
   * 用户只需看到最终成功 / 失败，内部重试与回滚静默进行。
   */
  async updateBundleInPlace(input) {
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    const rawSpec = typeof input?.spec === 'string' ? input.spec.trim() : '';
    if (!name || name === 'dsh' || isOfficial(name)) return { ok: false, code: 'not-updatable' };
    if (!rawSpec || rawSpec.startsWith('-')) return { ok: false, code: 'bad-spec' };
    const dir = serviceBridge?.profile?.dir;
    if (!dir) return { ok: false, code: 'no-profile' };
    const pkg = await readJsonSafe(join(dir, 'package.json'));
    const deps = pkg?.dependencies ?? {};
    // 只允许升级已声明的依赖，杜绝借更新通道装新包
    if (!Object.hasOwn(deps, name)) return { ok: false, code: 'not-installed' };

    // 备份可回滚文件（package.json + lockfile），放不进 manifest 也无妨，仅内部回滚用
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const backupDir = join(backupsRootOf(), `${ts}-inplace`);
    const backups = [];
    try {
      await mkdir(backupDir, { recursive: true });
      for (const f of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml']) {
        const src = join(dir, f);
        if (existsSync(src)) {
          const dest = join(backupDir, f);
          await copyFile(src, dest);
          backups.push({ src, dest });
        }
      }
    } catch { /* 备份失败时仍尝试，但回滚可能不完整 */ }
    const restore = async () => {
      for (const b of backups) {
        try { await copyFile(b.dest, b.src); } catch { /* ignore */ }
      }
    };
    const runOnce = async (requestId) => {
      if (pluginManagerRef && typeof pluginManagerRef.runPnpm === 'function') {
        return await pluginManagerRef.runPnpm(['add', rawSpec, '--save-exact'], undefined, requestId);
      }
      return await spawnPnpmAdd(rawSpec, dir);
    };
    const isOk = (r) => r && r.exitCode === 0 && r.timedOut !== true;
    const finishOk = async (r) => {
      const meta = await readJsonSafe(join(dir, 'node_modules', ...name.split('/'), 'package.json'));
      const installed = typeof meta?.version === 'string' ? meta.version : null;
      await recordUpdate(name, installed); // ② 时间台账：更新落账（失败不影响升级结果）
      console.log(`[dsh-plugin-keeper] inplace update ok: ${name} ${deps[name]} -> ${installed ?? rawSpec}${r?.__viaDirect ? ' (直连兜底)' : ''}`);
      return { ok: true, status: 'restart', name, to: installed, spec: rawSpec, viaDirect: r?.__viaDirect === true };
    };

    let last = null;
    let bothFailed = false;
    // 尝试 1：按当前（代理）策略跑
    try {
      const r = await runOnce(randomBytes(8).toString('hex'));
      if (isOk(r)) return await finishOk(r);
      last = r;
    } catch (e) {
      last = { error: String(e?.message ?? e) };
    }

    // 连接/代理类失败 → 摘代理直连兜底重试一次（面板代理坏了也能更新）
    if (isConnectFailure(last)) {
      const effective = await effectiveProxyUrl();
      if (effective) {
        await restore();
        console.log(`[dsh-plugin-keeper] update ${name} 代理失败，摘代理直连兜底重试`);
        try {
          const r2 = await withDirectProxyRelease(() => runOnce(randomBytes(8).toString('hex')));
          if (isOk(r2)) return await finishOk({ ...r2, __viaDirect: true });
          last = r2; bothFailed = true;
        } catch (e) {
          last = { error: String(e?.message ?? e) }; bothFailed = true;
        }
      }
    }

    // 非连接类失败：原自愈再试一次（仍按代理策略）
    if (!bothFailed) {
      await restore();
      try {
        const r3 = await runOnce(randomBytes(8).toString('hex'));
        if (isOk(r3)) return await finishOk(r3);
        last = r3;
      } catch (e) {
        last = { error: String(e?.message ?? e) };
      }
    }

    await restore();
    const code = bothFailed ? 'unreachable' : classifyPnpmFailure(last);
    console.log(`[dsh-plugin-keeper] inplace update failed: ${name} code=${code} out=${String(last?.output ?? last?.error ?? '').slice(0, 400)}`);
    return { ok: false, code, name };
  }
}

markRemoteMethods(PluginKeeperService.prototype, [
  'snapshot',
  'checkUpdates',
  'checkGroup',
  'fetchReleaseNotes',
  'getSettings',
  'saveSettings',
  'setIgnoredUpdates',
  'installEnqueue',
  'installQueueState',
  'installQueueCancel',
  'installQueueRemove',
  'installQueueRetry',
  'normalizeGithubSpec',
  'normalizeLocalSpec',
  'testProxy',
  'prepareBatch',
  'updateBundleInPlace',
  'restoreBatch',
  'reportBatch',
  'planExport',
  'exportPlugins',
  'planImport',
  'executeImport',
]);

export const inject = ['profileContext'];

/**
 * 导出包下载路由（前缀）：/plugin-keeper/api/exports/<id>
 *
 * 为什么要走 HTTP 而不是 RPC：导出包可达几十 MB，base64 塞进 JSON 信封不现实。
 * 宿主 webserver 没有静态目录挂载（实测），所以注册一条 loopback 路由是现成唯一通道
 * （与 dsh-settings-arranger / dsh-railist / dsh-webseek 同款）。
 *
 * 围栏：peer 地址 + Host 头都必须是 loopback —— 这一对组合才挡得住 DNS rebinding。
 */
export const EXPORT_ROUTE_PREFIX = '/plugin-keeper/api/exports';

/** 导入上传路由（exact）：POST 导出包字节，返回批次 id。 */
export const IMPORT_UPLOAD_PATH = '/plugin-keeper/api/imports/upload';

const LOOPBACK_ADDRESSES = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
const LOOPBACK_HOSTNAMES = ['127.0.0.1', 'localhost', '::1'];

/** 请求是否来自 loopback（peer + Host 双重判定）。 */
export function isLoopbackRequest(req) {
  const address = req?.socket?.remoteAddress;
  if (typeof address !== 'string' || !LOOPBACK_ADDRESSES.includes(address)) return false;
  const host = req?.headers?.host;
  if (typeof host !== 'string') return false;
  return LOOPBACK_HOSTNAMES.includes(hostnameOf(host));
}

/** Host 头里的主机名（`host`、`host:port`、`[::1]`、`[::1]:port`）。 */
function hostnameOf(host) {
  const authority = host.trim().toLowerCase();
  if (authority.startsWith('[')) {
    const end = authority.indexOf(']');
    return end === -1 ? '' : authority.slice(1, end);
  }
  const first = authority.indexOf(':');
  if (first === -1) return authority;
  return first === authority.lastIndexOf(':') ? authority.slice(0, first) : authority;
}

/** 导出产物目录（相对 $DSH_HOME）。 */
function exportsRootOf() {
  const home = serviceBridge?.profile?.home
    || process.env.DSH_HOME
    || join(homedir(), '.dsh');
  return join(home, EXPORT_DIR_NAME);
}

/**
 * 下载路由的 handler。
 *
 * 路径形如 /plugin-keeper/api/exports/<文件名>；文件名必须匹配安全字符集，
 * 且必须落在导出产物目录内（防路径穿越）。
 */
export function createExportDownloadHandler() {
  return async function handle(req, res) {
    if (!isLoopbackRequest(req)) {
      res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
      res.end(`${JSON.stringify({ ok: false, error: 'refused: loopback-only' })}\n`);
      return;
    }
    const method = (req.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'content-type': 'application/json; charset=utf-8' });
      res.end(`${JSON.stringify({ ok: false, error: `${method} not allowed` })}\n`);
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    // 归一化重复斜杠（`//x` 会被 URL 解析成 protocol-relative，pathname 丢掉首段）
    let pathname = url.pathname.replace(/\/{2,}/g, '/');
    if (pathname.startsWith(EXPORT_ROUTE_PREFIX)) {
      pathname = pathname.slice(EXPORT_ROUTE_PREFIX.length);
      if (!pathname.startsWith('/')) pathname = `/${pathname}`;
    }
    const filename = decodeURIComponent(pathname.replace(/^\/+/, ''));
    if (!/^[A-Za-z0-9._-]+\.zip$/.test(filename)) {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      res.end(`${JSON.stringify({ ok: false, error: 'invalid export filename' })}\n`);
      return;
    }
    const root = exportsRootOf();
    const path = join(root, filename);
    // 双保险：文件名已白名单，这里再确认解析结果仍在导出目录内
    // 注意用 path.sep 而非硬编码 '/'：join() 在 Windows 产出反斜杠，写死 '/' 会误判越界（issue #1）
    if (path !== root && !path.startsWith(root + sep)) {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      res.end(`${JSON.stringify({ ok: false, error: 'path escapes export root' })}\n`);
      return;
    }
    let data;
    try {
      data = await readFile(path);
    } catch {
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
      res.end(`${JSON.stringify({ ok: false, error: 'export not found' })}\n`);
      return;
    }
    res.writeHead(200, {
      'content-type': 'application/zip',
      'content-length': data.byteLength,
      'content-disposition': `attachment; filename="${filename}"`,
      'cache-control': 'no-store',
    });
    if (method === 'HEAD') { res.end(); return; }
    res.end(data);
  };
}

/**
 * 导入上传路由的 handler：POST 原始 zip 字节 → 暂存 → 返回批次 id。
 *
 * 围栏与下载路由同款（peer + Host 都必须 loopback）。体积上限 MAX_IMPORT_BYTES，
 * 超限直接拒绝（不把超大 body 收进内存）。
 */
export function createImportUploadHandler() {
  return async function handle(req, res) {
    if (!isLoopbackRequest(req)) {
      res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
      res.end(`${JSON.stringify({ ok: false, error: 'refused: loopback-only' })}\n`);
      return;
    }
    const method = (req.method ?? 'POST').toUpperCase();
    if (method !== 'POST') {
      res.writeHead(405, { 'content-type': 'application/json; charset=utf-8' });
      res.end(`${JSON.stringify({ ok: false, error: `${method} not allowed` })}\n`);
      return;
    }
    const chunks = [];
    let size = 0;
    let aborted = false;
    await new Promise((resolve) => {
      req.on('data', (chunk) => {
        if (aborted) return;
        size += chunk.length;
        if (size > MAX_IMPORT_BYTES) {
          // 立刻拒绝：继续收会把内存吃满
          aborted = true;
          resolve();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve());
      req.on('error', () => resolve());
    });
    if (aborted) {
      res.writeHead(413, { 'content-type': 'application/json; charset=utf-8' });
      res.end(`${JSON.stringify({ ok: false, error: `导入包超过体积上限（${MAX_IMPORT_BYTES} 字节）` })}\n`);
      return;
    }
    const home = serviceBridge?.profile?.home
      || process.env.DSH_HOME
      || join(homedir(), '.dsh');
    const id = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}`;
    const dir = join(home, IMPORT_DIR_NAME, id);
    try {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'package.zip'), Buffer.concat(chunks));
    } catch (e) {
      res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
      res.end(`${JSON.stringify({ ok: false, error: String(e?.message ?? e) })}\n`);
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(`${JSON.stringify({ ok: true, id, sizeBytes: size })}\n`);
  };
}

export function apply(ctx) {
  const profile = ctx.profileContext ?? null;
  serviceBridge = { profile };
  // 启动按落盘设置恢复代理；pluginManager 挂载后校验 profile 是否同源，
  // 并取宿主真实的 pnpmCommand（CLI 启动时 profile.packageManager 可能不存在）。
  void applyProxyPolicy();
  ctx.inject(['pluginManager'], (pmCtx) => {
    const pm = pmCtx.reflect.get('pluginManager');
    pluginManagerRef = pm;
    setPnpmCommand(pm?.pnpmCommand);
    setContextVerified(Boolean(pm) && pm.profile === profile);
    // 宿主默认只给 GitHub 仓库预检 5s（githubConnectionTimeoutMs）。经代理的
    // git ls-remote 实测 10~25s，5s 必然超时并把安装判成 spec-host 失败。
    // 放宽到 30s：只影响这个实例预检的上限，不改 pnpm 下载/构建时限。
    const beforeTimeout = pm?.githubConnectionTimeoutMs;
    if (typeof beforeTimeout === 'number' && beforeTimeout < 30000) {
      pm.githubConnectionTimeoutMs = 30000;
    }
    // 启动期一次性日志：可从 dsh web 输出确认引用校验、注入通道与预检时限
    console.log(`[dsh-plugin-keeper] proxy injection ready: context=${pm?.profile === profile ? 'same-ref' : 'MISMATCH'} pnpmCommand=${pm?.pnpmCommand ?? 'default'} githubCheckTimeout=${beforeTimeout}->${pm?.githubConnectionTimeoutMs ?? 'default'}`);
    void applyProxyPolicy();
  });
  ctx.effect(() => ctx.plugin(PluginKeeperService), 'dsh-plugin-keeper rpc service');
  ctx.effect(() => () => {
    releaseInstallProxy(profile);
    serviceBridge = null;
  }, 'dsh-plugin-keeper bridge cleanup');

  // 导出包下载 / 导入上传路由：webServer 是可选服务（无 web 端部署也要能装上本插件），
  // 因此放在 ctx.inject(['webServer']) 里，服务未就绪时静默跳过。
  ctx.inject(['webServer'], (webCtx) => {
    const webServer = webCtx.reflect.get('webServer');
    webCtx.effect(
      () => webServer.register({
        kind: 'prefix',
        path: EXPORT_ROUTE_PREFIX,
        handler: createExportDownloadHandler(),
      }),
      'dsh-plugin-keeper: export download route',
    );
    webCtx.effect(
      () => webServer.register({
        kind: 'exact',
        path: IMPORT_UPLOAD_PATH,
        handler: createImportUploadHandler(),
      }),
      'dsh-plugin-keeper: import upload route',
    );
  });
}
