import React from "react";
import { act } from "react";
import renderer from "react-test-renderer";
import { Alert } from "react-native";
import { ReturnConfirmationSheet } from "../ReturnConfirmationSheet";
import { apiGet, apiPost } from "@/lib/api";

// Everything here is mocked and awaits only microtasks, but the first test also pays for the first render's
// module loading and transforms: about 0.5 s alone, 15 s with the CPUs saturated or the cache cold, which
// is what jest's default 5 s timeout hit in a full parallel run. The other tests take milliseconds.
jest.setTimeout(30000);

const mockPush = jest.fn();
const mockRecoveryRefetch = jest.fn<Promise<unknown>, []>();

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush }),
}));

jest.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ refetchUser: jest.fn() }),
}));

jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({
    card: "#ffffff",
    foreground: "#111111",
    mutedForeground: "#666666",
    muted: "#f5f5f5",
    border: "#dddddd",
    background: "#ffffff",
  }),
}));

// The Return PIN lookup is covered in ReturnPin.test.tsx; here it must not touch the api mock these tests count calls on.
jest.mock("@/lib/returnPin", () => ({ useReturnPinState: () => ({ data: null, isPending: false }) }));

jest.mock("@/lib/api", () => ({
  apiGet: jest.fn(),
  apiPost: jest.fn(),
  apiRequest: jest.fn(),
}));

jest.mock("@tanstack/react-query", () => {
  const React = require("react");
  return {
    useQuery: (options: { enabled: boolean; queryFn: () => Promise<unknown> }) => {
      const [data, setData] = React.useState<unknown>(undefined);
      const latestOptions = React.useRef(options);
      latestOptions.current = options;
      const mounted = React.useRef(true);
      React.useEffect(() => () => {
        mounted.current = false;
      }, []);
      const runQuery = React.useCallback(async () => {
        const result = await latestOptions.current.queryFn();
        if (mounted.current) setData(result);
        return result;
      }, []);

      mockRecoveryRefetch.mockImplementation(runQuery);
      React.useEffect(() => {
        if (options.enabled) void runQuery().catch(() => undefined);
      }, [options.enabled, runQuery]);

      return { data };
    },
    useMutation: (options: {
      mutationFn: () => Promise<unknown>;
      onSuccess?: (data: unknown) => void;
      onError?: (error: Error & { status?: number }) => void;
    }) => {
      const [isPending, setIsPending] = React.useState(false);
      const mutate = React.useCallback(() => {
        setIsPending(true);
        void Promise.resolve()
          .then(() => options.mutationFn())
          .then(
            (data) => options.onSuccess?.(data),
            (error) => options.onError?.(error),
          )
          .finally(() => setIsPending(false));
      }, [options]);
      return { mutate, isPending };
    },
    useQueryClient: () => ({ invalidateQueries: jest.fn() }),
  };
});

jest.mock("@expo/vector-icons", () => {
  const React = require("react");
  const { View } = require("react-native");
  return { Feather: (props: object) => React.createElement(View, props) };
});

jest.mock("expo-haptics", () => ({
  notificationAsync: jest.fn(),
  NotificationFeedbackType: { Success: "success" },
}));

jest.mock("expo-image-picker", () => ({
  requestMediaLibraryPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  launchImageLibraryAsync: jest.fn(async () => ({ canceled: false, assets: [{ uri: "file:///damage.jpg" }] })),
}));

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

const trees: renderer.ReactTestRenderer[] = [];
const deferredCleanup: Array<() => void> = [];

function renderSheet(
  props: Partial<React.ComponentProps<typeof ReturnConfirmationSheet>> = {},
) {
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(
      <ReturnConfirmationSheet
        visible
        onClose={jest.fn()}
        onSuccess={jest.fn()}
        requestId={42}
        itemName="Tent"
        depositAmount={25}
        userRole="owner"
        {...props}
      />,
    );
  });
  trees.push(tree);
  return tree;
}

async function flushMicrotasks() {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}

function deferred<T>(cleanupValue: T) {
  let resolvePromise!: (value: T) => void;
  let settled = false;
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  const resolve = (value: T) => {
    if (settled) return;
    settled = true;
    resolvePromise(value);
  };
  deferredCleanup.push(() => resolve(cleanupValue));
  return { promise, resolve };
}

beforeEach(() => {
  jest.mocked(apiGet).mockReset();
  jest.mocked(apiPost).mockReset();
  mockPush.mockClear();
  mockRecoveryRefetch.mockReset();
});

