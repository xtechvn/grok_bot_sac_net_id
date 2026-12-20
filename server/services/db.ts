import { MongoClient, type Db } from "mongodb";
import { config } from "../config.js";

let client: MongoClient | null = null;
let db: Db | null = null;

/**
 * Connect to MongoDB when MONGODB_URI is set. Returns null (→ JSON file store) when unset or unreachable.
 */
export async function connectMongo(): Promise<Db | null> {
  if (!config.mongodbUri) return null;
  try {
    const c = new MongoClient(config.mongodbUri, { serverSelectionTimeoutMS: 3000, connectTimeoutMS: 3000 });
    await c.connect();
    const d = c.db(config.mongodbDb);
    await d.command({ ping: 1 });
    client = c;
    db = d;
    console.log(`[db] MongoDB đã kết nối (db: ${config.mongodbDb})`);
  } catch (e) {
    console.warn("[db] Không kết nối được MongoDB — dùng lưu file JSON:", (e as Error).message);
    await client?.close().catch(() => undefined);
    client = null;
    db = null;
  }
  return db;
}

export function getMongoDb(): Db | null {
  return db;
}

export function dbBackend(): "mongodb" | "file" {
  return db ? "mongodb" : "file";
}

export async function closeMongo(): Promise<void> {
  const c = client;
  client = null;
  db = null;
  if (c) await c.close().catch(() => undefined);
}
