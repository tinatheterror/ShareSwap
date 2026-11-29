import { Client } from "@replit/object-storage";
import path from "path";
import fs from "fs";
import type { Express, Request, Response } from "express";
import { randomBytes } from "crypto";
import os from "os";
import { isTestProcess } from "@workspace/db/test-database-guard";
import { stripImageMetadata } from "./image-metadata";
import { chooseStorage, TestStorageGuardError } from "./storage-guard";

let client: Client | null = null;
let storageAvailable = false;

// Initialize client lazily to avoid startup failures
async function getClient(): Promise<Client | null> {
  if (client !== null) return storageAvailable ? client : null;
  
  try {
    // A test never touches the real bucket: see storage-guard.ts (it throws for a test bucket that is the real one).
    const choice = chooseStorage();
    if (choice.kind === "local") {
      client = null;
      storageAvailable = false;
      return null;
    }
    const bucketId = choice.bucketId;
    client = bucketId ? new Client({ bucketId }) : new Client();
    // Mark available immediately — avoid using list() as a probe because it can
    // return ok:false on transient errors or with certain bucket configurations,
    // which would permanently disable image serving for the process lifetime.
    // The actual downloadAsBytes call in the route handler is the real availability test.
    storageAvailable = true;
    console.log("[Storage] ✓ Object Storage client initialized - images will persist across redeploys");
  } catch (error: any) {
    if (error instanceof TestStorageGuardError) throw error; // a refusal is not a reason to fall back quietly
    const errorMessage = error?.message || String(error);
    if (errorMessage.includes("bucket name is needed") || errorMessage.includes("REPLIT_OBJECT_STORE_BUCKET_ID")) {
      console.log("[Storage] ⚠ Object Storage not configured. Using local fallback (images may not persist).");
      console.log("[Storage] To enable persistent storage: Tools → Object Storage → Create bucket");
    } else {
      console.log("[Storage] ⚠ Object Storage error:", errorMessage);
    }
    storageAvailable = false;
  }
  
  return storageAvailable ? client : null;
}

// Check storage status on startup
export async function checkStorageStatus(): Promise<{ available: boolean; message: string }> {
  const storageClient = await getClient();
  if (storageClient) {
    return { available: true, message: "Object Storage is active - images persist across redeploys" };
  }
  return { available: false, message: "Using local storage fallback - images may not persist" };
}

// Ensure uploads directory exists
const uploadsDir = "./uploads";
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

export async function uploadToStorage(
  fileBuffer: Buffer,
  filename: string
): Promise<string> {
  // Photos are stored without EXIF/GPS or other metadata (throws UnsupportedImageError for anything that is not a real image).
  fileBuffer = stripImageMetadata(fileBuffer);
  const timestamp = Date.now();
  const ext = path.extname(filename);
  const baseName = path.basename(filename, ext).replace(/[^a-zA-Z0-9-_]/g, '_');
  const storageKey = `images/${baseName}-${timestamp}${ext}`;
  
  const storageClient = await getClient();

  if (storageClient) {
    try {
      const result = await storageClient.uploadFromBytes(storageKey, fileBuffer);
      
      if (!result.ok) {
        throw new Error(`Upload failed: ${result.error}`);
      }
      
      // Return a URL path that our server will serve
      const publicUrl = `/storage/${storageKey}`;
      
      console.log(`[Storage] Uploaded to Object Storage: ${filename} -> ${storageKey}`);
      console.log(`[Storage] Serving URL: ${publicUrl}`);
      
      return publicUrl;
    } catch (error) {
      console.error(`[Storage] Object Storage upload failed, falling back to local:`, error);
    }
  }
  
  // Fallback to local file system
  try {
    const localFilename = `${randomBytes(16).toString('hex')}-${timestamp}${ext}`;
    const localPath = path.join(uploadsDir, localFilename);
    fs.writeFileSync(localPath, fileBuffer);
    
    const localUrl = `/uploads/${localFilename}`;
    console.log(`[Storage] Uploaded locally: ${filename} -> ${localUrl}`);
    
    return localUrl;
  } catch (localError) {
    console.error(`[Storage] Local fallback also failed:`, localError);
    throw new Error(`Failed to upload ${filename}: all storage methods failed`);
  }
}

/**
 * Private files: never reachable by URL. They live under a random key that the public /storage route refuses (PRIVATE_PREFIX) and,
 * without Object Storage, in a folder that is not served statically. Only code that checks who is asking reads them back.
 */
export const PRIVATE_PREFIX = "private/";
// Tests keep private files out of the repository folder.
const privateDir = !isTestProcess() ? "./private-uploads" : path.join(os.tmpdir(), "shareswap-test-private-uploads");

export async function savePrivateFile(fileBuffer: Buffer, ext: string): Promise<string> {
  fileBuffer = stripImageMetadata(fileBuffer);
  const key = `${PRIVATE_PREFIX}${randomBytes(16).toString("hex")}${ext}`;
  const storageClient = await getClient();
  if (storageClient) {
    const result = await storageClient.uploadFromBytes(key, fileBuffer);
    if (result.ok) return key;
    console.error("[Storage] Private upload to Object Storage failed, falling back to local:", result.error);
  }
  fs.mkdirSync(privateDir, { recursive: true });
  fs.writeFileSync(path.join(privateDir, path.basename(key)), fileBuffer, { mode: 0o600 });
  return key;
}

export async function readPrivateFile(key: string): Promise<Buffer | null> {
  if (!key.startsWith(PRIVATE_PREFIX) || key.includes("..")) return null;
  const local = path.join(privateDir, path.basename(key));
  if (fs.existsSync(local)) return fs.readFileSync(local);
  return getFromStorage(key);
}