afterEach(async () => {
  await act(async () => {
    for (const settle of deferredCleanup.splice(0)) settle();
    await flushMicrotasks();
  });
  act(() => {
    for (const tree of trees.splice(0)) tree.unmount();
  });
});

test("a pending return stays open until recovery status confirms completion without replaying the action", async () => {
  const error = Object.assign(
    new Error("Deposit released; return confirmation pending. Retry safely."),
    { status: 503 },
  );
  const onSuccess = jest.fn();
  jest.mocked(apiPost).mockRejectedValueOnce(error);
  jest.mocked(apiGet)
    .mockResolvedValueOnce([{ id: 42, status: "PENDING" }])
    .mockResolvedValueOnce([{ id: 42, status: "COMPLETED" }]);
  const tree = renderSheet({ onSuccess });

  await act(async () => {
    tree.root.findByProps({ testID: "submit-confirm-return" }).props.onPress();
    await flushMicrotasks();
  });

  expect(apiPost).toHaveBeenCalledTimes(1);
  expect(apiGet).toHaveBeenCalledWith("/api/requests");
  expect(apiGet).toHaveBeenCalledTimes(1);
  expect(onSuccess).not.toHaveBeenCalled();
  expect(tree.root.findAllByProps({ children: error.message }).length).toBeGreaterThan(0);
  expect(tree.root.findByProps({ testID: "submit-confirm-return" })).toBeTruthy();

  await act(async () => {
    await mockRecoveryRefetch();
    await flushMicrotasks();
  });

  expect(apiGet).toHaveBeenCalledTimes(2);
  expect(onSuccess).toHaveBeenCalledTimes(1);
  expect(apiPost).toHaveBeenCalledTimes(1);
});

test("manual retry racing recovery polling only completes once", async () => {
  const error = Object.assign(
    new Error("Deposit released; return confirmation pending. Retry safely."),
    { status: 503 },
  );
  const retriedAction = deferred<unknown>({});
  const onSuccess = jest.fn();
  jest.mocked(apiPost)
    .mockRejectedValueOnce(error)
    .mockReturnValueOnce(retriedAction.promise);
  jest.mocked(apiGet)
    .mockResolvedValueOnce([{ id: 42, status: "PENDING" }])
    .mockResolvedValueOnce([{ id: 42, status: "COMPLETED_EARLY" }]);
  const tree = renderSheet({ onSuccess });

  await act(async () => {
    tree.root.findByProps({ testID: "submit-confirm-return" }).props.onPress();
    await flushMicrotasks();
  });
  expect(onSuccess).not.toHaveBeenCalled();

  await act(async () => {
    tree.root.findByProps({ testID: "submit-confirm-return" }).props.onPress();
    await flushMicrotasks();
  });
  expect(apiPost).toHaveBeenCalledTimes(2);
  expect(onSuccess).not.toHaveBeenCalled();

  await act(async () => {
    await Promise.all([
      mockRecoveryRefetch(),
      (async () => {
        retriedAction.resolve({});
        await flushMicrotasks();
      })(),
    ]);
    await flushMicrotasks();
  });

  expect(apiGet).toHaveBeenCalledTimes(2);
  expect(apiPost).toHaveBeenCalledTimes(2);
  expect(onSuccess).toHaveBeenCalledTimes(1);
});

test("a failed owner confirmation shows a visible error", async () => {
  const error = new Error("Return confirmation is temporarily unavailable");
  jest.mocked(apiPost).mockRejectedValueOnce(error);
  const tree = renderSheet();

  await act(async () => {
    tree.root.findByProps({ testID: "submit-confirm-return" }).props.onPress();
    await flushMicrotasks();
  });

  expect(tree.root.findAllByProps({ children: error.message }).length).toBeGreaterThan(0);
  expect(tree.root.findByProps({ testID: "submit-confirm-return" })).toBeTruthy();
});

test("an in-person damage report tells the owner no claim was opened and shows the server's reason", async () => {
  const reason = "This deposit was paid in person, so it can’t be charged through ShareSwap. Please settle any damage with the borrower directly.";
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
  const onSuccess = jest.fn();
  jest.mocked(apiPost).mockResolvedValueOnce({ success: true, claimNotOpened: true, claimNotOpenedReason: reason });
  const tree = renderSheet({ onSuccess, depositMethod: "in_person" });

  await act(async () => {
    tree.root.findByProps({ testID: "submit-confirm-return" }).props.onPress();
    await flushMicrotasks();
  });

  expect(alert).toHaveBeenCalledWith("Return confirmed — no claim opened", reason);
  expect(onSuccess).toHaveBeenCalledTimes(1);
  alert.mockRestore();
});

