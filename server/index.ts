import cors from "cors";
import dotenv from "dotenv";
import express from "express";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const buildsDir = path.join(rootDir, "builds");
const cacheDir = path.join(rootDir, ".cache", "fpv-builds");
const includeDir = path.join(rootDir, "include");
const examplesDir = path.join(rootDir, "examples");
const port = Number(process.env.PORT || 3001);
const maxCodeBytes = 64 * 1024;
const compileTimeoutMs = 30_000;

type BuildResponse =
  | { buildId: string; jsUrl: string; wasmUrl: string }
  | { error: string; stderr: string };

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
  await copyFile(path.join(includeDir, "fpv_api.h"), path.join(workDir, "fpv_api.h"));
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
    "-sEXPORTED_RUNTIME_METHODS=['UTF8ToString']",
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

app.get("/api/examples", async (_req, res) => {
  const files = (await readdir(examplesDir, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith(".cpp"))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const examples = await Promise.all(files.map(async (fileName) => {
    const content = await readFile(path.join(examplesDir, fileName), "utf8");
    const title = content.match(/^\s*\/\/\s*@title\s+(.+)$/m)?.[1]?.trim()
      || fileName.replace(/\.cpp$/, "");
    return { id: fileName, title, code: content };
  }));

  res.json({ examples });
});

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
