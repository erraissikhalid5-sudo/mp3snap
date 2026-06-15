import { Request, Response } from 'express';
import { VideoService } from '../services/video.service.js';
import { conversionQueue } from '../services/queue.service.js';
import logger from '../utils/logger.js';
import { v4 as uuidv4 } from 'uuid';
import { db } from '../config/db.js';
import { jobs, downloads } from '../models/schema.js';
import { eq } from 'drizzle-orm';
import fs from 'fs/promises';
import path from 'path';

export class JobController {
  static async analyze(req: Request, res: Response) {
    const { url } = req.body;

    if (!url) {
      return res.status(400).json({ error: 'URL is required' });
    }

    try {
      const metadata = await VideoService.analyze(url);
      res.json(metadata);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  }

  static async convert(req: Request, res: Response) {
    const { url } = req.body;

    if (!url) {
      return res.status(400).json({ error: 'URL is required' });
    }

    try {
      const jobId = uuidv4();

      // Persist the job record before enqueuing
      await db.insert(jobs).values({
        id: jobId,
        videoUrl: url,
        status: 'pending',
      });

      await conversionQueue.add('convert', { jobId, url });

      res.status(202).json({ jobId, status: 'pending' });
    } catch (error: any) {
      logger.error('Error creating conversion job:', error);
      res.status(500).json({ error: 'Failed to create conversion job' });
    }
  }

  static async getStatus(req: Request, res: Response) {
    const { id } = req.params;

    try {
      const [job] = await db
        .select({
          id: jobs.id,
          status: jobs.status,
          videoUrl: jobs.videoUrl,
          metadata: jobs.metadata,
          error: jobs.error,
          createdAt: jobs.createdAt,
          updatedAt: jobs.updatedAt,
        })
        .from(jobs)
        .where(eq(jobs.id, id))
        .limit(1);

      if (!job) {
        return res.status(404).json({ error: 'Job not found' });
      }

      // If completed, include the download URL
      let downloadUrl: string | undefined;
      if (job.status === 'completed') {
        const [download] = await db
          .select({ id: downloads.id, expiresAt: downloads.expiresAt })
          .from(downloads)
          .where(eq(downloads.jobId, id))
          .limit(1);

        if (download) {
          downloadUrl = `/api/download/${download.id}`;
        }
      }

      res.json({ ...job, downloadUrl });
    } catch (error: any) {
      logger.error('Error fetching job status:', error);
      res.status(500).json({ error: 'Failed to fetch job status' });
    }
  }

  static async download(req: Request, res: Response) {
    const { id } = req.params;

    try {
      const [download] = await db
        .select()
        .from(downloads)
        .where(eq(downloads.id, id))
        .limit(1);

      if (!download) {
        return res.status(404).json({ error: 'Download not found' });
      }

      // Check expiry
      if (download.expiresAt && new Date() > download.expiresAt) {
        return res.status(410).json({ error: 'Download link has expired' });
      }

      // Verify the file still exists on disk
      try {
        await fs.access(download.filePath);
      } catch {
        return res.status(404).json({ error: 'File no longer available on disk' });
      }

      const fileName = download.fileName || path.basename(download.filePath);

      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);

      // Stream the file to avoid loading it all into memory
      const { createReadStream } = await import('fs');
      const stream = createReadStream(download.filePath);
      stream.on('error', (err) => {
        logger.error('Error streaming file:', err);
        if (!res.headersSent) {
          res.status(500).json({ error: 'Error streaming file' });
        }
      });
      stream.pipe(res);
    } catch (error: any) {
      logger.error('Error handling download:', error);
      res.status(500).json({ error: 'Failed to process download request' });
    }
  }
}
