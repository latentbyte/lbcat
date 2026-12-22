import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { initLanguage } from "@App/locales/locales";
import { systemConfig } from "@App/pages/store/global";
import Logger from "./Logger";

vi.mock("@App/app/repo/logger", () => ({
  LoggerDAO: class {
    queryLogs = async () => [];
  },
}));

describe("日志页的清理天数", () => {
  beforeAll(() => {
    initLanguage("en-US");
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("应显示已保存的天数，并在输入完成后保存", { timeout: 10_000 }, async () => {
    vi.spyOn(systemConfig, "getLogCleanCycle").mockResolvedValue(14);
    const save = vi.spyOn(systemConfig, "setLogCleanCycle").mockImplementation(() => {});
    render(
      <MemoryRouter>
        <Logger />
      </MemoryRouter>
    );
    const input = await waitFor(() => screen.getByDisplayValue("14"));
    fireEvent.change(input, { target: { value: "30" } });
    expect(save).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(save).toHaveBeenLastCalledWith(30);
    const saved = await waitFor(() => screen.getByDisplayValue("30"));
    fireEvent.change(saved, { target: { value: "" } });
    fireEvent.blur(saved);
    expect(save).toHaveBeenLastCalledWith(0);
  });
});
