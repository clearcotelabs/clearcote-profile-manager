// WebGL on a Linux computer without a graphics card (a VPS, a container, a server with only a display chip).
//
// Chromium's GPU blocklist refuses the software renderers there, and a normal window has no fallback, so a page
// got no WebGL and no WebGPU at all: getContext("webgl") answered null in every profile (measured on 0.56.0 and
// 0.57.0 with r78), which no computer with the graphics card the profile names does. The switches are the SDK's
// (launchopts.ts gpuBlocklistArgs, gpuBackendArgs, softwareWebgpuArgs), chosen by the platform the page is told:
//   Windows  SwiftShader: its limits are the ones Direct3D 11 reports (4096 vertex uniform vectors, Mesa has 1024);
//   Linux    Mesa over EGL, the form most real Linux Chromes show; over the X display when EGL is missing;
//   other    the blocklist override alone, as the SDK.
// A Windows or macOS claim also gets the software WebGPU adapter that wears the persona, on an engine that has it.
//
// Unlike the SDK, nothing is added on a computer with a usable graphics card: its profiles render on that card and
// must keep doing so. Nothing either when the user's extra flags choose the renderer or turn the GPU off.

import fs from "node:fs";
import path from "node:path";
import { hostGpuCached, type HostGpuKind } from "./hostgpu";

export const SOFTWARE_WEBGPU_SWITCH = "fingerprint-software-webgpu";
export const SOFTWARE_WEBGPU_ARGS: readonly string[] = ["--use-webgpu-adapter=swiftshader", "--enable-unsafe-webgpu", "--enable-unsafe-swiftshader"];

const EGL_LIB_DIRS: readonly string[] = [
  "/usr/lib/x86_64-linux-gnu", "/usr/lib/aarch64-linux-gnu", "/lib/x86_64-linux-gnu", "/lib/aarch64-linux-gnu",
  "/usr/lib64", "/lib64", "/usr/lib", "/lib",
];

/** What the rules ask of the file system. Injected by tests. */
export interface Fs {
  exists(p: string): boolean;
  /** Names in a directory; [] when it is missing or unreadable. */
  list(dir: string): string[];
}
const realFs: Fs = {
  exists: (p) => fs.existsSync(p),
  list: (dir) => {
    try {
      return fs.readdirSync(dir);
    } catch {
      return [];
    }
  },
};

/**
 * True when no graphics card can draw here: no DRM render node, or the card is one without 3D (`kind`). A server's
 * display chip (ASPEED, Matrox) is a DRM card without a render node. NVIDIA's own driver may have no node, and WSL
 * reaches the card through /dev/dxg, so their device files count as a card.
 */
export function linuxWithoutGpu(kind: HostGpuKind | undefined, f: Fs = realFs): boolean {
  if (f.exists("/dev/nvidiactl") || f.exists("/dev/dxg")) return false;
  return kind === "software" || !f.list("/dev/dri").some((n) => /^renderD\d+$/.test(n));
}

/** Whether Mesa can draw WebGL over EGL: libEGL, Mesa's vendor library and a software driver (the SDK's rule). */
export function mesaEglAvailable(f: Fs = realFs): boolean {
  const has = (name: string) => EGL_LIB_DIRS.some((d) => f.exists(path.posix.join(d, name)));
  if (!has("libEGL.so.1") || !has("libEGL_mesa.so.0")) return false;
  return has("dri/swrast_dri.so") || has("dri/kms_swrast_dri.so") ||
    EGL_LIB_DIRS.some((d) => f.list(d).some((n) => /^libgallium-.*\.so$/.test(n)));
}

/** The switches for a launch with `args` on a Linux computer without a graphics card. Never one that is there already. */
export function softwareGlArgs(args: readonly string[], opts: { hasSwitch: (name: string) => boolean; mesaEgl?: () => boolean }): string[] {
  const names = new Set(args.map((a) => a.split("=", 1)[0]));
  if (names.has("--disable-gpu") || names.has("--disable-3d-apis")) return [];
  const claim = args.filter((a) => a.startsWith("--fingerprint-platform=")).at(-1)?.split("=")[1]?.trim().toLowerCase();
  const out = ["--ignore-gpu-blocklist"]; // also next to the user's own renderer: Mesa is refused without it
  if (!names.has("--use-angle") && !names.has("--use-gl")) {
    if (claim === "windows") out.push("--use-angle=swiftshader-webgl");
    else if (claim === "linux") out.push((opts.mesaEgl ?? mesaEglAvailable)() ? "--use-angle=gl-egl" : "--use-angle=gl");
  }
  if ((claim === "windows" || claim === "macos") && opts.hasSwitch(SOFTWARE_WEBGPU_SWITCH)) out.push(...SOFTWARE_WEBGPU_ARGS);
  return out.filter((a) => !names.has(a.split("=", 1)[0]));
}

/** What the launcher adds: nothing anywhere but on Linux without a graphics card. */
export async function softwareGlArgsHere(args: readonly string[], hasSwitch: (name: string) => boolean): Promise<string[]> {
  if (process.platform !== "linux" || !linuxWithoutGpu((await hostGpuCached()).kind)) return [];
  return softwareGlArgs(args, { hasSwitch });
}
