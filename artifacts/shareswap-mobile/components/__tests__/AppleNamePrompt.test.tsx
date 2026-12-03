import React, { act } from "react";
import renderer from "react-test-renderer";

jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ primary: "#0DCEA1", primaryForeground: "#04211b", foreground: "#0c0a09", mutedForeground: "#78716c", border: "#e7e5e4", card: "#fff", muted: "#f5f5f4" }),
}));

import { AppleNamePrompt } from "../AppleNamePrompt";

const find = (tree: renderer.ReactTestRenderer, id: string) => tree.root.findByProps({ testID: id });
const maybe = (tree: renderer.ReactTestRenderer, id: string) => tree.root.findAllByProps({ testID: id });
const textOf = (node: renderer.ReactTestInstance): string => node.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");

function mount(props: Partial<React.ComponentProps<typeof AppleNamePrompt>> = {}) {
  let tree!: renderer.ReactTestRenderer;
  act(() => { tree = renderer.create(<AppleNamePrompt visible onSubmit={async () => null} onCancel={() => {}} {...props} />); });
  return tree;
}

test("nothing is drawn while it is not needed, and it is a view over the screen, not a native Modal", () => {
  expect(mount({ visible: false }).toJSON()).toBeNull();
  const tree = mount();
  expect(maybe(tree, "apple-name-prompt").length).toBeGreaterThan(0);
  expect(tree.root.findAllByType(require("react-native").Modal)).toHaveLength(0);
});

test("Continue waits for both names, then sends them", async () => {
  const onSubmit = jest.fn().mockResolvedValue(null);
  const tree = mount({ onSubmit });
  expect(find(tree, "apple-name-submit").props.disabled).toBe(true);
  act(() => { find(tree, "apple-name-first").props.onChangeText("Rae"); });
  expect(find(tree, "apple-name-submit").props.disabled).toBe(true);
  act(() => { find(tree, "apple-name-last").props.onChangeText("   "); });
  expect(find(tree, "apple-name-submit").props.disabled).toBe(true);
  act(() => { find(tree, "apple-name-last").props.onChangeText("Park"); });
  expect(find(tree, "apple-name-submit").props.disabled).toBe(false);
  await act(async () => { find(tree, "apple-name-submit").props.onPress(); });
  expect(onSubmit).toHaveBeenCalledWith("Rae", "Park");
});

test("a sentence from the server shows under the form, and Cancel closes it", async () => {
  const onCancel = jest.fn();
  const tree = mount({ onSubmit: async () => "Please enter your first and last name.", onCancel });
  act(() => { find(tree, "apple-name-first").props.onChangeText("Rae"); find(tree, "apple-name-last").props.onChangeText("Park"); });
  await act(async () => { find(tree, "apple-name-submit").props.onPress(); });
  expect(textOf(find(tree, "apple-name-error"))).toBe("Please enter your first and last name.");
  act(() => { find(tree, "apple-name-cancel").props.onPress(); });
  expect(onCancel).toHaveBeenCalledTimes(1);
});
