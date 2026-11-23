jest.mock("@expo/vector-icons", () => ({ Feather: "Feather" }));
jest.mock("expo-image-manipulator", () => ({ manipulateAsync: jest.fn(), SaveFormat: { JPEG: "jpeg" } }));
jest.mock("@/hooks/useColors", () => ({ useColors: () => ({}) }));
import { centredCrop } from "../PhotoEditorModal";

describe("centredCrop", () => {
  it("keeps the whole photo with no ratio", () => {
    expect(centredCrop(400, 300, null)).toEqual({ originX: 0, originY: 0, width: 400, height: 300 });
  });
  it("crops a landscape photo to a centred square", () => {
    expect(centredCrop(400, 300, 1)).toEqual({ originX: 50, originY: 0, width: 300, height: 300 });
  });
  it("crops a portrait photo to a centred 16:9 band", () => {
    expect(centredCrop(300, 400, 16 / 9)).toEqual({ originX: 0, originY: 116, width: 300, height: 169 });
  });
});
