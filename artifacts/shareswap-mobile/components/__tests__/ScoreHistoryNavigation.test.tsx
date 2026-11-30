import React from "react";
import { act } from "react";
import renderer from "react-test-renderer";
import { useQuery } from "@tanstack/react-query";
import AchievementsScreen from "@/app/(tabs)/achievements";
import ScoreHistoryScreen from "@/app/score-history";

const mockRouter = {
  push: jest.fn(),
  back: jest.fn(),
};

let mockReputationData: {
  trustScore: number;
  reputationLevel: string;
  recentActivities: Array<{
    activityType: string;
    points: number;
    description: string;
      createdAt?: string | null;
  }>;
} = {
  trustScore: 142,
  reputationLevel: "Neighbour",
  recentActivities: [
    {
      activityType: "share",
      points: 12,
      description: "Shared a camping tent",
      createdAt: "2025-06-15T12:00:00.000Z",
    },
    {
      activityType: "late_return",
      points: -7,
      description: "Returned a borrowed drill late",
      createdAt: "2025-05-03T12:00:00.000Z",
    },
    {
      activityType: "profile_update",
      points: 0,
      description: "Updated your profile",
      createdAt: "2025-04-01T12:00:00.000Z",
    },
  ],
};

jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => ({}),
}));

jest.mock("@tanstack/react-query", () => ({
  useQuery: jest.fn(),
}));

jest.mock("@/components/NotificationBell", () => ({ NotificationBell: () => null }));
jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({
    primary: "#0DCEA1",
    primaryForeground: "#002319",
    foreground: "#0c0a09",
    mutedForeground: "#78716c",
    card: "#ffffff",
    muted: "#f5f5f4",
    border: "#e7e5e4",
    accent: "#f5f5f4",
    background: "#F3F4F6",
    success: "#16a34a",
    destructive: "#dc2626",
    radius: 14,
  }),
}));

jest.mock("@/lib/api", () => ({
  apiGet: jest.fn(),
}));

jest.mock("@/context/AuthContext", () => ({
  useAuth: () => ({
    user: {
      id: 7,
      username: "sam",
      email: "sam@example.com",
      trustScore: 142,
      trustLevel: "Neighbour",
      isVerified: true,
    },
  }),
}));

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock("@expo/vector-icons", () => {
  const { View } = require("react-native");
  const mockReact = require("react");
  return {
    Feather: (props: object) => mockReact.createElement(View, props),
  };
});

const mockUseQuery = useQuery as jest.Mock;

function renderScreen(element: React.ReactElement): renderer.ReactTestRenderer {
  let instance!: renderer.ReactTestRenderer;
  act(() => {
    instance = renderer.create(element);
  });
  return instance;
}

function renderedText(instance: renderer.ReactTestRenderer): string {
  const root = instance.toJSON();
  type RenderedNode = renderer.ReactTestRendererJSON | RenderedNode[] | string | number | null | undefined;
  const collect = (node: RenderedNode): string => {
    if (node == null) return "";
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map(collect).join("");
    if (node.type === "Text") return collect(node.children);
    return collect(node.children);
  };
  return collect(root);
}

beforeEach(() => {
  mockReputationData = {
    trustScore: 142,
    reputationLevel: "Neighbour",
    recentActivities: [
      {
        activityType: "share",
        points: 12,
        description: "Shared a camping tent",
        createdAt: "2025-06-15T12:00:00.000Z",
      },
      {
        activityType: "late_return",
        points: -7,
        description: "Returned a borrowed drill late",
        createdAt: "2025-05-03T12:00:00.000Z",
      },
      {
        activityType: "profile_update",
        points: 0,
        description: "Updated your profile",
        createdAt: "2025-04-01T12:00:00.000Z",
      },
    ],
  };
  mockRouter.push.mockReset();
  mockRouter.back.mockReset();
  mockUseQuery.mockImplementation(({ queryKey }: { queryKey: string[] }) => {
    if (queryKey[0].includes("/reputation")) {
      return { data: mockReputationData, isLoading: false };
    }
    if (queryKey[0] === "/api/achievements") {
      return { data: { score: 142, level: "Neighbour" }, isLoading: false };
    }
    return { data: undefined, isLoading: false };
  });
});

