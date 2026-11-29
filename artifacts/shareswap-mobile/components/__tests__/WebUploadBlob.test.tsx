import { webUploadBlob } from "../../lib/itemFormConstants";

// On the web a picked photo is read back as a blob, and the server only accepts JPEG, PNG, GIF and WebP. A blob with no type or an
// unsupported one (octet-stream, HEIC) was refused by the server, which showed up as "Something went wrong on our side".

const asset = (over: Record<string, unknown> = {}) => ({ uri: "blob:http://localhost/abc", width: 10, height: 10, ...over }) as any;

describe("webUploadBlob", () => {
  it("leaves a blob the server accepts as it is", async () => {
    const blob = new Blob(["x"], { type: "image/png" });
    expect(await webUploadBlob(blob, asset())).toBe(blob);
  });

  it("labels image/jpg as image/jpeg", async () => {
    const result = await webUploadBlob(new Blob(["x"], { type: "image/jpg" }), asset());
    expect(result.type).toBe("image/jpeg");
  });

  it("labels a blob with no type, or an unsupported one, by what the picker said it was", async () => {
    expect((await webUploadBlob(new Blob(["x"], { type: "" }), asset({ mimeType: "image/webp" }))).type).toBe("image/webp");
    expect((await webUploadBlob(new Blob(["x"], { type: "application/octet-stream" }), asset({ mimeType: "image/png" }))).type).toBe("image/png");
  });

  it("labels a blob with no type and no picker type by its extension, defaulting to JPEG", async () => {
    expect((await webUploadBlob(new Blob(["x"], { type: "" }), asset({ uri: "blob:http://localhost/photo.png" }))).type).toBe("image/png");
    expect((await webUploadBlob(new Blob(["x"], { type: "application/octet-stream" }), asset())).type).toBe("image/jpeg");
  });

  it("refuses a HEIC photo the browser cannot convert, with a message, instead of sending it labelled as something else", async () => {
    await expect(webUploadBlob(new Blob(["x"], { type: "image/heic" }), asset({ mimeType: "image/heic" }))).rejects.toThrow(/HEIC.*can't be uploaded from a browser/);
    await expect(webUploadBlob(new Blob(["x"], { type: "" }), asset({ mimeType: "image/avif" }))).rejects.toThrow(/AVIF/);
  });
});
