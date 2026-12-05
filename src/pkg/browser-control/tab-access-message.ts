import type { AgentNote } from "./agent-notes";
import type { TabAccessView, TabGrant } from "./agent-window";
import type { DomainBlock } from "./domain-policy";

// 弹出页与后台之间的标签访问控制消息；页面内覆盖层只能发送 STOP_TAB 与引导事件
export const AGENT_TAB_ACCESS_MESSAGE = "browserControl.TAB_ACCESS";
export const AGENT_STOP_TAB_MESSAGE = "browserControl.STOP_TAB";
// 引导卡片回传人工响应，只影响所在标签当前步骤
export const AGENT_GUIDE_MESSAGE = "browserControl.GUIDE_EVENT";

export type TabAccessAction =
  | { action: "get"; tabId: number }
  | { action: "grant"; tabId: number; grant?: TabGrant }
  | { action: "release" | "handoff"; tabId: number }
  // 只放行该标签最近一次被域名规则拦截的主机，主机不由消息指定；at 为弹出页显示的拦截时间，记录已更新时不放行
  | { action: "domainAllowOnce" | "domainGrant"; tabId: number; at: number }
  | { action: "pause" | "resume" | "end"; tabId: number; sessionId: string };

export type TabAccessRequest = { type: typeof AGENT_TAB_ACCESS_MESSAGE } & TabAccessAction;

// sessionId 仅在 handoff 时返回：可直接交给代理使用的任务；domainBlock 为该标签尚未处理的域名拦截
export type TabAccessResponse =
  | { ok: true; data: TabAccessView; sessionId?: string; domainBlock?: DomainBlock }
  | { ok: false; error: string };

// 弹出页处理代理便签；只接受扩展页面发送
export const AGENT_NOTES_MESSAGE = "browserControl.NOTES";

export type NotesAction =
  | { action: "list"; url: string }
  | { action: "acknowledge" | "resolve" | "remove"; url: string; id: string }
  | { action: "reply"; url: string; id: string; text: string };

export type NotesRequest = { type: typeof AGENT_NOTES_MESSAGE } & NotesAction;

export type NotesResponse = { ok: true; data: AgentNote[] } | { ok: false; error: string };
