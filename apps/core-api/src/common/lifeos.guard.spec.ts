import { ForbiddenException, type ExecutionContext } from "@nestjs/common";
import { LifeOsGuard } from "./lifeos.guard";


function check(user: unknown, allowedIds = ""): boolean {

  vi.stubEnv("LIFEOS_ALLOWED_USER_IDS", allowedIds);
  vi.stubEnv("LIFEOS_ALLOWED_USERNAMES", "Admin,listed-name");

  return new LifeOsGuard().canActivate({
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext);
}


describe("LifeOsGuard", () => {

  afterEach(() => {
    vi.unstubAllEnvs();
  });


  it("allows an administrator with any username and an empty list", () => {
    expect(check({ userId: "u1", username: "someone", role: "admin", source: "web" })).toBe(true);
  });


  it("allows an ordinary user whose id is listed", () => {
    expect(check({ userId: "u1", username: "someone", role: "developer", source: "web" }, " u0 , u1 ,")).toBe(true);
  });


  it("allows an MCP request", () => {
    expect(check({ userId: "u1", username: "mcp-agent", source: "mcp" })).toBe(true);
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
    expect(() => check({ ...user, role: "developer", source: "web" }, allowedIds)).toThrow(ForbiddenException);
  });


  it("refuses a missing user", () => {
    expect(() => check(undefined, "u0")).toThrow(ForbiddenException);
  });
});
