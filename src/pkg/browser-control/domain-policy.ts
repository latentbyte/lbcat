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
