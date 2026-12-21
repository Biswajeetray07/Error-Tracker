// Test accounts for the scripts. Sign-up emails a 6-digit code that a script cannot read, so:
// - createVerifiedUser() writes a ready account straight into MongoDB (scripts that only need
//   someone signed in), then the script logs in through the API;
// - setSignupCode() / setResetCode() replace the emailed code's hash with a known code, so a
//   script can run the real verify and reset routes. Needs connectDB() first.
import { hashOTP } from "../../src/auth/otp.js";
import { hashPassword } from "../../src/auth/password.js";
import { hashToken } from "../../src/auth/tokens.js";
import { AuthSessionModel, PasswordResetModel, PendingRegistrationModel, UserModel } from "../../src/models/index.js";

/** A verified account (no email sent); returns its id */
export async function createVerifiedUser(email: string, name: string, password: string): Promise<string> {
  const user = await UserModel.create({
    email,
    name,
    passwordHash: await hashPassword(password),
    isEmailVerified: true,
    verifiedAt: new Date(),
  });
  return String(user._id);
}

/** Makes `code` the valid code of the sign-up behind this registration token */
export async function setSignupCode(registrationToken: string, code: string): Promise<void> {
  const result = await PendingRegistrationModel.updateOne(
    { tokenHash: hashToken(registrationToken) },
    { $set: { otpHash: hashOTP(code, "email-verification") } },
  );
  if (result.matchedCount !== 1) throw new Error("No pending sign-up for this registration token");
}

/** Makes `code` the valid code of this account's latest password reset */
export async function setResetCode(email: string, code: string): Promise<void> {
  const user = await UserModel.findOne({ email }).lean();
  const reset = user && (await PasswordResetModel.findOne({ userId: user._id, consumedAt: null }).sort({ createdAt: -1 }).lean());
  if (!reset) throw new Error(`No password reset for ${email}`);
  await PasswordResetModel.updateOne({ _id: reset._id }, { $set: { otpHash: hashOTP(code, "password-reset") } });
}

/** Removes test accounts and everything the auth module stored for them */
export async function deleteTestUsers(emails: string[]): Promise<void> {
  const users = await UserModel.find({ email: { $in: emails } }, { _id: 1 }).lean();
  const ids = users.map((u) => u._id);
  await Promise.all([
    AuthSessionModel.deleteMany({ userId: { $in: ids } }),
    PasswordResetModel.deleteMany({ userId: { $in: ids } }),
    PendingRegistrationModel.deleteMany({ email: { $in: emails } }),
    UserModel.deleteMany({ _id: { $in: ids } }),
  ]);
}