describe("native score history navigation", () => {
  it("opens Score History from the Trust Score card", () => {
    const instance = renderScreen(<AchievementsScreen />);
    const trustScoreCard = instance.root.find(
      (node) => node.props.accessibilityLabel === "View score history",
    );

    act(() => {
      trustScoreCard.props.onPress();
    });

    expect(mockRouter.push).toHaveBeenCalledWith("/score-history");
  });

  it("renders descriptions, dates, positive and negative point labels, and excludes zero-point activity", () => {
    const instance = renderScreen(<ScoreHistoryScreen />);
    const text = renderedText(instance);

    expect(text).toContain("Shared a camping tent");
    expect(text).toContain("Returned a borrowed drill late");
    expect(text).toContain("Jun 15, 2025");
    expect(text).toContain("May 3, 2025");
    expect(text).toContain("+12");
    expect(text).toContain("−7");
    expect(text).not.toContain("Updated your profile");
  });

  it("renders the old -20 cancellation row and the new -5 cancel-after-deposit row side by side", () => {
    mockReputationData = {
      ...mockReputationData,
      recentActivities: [
        { activityType: "cancel_after_deposit", points: -5, description: 'Cancelled after a deposit was placed on "Camping stove"', createdAt: "2026-10-03T12:00:00.000Z" },
        { activityType: "cancel_after_acceptance", points: -20, description: 'An accepted request was cancelled on "Tent"', createdAt: "2026-09-01T12:00:00.000Z" },
      ],
    };

    const text = renderedText(renderScreen(<ScoreHistoryScreen />));

    expect(text).toContain('Cancelled after a deposit was placed on "Camping stove"');
    expect(text).toContain("−5");
    expect(text).toContain('An accepted request was cancelled on "Tent"');
    expect(text).toContain("−20");
  });

  it.each([
    ["America/Los_Angeles", "2025-06-15T00:30:00.000Z", "Jun 15, 2025"],
    ["Pacific/Auckland", "2025-06-14T23:30:00.000Z", "Jun 14, 2025"],
  ] as [string, string, string][])(
    "keeps the UTC calendar date at a date boundary in %s",
    (timeZone: string, createdAt: string, expectedDate: string) => {
    const originalTimeZone = process.env.TZ;
    process.env.TZ = timeZone;

    try {
      mockReputationData = {
        ...mockReputationData,
        recentActivities: [{ ...mockReputationData.recentActivities[0], createdAt }],
      };

      const instance = renderScreen(<ScoreHistoryScreen />);

      expect(renderedText(instance)).toContain(expectedDate);
    } finally {
      if (originalTimeZone === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = originalTimeZone;
      }
    }
    },
  );

  it("shows an en dash instead of a misleading date for invalid or missing timestamps", () => {
    mockReputationData = {
      ...mockReputationData,
      recentActivities: [
        { ...mockReputationData.recentActivities[0], createdAt: "not-a-date" },
        { ...mockReputationData.recentActivities[1], createdAt: undefined },
      ],
    };

    const text = renderedText(renderScreen(<ScoreHistoryScreen />));

    expect(text).toContain("–");
    expect(text).not.toContain("Invalid Date");
    expect(text).not.toContain("Jan 1, 1970");
  });

  it("returns to Achievements from the history back control", () => {
    const instance = renderScreen(<ScoreHistoryScreen />);
    const backButton = instance.root.find(
      (node) => node.props.accessibilityLabel === "Back",
    );

    act(() => {
      backButton.props.onPress();
    });

    expect(mockRouter.back).toHaveBeenCalledTimes(1);
  });

  it("shows the empty state when there are no non-zero score changes", () => {
    mockReputationData = { ...mockReputationData, recentActivities: [] };

    const instance = renderScreen(<ScoreHistoryScreen />);
    const text = renderedText(instance);

    expect(text).toContain("No score changes yet");
    expect(text).toContain("Complete your first share to start building history.");
  });
});