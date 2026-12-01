/**
 * A stop (SIGTERM/SIGINT) can land while CES is still migrating, before the
 * socket and health servers exist. Servers started after that must not
 * stay open, or the process never exits.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { getLogger } from "../logger.js";
import { serveStandaloneSocket, startHealthServer } from "../main.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function tempSocketPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "ces-shutdown-"));
  dirs.push(dir);
  return join(dir, "ces.sock");
}

function canConnect(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(socketPath);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

async function eventually(check: () => Promise<boolean>): Promise<boolean> {
  for (let i = 0; i < 50; i++) {
    if (await check()) return true;
    await Bun.sleep(10);
  }
  return false;
}

function serve(socketPath: string, signal: AbortSignal): void {
  serveStandaloneSocket({
    socketPath,
    handlers: {},
    signal,
    logger: { log() {}, warn() {}, error() {} },
    log: getLogger("test"),
  });
}

/** A port nothing is listening on. */
function freePort(): number {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = probe.port!;
  probe.stop(true);
  return port;
}

async function healthy(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/healthz`);
    return res.ok;
  } catch {
    return false;
  }
}

describe("socket server", () => {
  test("a stop requested before it starts leaves nothing listening", async () => {
    const socketPath = tempSocketPath();
    const controller = new AbortController();
    controller.abort();

    serve(socketPath, controller.signal);

    await Bun.sleep(100);
    expect(await canConnect(socketPath)).toBe(false);
  });

  test("a stop after it starts closes it", async () => {
    const socketPath = tempSocketPath();
    const controller = new AbortController();

    serve(socketPath, controller.signal);
    expect(await eventually(() => canConnect(socketPath))).toBe(true);

    controller.abort();
    expect(await eventually(async () => !(await canConnect(socketPath)))).toBe(
      true,
    );
  });
});

describe("health server", () => {
  test("a stop requested before it starts leaves nothing listening", async () => {
    const port = freePort();
    const controller = new AbortController();
    controller.abort();

    startHealthServer(port, controller.signal);

    expect(await healthy(port)).toBe(false);
  });

  test("a stop after it starts closes it", async () => {
    const port = freePort();
    const controller = new AbortController();

    startHealthServer(port, controller.signal);
    expect(await healthy(port)).toBe(true);

    controller.abort();
    expect(await healthy(port)).toBe(false);
  });
});
