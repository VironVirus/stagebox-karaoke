import fs from 'node:fs';
import path from 'node:path';

/**
 * Lightweight recursive filesystem folder watcher with debouncing.
 * Automatically notifies when files are dropped, downloaded, renamed, or deleted
 * inside the user's Desktop Karaoke folder or any linked local folder.
 */

export class FolderWatcher {
  constructor({ onFolderChanged, debounceMs = 650 } = {}) {
    this.onFolderChanged = onFolderChanged;
    this.debounceMs = debounceMs;
    this.watchers = new Map(); // folderPath -> fs.FSWatcher
    this.timers = new Map(); // folderPath -> timeoutId
  }

  syncFolders(folderPaths) {
    const desired = new Set(folderPaths.map((p) => path.resolve(p)));

    // Close removed folders
    for (const [fp, watcher] of this.watchers.entries()) {
      if (!desired.has(fp)) {
        try {
          watcher.close();
        } catch {
          // ignore
        }
        this.watchers.delete(fp);
        clearTimeout(this.timers.get(fp));
        this.timers.delete(fp);
      }
    }

    // Watch new folders
    for (const fp of desired) {
      if (this.watchers.has(fp)) continue;
      try {
        const watcher = fs.watch(
          fp,
          { recursive: process.platform === 'darwin' || process.platform === 'win32' },
          (_eventType, filename) => {
            if (filename && String(filename).startsWith('.')) return;
            if (filename && String(filename).endsWith('.part')) return;
            this._schedule(fp);
          }
        );
        watcher.on('error', () => {
          // Folder temporarily unavailable or deleted
        });
        this.watchers.set(fp, watcher);
      } catch {
        // Non-recursive fallback if OS doesn't support recursive watch
        try {
          const watcher = fs.watch(fp, (_eventType, filename) => {
            if (filename && (String(filename).startsWith('.') || String(filename).endsWith('.part'))) {
              return;
            }
            this._schedule(fp);
          });
          watcher.on('error', () => {});
          this.watchers.set(fp, watcher);
        } catch {
          // ignore unwatcheable path
        }
      }
    }
  }

  _schedule(folderPath) {
    clearTimeout(this.timers.get(folderPath));
    const t = setTimeout(() => {
      this.timers.delete(folderPath);
      this.onFolderChanged?.(folderPath);
    }, this.debounceMs);
    this.timers.set(folderPath, t);
  }

  closeAll() {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    for (const watcher of this.watchers.values()) {
      try {
        watcher.close();
      } catch {
        // ignore
      }
    }
    this.watchers.clear();
  }
}
