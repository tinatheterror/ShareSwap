import React from "react";
import { act } from "react";
import renderer from "react-test-renderer";
import { Image } from "react-native";
import { ConditionPhotosSheet } from "../ConditionPhotosSheet";
import { PhotoThumb } from "../PhotoAttachments";

jest.setTimeout(30000);

jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ card: "#fff", foreground: "#111", mutedForeground: "#666", muted: "#f5f5f5", border: "#ddd", background: "#fff", primary: "#0d9488" }),
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));
jest.mock("@expo/vector-icons", () => {
  const { View } = require("react-native");
  const mockReact = require("react");
  return { Feather: (props: object) => mockReact.createElement(View, props) };
});
jest.mock("expo-image-picker", () => ({ requestMediaLibraryPermissionsAsync: jest.fn(), launchImageLibraryAsync: jest.fn(), requestCameraPermissionsAsync: jest.fn(), launchCameraAsync: jest.fn() }));
const mockApiGet = jest.fn();
jest.mock("@/lib/api", () => ({
  apiGet: (...args: unknown[]) => mockApiGet(...args),
  apiDelete: jest.fn(),
  apiRequest: jest.fn(),
  photoUrl: (raw?: string | null) => (raw ? `https://api.example.test${raw}` : undefined),
}));

const tok = (c: string) => `/api/private-files/${c.repeat(32)}`;
const listing = (over: Record<string, unknown> = {}) => ({
  canAdd: true, max: 5, requestType: "RENT",
  photos: [
    { id: 1, url: tok("a"), mine: false, by: "owner", at: "2026-12-15T18:30:00.000Z" },
    { id: 2, url: tok("b"), mine: true, by: "requester", at: "2026-12-15T19:45:00.000Z" },
  ],
  ...over,
});

const trees: renderer.ReactTestRenderer[] = [];
afterEach(() => { act(() => { for (const t of trees.splice(0)) t.unmount(); }); mockApiGet.mockReset(); });
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };
const render = async (el: React.ReactElement) => { let tree!: renderer.ReactTestRenderer; await act(async () => { tree = renderer.create(el); }); trees.push(tree); await flush(); return tree; };
const flat = (node: unknown): string => {
  if (node == null) return "";
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(flat).join("");
  return flat((node as { children?: unknown }).children);
};
const text = (tree: renderer.ReactTestRenderer) => flat(tree.toJSON());
const sheet = () => <ConditionPhotosSheet visible onClose={jest.fn()} requestId={7} />;

test("shows Your photos (editable) and the owner's photos (view-only), replacing the 'other person added' line", async () => {
  mockApiGet.mockResolvedValue(listing({ requestType: "BORROW", photos: [{ id: 1, url: tok("a"), mine: false, by: "owner", at: "2026-12-15T18:30:00.000Z" }] }));
  const tree = await render(sheet());
  const out = text(tree);
  expect(out).toContain("Your photos");
  expect(out).toContain("Owner's photos");
  expect(out).not.toContain("The other person added");
  expect(out).toContain("Take photo");
  const viewOnly = tree.root.findByProps({ testID: "view-only-photos" });
  expect(flat(viewOnly.children)).not.toContain("Take photo");
  expect(viewOnly.findAllByProps({ accessibilityLabel: "Remove photo" })).toHaveLength(0);
});

test("the owner sees 'Renter's photos' on a rental and 'Borrower's photos' on a borrow", async () => {
  mockApiGet.mockResolvedValue(listing({ requestType: "RENT", photos: [{ id: 3, url: tok("c"), mine: false, by: "requester", at: null }] }));
  expect(text(await render(sheet()))).toContain("Renter's photos");
  mockApiGet.mockResolvedValue(listing({ requestType: "BORROW", photos: [{ id: 3, url: tok("c"), mine: false, by: "requester", at: null }] }));
  expect(text(await render(sheet()))).toContain("Borrower's photos");
});

