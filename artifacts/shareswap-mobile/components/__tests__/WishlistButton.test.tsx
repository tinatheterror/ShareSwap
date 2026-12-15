import React from "react";
import { act } from "react";
import renderer from "react-test-renderer";
import { WishlistButton } from "../WishlistButton";

jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ foreground: "#111", mutedForeground: "#666", border: "#ddd", primary: "#0d9488" }),
}));
jest.mock("@expo/vector-icons", () => {
  const { View } = require("react-native");
  const mockReact = require("react");
  return { Feather: (props: object) => mockReact.createElement(View, props) };
});

const trees: renderer.ReactTestRenderer[] = [];
afterEach(() => { act(() => { for (const t of trees.splice(0)) t.unmount(); }); });
const render = (el: React.ReactElement) => { let tree!: renderer.ReactTestRenderer; act(() => { tree = renderer.create(el); }); trees.push(tree); return tree; };
const flat = (node: unknown): string => {
  if (node == null) return "";
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(flat).join("");
  return flat((node as { children?: unknown }).children);
};

test("offers Add to Wishlist, and pressing it adds", () => {
  const onAdd = jest.fn();
  const tree = render(<WishlistButton onWishlist={false} pending={false} onAdd={onAdd} />);
  expect(flat(tree.toJSON())).toContain("Add to Wishlist");
  act(() => { tree.root.findByProps({ testID: "add-to-wishlist" }).props.onPress(); });
  expect(onAdd).toHaveBeenCalledTimes(1);
});

test("is disabled while the add is in flight", () => {
  const tree = render(<WishlistButton onWishlist={false} pending onAdd={jest.fn()} />);
  expect(tree.root.findByProps({ testID: "add-to-wishlist" }).props.disabled).toBe(true);
});

test("once it is on the wishlist it shows a disabled 'On your wishlist' and no Add button", () => {
  const tree = render(<WishlistButton onWishlist pending={false} onAdd={jest.fn()} />);
  expect(flat(tree.toJSON())).toContain("On your wishlist");
  expect(flat(tree.toJSON())).not.toContain("Add to Wishlist");
  expect(tree.root.findByProps({ testID: "on-wishlist" }).props.disabled).toBe(true);
  expect(tree.root.findAllByProps({ testID: "add-to-wishlist" })).toHaveLength(0);
});