test("a normal owner confirmation shows no extra alert", async () => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
  jest.mocked(apiPost).mockResolvedValueOnce({ success: true });
  const tree = renderSheet();

  await act(async () => {
    tree.root.findByProps({ testID: "submit-confirm-return" }).props.onPress();
    await flushMicrotasks();
  });

  expect(alert).not.toHaveBeenCalled();
  alert.mockRestore();
});

test("a return that fails on the server shows why, keeps the button, and does not report success", async () => {
  // What apiPost throws for a shielded 500 (api-server/src/friendly-errors.ts).
  const message = "Something went wrong on our side. Please try again in a moment. (Reference: SS-0000ABCD)";
  const onSuccess = jest.fn();
  jest.mocked(apiPost).mockRejectedValueOnce(Object.assign(new Error(message), { status: 500 }));
  const tree = renderSheet({ userRole: "borrower", onSuccess });

  await act(async () => {
    tree.root.findByProps({ testID: "submit-borrower-return" }).props.onPress();
    await flushMicrotasks();
  });

  expect(tree.root.findAllByProps({ children: message }).length).toBeGreaterThan(0);
  expect(tree.root.findAllByProps({ testID: "submit-borrower-return" }).length).toBeGreaterThan(0);
  expect(onSuccess).not.toHaveBeenCalled();
});

test("an expired session offers sign-in instead of silently retrying the return", async () => {
  const error = Object.assign(new Error("Your session has expired."), { status: 401 });
  const onSuccess = jest.fn();
  jest.mocked(apiPost).mockRejectedValueOnce(error);
  const tree = renderSheet({ userRole: "borrower", onSuccess });

  await act(async () => {
    tree.root.findByProps({ testID: "submit-borrower-return" }).props.onPress();
    await flushMicrotasks();
  });

  expect(tree.root.findAllByProps({ testID: "return-submit-error" }).length).toBeGreaterThan(0);
  expect(tree.root.findAllByProps({
    children: "Your sign-in has expired. Sign in again, then reopen this chat to return the item.",
  }).length).toBeGreaterThan(0);
  expect(apiPost).toHaveBeenCalledTimes(1);
  expect(apiGet).not.toHaveBeenCalled();
  expect(onSuccess).not.toHaveBeenCalled();
  act(() => tree.root.findByProps({ testID: "return-sign-in" }).props.onPress());
  expect(mockPush).toHaveBeenCalledWith("/login?session_expired=1");
});

// ── A return marked Poor or Damaged needs a photo of the damage ──────────────

function pressableWithText(tree: renderer.ReactTestRenderer, text: string) {
  const label = tree.root.findAll((node) => (node.type as unknown) === "Text" && [node.props.children].flat().join("") === text)[0];
  expect(label).toBeTruthy();
  let node: renderer.ReactTestInstance | null = label;
  while (node && typeof node.props.onPress !== "function") node = node.parent;
  expect(node).toBeTruthy();
  return node!;
}
const submitDisabled = (tree: renderer.ReactTestRenderer) => tree.root.findByProps({ testID: "submit-confirm-return" }).props.disabled === true;

async function markNotTheSame(tree: renderer.ReactTestRenderer, rating: string) {
  await act(async () => { pressableWithText(tree, "Returned in the same condition").props.onPress(); });
  await act(async () => { pressableWithText(tree, rating).props.onPress(); });
  await act(async () => { tree.root.findByProps({ placeholder: "Please describe what happened to the item..." }).props.onChangeText("Cracked on the side"); });
}

for (const rating of ["Poor", "Damaged"]) {
  test(`${rating}: the dispute button stays disabled until a photo is added, and the photo is marked required`, async () => {
    const tree = renderSheet();
    await markNotTheSame(tree, rating);
    const text = JSON.stringify(tree.toJSON());
    expect(text).toContain("Add a photo of the damage (required)");
    await act(async () => { pressableWithText(tree, "I understand and want to proceed with the dispute").props.onPress(); });
    expect(submitDisabled(tree)).toBe(true);
    await act(async () => { await pressableWithText(tree, "Library").props.onPress(); await flushMicrotasks(); });
    expect(submitDisabled(tree)).toBe(false);
    expect(jest.mocked(apiPost)).not.toHaveBeenCalled();
  });
}

for (const rating of ["Good", "Fair"]) {
  test(`${rating}: no photo is needed to confirm the return`, async () => {
    const tree = renderSheet();
    await markNotTheSame(tree, rating);
    expect(JSON.stringify(tree.toJSON())).not.toContain("Add a photo of the damage");
    expect(submitDisabled(tree)).toBe(false);
  });
}
