import React, { act } from "react";
import renderer from "react-test-renderer";

let mockTourActive = true;

jest.mock("@expo/vector-icons", () => {
  const mockReact = require("react");
  const { View } = require("react-native");
  return { Feather: (props: object) => mockReact.createElement(View, props) };
});
jest.mock("lucide-react-native", () => ({ BadgeCheck: () => null }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: { hasSeenNudge: false, isVerified: false }, isLoading: false }),
  useMutation: () => ({ mutate: jest.fn(), isPending: false }),
  useQueryClient: () => ({ setQueryData: jest.fn() }),
}));
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { id: 1, hasCompletedLocationSetup: true, defaultLatitude: "49.2", canSwap: true, missing: [] } }) }));
jest.mock("@/context/OnboardingContext", () => ({ useOnboarding: () => ({ active: mockTourActive }) }));
jest.mock("@/hooks/useColors", () => ({ useColors: () => ({ primary: "#0d9488", primaryForeground: "#fff", foreground: "#111", mutedForeground: "#666", card: "#fff", border: "#ddd" }) }));
jest.mock("@/lib/api", () => ({ apiGet: jest.fn(), apiPost: jest.fn() }));

import { VerificationNudge } from "@/components/VerificationNudge";

async function mount() {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => { tree = renderer.create(<VerificationNudge />); });
  return tree;
}

test("the verification nudge waits while the first-run tour is on screen", async () => {
  mockTourActive = true;
  expect((await mount()).toJSON()).toBeNull();
});

test("and appears once the tour is done or skipped", async () => {
  mockTourActive = false;
  expect((await mount()).toJSON()).not.toBeNull();
});
