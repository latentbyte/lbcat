import { Button, Space, Typography } from "@arco-design/web-react";
import { IconClose } from "@arco-design/web-react/icon";
import { useContext, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ProductTipPage } from "@App/app/const";
import { AppContext } from "@App/pages/store/AppContext";

export const TIP_STATE_KEY = "browserControl.tip";

// days the host was seen connected (local dates, at most two kept) and whether the tip was used or dismissed
export type TipState = { connectedDays: string[]; done: boolean };

const TIP_DAYS = 2;

export function localDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function withConnectedDay(state: TipState, day: string): TipState {
  if (state.connectedDays.includes(day) || state.connectedDays.length >= TIP_DAYS) return state;
  return { ...state, connectedDays: [...state.connectedDays, day] };
}

export function tipVisible(state: TipState): boolean {
  return !state.done && state.connectedDays.length >= TIP_DAYS;
}

function sanitizeTipState(value: unknown): TipState {
  const raw = (value ?? {}) as Partial<TipState>;
  const days = Array.isArray(raw.connectedDays) ? raw.connectedDays.filter((d) => typeof d === "string") : [];
  return { connectedDays: days.slice(0, TIP_DAYS), done: raw.done === true };
}

async function loadTipState(): Promise<TipState> {
  const stored = await chrome.storage.local.get(TIP_STATE_KEY);
  return sanitizeTipState(stored[TIP_STATE_KEY]);
}

async function saveTipState(state: TipState): Promise<void> {
  await chrome.storage.local.set({ [TIP_STATE_KEY]: state });
}

// one-time tip ask, shown once the CLI host has been connected on two different days; never during the first-run tour
function BrowserControlTip({ connected }: { connected: boolean }) {
  const { t } = useTranslation();
  const guideMode = useContext(AppContext)?.guideMode ?? false;
  const [state, setState] = useState<TipState | null>(null);

  useEffect(() => {
    if (!connected) return;
    let alive = true;
    void (async () => {
      const stored = await loadTipState();
      const next = withConnectedDay(stored, localDay(new Date()));
      if (next !== stored) await saveTipState(next);
      if (alive) setState(next);
    })();
    return () => {
      alive = false;
    };
  }, [connected]);

  if (!connected || guideMode || !state || !tipVisible(state)) return null;

  const finish = () => {
    const next = { ...state, done: true };
    setState(next);
    void saveTipState(next);
  };

  return (
    <Space className="browser-control-tip" align="center">
      <Typography.Text type="secondary">
        {t("browser_control.tip.text")}{" "}
        <a href={ProductTipPage} target="_blank" rel="noreferrer" onClick={finish}>
          {t("browser_control.tip.link")}
        </a>
      </Typography.Text>
      <Button
        size="mini"
        type="text"
        icon={<IconClose />}
        aria-label={t("browser_control.tip.dismiss")}
        onClick={finish}
      />
    </Space>
  );
}

export default BrowserControlTip;
