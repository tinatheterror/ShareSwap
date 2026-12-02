import React, { act } from "react";
import renderer from "react-test-renderer";

// "Where do you live?" must never be stuck on an empty list: a failed load is asked for again, and can be retried by hand.

const mockApiGet = jest.fn();
jest.mock("@/lib/api", () => ({ apiGet: (...args: unknown[]) => mockApiGet(...args) }));
jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ primary: "#0d9488", foreground: "#111", mutedForeground: "#666", card: "#fff", border: "#ddd", background: "#fff" }),
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("@expo/vector-icons", () => {
  const { View } = require("react-native");
  const mockReact = require("react");
  return { Feather: (props: object) => mockReact.createElement(View, props) };
});

import { AgeFields, emptyAge } from "@/components/AgeFields";

const REGIONS = { regions: [
  { code: "CA-BC", country: "CA", name: "British Columbia", ageOfMajority: 19 },
  { code: "CA-ON", country: "CA", name: "Ontario", ageOfMajority: 18 },
] };
const find = (tree: renderer.ReactTestRenderer, testID: string) => tree.root.findByProps({ testID });
const maybe = (tree: renderer.ReactTestRenderer, testID: string) => tree.root.findAllByProps({ testID });
const textOf = (node: renderer.ReactTestInstance): string => node.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");

test("a failed load shows 'Couldn't load', opening the picker asks again, and Try again fills the list (then it is remembered)", async () => {
  // 1. The first request (on arriving at the page) fails, as when a leftover session is cleared mid-request.
  mockApiGet.mockRejectedValueOnce(new Error("session"));
  const onChange = jest.fn();
  let tree!: renderer.ReactTestRenderer;
  await act(async () => { tree = renderer.create(<AgeFields value={emptyAge} onChange={onChange} />); });
  expect(mockApiGet).toHaveBeenCalledTimes(1);

  // 2. Opening the picker with no list asks again; that one fails too, so the picker says so and offers Try again.
  mockApiGet.mockRejectedValueOnce(new Error("offline"));
  await act(async () => { find(tree, "age-region").props.onPress(); });
  expect(mockApiGet).toHaveBeenCalledTimes(2);
  expect(textOf(find(tree, "age-region-empty"))).toContain("Couldn't load the list.");

  // 3. Try again works: the provinces appear and one can be chosen.
  mockApiGet.mockResolvedValueOnce(REGIONS);
  await act(async () => { find(tree, "age-region-retry").props.onPress(); });
  expect(mockApiGet).toHaveBeenCalledTimes(3);
  expect(maybe(tree, "age-region-empty")).toHaveLength(0);
  await act(async () => { find(tree, "age-region-CA-ON").props.onPress(); });
  expect(onChange).toHaveBeenCalledWith({ ...emptyAge, region: "CA-ON" });

  // 4. Once loaded it is kept: a second copy of the form needs no request.
  mockApiGet.mockClear();
  await act(async () => { renderer.create(<AgeFields value={emptyAge} onChange={jest.fn()} />); });
  expect(mockApiGet).not.toHaveBeenCalled();
});
