// @vitest-environment node
// auth.ts is server-only; run in Node so `jose`'s Uint8Array checks pass
// (jsdom's Uint8Array comes from a different realm and fails instanceof).
import { describe, test, expect, vi, beforeEach } from "vitest";
import { jwtVerify } from "jose";

// `createSession` writes an httpOnly cookie via `next/headers`. Mock the cookie
// store (shared through `vi.hoisted` so it exists before the hoisted `vi.mock`
// factory runs) and stub `server-only`, which throws outside a React Server
// Component.
const { mockSet, mockCookieStore } = vi.hoisted(() => {
  const mockSet = vi.fn();
  return {
    mockSet,
    mockCookieStore: { set: mockSet, get: vi.fn(), delete: vi.fn() },
  };
});

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => mockCookieStore),
}));

import { createSession } from "@/lib/auth";

// Must match the secret derivation in auth.ts.
const JWT_SECRET = new TextEncoder().encode(
  process.env.JWT_SECRET || "development-secret-key"
);
const COOKIE_NAME = "auth-token";

// Pull the (name, value, options) the cookie was set with out of the spy.
function getSetCall() {
  expect(mockSet).toHaveBeenCalledTimes(1);
  const [name, value, options] = mockSet.mock.calls[0];
  return { name, value, options };
}

describe("createSession", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("sets the auth-token cookie once", async () => {
    await createSession("user-123", "test@example.com");

    const { name, value } = getSetCall();
    expect(name).toBe(COOKIE_NAME);
    expect(typeof value).toBe("string");
    expect(value.length).toBeGreaterThan(0);
  });

  test("stores a JWT that verifies and carries the user identity", async () => {
    await createSession("user-123", "test@example.com");

    const { value: token } = getSetCall();
    const { payload } = await jwtVerify(token, JWT_SECRET);

    expect(payload.userId).toBe("user-123");
    expect(payload.email).toBe("test@example.com");
  });

  test("signs the token with HS256 and standard claims", async () => {
    await createSession("user-123", "test@example.com");

    const { value: token } = getSetCall();
    const { payload, protectedHeader } = await jwtVerify(token, JWT_SECRET);

    expect(protectedHeader.alg).toBe("HS256");
    expect(payload.iat).toBeTypeOf("number");
    expect(payload.exp).toBeTypeOf("number");
    // Token expiry is set to 7 days from issuance.
    expect(payload.exp! - payload.iat!).toBe(7 * 24 * 60 * 60);
  });

  test("uses hardened cookie options (httpOnly, lax, root path)", async () => {
    await createSession("user-123", "test@example.com");

    const { options } = getSetCall();
    expect(options).toMatchObject({
      httpOnly: true,
      sameSite: "lax",
      path: "/",
    });
    expect(options.expires).toBeInstanceOf(Date);
  });

  test("does not mark the cookie secure outside production", async () => {
    // Vitest runs with NODE_ENV = "test", so `secure` should be false.
    await createSession("user-123", "test@example.com");

    const { options } = getSetCall();
    expect(options.secure).toBe(false);
  });

  test("sets the cookie to expire roughly 7 days out", async () => {
    const before = Date.now();
    await createSession("user-123", "test@example.com");
    const after = Date.now();

    const { options } = getSetCall();
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    const expiresAt = (options.expires as Date).getTime();

    expect(expiresAt).toBeGreaterThanOrEqual(before + sevenDaysMs);
    expect(expiresAt).toBeLessThanOrEqual(after + sevenDaysMs);
  });

  test("embeds the same expiry in both the cookie and the token payload", async () => {
    await createSession("user-123", "test@example.com");

    const { value: token, options } = getSetCall();
    const { payload } = await jwtVerify(token, JWT_SECRET);

    // exp is in seconds; the cookie `expires` is the same instant in ms.
    const cookieExpSeconds = Math.floor(
      (options.expires as Date).getTime() / 1000
    );
    expect(payload.exp).toBe(cookieExpSeconds);
  });

  test("encodes the provided values, not hardcoded ones", async () => {
    await createSession("another-user", "someone@else.com");

    const { value: token } = getSetCall();
    const { payload } = await jwtVerify(token, JWT_SECRET);

    expect(payload.userId).toBe("another-user");
    expect(payload.email).toBe("someone@else.com");
  });
});
