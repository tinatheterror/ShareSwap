import React from "react";
import { act } from "react";
import renderer from "react-test-renderer";
import { Alert } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { ClaimResponseSheet, MAX_RESPONSE_PHOTOS, type ClaimToRespondTo } from "../ClaimResponseSheet";
import { apiRequest } from "@/lib/api";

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
jest.mock("@/lib/api", () => ({
  apiRequest: jest.fn(),
  photoUrl: (raw?: string | null) => (raw ? `https://api.example.test${raw}` : undefined),
}));
jest.mock("expo-image-picker", () => ({
  requestMediaLibraryPermissionsAsync: jest.fn(),
  launchImageLibraryAsync: jest.fn(),
}));

const OWNER_PHOTO = `/api/private-files/${"a".repeat(32)}`;
const claim: ClaimToRespondTo = {
  id: 9, claimType: "damage", reason: "The screen is cracked", requestedAmount: "40.00",
  evidence: ["Photos taken at pickup and return", OWNER_PHOTO], responseDeadlineAt: "2026-11-23T20:00:00.000Z",
};

const trees: renderer.ReactTestRenderer[] = [];
function renderSheet(props: Partial<React.ComponentProps<typeof ClaimResponseSheet>> = {}) {
  const onSubmit = jest.fn();
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(<ClaimResponseSheet visible onClose={jest.fn()} onSubmit={onSubmit} isPending={false} claim={claim} currency="CAD" {...props} />);
  });
  trees.push(tree);
  return { tree, onSubmit };
}
const assets = (n: number) => Array.from({ length: n }, (_, i) => ({ uri: `file:///photo-${i}.jpg`, fileName: `photo-${i}.jpg`, mimeType: "image/jpeg" }));
const flush = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };
const press = async (tree: renderer.ReactTestRenderer, testID: string) => { await act(async () => { await tree.root.findByProps({ testID }).props.onPress(); await flush(); }); };
const type = (tree: renderer.ReactTestRenderer, testID: string, text: string) => act(() => { tree.root.findByProps({ testID }).props.onChangeText(text); });
const json = (tree: renderer.ReactTestRenderer) => JSON.stringify(tree.toJSON());
const previews = (tree: renderer.ReactTestRenderer) => tree.root.findAll((n) => typeof n.props.accessibilityLabel === "string" && n.props.accessibilityLabel.startsWith("Remove response photo") && typeof n.props.onPress === "function");

beforeEach(() => {
  jest.mocked(apiRequest).mockReset();
  jest.mocked(ImagePicker.requestMediaLibraryPermissionsAsync).mockResolvedValue({ granted: true } as never);
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockReset();
});
afterEach(() => { act(() => { for (const t of trees.splice(0)) t.unmount(); }); });

test("shows the claim, the owner's evidence (notes and photos) and the deadline", () => {
  const { tree } = renderSheet();
  const text = json(tree);
  expect(text).toContain("Claim #");
  expect(text).toContain("damage");
  expect(text).toContain("The screen is cracked");
  expect(text).toContain("$40");
  expect(text).toContain("Photos taken at pickup and return");
  expect(text).toContain("Respond by");
  expect(tree.root.findByProps({ testID: "owner-evidence-photo-0" }).props.source).toEqual({ uri: `https://api.example.test${OWNER_PHOTO}` });
  expect(text).not.toContain("undefined");
});

test("with no owner evidence there is no evidence block", () => {
  const { tree } = renderSheet({ claim: { ...claim, evidence: [], responseDeadlineAt: null } });
  expect(tree.root.findAllByProps({ testID: "owner-evidence" })).toHaveLength(0);
  expect(tree.root.findAllByProps({ testID: "claim-deadline" })).toHaveLength(0);
});

test("a response needs text; with text it submits and sends an empty photo list", async () => {
  const { tree, onSubmit } = renderSheet();
  expect(tree.root.findByProps({ testID: "submit-claim-response" }).props.disabled).toBe(true);
  type(tree, "claim-response", "  It was already cracked  ");
  expect(tree.root.findByProps({ testID: "submit-claim-response" }).props.disabled).toBe(false);
  await press(tree, "submit-claim-response");
  expect(onSubmit).toHaveBeenCalledWith({ response: "It was already cracked", evidence: [] });
  expect(apiRequest).not.toHaveBeenCalled();
});

test("up to 5 photos can be added (more are cut off), each can be removed, and the picker locks at 5", async () => {
  expect(MAX_RESPONSE_PHOTOS).toBe(5);
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValue({ canceled: false, assets: assets(7) } as never);
  const { tree } = renderSheet();
  await press(tree, "pick-response-photos");
  expect(previews(tree)).toHaveLength(5);
  expect(tree.root.findByProps({ testID: "pick-response-photos" }).props.disabled).toBe(true);
  await act(async () => { previews(tree)[2].props.onPress(); });
  expect(previews(tree)).toHaveLength(4);
  expect(tree.root.findByProps({ testID: "pick-response-photos" }).props.disabled).toBe(false);
  expect(jest.mocked(ImagePicker.launchImageLibraryAsync).mock.calls[0][0]).toMatchObject({ selectionLimit: 5, allowsMultipleSelection: true });
});

test("submitting uploads each photo privately, then sends the text with their links", async () => {
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValue({ canceled: false, assets: assets(2) } as never);
  let n = 0;
  jest.mocked(apiRequest).mockImplementation(async () => ({ ok: true, json: async () => ({ url: `/api/private-files/${String(++n).padStart(32, "0")}` }) }) as never);
  const { tree, onSubmit } = renderSheet();
  await press(tree, "pick-response-photos");
  type(tree, "claim-response", "It was like that at pickup");
  await press(tree, "submit-claim-response");
  expect(apiRequest).toHaveBeenCalledTimes(2);
  expect(jest.mocked(apiRequest).mock.calls.every(([method, path]) => method === "POST" && path === "/api/uploads/claim-evidence")).toBe(true);
  expect(onSubmit).toHaveBeenCalledWith({
    response: "It was like that at pickup",
    evidence: [`/api/private-files/${"1".padStart(32, "0")}`, `/api/private-files/${"2".padStart(32, "0")}`],
  });
});

test("a photo that fails to upload tells the borrower and sends nothing", async () => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValue({ canceled: false, assets: assets(1) } as never);
  jest.mocked(apiRequest).mockResolvedValue({ ok: false, json: async () => ({ error: "Failed to upload photo" }) } as never);
  const { tree, onSubmit } = renderSheet();
  await press(tree, "pick-response-photos");
  type(tree, "claim-response", "My side");
  await press(tree, "submit-claim-response");
  expect(alert).toHaveBeenCalledWith("Upload failed", "Failed to upload photo");
  expect(onSubmit).not.toHaveBeenCalled();
  alert.mockRestore();
});

test("without photo access it asks for permission and adds nothing", async () => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
  jest.mocked(ImagePicker.requestMediaLibraryPermissionsAsync).mockResolvedValue({ granted: false } as never);
  const { tree } = renderSheet();
  await press(tree, "pick-response-photos");
  expect(alert).toHaveBeenCalledWith("Permission needed", "Allow photo access to attach evidence.");
  expect(previews(tree)).toHaveLength(0);
  alert.mockRestore();
});
