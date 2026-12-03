import { useCallback, useEffect, useRef, useState } from "react";
import type { NativeMessagingStatusResponse } from "./index";

const HOST_NAME = "com.latentbyte.browser_control";

type StatusMessage = "nativeMessaging.GET_STATUS" | "nativeMessaging.RECONNECT";

function requestStatus(type: StatusMessage): Promise<NativeMessagingStatusResponse> {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type }, (resp: NativeMessagingStatusResponse) => {
      const lastError = chrome.runtime.lastError;
      if (lastError) {
        resolve({ status: "error", hostName: HOST_NAME, lastError: lastError.message });
        return;
      }
      resolve(resp);
    });
  });
}

// pollMs: the popup is short-lived and polls; long-lived pages pass nothing and refresh on demand
export function useNativeMessagingStatus(pollMs?: number) {
  const [status, setStatus] = useState<NativeMessagingStatusResponse>({ status: "connecting", hostName: HOST_NAME });
  const mounted = useRef(true);

  const refresh = useCallback(async () => {
    const value = await requestStatus("nativeMessaging.GET_STATUS");
    if (mounted.current) setStatus(value);
  }, []);

  // the service worker marks a new port connected before a missing or crashing host fails it,
  // so show connecting and let the caller refresh once the attempt settles
  const retry = useCallback(async () => {
    setStatus((prev) => ({ status: "connecting", hostName: prev.hostName }));
    await requestStatus("nativeMessaging.RECONNECT");
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const intervalId = pollMs ? window.setInterval(refresh, pollMs) : undefined;
    return () => {
      mounted.current = false;
      window.clearInterval(intervalId);
    };
  }, [pollMs, refresh]);

  return { status, refresh, retry };
}
