// This computer's CPU threads and memory, as Chrome on it reports them. A profile with "Use real GPU" on shows this
// computer's graphics card, and its threads and memory have to be ones a computer with that card has: the persona
// draws them for the card IT drew, so a fast card could show next to 4 threads and 8 GB. Telling the persona service
// the real card's name is no way out: it redraws the screen as well, and gave an RTX 5070 4 threads, or 4 GB, on 2 of
// 6 seeds (r76, 2026-12-17). This computer's own values fit its card by definition, and never claim more threads than
// the computer has.

import os from "node:os";

export interface HostHardware {
  hardwareConcurrency?: number;
  deviceMemory?: number;
}

/**
 * navigator.deviceMemory for this much memory: the nearest power of two in GB (the lower one halfway between two),
 * then desktop Chrome's limits, 2 to 32. A 32 GB computer has a little less than 32 to use and reports 32.
 * As third_party/blink/common/device_memory/approximated_device_memory.cc.
 */
export function chromeDeviceMemory(totalBytes: number): number | undefined {
  const mb = Math.floor(totalBytes / 1024 / 1024);
  if (!Number.isFinite(mb) || mb <= 0) return undefined;
  const lower = 2 ** Math.floor(Math.log2(mb));
  const near = mb - lower <= lower * 2 - mb ? lower : lower * 2;
  return Math.min(32, Math.max(2, near / 1024));
}

export function hostHardware(threads: number = os.cpus().length, totalBytes: number = os.totalmem()): HostHardware {
  return {
    // os.cpus() is empty where the CPU list cannot be read (some containers): then the persona's value stays.
    hardwareConcurrency: Number.isInteger(threads) && threads > 0 ? threads : undefined,
    deviceMemory: chromeDeviceMemory(totalBytes),
  };
}
