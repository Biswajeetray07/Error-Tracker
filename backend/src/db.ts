import mongoose from "mongoose";
import { config } from "./config.js";
// Importing the models registers them with mongoose before syncIndexes runs.
import "./models/index.js";

// Build indexes ourselves (below) instead of in the background, so the unique
// indexes that grouping and idempotency depend on exist before any write.
mongoose.set("autoIndex", false);

export async function connectDB() {
  await mongoose.connect(config.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.syncIndexes();
  console.log(`MongoDB connected: ${mongoose.connection.name}`);
}

export async function disconnectDB() {
  await mongoose.disconnect();
}

/**
 * Transactions (used by the worker) only work on a replica set. Atlas and the
 * Docker image are replica sets already; a fresh local install is not.
 */
export async function assertReplicaSet() {
  const hello = await mongoose.connection.db!.admin().command({ hello: 1 });
  if (hello.setName) return;

  console.error(`
MongoDB is running as a standalone server, but the worker needs a replica set
(it saves each event and its issue count in one transaction).

One-time fix: run in PowerShell as Administrator:

  $cfg = "C:\\Program Files\\MongoDB\\Server\\8.3\\bin\\mongod.cfg"
  (Get-Content $cfg) -replace '^#replication:', "replication:\`n  replSetName: rs0" | Set-Content $cfg
  Restart-Service MongoDB
  mongosh --quiet --eval "rs.initiate({_id:'rs0', members:[{_id:0, host:'127.0.0.1:27017'}]})"
`);
  process.exit(1);
}

export function isDBConnected() {
  return mongoose.connection.readyState === mongoose.ConnectionStates.connected;
}
