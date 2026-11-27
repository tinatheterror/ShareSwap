import React from "react";
import { act } from "react";
import renderer from "react-test-renderer";
import { ConditionPhotosRow, type ConditionPhotoItem } from "../ConditionPhotosRow";
import { ClaimResponseSheet, type ClaimToRespondTo } from "../ClaimResponseSheet";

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
jest.mock("expo-image-picker", () => ({ requestMediaLibraryPermissionsAsync: jest.fn(), launchImageLibraryAsync: jest.fn() }));
jest.mock("@/lib/api", () => ({
  apiRequest: jest.fn(),
  photoUrl: (raw?: string | null) => (raw ? `https://api.example.test${raw}` : undefined),
}));

const photos: ConditionPhotoItem[] = [
  { id: 1, url: `/api/private-files/${"a".repeat(32)}`, mine: false, by: "owner", byName: "Olive", stage: "pickup", at: "2026-11-20T15:00:00.000Z" },
  { id: 2, url: `/api/private-files/${"b".repeat(32)}`, mine: true, by: "requester", byName: "Remy", stage: "pickup", at: "2026-11-20T16:00:00.000Z" },
];
const claim: ClaimToRespondTo = { id: 9, claimType: "damage", reason: "Cracked", requestedAmount: "40.00", evidence: [], responseDeadlineAt: null };

const trees: renderer.ReactTestRenderer[] = [];
afterEach(() => { act(() => { for (const t of trees.splice(0)) t.unmount(); }); });
const render = (el: React.ReactElement) => { let tree!: renderer.ReactTestRenderer; act(() => { tree = renderer.create(el); }); trees.push(tree); return tree; };
const flat = (node: unknown): string => {
  if (node == null) return "";
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(flat).join("");
  const n = node as { children?: unknown };
  return flat(n.children);
};
const text = (tree: renderer.ReactTestRenderer) => flat(tree.toJSON());

test("shows a labelled thumbnail row: who added each photo, the stage and the date", () => {
  const tree = render(<ConditionPhotosRow photos={photos} testID="claim-condition-photos" />);
  const out = text(tree);
  expect(out).toContain("Condition photos (2)");
  expect(out).toContain("Owner · pickup · Nov 20");
  expect(out).toContain("You · pickup · Nov 20");
  const first = tree.root.findByProps({ testID: "claim-condition-photos-1" });
  expect(first.props.source).toEqual({ uri: `https://api.example.test/api/private-files/${"a".repeat(32)}` });
  expect(tree.root.findAllByProps({ testID: "claim-condition-photos-2" }).length).toBeGreaterThan(0);
});

test("is hidden when there are no photos", () => {
  expect(render(<ConditionPhotosRow photos={[]} />).toJSON()).toBeNull();
  expect(render(<ConditionPhotosRow photos={undefined} />).toJSON()).toBeNull();
});

test("the borrower's claim response form shows them beside the owner's evidence, and omits the row without photos", () => {
  const withPhotos = render(<ClaimResponseSheet visible onClose={jest.fn()} onSubmit={jest.fn()} isPending={false} claim={claim} conditionPhotos={photos} />);
  expect(text(withPhotos)).toContain("Condition photos (2)");
  const without = render(<ClaimResponseSheet visible onClose={jest.fn()} onSubmit={jest.fn()} isPending={false} claim={claim} conditionPhotos={[]} />);
  expect(text(without)).not.toContain("Condition photos");
});
