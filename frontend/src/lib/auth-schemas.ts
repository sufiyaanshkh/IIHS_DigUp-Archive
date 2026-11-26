import { z } from "zod";

const email = z.string().trim().email("Enter a valid email address.");
export const passwordSchema = z.string()
  .refine((value) => [...value].length >= 8 && [...value].length <= 128, "Use 8 to 128 characters.")
  .refine((value) => /[A-Za-z]/.test(value) && /[0-9]/.test(value) && /[\p{P}\p{S}]/u.test(value),
    "Include a letter, a number, and a special character.");

export const loginSchema = z.object({ email, password: z.string().min(1, "Enter your password.") });
export const registerSchema = z.object({
  fullName: z.string().trim().min(2, "Enter your full name."),
  // The organisation's accepted email domains have not yet been configured.
  email,
  password: passwordSchema,
  confirmPassword: z.string().min(1, "Confirm your password."),
  terms: z.boolean().refine(Boolean, "Please acknowledge the terms and privacy notice."),
}).refine((value) => value.password === value.confirmPassword, { path: ["confirmPassword"], message: "Passwords do not match." });
export const emailSchema = z.object({ email });
export const resetPasswordSchema = z.object({ password: passwordSchema, confirmPassword: z.string().min(1, "Confirm your password.") }).refine((value) => value.password === value.confirmPassword, { path: ["confirmPassword"], message: "Passwords do not match." });

export type LoginValues = z.infer<typeof loginSchema>;
export type RegisterValues = z.infer<typeof registerSchema>;
export type EmailValues = z.infer<typeof emailSchema>;
export type ResetPasswordValues = z.infer<typeof resetPasswordSchema>;

export function passwordStrength(value: string) {
  if (!value) return 0;
  let score = 0;
  if ([...value].length >= 8) score++;
  if (/[A-Za-z]/.test(value)) score++;
  if (/[0-9]/.test(value)) score++;
  if (/[\p{P}\p{S}]/u.test(value)) score++;
  return score;
}
