import type { Request, Response } from "express";
import { prisma } from "../lib/prisma";

export async function getMyHirerJobs(req: Request, res: Response) {
  const hirerId = req.currentUser!.id;

  const jobs = await prisma.job.findMany({
    where: { hirerId },
    include: {
      engagements: {
        include: {
          worker: { select: { id: true, name: true } },
          reviews: {
            where: { authorId: hirerId },
            select: { id: true, rating: true, comment: true },
          },
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  return res.status(200).json({ jobs });
}
