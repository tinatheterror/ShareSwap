import { describe, expect, it } from "vitest";
import { inboxEventPreview } from "./inbox-preview";

describe("inbox preview of a request event", () => {
  it("a cancellation by the other person names them: '🚫 Tina L. cancelled the request'", () => {
    expect(inboxEventPreview({ previewEventType: "request_cancelled", previewSentByMe: false }, "Tina L.")).toBe("🚫 Tina L. cancelled the request");
  });
  it("one's own cancellation says You", () => {
    expect(inboxEventPreview({ previewEventType: "request_cancelled", previewSentByMe: true }, "Tina L.")).toBe("🚫 You cancelled the request");
  });
  it("an ordinary message is left alone", () => {
    expect(inboxEventPreview({ previewEventType: null, previewSentByMe: false }, "Tina L.")).toBeNull();
    expect(inboxEventPreview({}, "Tina L.")).toBeNull();
  });
});
