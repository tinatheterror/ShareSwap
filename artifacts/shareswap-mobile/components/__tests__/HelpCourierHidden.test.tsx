import React, { act } from "react";
import renderer from "react-test-renderer";

jest.mock("expo-router", () => ({ useRouter: () => ({ navigate: jest.fn(), push: jest.fn() }), useLocalSearchParams: () => ({}) }));
jest.mock("lucide-react-native", () => new Proxy({ __esModule: true }, { get: (target, prop) => (prop in target ? (target as never)[prop] : () => null) }));
jest.mock("@/hooks/useColors", () => ({ useColors: () => ({ background: "#fff", foreground: "#111", mutedForeground: "#666", card: "#fff", border: "#ddd", primary: "#0d9488" }) }));
jest.mock("@/context/OnboardingContext", () => ({ useOnboarding: () => ({ replay: jest.fn() }) }));

import HelpScreen from "../../app/help";
import { COURIER_AVAILABLE } from "@/lib/courier";

test("courier delivery is switched off for launch", () => {
  expect(COURIER_AVAILABLE).toBe(false);
});

test("Help has no courier responsibility question and no courier instructions or prices", async () => {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => { tree = renderer.create(<HelpScreen />); });
  const all = JSON.stringify(tree.toJSON());
  expect(all).not.toContain("Who is responsible during delivery?");
  expect(all).not.toMatch(/Uber Direct/i);
  expect(all).not.toMatch(/small fee applies/i);
});
