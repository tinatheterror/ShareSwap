import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The website's tab icon and home-screen icons: the white ShareSwap symbol on #0CB992, linked from index.html (the old placeholder was an
// orange square nothing linked to).

// `pnpm run test` runs from this package's folder.
const root = (p: string) => resolve(process.cwd(), p);
const html = readFileSync(root("index.html"), "utf8");
const png = (name: string) => {
  const b = readFileSync(root(`public/${name}`));
  expect(b.subarray(1, 4).toString()).toBe("PNG");
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), colorType: b[25] }; // IHDR: 2 = RGB (no alpha), 6 = RGBA
};

describe("website icons", () => {
  it("index.html links the tab icons, the iPhone home-screen icon and the manifest, and every linked file exists", () => {
    const hrefs = [...html.matchAll(/<link\s+rel="(?:icon|shortcut icon|apple-touch-icon|manifest)"[^>]*href="([^"]+)"/g)].map((m) => m[1]);
    expect(hrefs).toEqual(expect.arrayContaining(["/favicon.svg", "/favicon-32x32.png", "/favicon-16x16.png", "/favicon.ico", "/apple-touch-icon.png", "/site.webmanifest"]));
    for (const href of hrefs) expect(existsSync(root(`public${href}`)), href).toBe(true);
  });

  it("the favicon is in the new teal and the orange placeholder is gone", () => {
    const svg = readFileSync(root("public/favicon.svg"), "utf8");
    expect(svg.toLowerCase()).toContain("#0cb992");
    expect(svg).toContain("#FFFFFF");
    expect(svg.toLowerCase()).not.toContain("#ff3c00");
  });

  it("the home-screen icons are opaque squares of the right size (iOS and Android round them themselves)", () => {
    expect(png("apple-touch-icon.png")).toEqual({ width: 180, height: 180, colorType: 2 });
    expect(png("icon-192.png")).toEqual({ width: 192, height: 192, colorType: 2 });
    expect(png("icon-512.png")).toEqual({ width: 512, height: 512, colorType: 2 });
  });

  it("the tab icons are 16 and 32 pixels, and the .ico holds 16, 32 and 48", () => {
    expect(png("favicon-16x16.png")).toMatchObject({ width: 16, height: 16 });
    expect(png("favicon-32x32.png")).toMatchObject({ width: 32, height: 32 });
    const ico = readFileSync(root("public/favicon.ico"));
    expect([ico.readUInt16LE(0), ico.readUInt16LE(2), ico.readUInt16LE(4)]).toEqual([0, 1, 3]); // reserved, type icon, three images
  });

  it("the manifest names the app, points at icons that exist, and does not change how the site opens", () => {
    const manifest = JSON.parse(readFileSync(root("public/site.webmanifest"), "utf8"));
    expect(manifest.name).toBe("ShareSwap");
    expect(manifest.display).toBe("browser");
    expect(manifest.theme_color.toLowerCase()).toBe("#0cb992");
    for (const icon of manifest.icons) expect(existsSync(root(`public${icon.src}`)), icon.src).toBe(true);
  });
});