test("your own saved photos load from the full API address, not the bare /api path that left a grey box", async () => {
  mockApiGet.mockResolvedValue(listing());
  const tree = await render(sheet());
  const uris = tree.root.findAllByType(Image).map((i) => (i.props.source as { uri: string }).uri);
  expect(uris).toContain(`https://api.example.test${tok("b")}`);
  expect(uris).toContain(`https://api.example.test${tok("a")}`);
  expect(uris.some((u) => u.startsWith("/api/"))).toBe(false);
});

test("the date and time sit under each photo, for both people's photos", async () => {
  mockApiGet.mockResolvedValue(listing());
  const tree = await render(sheet());
  const times = tree.root.findAllByProps({ testID: "photo-time" }).map((n) => flat(n.children)).filter(Boolean);
  expect(times.length).toBeGreaterThanOrEqual(2);
  for (const t of new Set(times)) expect(t).toMatch(/\d{1,2}:\d{2}/);
});

test("when photos can no longer be added, both people's photos are view-only", async () => {
  mockApiGet.mockResolvedValue(listing({ canAdd: false }));
  const out = text(await render(sheet()));
  expect(out).toContain("Photos can no longer be added");
  expect(out).toContain("Your photos");
  expect(out).toContain("Owner's photos");
  expect(out).not.toContain("Take photo");
});

test("tapping a view-only photo opens it enlarged", async () => {
  mockApiGet.mockResolvedValue(listing());
  const tree = await render(sheet());
  const lightbox = () => tree.root.findAllByProps({ testID: "condition-photo-enlarged" });
  expect(lightbox()).toHaveLength(0);
  const viewOnly = tree.root.findByProps({ testID: "view-only-photos" });
  const image = viewOnly.findByProps({ testID: "photo-thumb-image" });
  await act(async () => { image.props.onLoad(); });
  const button = viewOnly.findByProps({ accessibilityRole: "button" });
  await act(async () => { button.props.onPress(); });
  expect(lightbox().length).toBeGreaterThan(0);
  expect((lightbox()[0].props.source as { uri: string }).uri).toBe(`https://api.example.test${tok("a")}`);
});

describe("PhotoThumb", () => {
  const thumb = (uri?: string) => renderer.create(<PhotoThumb uri={uri} />);
  it("shows a loading indicator until the image has loaded, then none", async () => {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => { tree = thumb("https://x.test/a.jpg"); });
    trees.push(tree);
    expect(tree.root.findAllByProps({ testID: "photo-thumb-loading" }).length).toBeGreaterThan(0);
    await act(async () => { tree.root.findByProps({ testID: "photo-thumb-image" }).props.onLoad(); });
    expect(tree.root.findAllByProps({ testID: "photo-thumb-loading" })).toHaveLength(0);
    expect(tree.root.findAllByProps({ testID: "photo-thumb-retry" })).toHaveLength(0);
  });
  it("shows an error with Retry when the image fails, and Retry tries the image again", async () => {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => { tree = thumb("https://x.test/a.jpg"); });
    trees.push(tree);
    await act(async () => { tree.root.findByProps({ testID: "photo-thumb-image" }).props.onError(); });
    expect(tree.root.findAllByProps({ testID: "photo-thumb-retry" }).length).toBeGreaterThan(0);
    expect(flat(tree.toJSON())).toContain("Couldn't load");
    await act(async () => { tree.root.findByProps({ testID: "photo-thumb-retry" }).props.onPress(); });
    expect(tree.root.findAllByProps({ testID: "photo-thumb-retry" })).toHaveLength(0);
    expect(tree.root.findAllByProps({ testID: "photo-thumb-loading" }).length).toBeGreaterThan(0);
    await act(async () => { tree.root.findByProps({ testID: "photo-thumb-image" }).props.onLoad(); });
    expect(tree.root.findAllByProps({ testID: "photo-thumb-loading" })).toHaveLength(0);
  });
  it("a photo with no address shows the error, not a blank box", async () => {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => { tree = thumb(undefined); });
    trees.push(tree);
    expect(tree.root.findAllByProps({ testID: "photo-thumb-retry" }).length).toBeGreaterThan(0);
  });
});
