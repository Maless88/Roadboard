import { afterEach, describe, expect, it, vi } from "vitest";
import { isLifeOsUser } from "./access";


function check(user: object | null | undefined, allowedIds = ""): boolean {

  vi.stubEnv("LIFEOS_ALLOWED_USER_IDS", allowedIds);
  vi.stubEnv("LIFEOS_ALLOWED_USERNAMES", "Admin,listed-name");

  return isLifeOsUser(user as Parameters<typeof isLifeOsUser>[0]);
}


describe("isLifeOsUser", () => {

  afterEach(() => {
    vi.unstubAllEnvs();
  });


  it("allows an administrator with any username and an empty list", () => {
    expect(check({ userId: "u1", username: "someone", role: "admin" })).toBe(true);
  });


  it("allows an ordinary user whose id is listed", () => {
    expect(check({ userId: "u1", username: "someone", role: "developer" }, " u0 , u1 ,")).toBe(true);
  });


  it.each([
    ["username Admin", { userId: "u1", username: "Admin" }, "u0"],
    ["username admin", { userId: "u1", username: "admin" }, ""],
    ["username in LIFEOS_ALLOWED_USERNAMES", { userId: "u1", username: "listed-name" }, "u0"],
    ["username equal to a listed id", { userId: "u1", username: "u0" }, "u0"],
    ["id differing by case", { userId: "U0", username: "someone" }, "u0"],
    ["missing id, empty list", { username: "someone" }, ""],
    ["empty id, empty list", { userId: "", username: "someone" }, ""],
    ["missing id, list of blanks", { username: "someone" }, " , ,"],
    ["empty id, list of blanks", { userId: "", username: "someone" }, " , ,"],
  ])("refuses an ordinary user: %s", (_case, user, allowedIds) => {
    expect(check({ ...user, role: "developer" }, allowedIds)).toBe(false);
  });


  it.each([null, undefined])("refuses a missing user (%s)", (user) => {
    expect(check(user, "u0")).toBe(false);
  });
});
