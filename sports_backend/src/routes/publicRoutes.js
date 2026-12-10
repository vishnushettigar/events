import express from 'express';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import * as eventService from '../services/eventService.js';
import prisma from '../utils/prismaClient.js';

const router = express.Router();

// Public, read-only, GET-only: any origin may read it, no credentials.
router.use(cors({ origin: '*', methods: ['GET', 'OPTIONS'], optionsSuccessStatus: 200 }));
router.use((req, res, next) => {
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  next();
});

const publicLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later.' }
});
router.use(publicLimiter);

// The report is expensive (one query set per temple), so cache per year.
const CACHE_TTL_MS = 60 * 1000;
const cache = new Map(); // year -> { expires, data }

async function buildPointsTable(year) {
  const temples = await prisma.mst_temple.findMany({
    where: { is_deleted: false },
    select: { id: true, name: true }
  });

  const rows = await Promise.all(
    temples.map(async (temple) => {
      try {
        const report = await eventService.generateTempleReport(temple.id, { year });
        return { name: temple.name, total_points: report.stats.total_points || 0 };
      } catch (error) {
        console.error(`Public points table: failed for temple ${temple.id}:`, error);
        return { name: temple.name, total_points: 0 };
      }
    })
  );

  rows.sort((a, b) => b.total_points - a.total_points || a.name.localeCompare(b.name));

  // Competition ranking: equal points share a rank (1, 2, 2, 4).
  let rank = 0;
  return rows.map((row, i) => {
    if (i === 0 || row.total_points !== rows[i - 1].total_points) rank = i + 1;
    return { rank, name: row.name, total_points: row.total_points };
  });
}

/**
 * @swagger
 * /api/public/points-table:
 *   get:
 *     tags: [Public]
 *     summary: Public temple points table
 *     description: Ranked temples with total points. No ids or contact details. Cached for 60 seconds.
 *     parameters:
 *       - in: query
 *         name: year
 *         schema:
 *           type: integer
 *         description: Event year (defaults to current year)
 *     responses:
 *       200:
 *         description: Ranked list of temples
 *       400:
 *         description: Invalid year
 */
router.get('/points-table', async (req, res) => {
  try {
    const year = req.query.year ? Number(req.query.year) : new Date().getFullYear();
    if (!Number.isInteger(year) || year < 2000 || year > 2100) {
      return res.status(400).json({ error: 'Invalid year' });
    }

    let entry = cache.get(year);
    if (!entry || entry.expires < Date.now()) {
      entry = { expires: Date.now() + CACHE_TTL_MS, data: await buildPointsTable(year) };
      cache.set(year, entry);
    }

    res.setHeader('Cache-Control', 'public, max-age=60');
    res.json({ year, updated_at: new Date(entry.expires - CACHE_TTL_MS).toISOString(), temples: entry.data });
  } catch (error) {
    console.error('Error building public points table:', error);
    res.status(500).json({ error: 'Failed to fetch points table' });
  }
});

export default router;
