import type { SessionInfo } from "./api";

// Server code only: LIFEOS_ALLOWED_USER_IDS does not exist in the browser.
export function isLifeOsUser(user: Pick<SessionInfo, "userId" | "role"> | null | undefined): boolean {
  if (!user) return false;
  if ((user.role || "").toLowerCase() === "admin") return true;
  if (!user.userId) return false;
  return (process.env.LIFEOS_ALLOWED_USER_IDS || "")
    .split(",")
    .map((s) => s.trim())
    .includes(user.userId);
}
