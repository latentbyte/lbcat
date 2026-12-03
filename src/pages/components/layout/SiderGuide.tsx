import React, { useEffect, useImperativeHandle, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Step } from "react-joyride";
import Joyride, { STATUS } from "react-joyride";
import type { Path } from "react-router-dom";
import { useLocation, useNavigate } from "react-router-dom";
import CustomTrans from "../CustomTrans";
import { useAppContext } from "@App/pages/store/AppContext";
import { AgentSetupLinkText } from "../BrowserControlSetupHint";

// each step names the options route its target lives on, so next and back land on the right page
export type GuideStep = Step & { route: string };

// Joyride's own scrolling moves the whole layout, so bring targets below the fold (the Browser Control card) into view here
function scrollToTarget(target: Step["target"] | undefined) {
  if (typeof target === "string" && target !== "body") {
    document.querySelector(target)?.scrollIntoView({ block: "center" });
  }
}

const SiderGuide: React.ForwardRefRenderFunction<{ open: () => void }, object> = (_props, ref) => {
  const { t } = useTranslation();
  const [stepIndex, setStepIndex] = useState(0);
  const [pendingStep, setPendingStep] = useState<number | null>(null);
  const [initRoute, setInitRoute] = useState<Partial<Path>>({ pathname: "/" });
  const [run, setRun] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const { setGuideMode } = useAppContext();
  useImperativeHandle(ref, () => ({
    open: () => {
      setRun(true);
      setGuideMode(true);
    },
  }));
  useEffect(() => {
    // 首次使用时，打开引导
    if (localStorage.getItem("firstUse") === null) {
      localStorage.setItem("firstUse", "false");
      // 隐身模式不打开引导
      if (!chrome.extension.inIncognitoContext) {
        setRun(true);
        setGuideMode(true);
      }
    }
  }, []);

  const steps: Array<GuideStep> = [
    {
      route: "/",
      title: t("start_guide_title"),
      content: t("start_guide_content"),
      target: "body",
      placement: "center",
    },
    {
      // agent setup comes first: it is why people install LBcat
      route: "/setting",
      title: t("browser_control.title"),
      content: <AgentSetupLinkText text={t("browser_control.guide_content")} />,
      target: ".browser-control-status",
      placement: "top",
    },
    {
      route: "/",
      title: t("installed_scripts"),
      content: t("guide_installed_scripts"),
      target: ".menu-script",
    },
    {
      route: "/",
      content: <CustomTrans i18nKey="guide_script_list_content" />,
      target: "#script-list",
      title: t("guide_script_list_title"),
      placement: "center",
    },
    {
      route: "/",
      target: ".script-sort",
      title: t("guide_script_list_sort_title"),
      content: t("guide_script_list_sort_content"),
    },
    {
      route: "/",
      content: t("guide_script_list_enable_content"),
      target: ".script-enable",
      title: t("guide_script_list_enable_title"),
    },
    {
      route: "/",
      content: t("guide_script_list_apply_to_run_status_content"),
      target: ".apply_to_run_status",
      title: t("guide_script_list_apply_to_run_status_title"),
    },
    {
      route: "/",
      target: ".script-updatetime",
      title: t("guide_script_list_update_title"),
      content: <CustomTrans i18nKey="guide_script_list_update_content" />,
    },
    {
      route: "/",
      target: ".script-action",
      title: t("guide_script_list_action_title"),
      content: <CustomTrans i18nKey="guide_script_list_action_content" />,
    },
    {
      route: "/tools",
      target: ".menu-tools",
      title: t("guide_tools_title"),
      content: t("guide_tools_content"),
      placement: "auto",
    },
    {
      route: "/tools",
      target: ".tools .backup",
      title: t("guide_tools_backup_title"),
      content: t("guide_tools_backup_content"),
    },
    {
      route: "/setting",
      target: ".menu-setting",
      title: t("guide_setting_title"),
      content: t("guide_setting_content"),
      placement: "auto",
    },
    {
      route: "/setting",
      target: ".setting .sync",
      title: t("guide_setting_sync_title"),
      content: t("guide_setting_sync_content"),
    },
  ];

  // Joyride looks for the next target as soon as stepIndex changes, so wait until its route has rendered
  const pending = pendingStep === null ? undefined : steps[pendingStep];
  const pendingRoute = pending?.route;
  const pendingTarget = pending?.target;
  useEffect(() => {
    if (pendingStep !== null && pendingRoute === location.pathname) {
      scrollToTarget(pendingTarget);
      setStepIndex(pendingStep);
      setPendingStep(null);
    }
  }, [location.pathname, pendingRoute, pendingStep, pendingTarget]);

  const gotoNavigate = (go: Partial<Path>) => {
    if (go.pathname !== location.pathname) {
      return navigate(go);
    }
    if (go.search !== location.search) {
      return navigate(go);
    }
    if (go.hash !== location.hash) {
      return navigate(go);
    }
    return true;
  };

  return (
    <Joyride
      callback={(data) => {
        if (data.action === "stop" || data.action === "close" || data.status === "finished") {
          setGuideMode(false);
          setRun(false);
          setStepIndex(0);
          setPendingStep(null);
          gotoNavigate(initRoute);
        } else if ((data.action === "next" || data.action === "prev") && data.lifecycle === "complete") {
          const next = data.index + (data.action === "next" ? 1 : -1);
          const route = steps[next]?.route;
          if (route && route !== location.pathname) {
            navigate({ pathname: route });
            setPendingStep(next);
          } else {
            scrollToTarget(steps[next]?.target);
            setStepIndex(next);
          }
        } else if (data.action === "start" && data.lifecycle === "init") {
          gotoNavigate({ pathname: steps[0].route });
          setInitRoute({
            pathname: location.pathname,
            search: location.search,
            hash: location.hash,
          });
        }
        if (data.status === STATUS.FINISHED || data.status === STATUS.SKIPPED) {
          // finish / skip: 停在当前画面；重置 run，之后从帮助菜单还能再次打开引导
          setGuideMode(false);
          setRun(false);
          setStepIndex(0);
          setPendingStep(null);
        }
      }}
      locale={{
        nextLabelWithProgress: t("next_with_progress"),
        skip: t("skip"),
        back: t("back"),
        last: t("last"),
      }}
      continuous
      run={run}
      scrollToFirstStep
      showProgress
      showSkipButton
      stepIndex={stepIndex}
      steps={steps}
      disableOverlayClose
      disableScrolling
      spotlightPadding={0}
      styles={{
        options: {
          zIndex: 10000,
          primaryColor: "#4594D5",
        },
      }}
    />
  );
};

export default React.forwardRef(SiderGuide);
