import { describe, expect, it } from "vitest";
import { linuxWithoutGpu, mesaEglAvailable, softwareGlArgs, SOFTWARE_WEBGPU_ARGS, type Fs } from "../electron/softgl";

const fsOf = (files: string[]): Fs => ({
  exists: (p) => files.includes(p),
  list: (d) => files.filter((x) => x.startsWith(d + "/")).map((x) => x.slice(d.length + 1).split("/")[0]),
});

describe("a Linux computer without a graphics card", () => {
  it("is one without a render node, or whose card has no 3D", () => {
    expect(linuxWithoutGpu(undefined, fsOf([]))).toBe(true); // a container
    expect(linuxWithoutGpu(undefined, fsOf(["/dev/dri/card0"]))).toBe(true); // a server's ASPEED display chip
    expect(linuxWithoutGpu("software", fsOf(["/dev/dri/card0", "/dev/dri/renderD128"]))).toBe(true); // virtio
  });
  it("is not one with a card, NVIDIA's own driver, or WSL's", () => {
    expect(linuxWithoutGpu("gpu", fsOf(["/dev/dri/card0", "/dev/dri/renderD128"]))).toBe(false);
    expect(linuxWithoutGpu("gpu", fsOf(["/dev/nvidiactl"]))).toBe(false);
    expect(linuxWithoutGpu("software", fsOf(["/dev/dxg"]))).toBe(false);
  });
  it("finds Mesa's EGL only when all three parts are there", () => {
    const d = "/usr/lib/x86_64-linux-gnu/";
    expect(mesaEglAvailable(fsOf([d + "libEGL.so.1", d + "libEGL_mesa.so.0"]))).toBe(false);
    expect(mesaEglAvailable(fsOf([d + "libEGL.so.1", d + "libEGL_mesa.so.0", d + "dri/swrast_dri.so"]))).toBe(true);
    expect(mesaEglAvailable(fsOf([d + "libEGL.so.1", d + "libEGL_mesa.so.0", d + "libgallium-25.0.7.so"]))).toBe(true);
  });
});

describe("its switches", () => {
  const all = { hasSwitch: () => true, mesaEgl: () => true };
  const on = (os: string, ...more: string[]) => [`--fingerprint-platform=${os}`, ...more];
  it("follow the platform the page is told", () => {
    expect(softwareGlArgs(on("windows"), all)).toEqual(["--ignore-gpu-blocklist", "--use-angle=swiftshader-webgl", ...SOFTWARE_WEBGPU_ARGS]);
    expect(softwareGlArgs(on("linux"), all)).toEqual(["--ignore-gpu-blocklist", "--use-angle=gl-egl"]);
    expect(softwareGlArgs(on("linux"), { ...all, mesaEgl: () => false })).toEqual(["--ignore-gpu-blocklist", "--use-angle=gl"]);
    expect(softwareGlArgs(on("macos"), all)).toEqual(["--ignore-gpu-blocklist", ...SOFTWARE_WEBGPU_ARGS]);
    expect(softwareGlArgs([], all)).toEqual(["--ignore-gpu-blocklist"]);
  });
  it("leave WebGPU alone on an engine that would show the raw software adapter", () => {
    expect(softwareGlArgs(on("windows"), { ...all, hasSwitch: () => false })).toEqual(["--ignore-gpu-blocklist", "--use-angle=swiftshader-webgl"]);
  });
  it("respect the user's own flags", () => {
    expect(softwareGlArgs(on("linux", "--use-angle=vulkan"), all)).toEqual(["--ignore-gpu-blocklist"]);
    expect(softwareGlArgs(on("linux", "--ignore-gpu-blocklist"), all)).toEqual(["--use-angle=gl-egl"]);
    expect(softwareGlArgs(on("windows", "--disable-gpu"), all)).toEqual([]);
  });
});
