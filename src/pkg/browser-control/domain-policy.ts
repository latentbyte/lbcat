import { extractUrlPatterns, RuleType } from "@App/pkg/utils/url_matcher";

// 代理域名规则：在用户真实配置文件里限制代理能访问的站点（邮箱、银行、生产控制台等）
export const DOMAIN_RULES_KEY = "browserControl.domainRules";

export type DomainRulesMode = "blocklist" | "allowlist";
// rules 按用户输入逐行保存（含注释与空行），选项页原样回显
export type DomainRules = { mode: DomainRulesMode; rules: string[] };
export type DomainPattern = { source: string; host: string; wildcard: boolean; port?: string };
export type DomainRuleLine = { pattern: DomainPattern } | { error: string } | null;
export type DomainCheck = { allowed: boolean; host: string; rule?: string };

export const DEFAULT_DOMAIN_RULES: DomainRules = { mode: "blocklist", rules: [] };

const HOST_RE = /^(?=.{1,253}$)([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?)(\.[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?)*$/;
const DEFAULT_PORTS: Record<string, string> = { "http:": "80", "https:": "443" };

const IPV6_RE = /^\[[0-9a-f:.]+\]$/;

// 浏览器把 example.com. 当作 example.com 加载（同一站点、同一 Cookie），比较前去掉末尾的点
function canonicalHost(hostname: string): string {
  return hostname.replace(/\.+$/, "");
}

function normalizeHost(host: string): string | null {
  if (!host || /[@\s\\]/.test(host)) return null;
  try {
    // 交给 URL 解析统一小写与 IDN（punycode），再限制为普通主机名、IPv4 或 [IPv6]
    const parsed = canonicalHost(new URL(`http://${host}/`).hostname);
    return HOST_RE.test(parsed) || IPV6_RE.test(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// 解析一行规则：空行与 # 注释返回 null；支持 example.com、*.example.com、localhost:3000，
// 粘贴的完整网址只取主机部分
export function parseDomainRule(line: string): DomainRuleLine {
  const source = line.trim();
  if (!source || source.startsWith("#")) return null;
  let value = source.toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  value = value.split(/[/?#]/, 1)[0];
  const wildcard = value.startsWith("*.");
  if (wildcard) value = value.slice(2);
  let port: string | undefined;
  const portMatch = /:(\d{1,5})$/.exec(value);
  if (portMatch) {
    if (Number(portMatch[1]) < 1 || Number(portMatch[1]) > 65535) return { error: `invalid port in "${source}"` };
    port = String(Number(portMatch[1]));
    value = value.slice(0, portMatch.index);
  }
  if (value.includes("*")) return { error: `"*" is only allowed as a leading "*." in "${source}"` };
  // 去掉端口后仍有冒号只能是完整的 [IPv6]；否则 fe80::1 会被拆成主机 fe80 加端口 1
  if (value.includes(":") && !(value.startsWith("[") && value.endsWith("]")))
    return { error: `"${source}" is not a host name` };
  const host = normalizeHost(value);
  if (!host) return { error: `"${source}" is not a host name` };
  return { pattern: { source, host, wildcard, ...(port ? { port } : {}) } };
}

export function parseDomainRules(rules: string[]): { patterns: DomainPattern[]; invalid: string[] } {
  const patterns: DomainPattern[] = [];
  const invalid: string[] = [];
  for (const line of rules) {
    const parsed = parseDomainRule(line);
    if (!parsed) continue;
    if ("error" in parsed) invalid.push(line.trim());
    else patterns.push(parsed.pattern);
  }
  return { patterns, invalid };
}

// *.example.com 同时匹配 example.com 本身：拦截名单写通配时漏掉主域名更危险
function matches(pattern: DomainPattern, host: string, port: string): boolean {
  if (pattern.port && pattern.port !== port) return false;
  if (host === pattern.host) return true;
  return pattern.wildcard && host.endsWith(`.${pattern.host}`);
}

// 只管 http(s)；about:blank、扩展页、file: 等不受限制。允许名单为空时拦截所有网站，
// 拦截名单为空时全部放行
export function checkUrl(url: string, settings: DomainRules): DomainCheck {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { allowed: true, host: "" };
  }
  if (!DEFAULT_PORTS[parsed.protocol]) return { allowed: true, host: "" };
  const host = canonicalHost(parsed.hostname);
  const port = parsed.port || DEFAULT_PORTS[parsed.protocol];
  const hit = parseDomainRules(settings.rules).patterns.find((pattern) => matches(pattern, host, port));
  if (settings.mode === "allowlist") return hit ? { allowed: true, host, rule: hit.source } : { allowed: false, host };
  return hit ? { allowed: false, host, rule: hit.source } : { allowed: true, host };
}

// 脚本可触达的主机：all 为所有站点；wildcard 为该主机及其子域
type ScriptHost = { source: string; all: true } | { source: string; all: false; host: string; wildcard: boolean };
export type ScriptHostCheck = { allowed: true } | { allowed: false; source: string; host: string; rule?: string };

const WEB_SCHEMES = new Set(["http", "https", "*"]);

// match 的主机：空串为所有主机，前导点为通配域名；无法识别的主机按所有站点处理
function matchHost(source: string, scheme: string, host: string): ScriptHost | null {
  if (!WEB_SCHEMES.has(scheme)) return null;
  if (!host) return { source, all: true };
  const wildcard = host.startsWith(".");
  const normalized = normalizeHost(wildcard ? host.slice(1) : host);
  return normalized ? { source, all: false, host: normalized, wildcard } : { source, all: true };
}

// glob 的 * 与 ? 可跨越 /，只有「scheme://主机/」整段是字面量时才能确定主机；字面量的非网页协议匹配不到网页
function globHost(source: string, glob: string): ScriptHost | null {
  const literal = /^([a-z][a-z0-9+.-]*):\/\/([^/*?]*)\//i.exec(glob);
  if (!literal) return { source, all: true };
  const scheme = literal[1].toLowerCase();
  if (scheme !== "http" && scheme !== "https") return null;
  const host = normalizeHost(literal[2].replace(/:\d*$/, ""));
  return host ? { source, all: false, host, wildcard: false } : { source, all: true };
}

export type ScriptHostMeta = { match?: string[]; include?: string[]; connect?: string[] };

function pageHost(tag: "match" | "include", value: string): ScriptHost | null {
  const source = `@${tag} ${value}`;
  const [entry] = extractUrlPatterns([source]);
  if (!entry) return null;
  if (entry.ruleType === RuleType.MATCH_INCLUDE) {
    const [scheme, host] = entry.ruleContent as string[];
    return matchHost(source, scheme, host);
  }
  if (entry.ruleType === RuleType.GLOB_INCLUDE) return globHost(source, entry.patternString);
  return { source, all: true };
}

// 与 getConnectMatched 一致：* 放行所有；self 放行脚本所在页面及其子域；其余值按后缀匹配，放行该主机及其子域。
// 空值能匹配末尾带点的任意主机，无法解析的值也按所有站点处理，宁可多拦。
// 非网页（如 file:）的页面主机为空，self 在那里同样匹配末尾带点的任意主机
function connectHosts(value: string, pages: Array<ScriptHost | null>): ScriptHost[] {
  const source = `@connect ${value}`;
  const connect = value.trim().toLowerCase();
  if (connect === "self")
    return pages.map((page) =>
      !page || page.all ? { source, all: true } : { source, all: false, host: page.host, wildcard: true }
    );
  const host = connect === "*" ? null : normalizeHost(connect);
  return [host ? { source, all: false, host, wildcard: true } : { source, all: true }];
}

// @exclude 不缩小范围：只按包含规则判断，宁可多拦
function scriptHosts(meta: ScriptHostMeta): ScriptHost[] {
  const pages = [
    ...(meta.match ?? []).map((value) => pageHost("match", value)),
    ...(meta.include ?? []).map((value) => pageHost("include", value)),
  ];
  return [
    ...pages.filter((host): host is ScriptHost => host !== null),
    ...(meta.connect ?? []).flatMap((value) => connectHosts(value, pages)),
  ];
}

const within = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

// match 与 @connect 不限端口，因此拦截规则的端口不缩小重叠范围
function overlaps(target: ScriptHost, rule: DomainPattern): boolean {
  if (target.all) return true;
  if (rule.wildcard && within(target.host, rule.host)) return true;
  if (target.wildcard) return within(rule.host, target.host);
  return target.host === rule.host;
}

// 允许名单规则须覆盖脚本可触达的全部主机；带端口的规则覆盖不了不限端口的匹配
function covers(rule: DomainPattern, target: ScriptHost): boolean {
  if (target.all || rule.port) return false;
  if (target.wildcard) return rule.wildcard && within(target.host, rule.host);
  return rule.wildcard ? within(target.host, rule.host) : target.host === rule.host;
}

function describeHost(target: ScriptHost): string {
  if (target.all) return "every site";
  return target.wildcard ? `*.${target.host}` : target.host;
}

// 安装或启用脚本前检查 @match/@include/@connect 能触达的主机：脚本以用户身份在页面运行，
// 不能借此绕过域名规则读取被拦截的站点
export function checkScriptHosts(meta: ScriptHostMeta, settings: DomainRules): ScriptHostCheck {
  const rules = parseDomainRules(settings.rules).patterns;
  for (const target of scriptHosts(meta)) {
    if (settings.mode === "allowlist") {
      if (!rules.some((rule) => covers(rule, target)))
        return { allowed: false, source: target.source, host: describeHost(target) };
      continue;
    }
    const hit = rules.find((rule) => overlaps(target, rule));
    if (hit) return { allowed: false, source: target.source, host: describeHost(target), rule: hit.source };
  }
  return { allowed: true };
}

export function sanitizeDomainRules(value: unknown): DomainRules {
  if (!value || typeof value !== "object") return { ...DEFAULT_DOMAIN_RULES, rules: [] };
  const raw = value as Record<string, unknown>;
  const mode: DomainRulesMode = raw.mode === "allowlist" ? "allowlist" : "blocklist";
  const rules = Array.isArray(raw.rules) ? raw.rules.filter((line): line is string => typeof line === "string") : [];
  return { mode, rules };
}

// 每条命令都重新读取，选项页保存后下一条命令立即生效
export async function loadDomainRules(): Promise<DomainRules> {
  const stored = await chrome.storage.local.get(DOMAIN_RULES_KEY);
  return sanitizeDomainRules(stored[DOMAIN_RULES_KEY]);
}

export async function saveDomainRules(settings: DomainRules): Promise<void> {
  await chrome.storage.local.set({ [DOMAIN_RULES_KEY]: sanitizeDomainRules(settings) });
}

// 按标签记录的放行与最近一次拦截，存在 session 存储：浏览器重启或标签关闭后失效
// grants：本标签内一直放行的主机；once：下一条命令放行一次的主机
// session 存储对内容脚本开放（runtime.ts setAccessLevel），与 local 里的域名规则一样不防扩展自身的内容脚本；
// 授予放行的入口只能接受扩展页面发来的请求
export type DomainBlock = { host: string; at: number };
type DomainTabState = { grants: string[]; once: string[]; lastBlock?: DomainBlock };

const DOMAIN_TAB_KEY_PREFIX = "browserControl.domainTab.";
const tabKey = (tabId: number) => `${DOMAIN_TAB_KEY_PREFIX}${tabId}`;

async function readTabState(tabId: number): Promise<DomainTabState> {
  const stored = (await chrome.storage.session.get(tabKey(tabId)))[tabKey(tabId)] as
    | Partial<DomainTabState>
    | undefined;
  return {
    grants: stored?.grants ?? [],
    once: stored?.once ?? [],
    ...(stored?.lastBlock ? { lastBlock: stored.lastBlock } : {}),
  };
}

// 同一服务进程内串行修改，避免并发命令读改写互相覆盖
let tabStateQueue: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const run = tabStateQueue.then(task);
  tabStateQueue = run.catch(() => undefined);
  return run;
}

function updateTabState<T>(tabId: number, update: (state: DomainTabState) => T): Promise<T> {
  return serial(async () => {
    const state = await readTabState(tabId);
    const before = JSON.stringify(state);
    const result = update(state);
    if (JSON.stringify(state) !== before) await chrome.storage.session.set({ [tabKey(tabId)]: state });
    return result;
  });
}

function addHost(list: string[], host: string) {
  if (!list.includes(host)) list.push(host);
}

// 放行一次：同一标签下一条命令访问该主机时消耗
export function allowOnce(tabId: number, host: string): Promise<void> {
  return updateTabState(tabId, (state) => {
    addHost(state.once, host);
    if (state.lastBlock?.host === host) delete state.lastBlock;
  });
}

// 本标签放行：标签关闭前一直有效
export function grantTab(tabId: number, host: string): Promise<void> {
  return updateTabState(tabId, (state) => {
    addHost(state.grants, host);
    if (state.lastBlock?.host === host) delete state.lastBlock;
  });
}

export function recordBlock(tabId: number, host: string): Promise<void> {
  return updateTabState(tabId, (state) => {
    state.lastBlock = { host, at: Date.now() };
  });
}

export async function lastBlock(tabId: number): Promise<DomainBlock | undefined> {
  return (await readTabState(tabId)).lastBlock;
}

// 被拦截的主机能否放行：本标签放行直接通过；放行一次通过后即删除
export function consumeAllowance(tabId: number, host: string): Promise<boolean> {
  return updateTabState(tabId, (state) => {
    if (state.grants.includes(host)) return true;
    const index = state.once.indexOf(host);
    if (index < 0) return false;
    state.once.splice(index, 1);
    return true;
  });
}

// 本标签是否一直放行该主机；不消耗放行一次
export async function hasTabGrant(tabId: number, host: string): Promise<boolean> {
  return (await readTabState(tabId)).grants.includes(host);
}

export function forgetDomainTab(tabId: number): Promise<void> {
  return serial(() => chrome.storage.session.remove(tabKey(tabId)));
}
