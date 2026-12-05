import { Button, Card, Select, Space, Typography } from "@arco-design/web-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AgentSessionView, TabAccessView, TabGrant } from "@App/pkg/browser-control/agent-window";
import type { DomainBlock } from "@App/pkg/browser-control/domain-policy";
import { resolveBrowserControlIdentity } from "@App/pkg/browser-control/identity";
import { agentTabHandoff, grantForHandoff } from "@App/pkg/browser-control/tab-handoff";
import { presentIndicator } from "@App/pkg/browser-control/tab-indicator";
import {
  AGENT_TAB_ACCESS_MESSAGE,
  type TabAccessAction,
  type TabAccessResponse,
} from "@App/pkg/browser-control/tab-access-message";
import { getCurrentTab } from "@App/pkg/utils/utils";

type TabAccessResult = Extract<TabAccessResponse, { ok: true }>;

function sendTabAccess(body: TabAccessAction): Promise<TabAccessResult> {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type: AGENT_TAB_ACCESS_MESSAGE, ...body }, (response: TabAccessResponse) => {
      const lastError = chrome.runtime.lastError;
      if (lastError) return reject(new Error(lastError.message));
      if (!response.ok) return reject(new Error(response.error));
      resolve(response);
    });
  });
}

async function requestHandoff(tabId: number): Promise<TabAccessResult & { sessionId: string }> {
  const response = await sendTabAccess({ action: "handoff", tabId });
  if (!response.sessionId) throw new Error("Handoff returned no session");
  return { ...response, sessionId: response.sessionId };
}

function sessionName(session: AgentSessionView): string {
  return presentIndicator({ kind: "owned", ...session }).label;
}

function grantValue(grant: TabGrant | undefined): string {
  if (!grant) return "default";
  return grant.mode === "session" ? `session:${grant.sessionId}` : grant.mode;
}

function grantFromValue(value: string): TabGrant | undefined {
  if (value === "off" || value === "all") return { mode: value };
  if (value.startsWith("session:")) return { mode: "session", sessionId: value.slice("session:".length) };
  return undefined;
}

function AgentAccessCard() {
  const { t } = useTranslation();
  const [view, setView] = useState<TabAccessView>();
  const [domainBlock, setDomainBlock] = useState<DomainBlock>();
  const [error, setError] = useState("");
  const [tab, setTab] = useState<chrome.tabs.Tab>();
  const [browserName, setBrowserName] = useState("");
  const [copied, setCopied] = useState(false);

  const run = useCallback((body: TabAccessAction) => {
    sendTabAccess(body).then(
      (response) => {
        setView(response.data);
        setDomainBlock(response.domainBlock);
        setError("");
      },
      (err: Error) => setError(err.message)
    );
  }, []);

  useEffect(() => {
    void getCurrentTab().then((tab) => {
      if (tab?.id === undefined) return;
      setTab(tab);
      run({ action: "get", tabId: tab.id });
    });
    void resolveBrowserControlIdentity().then((identity) => setBrowserName(identity.browserName));
  }, [run]);

  if (!view) return null;
  const { tabId, owner } = view;
  const ownerStyle = owner ? presentIndicator({ kind: "owned", ...owner }) : undefined;
  const handoffGrant = grantForHandoff(view);

  // 后台补上授权并准备好任务，再把说明写入剪贴板
  const copyForAgent = () => {
    setCopied(false);
    requestHandoff(tabId)
      .then(({ data, sessionId, domainBlock }) => {
        setView(data);
        setDomainBlock(domainBlock);
        return navigator.clipboard.writeText(
          agentTabHandoff({ browserName, sessionId, tabId, title: tab?.title, url: tab?.url })
        );
      })
      .then(
        () => {
          setCopied(true);
          setError("");
        },
        (err: Error) => setError(err.message)
      );
  };

  return (
    <Card
      size="small"
      title={t("browser_control.access.title")}
      style={{ marginBottom: 8 }}
      bodyStyle={{ display: "flex", flexDirection: "column", gap: 6 }}
    >
      {owner && ownerStyle ? (
        <Space size="mini" wrap>
          <span
            style={{ display: "inline-block", width: 8, height: 8, borderRadius: 4, background: ownerStyle.color }}
          />
          <Typography.Text style={{ fontSize: 12 }}>
            {owner.paused ? t("browser_control.access.paused", { label: ownerStyle.label }) : ownerStyle.label}
          </Typography.Text>
          <Button
            size="mini"
            onClick={() => run({ action: owner.paused ? "resume" : "pause", tabId, sessionId: owner.sessionId })}
          >
            {owner.paused ? t("browser_control.access.resume") : t("browser_control.access.pause")}
          </Button>
          <Button size="mini" onClick={() => run({ action: "release", tabId })}>
            {t("browser_control.access.release_tab")}
          </Button>
          <Button size="mini" status="danger" onClick={() => run({ action: "end", tabId, sessionId: owner.sessionId })}>
            {t("browser_control.access.end_session")}
          </Button>
        </Space>
      ) : (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t("browser_control.access.no_agent")}
        </Typography.Text>
      )}
      {domainBlock && (
        <Space size="mini" wrap>
          <Typography.Text type="warning" style={{ fontSize: 12 }}>
            {t("browser_control.access.domain_blocked", { host: domainBlock.host })}
          </Typography.Text>
          <Button size="mini" onClick={() => run({ action: "domainAllowOnce", tabId, at: domainBlock.at })}>
            {t("browser_control.access.allow_once")}
          </Button>
          <Button size="mini" type="primary" onClick={() => run({ action: "domainGrant", tabId, at: domainBlock.at })}>
            {t("browser_control.access.grant_tab")}
          </Button>
        </Space>
      )}
      <Select
        size="mini"
        value={grantValue(view.grant)}
        onChange={(value: string) => run({ action: "grant", tabId, grant: grantFromValue(value) })}
      >
        <Select.Option value="default">
          {view.inAgentWindow
            ? t("browser_control.access.default_agent_window")
            : t("browser_control.access.default_no_access")}
        </Select.Option>
        <Select.Option value="off">{t("browser_control.access.off")}</Select.Option>
        <Select.Option value="all">{t("browser_control.access.allow_all")}</Select.Option>
        {view.sessions.map((session) => (
          <Select.Option key={session.sessionId} value={`session:${session.sessionId}`}>
            {t("browser_control.access.only_session", { name: sessionName(session) })}
          </Select.Option>
        ))}
      </Select>
      <Space size="mini">
        <Button size="mini" type="primary" disabled={!browserName} onClick={copyForAgent}>
          {handoffGrant ? t("browser_control.access.allow_and_copy") : t("browser_control.access.copy")}
        </Button>
        {copied && (
          <Typography.Text type="success" style={{ fontSize: 12 }}>
            {t("browser_control.access.copied")}
          </Typography.Text>
        )}
      </Space>
      {error && (
        <Typography.Text type="error" style={{ fontSize: 12 }}>
          {error}
        </Typography.Text>
      )}
    </Card>
  );
}

export default AgentAccessCard;
