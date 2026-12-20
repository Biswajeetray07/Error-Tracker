// Give the "Demo App" project (made by `npm run seed`, before logins existed)
// to your dashboard account, so you can see its issues after logging in.
//
//   npm run claim:demo -- you@example.com
import { connectDB, disconnectDB } from "../src/db.js";
import { ProjectModel, UserModel } from "../src/models/index.js";

async function main() {
  const email = process.argv[2]?.toLowerCase();
  if (!email) throw new Error("Usage: npm run claim:demo -- you@example.com");

  await connectDB();
  const user = await UserModel.findOne({ email }).lean();
  if (!user) throw new Error(`No account for ${email}. Sign up first (see the Phase 9 commands).`);

  const result = await ProjectModel.updateOne({ name: "Demo App" }, { $set: { ownerId: user._id } });
  console.log(
    result.matchedCount === 0
      ? "No Demo App project. Run: npm run seed"
      : `Demo App now belongs to ${email}.`,
  );
}

main()
  .catch((err) => {
    console.error(err.message ?? err);
    process.exitCode = 1;
  })
  .finally(() => disconnectDB());
