import fs from "node:fs";
import { app } from "..";
import { atlasDataPath, atlasInstallPath } from "../config/paths";

// Liveness / readiness probes for Docker, uptime monitors and the GUI.
//   GET /healthz  - the process is up (always 200 while it can answer).
//   GET /readyz   - the data the API serves is present (503 if not).
const startedAt = Date.now();

function version(): string {
  try {
    return JSON.parse(fs.readFileSync(atlasInstallPath("package.json"), "utf-8")).version || "unknown";
  } catch {
    return "unknown";
  }
}

export default function () {
  app.get("/healthz", (c) =>
    c.json({
      status: "ok",
      version: version(),
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    })
  );

  app.get("/readyz", (c) => {
    const checks: Record<string, boolean> = {
      responses: fs.existsSync(atlasDataPath("responses")),
      hotfixes: fs.existsSync(atlasDataPath("static", "hotfixes")),
    };
    const ready = Object.values(checks).every(Boolean);
    return c.json({ status: ready ? "ready" : "not_ready", checks }, ready ? 200 : 503);
  });
}
