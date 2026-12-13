import { Router } from "express";
import { getMe, login, register, syncUser } from "../controllers/auth.controller";
import { requireAuth } from "../middleware/auth";

export const authRouter = Router();

authRouter.post("/register", register);
authRouter.post("/login", login);
authRouter.post("/sync", requireAuth, syncUser);
authRouter.get("/me", requireAuth, getMe);
