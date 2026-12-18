import test from "node:test";
import assert from "node:assert/strict";
import { loadSource } from "./source-loader.mjs";

const { passwordSchema, registerSchema, resetPasswordSchema } = loadSource("src/lib/auth-schemas.ts");

test("password policy requires length, ASCII letter, digit and special character", () => {
  for (const password of ["Ab1!", "1234567!", "abcdefg!", "abcdefg1", "abcdefg1 "]) {
    assert.equal(passwordSchema.safeParse(password).success, false, password);
  }
  for (const password of ["aaaaaa1!", " aaaaa1!", "a".repeat(126) + "1!"]) {
    assert.equal(passwordSchema.safeParse(password).success, true, password);
  }
  assert.equal(passwordSchema.safeParse("a".repeat(127) + "1!").success, false);
});

test("registration and reset reject mismatched confirmations", () => {
  assert.equal(registerSchema.safeParse({
    fullName: "Test User", email: "test@example.org", password: "aaaaaa1!",
    confirmPassword: "aaaaaa2!", terms: true,
  }).success, false);
  assert.equal(resetPasswordSchema.safeParse({
    password: "aaaaaa1!", confirmPassword: "aaaaaa2!",
  }).success, false);
});
