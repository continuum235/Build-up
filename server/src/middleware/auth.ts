import type { NextFunction, Request, Response } from "express";
import { verifyJwt } from "../lib/jwt";

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
  if (!token) {
    return res.status(401).json({ message: "Unauthorized" });
  }
  try {
    const payload = verifyJwt(token);
    req.auth = { userId: payload.sub, sessionId: null };
  } catch {
    return res.status(401).json({ message: "Invalid or expired session" });
  }

  return next();
}
