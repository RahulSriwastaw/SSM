import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/**
 * A stored video that publishers read in pieces, so a 2 GB file never has to fit in memory.
 * `read(start, end)` returns bytes [start, end). `file()` gives a path on disk (downloading
 * cloud videos to a temporary file when needed) for uploads that stream a whole file.
 */
export interface VideoSource {
  size: number;
  read(start: number, end: number): Promise<Buffer>;
  file(): Promise<{ path: string; cleanup(): Promise<void> }>;
}

export function bufferSource(bytes: Buffer): VideoSource {
  return {
    size: bytes.length,
    read: async (start, end) => bytes.subarray(start, end),
    file: async () => {
      const file = path.join(os.tmpdir(), `textextract-${randomUUID()}.mp4`);
      await fs.promises.writeFile(file, bytes, { mode: 0o600 });
      return { path: file, cleanup: () => fs.promises.rm(file, { force: true }) };
    },
  };
}

export function fileSource(file: string, size: number): VideoSource {
  return {
    size,
    async read(start, end) {
      const handle = await fs.promises.open(file, 'r');
      try {
        const buffer = Buffer.alloc(end - start);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
        if (bytesRead !== buffer.length) throw new Error('Stored video is shorter than expected. Upload it again.');
        return buffer;
      } finally { await handle.close(); }
    },
    file: async () => ({ path: file, cleanup: async () => undefined }),
  };
}

/** Cloud video read through short-lived signed links with HTTP Range requests. */
export function remoteSource(size: number, signedUrl: () => Promise<string>, fetcher: typeof fetch = fetch): VideoSource {
  return {
    size,
    async read(start, end) {
      let lastError: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const response = await fetcher(await signedUrl(), { headers: { Range: `bytes=${start}-${end - 1}` }, signal: AbortSignal.timeout(120000) });
          const whole = response.status === 200 && start === 0 && end === size;
          if (response.status !== 206 && !whole) throw new Error(`Storage returned HTTP ${response.status}.`);
          const buffer = Buffer.from(await response.arrayBuffer());
          if (buffer.length !== end - start) throw new Error('Storage returned an incomplete part.');
          return buffer;
        } catch (e) { lastError = e; }
      }
      throw new Error(`Could not read the video from storage. ${lastError instanceof Error ? lastError.message : ''}`.trim());
    },
    async file() {
      const file = path.join(os.tmpdir(), `textextract-${randomUUID()}.mp4`);
      try {
        const response = await fetcher(await signedUrl(), { signal: AbortSignal.timeout(3600000) });
        if (!response.ok || !response.body) throw new Error();
        await pipeline(Readable.fromWeb(response.body as any), fs.createWriteStream(file, { mode: 0o600 }));
        if ((await fs.promises.stat(file)).size !== size) throw new Error();
      } catch {
        await fs.promises.rm(file, { force: true });
        throw new Error('Could not download the video from storage for publishing. Retry later.');
      }
      return { path: file, cleanup: () => fs.promises.rm(file, { force: true }) };
    },
  };
}

/** Reads a whole small video into memory (platforms that only take one request). */
export async function readAll(source: VideoSource, limit: number) {
  if (source.size > limit) throw new Error('This video is too large for this platform.');
  return source.read(0, source.size);
}
