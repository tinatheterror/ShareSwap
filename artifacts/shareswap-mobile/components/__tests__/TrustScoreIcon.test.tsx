import React, { act } from "react";
import renderer from "react-test-renderer";

jest.mock("react-native-svg", () => {
  const mockReact = require("react");
  const make = (name: string) => (props: object) => mockReact.createElement(name, props);
  return { __esModule: true, default: make("Svg"), Path: make("Path"), Line: make("Line"), Circle: make("Circle") };
});

import { TrustScoreIcon } from "../TrustScoreIcon";

function render(props: React.ComponentProps<typeof TrustScoreIcon> = {}) {
  let tree!: renderer.ReactTestRenderer;
  act(() => { tree = renderer.create(<TrustScoreIcon {...props} />); });
  return tree;
}
const ofType = (tree: renderer.ReactTestRenderer, type: string) => tree.root.findAll((n) => n.type === type);

test("a speedometer: three filled arc segments, a needle and a hub, all in the one colour", () => {
  const tree = render({ color: "#0d9488" });
  const segments = ofType(tree, "Path");
  expect(segments).toHaveLength(3);
  for (const segment of segments) expect(segment.props.fill).toBe("#0d9488");
  const [needle] = ofType(tree, "Line");
  expect(needle.props.stroke).toBe("#0d9488");
  // Pointing to the upper right: the tip is right of and above the hub.
  expect(Number(needle.props.x2)).toBeGreaterThan(Number(needle.props.x1));
  expect(Number(needle.props.y2)).toBeLessThan(Number(needle.props.y1));
  expect(ofType(tree, "Circle")[0].props.fill).toBe("#0d9488");
});

test("takes the size it is given, like the Feather icon it replaces", () => {
  const svg = ofType(render({ size: 22 }), "Svg")[0];
  expect(svg.props.width).toBe(22);
  expect(svg.props.height).toBe(22);
});
