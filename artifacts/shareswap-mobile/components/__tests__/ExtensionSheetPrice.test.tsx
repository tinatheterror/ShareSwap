import React from "react";
import { act } from "react";
import renderer from "react-test-renderer";
import ExtensionSheet from "../ExtensionSheet";

jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ primary: "#0DCEA1", foreground: "#111", mutedForeground: "#666", card: "#fff", muted: "#f5f5f5", border: "#ddd", background: "#fff" }),
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));
jest.mock("@expo/vector-icons", () => {
  const React = require("react");
  const { View } = require("react-native");
  return { Feather: (props: object) => React.createElement(View, props) };
});

const quotes = [
  { days: 1, rentalAmount: 10, processingFee: 0.6, total: 10.6 },
  { days: 2, rentalAmount: 20, processingFee: 1.15, total: 21.15 },
  { days: 3, rentalAmount: 30, processingFee: 1.7, total: 31.7 },
];
const texts = (tree: renderer.ReactTestRenderer) =>
  tree.root.findAll((n) => typeof n.type === "string" && n.type === "Text").map((n) => n.children.flat().join(""));
const open = (q: typeof quotes | null) => {
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(<ExtensionSheet visible onClose={() => {}} onRequest={() => {}} isPending={false} currentEndDate="2026-08-08T00:00:00.000Z" itemName="Tent" quotes={q} />);
  });
  return tree;
};

test("a rental extension shows the price before sending, once the days are picked", () => {
  const tree = open(quotes);
  expect(texts(tree)).toContain("Pick the extra days to see the price. You'll only be charged if the owner accepts.");
  act(() => tree.root.findAll((n) => n.props.onPress && n.findAll((c) => typeof c.type === "string" && c.children.join("") === "+2").length > 0)[0].props.onPress());
  expect(texts(tree)).toContain("2 extra days: $20 + $1.15 fee. You'll only be charged if the owner accepts.");
});

test("a borrow extension (free) shows no price", () => {
  const tree = open(null);
  expect(tree.root.findAllByProps({ testID: "extension-price" })).toHaveLength(0);
});
