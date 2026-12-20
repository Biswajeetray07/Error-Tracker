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

export function isDBConnected() {
  return mongoose.connection.readyState === mongoose.ConnectionStates.connected;
}
