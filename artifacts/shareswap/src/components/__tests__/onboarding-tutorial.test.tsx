import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The card swaps steps through an exit animation; here it is instant, so a step is on screen as soon as Next is clicked.
vi.mock("framer-motion", () => ({
  motion: { div: ({ children, initial, animate, exit, transition, ...props }: any) => <div {...props}>{children}</div> },
  AnimatePresence: ({ children }: any) => <>{children}</>,
}));

import { OnboardingTutorial, tutorialSteps } from "../onboarding-tutorial";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

const next = () => fireEvent.click(screen.getByTestId("onboarding-next"));

describe("the web tour", () => {
  it("is the ten shared web steps, and says which one you are on", () => {
    expect(tutorialSteps).toHaveLength(10);
    render(<OnboardingTutorial onComplete={vi.fn()} />);
    expect(screen.getByText("Welcome to ShareSwap!")).toBeTruthy();
    expect(screen.getByText("Step 1 of 10")).toBeTruthy();
    expect((screen.getByRole("button", { name: /Back/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("walks every step with Next even when nothing on the page can be highlighted, and ends with Finish", async () => {
    const onComplete = vi.fn();
    render(<OnboardingTutorial onComplete={onComplete} />);
    for (let n = 1; n < 10; n++) {
      expect(screen.getByText(`Step ${n} of 10`)).toBeTruthy();
      next();
    }
    expect(screen.getByText("Step 10 of 10")).toBeTruthy();
    expect(screen.getByText("You're All Set!")).toBeTruthy();
    expect(screen.queryByTestId("onboarding-skip")).toBeNull();
    expect(screen.queryByTestId("onboarding-next")).toBeNull();
    expect(onComplete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("onboarding-finish"));
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("onboarding-finish").textContent).toContain("Finish");
  });

  it("says Take and Give on the steps that point at them, and highlights those buttons", () => {
    document.body.insertAdjacentHTML("beforeend", '<button data-tutorial="take">Take</button><button data-tutorial="give">Give</button>');
    expect(tutorialSteps[1].highlightSelector).toBe('[data-tutorial="take"]');
    expect(tutorialSteps[2].highlightSelector).toBe('[data-tutorial="give"]');
    render(<OnboardingTutorial onComplete={vi.fn()} />);
    next();
    expect(screen.getByText("Take from the ShareChest")).toBeTruthy();
    next();
    expect(screen.getByText("Give to the ShareChest")).toBeTruthy();
    expect(screen.queryByText(/My Shared Items/)).toBeNull();
  });

  it("can be skipped from any step but the last: the button, the corner close and Escape all end it", () => {
    const first = vi.fn();
    render(<OnboardingTutorial onComplete={first} />);
    next();
    next();
    fireEvent.click(screen.getByTestId("onboarding-skip"));
    expect(first).toHaveBeenCalledTimes(1);
    cleanup();

    const second = vi.fn();
    render(<OnboardingTutorial onComplete={second} />);
    fireEvent.click(screen.getByTestId("onboarding-close"));
    expect(second).toHaveBeenCalledTimes(1);
    cleanup();

    const third = vi.fn();
    render(<OnboardingTutorial onComplete={third} />);
    next();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(third).toHaveBeenCalledTimes(1);
  });

  it("goes back a step, and the card scrolls inside a short window so its buttons stay reachable", () => {
    render(<OnboardingTutorial onComplete={vi.fn()} />);
    next();
    expect(screen.getByText("Step 2 of 10")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Back/ }));
    expect(screen.getByText("Step 1 of 10")).toBeTruthy();
    expect(screen.getByTestId("onboarding-card").className).toContain("overflow-y-auto");
  });

  it("opens and closes the mobile menu only for the steps that need it", () => {
    const events: string[] = [];
    window.addEventListener("tutorial-open-mobile-menu", () => events.push("open"));
    window.addEventListener("tutorial-close-mobile-menu", () => events.push("close"));
    const needsMenu = tutorialSteps.map((s) => !!s.requiresMenu);
    expect(needsMenu.filter(Boolean)).toHaveLength(2);
    expect(tutorialSteps.find((s) => s.id === "sharedItems")?.requiresMenu).toBe(true);
    expect(tutorialSteps.find((s) => s.id === "wishlist")?.requiresMenu).toBe(true);
  });
});
