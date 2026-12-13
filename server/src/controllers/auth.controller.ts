import { z } from "zod";
import { Role } from "@prisma/client";
import type { Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { hashPassword, newUserSubject, signJwt, verifyPassword } from "../lib/jwt";

// ── Zod schemas ────────────────────────────────────────────────────────────
const syncSchema = z.object({
  role: z.enum(["HIRER", "WORKER"]).optional(),
});

// ── Helpers ────────────────────────────────────────────────────────────────
const USER_SELECT = {
  id: true,
  clerkId: true,
  email: true,
  name: true,
  role: true,
  roleTitle: true,
  bio: true,
  hourlyRate: true,
  languages: true,
  skills: true,
  documents: true,
  country: true,
  addressLine1: true,
  addressLine2: true,
  city: true,
  onboardingComplete: true,
  createdAt: true,
  updatedAt: true,
} as const;

// ── Controllers ────────────────────────────────────────────────────────────

export async function syncUser(req: Request, res: Response) {
  try {
    const parse = syncSchema.safeParse(req.body);
    if (!parse.success) {
      return res.status(400).json({
        message: "Validation failed",
        errors: parse.error.issues.map((e) => ({
          field: e.path.join("."),
          message: e.message,
        })),
      });
    }

    const { role } = parse.data;
    // Fetch current user to prevent role from being overwritten after onboarding
    const existing = await prisma.user.findUnique({
      where: { clerkId: req.auth!.userId },
      select: { role: true },
    });

    const user = await prisma.user.upsert({
      where: { clerkId: req.auth!.userId },
      create: {
        clerkId: req.auth!.userId,
        email: `unknown-${req.auth!.userId}@local.invalid`,
        name: "User",
        ...(role ? { role: role as Role } : {}),
      },
      update: {
        // Only set role if not already assigned (one-role enforcement)
        ...(role && !existing?.role ? { role: role as Role } : {}),
      },
      select: USER_SELECT,
    });

    return res.status(200).json({ user });
  } catch (err) {
    console.error("syncUser error:", err);
    return res.status(500).json({ message: "Internal server error" });
  }
}

export async function register(req: Request, res: Response) {
  const parse = z.object({ name: z.string().trim().min(1).max(200), email: z.string().email(), password: z.string().min(8).max(128) }).safeParse(req.body);
  if (!parse.success) return res.status(400).json({ message: "Enter a valid name, email, and password of at least 8 characters." });
  const email = parse.data.email.toLowerCase();
  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) return res.status(409).json({ message: "An account with this email already exists." });
  const clerkId = newUserSubject();
  const user = await prisma.user.create({ data: { clerkId, email, name: parse.data.name, passwordHash: await hashPassword(parse.data.password) }, select: USER_SELECT });
  return res.status(201).json({ token: signJwt(clerkId), user });
}

export async function login(req: Request, res: Response) {
  const parse = z.object({ email: z.string().email(), password: z.string().min(1) }).safeParse(req.body);
  if (!parse.success) return res.status(400).json({ message: "Enter a valid email and password." });
  const user = await prisma.user.findUnique({ where: { email: parse.data.email.toLowerCase() }, select: { ...USER_SELECT, passwordHash: true } });
  if (!user?.passwordHash || !(await verifyPassword(parse.data.password, user.passwordHash))) return res.status(401).json({ message: "Invalid email or password." });
  const { passwordHash: _passwordHash, ...publicUser } = user;
  return res.status(200).json({ token: signJwt(user.clerkId), user: publicUser });
}

export async function getMe(req: Request, res: Response) {
  try {
    const user = await prisma.user.findUnique({
      where: { clerkId: req.auth!.userId },
      select: USER_SELECT,
    });

    if (!user) {
      return res.status(404).json({ message: "User profile not found" });
    }

    return res.status(200).json({ user });
  } catch (err) {
    console.error("getMe error:", err);
    return res.status(500).json({ message: "Internal server error" });
  }
}
