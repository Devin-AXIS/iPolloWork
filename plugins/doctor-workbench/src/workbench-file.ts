import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const transientWindowsErrors = new Set(['EPERM', 'EACCES', 'EBUSY']);

export async function writeWorkbenchFile(path: string, value: string | Uint8Array): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, value, { flag: 'wx', mode: 0o600 });
    // Windows can briefly deny replacement while the client or another process reads the file.
    for (const wait of [10, 20, 40, 80, 160, 320]) {
      try {
        await rename(temporary, path);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (process.platform !== 'win32' || !code || !transientWindowsErrors.has(code)) throw error;
        await delay(wait);
      }
    }
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}