export async function deletePrivateFile(key: string): Promise<void> {
  if (!key.startsWith(PRIVATE_PREFIX) || key.includes("..")) return;
  const local = path.join(privateDir, path.basename(key));
  if (fs.existsSync(local)) {
    fs.unlinkSync(local);
    return;
  }
  await deleteFromStorage(key);
}

export async function uploadFileToStorage(filePath: string): Promise<string> {
  const fileBuffer = fs.readFileSync(filePath);
  const filename = path.basename(filePath);
  
  return uploadToStorage(fileBuffer, filename);
}

export function getMimeType(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  const mimeTypes: Record<string, string> = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".gif": "image/gif",
    ".webp": "image/webp",
  };
  return mimeTypes[ext] || "application/octet-stream";
}

export async function deleteFromStorage(urlOrKey: string): Promise<void> {
  // Handle local uploads
  if (urlOrKey.startsWith('/uploads/')) {
    const filename = urlOrKey.replace('/uploads/', '');
    const localPath = path.join(uploadsDir, filename);
    try {
      if (fs.existsSync(localPath)) {
        fs.unlinkSync(localPath);
        console.log(`[Storage] Deleted local file: ${localPath}`);
      }
    } catch (error) {
      console.error(`[Storage] Local delete failed for ${localPath}:`, error);
    }
    return;
  }
  
  // Handle Object Storage
  const storageKey = urlOrKey.startsWith('/storage/') 
    ? urlOrKey.replace('/storage/', '') 
    : urlOrKey;
    
  const storageClient = await getClient();
  if (!storageClient) {
    console.log(`[Storage] Cannot delete ${storageKey}: Object Storage not available`);
    return;
  }
  
  try {
    const result = await storageClient.delete(storageKey);
    if (result.ok) {
      console.log(`[Storage] Deleted from Object Storage: ${storageKey}`);
    }
  } catch (error) {
    console.error(`[Storage] Delete failed for ${storageKey}:`, error);
  }
}

/** A public image (item photo, profile photo, ...) as stored, and when it was uploaded. */
export interface StoredImage { url: string; uploadedAt: number }

// uploadToStorage names a file `<name>-<milliseconds><ext>` (Object Storage key `images/...`, or a random name under ./uploads).
const UPLOAD_TIMESTAMP = /-(\d{13})(\.[A-Za-z0-9]+)?$/;

/**
 * Every public image in storage with the time it was uploaded: the `images/` keys in Object Storage and the files in ./uploads (the
 * local fallback). The upload time comes from the file name; a local file without one uses its modified time, and an Object
 * Storage key without one is left out, so it can never be treated as old. Private files are never listed.
 */
export async function listPublicImages(): Promise<StoredImage[]> {
  const found: StoredImage[] = [];
  const storageClient = await getClient();
  if (storageClient) {
    const result = await storageClient.list({ prefix: "images/" });
    if (!result.ok) throw new Error(`Could not list Object Storage images: ${result.error?.message ?? "unknown error"}`);
    for (const object of result.value) {
      const stamp = UPLOAD_TIMESTAMP.exec(object.name)?.[1];
      if (stamp) found.push({ url: `/storage/${object.name}`, uploadedAt: Number(stamp) });
    }
  }
  if (fs.existsSync(uploadsDir)) {
    for (const name of fs.readdirSync(uploadsDir)) {
      const full = path.join(uploadsDir, name);
      let stat: fs.Stats;
      try { stat = fs.statSync(full); } catch { continue; }
      if (!stat.isFile()) continue;
      const stamp = UPLOAD_TIMESTAMP.exec(name)?.[1];
      found.push({ url: `/uploads/${name}`, uploadedAt: stamp ? Number(stamp) : stat.mtimeMs });
    }
  }
  return found;
}

export async function getFromStorage(storageKey: string): Promise<Buffer | null> {
  const storageClient = await getClient();
  if (!storageClient) return null;
  
  try {
    const result = await storageClient.downloadAsBytes(storageKey);
    if (result.ok) {
      return result.value[0];
    }
    return null;
  } catch (error) {
    console.error(`[Storage] Download failed for ${storageKey}:`, error);
    return null;
  }
}

// Setup express route to serve files from object storage
export function setupStorageRoutes(app: Express): void {
  // Storage status check endpoint
  app.get("/api/storage/status", async (req: Request, res: Response) => {
    const status = await checkStorageStatus();
    res.json(status);
  });
  
  app.get("/storage/*path", async (req: Request, res: Response) => {
    const storageKey = req.path.replace("/storage/", "");
    // Private files are only served by the route that checks who is asking.
    if (decodeURIComponent(storageKey).startsWith(PRIVATE_PREFIX)) {
      res.status(404).send("File not found");
      return;
    }
    
    const storageClient = await getClient();
    if (!storageClient) {
      return res.status(404).send("Storage not configured");
    }
    
    try {
      const result = await storageClient.downloadAsBytes(storageKey);
      
      if (!result.ok) {
        console.log(`[Storage] File not found: ${storageKey}`);
        return res.status(404).send("File not found");
      }
      
      const buffer = result.value[0];
      const mimeType = getMimeType(storageKey);
      
      // Set caching headers for performance
      res.set({
        "Content-Type": mimeType,
        "Cache-Control": "public, max-age=31536000, immutable",
        "Access-Control-Allow-Origin": "*",
      });
      
      res.send(buffer);
    } catch (error) {
      console.error(`[Storage] Error serving ${storageKey}:`, error);
      res.status(500).send("Error loading file");
    }
  });
  
  console.log("[Storage] Routes configured at /storage/*");
}
