import { Worker, Job } from 'bullmq';
import { VideoService } from '../services/video.service.js';
import logger from '../utils/logger.js';
import path from 'path';
import { config } from '../config/index.js';
import fs from 'fs/promises';
import { db } from '../config/db.js';
import { jobs, downloads } from '../models/schema.js';
import { eq } from 'drizzle-orm';

const connection = {
  host: config.redis.host,
  port: config.redis.port,
  password: config.redis.password,
};

export const conversionWorker = new Worker(
  'conversion-queue',
  async (job: Job) => {
    const { jobId, url } = job.data;
    logger.info(`Processing conversion for job ${jobId}`);

    // Mark job as processing
    await db
      .update(jobs)
      .set({ status: 'processing', updatedAt: new Date() })
      .where(eq(jobs.id, jobId));

    const outputDir = path.join(config.storage.path, jobId);
    const outputPath = path.join(outputDir, 'audio.mp3');

    try {
      await fs.mkdir(outputDir, { recursive: true });

      await VideoService.downloadAndConvert(url, outputPath);

      // Verify the output file exists
      await fs.access(outputPath);

      const fileName = 'audio.mp3';

      // Record the download entry
      await db.insert(downloads).values({
        jobId,
        filePath: outputPath,
        fileName,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000), // 24h expiry
      });

      // Mark job as completed
      await db
        .update(jobs)
        .set({ status: 'completed', updatedAt: new Date() })
        .where(eq(jobs.id, jobId));

      logger.info(`Successfully converted job ${jobId}`);

      return { filePath: outputPath };
    } catch (error) {
      logger.error(`Failed to process job ${jobId}:`, error);

      // Mark job as failed with error message
      await db
        .update(jobs)
        .set({
          status: 'failed',
          error: error instanceof Error ? error.message : 'Unknown error',
          updatedAt: new Date(),
        })
        .where(eq(jobs.id, jobId));

      throw error;
    }
  },
  { connection }
);

conversionWorker.on('completed', (job) => {
  logger.info(`Job ${job.id} completed successfully`);
});

conversionWorker.on('failed', (job, err) => {
  logger.error(`Job ${job?.id} failed with error: ${err.message}`);
});
