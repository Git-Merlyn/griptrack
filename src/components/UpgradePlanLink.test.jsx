import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import useUser from "@/context/useUser";
import UpgradePlanLink from "./UpgradePlanLink";

vi.mock("@/context/useUser");

const LIMIT = "Plan limit: this organization's plan allows 1 active location. The organization owner can upgrade the plan from the Billing page.";

const show = (message, role) => {
  vi.mocked(useUser).mockReturnValue({ role });
  return render(
    <MemoryRouter>
      <UpgradePlanLink message={message} />
    </MemoryRouter>,
  );
};

describe("UpgradePlanLink", () => {
  it("gives the owner a button to the pricing page under a plan-limit message", () => {
    show(LIMIT, "owner");
    expect(screen.getByRole("link", { name: "Upgrade plan" })).toHaveAttribute("href", "/pricing");
  });

  it("shows nothing to someone who cannot change the plan", () => {
    const { container } = show(LIMIT, "crew");
    expect(container).toBeEmptyDOMElement();
  });

  it("shows nothing for other messages or no message", () => {
    expect(show("Email is required", "owner").container).toBeEmptyDOMElement();
    expect(show("", "owner").container).toBeEmptyDOMElement();
  });
});
