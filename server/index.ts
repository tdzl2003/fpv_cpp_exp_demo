import cors from "cors";
import dotenv from "dotenv";
import express from "express";
import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const buildsDir = path.join(rootDir, "builds");
const cacheDir = path.join(rootDir, ".cache", "fpv-builds");
const port = Number(process.env.PORT || 3001);
const maxCodeBytes = 64 * 1024;
const compileTimeoutMs = 10_000;

type BuildResponse =
  | { buildId: string; jsUrl: string; wasmUrl: string }
  | { error: string; stderr: string };

const fpvHeader = String.raw`
#pragma once
#include <emscripten/emscripten.h>

extern "C" {
EM_JS(void, fpv_js_set_camera, (double x, double y), {
  Module.fpvApi.setCamera(x, y);
});

EM_JS(void, fpv_js_clear_background, (), {
  Module.fpvApi.clearBackground();
});

EM_JS(void, fpv_js_draw_drone, (double x, double y, double angleRad), {
  Module.fpvApi.drawDrone(x, y, angleRad);
});

EM_JS(void, fpv_js_draw_vector, (double x, double y, double vx, double vy), {
  Module.fpvApi.drawVector(x, y, vx, vy);
});
}

inline void setCamera(double x, double y) {
  fpv_js_set_camera(x, y);
}

inline void clearBackground() {
  fpv_js_clear_background();
}

inline void drawDrone(double x, double y, double angleRad) {
  fpv_js_draw_drone(x, y, angleRad);
}

inline void drawVector(double x, double y, double vx, double vy) {
  fpv_js_draw_vector(x, y, vx, vy);
}
`;

function makeSource(userCode: string) {
  return String.raw`
#include "fpv_api.h"

${userCode}

extern "C" {
EMSCRIPTEN_KEEPALIVE void fpv_reset() {
  reset();
}

EMSCRIPTEN_KEEPALIVE void fpv_tick(double dt) {
  tick(dt);
}

EMSCRIPTEN_KEEPALIVE void fpv_draw() {
  draw();
}
}
`;
}

function resolveEmpp() {
  const configuredDir = process.env.EMSCRIPTEN_DIR?.trim();
  const names = process.platform === "win32"
    ? ["em++.bat", "em++.cmd", "em++.exe", "em++"]
    : ["em++"];

  if (configuredDir) {
    return names.map((name) => path.join(configuredDir, name))[0];
  }

  return "em++";
}

function compilerEnv() {
  const configuredDir = process.env.EMSCRIPTEN_DIR?.trim();
  if (!configuredDir) {
    return process.env;
  }

  return {
    ...process.env,
    PATH: `${configuredDir}${path.delimiter}${process.env.PATH || ""}`
  };
}

function runCompiler(command: string, args: string[], cwd: string) {
  return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: compilerEnv(),
      shell: process.platform === "win32"
    });
    let stdout = "";
    let stderr = "";

    const timeout = setTimeout(() => {
      child.kill();
      reject({ stdout, stderr: `${stderr}\nCompilation timed out after ${compileTimeoutMs}ms.` });
    }, compileTimeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (error) => {
      clearTimeout(timeout);
      reject({ stdout, stderr: error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject({ stdout, stderr });
      }
    });
  });
}

async function buildUserCode(code: string): Promise<BuildResponse> {
  if (Buffer.byteLength(code, "utf8") > maxCodeBytes) {
    return { error: "Code is too large.", stderr: `Maximum size is ${maxCodeBytes} bytes.` };
  }

  const buildId = randomUUID();
  const workDir = path.join(cacheDir, buildId);
  const outDir = path.join(buildsDir, buildId);
  await mkdir(workDir, { recursive: true });
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(workDir, "fpv_api.h"), fpvHeader, "utf8");
  await writeFile(path.join(workDir, "user_code.cpp"), makeSource(code), "utf8");

  const outJs = path.join(outDir, "module.js");
  const args = [
    path.join(workDir, "user_code.cpp"),
    "-std=c++17",
    "-O2",
    "--no-entry",
    "-sMODULARIZE=1",
    "-sEXPORT_ES6=1",
    "-sENVIRONMENT=web",
    "-sALLOW_MEMORY_GROWTH=1",
    "-sEXPORTED_FUNCTIONS=['_fpv_reset','_fpv_tick','_fpv_draw']",
    "-sEXPORTED_RUNTIME_METHODS=[]",
    "-o",
    outJs
  ];

  try {
    await runCompiler(resolveEmpp(), args, workDir);
    return {
      buildId,
      jsUrl: `/builds/${buildId}/module.js`,
      wasmUrl: `/builds/${buildId}/module.wasm`
    };
  } catch (error) {
    await rm(outDir, { recursive: true, force: true });
    const stderr = typeof error === "object" && error && "stderr" in error
      ? String((error as { stderr: string }).stderr)
      : String(error);
    return { error: "Compilation failed.", stderr };
  }
}

const app = express();
app.use(cors());
app.use(express.json({ limit: "96kb" }));
app.use("/builds", express.static(buildsDir));

app.post("/api/build", async (req, res) => {
  const code = typeof req.body?.code === "string" ? req.body.code : "";
  const result = await buildUserCode(code);
  const status = "stderr" in result ? 400 : 200;
  res.status(status).json(result);
});

await mkdir(buildsDir, { recursive: true });
await mkdir(cacheDir, { recursive: true });

app.listen(port, "127.0.0.1", () => {
  console.log(`FPV build server listening on http://127.0.0.1:${port}`);
});
