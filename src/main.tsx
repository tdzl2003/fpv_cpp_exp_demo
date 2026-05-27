import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import Editor, { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import editorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import { FpvRenderer } from "./renderer";
import "./styles.css";

loader.config({ monaco });

self.MonacoEnvironment = {
  getWorker() {
    return new editorWorker();
  }
};

const storageKey = "fpv_cpp_user_code";

const defaultCode = `#include <cmath>
#include <iomanip>

double t = 0.0;
double x = 0.0;
double y = 0.0;
double angle = 0.0;

void reset() {
  t = 0.0;
  x = 0.0;
  y = 0.0;
  angle = 0.0;
}

void tick(double dt) {
  t += dt;
  x = std::sin(t * 0.9) * 3.0;
  y = 1.4 + std::sin(t * 1.7) * 0.7;
  angle = std::sin(t * 2.2) * 0.45;
}

void draw() {
  setCamera(x, y);
  drawBackground();
  drawVector(x, y, std::cos(angle) * 1.4, std::sin(angle) * 1.4);
  drawDrone(x, y, angle);
  cout << "default example" << std::endl;
  cout << "t: " << std::fixed << std::setprecision(2) << t << " s" << std::endl;
}
`;

type Example = {
  id: string;
  title: string;
  code: string;
};

type BuildResult = {
  buildId: string;
  jsUrl: string;
  wasmUrl: string;
};

type BuildError = {
  error: string;
  stderr: string;
};

type FpvModule = {
  _fpv_reset: () => void;
  _fpv_tick: (dt: number) => void;
  _fpv_draw: () => void;
};

type ModuleFactory = (options: Record<string, unknown>) => Promise<FpvModule>;

function isTextEntryTarget(target: EventTarget | null) {
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
    return true;
  }
  if (target instanceof HTMLInputElement) {
    return ["email", "number", "password", "search", "tel", "text", "url"].includes(target.type);
  }
  return target instanceof HTMLElement && target.isContentEditable;
}

function migrateStoredCode(value: string) {
  return value.replaceAll("clearBackground()", "drawBackground()");
}

function App() {
  const [code, setCode] = useState(() => migrateStoredCode(localStorage.getItem(storageKey) || defaultCode));
  const [running, setRunning] = useState(false);
  const [building, setBuilding] = useState(false);
  const [status, setStatus] = useState("尚未编译");
  const [stderr, setStderr] = useState("");
  const [examples, setExamples] = useState<Example[]>([]);
  const [selectedExampleId, setSelectedExampleId] = useState("");
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<FpvRenderer | null>(null);
  const moduleRef = useRef<FpvModule | null>(null);
  const runningRef = useRef(false);

  useEffect(() => {
    localStorage.setItem(storageKey, code);
  }, [code]);

  useEffect(() => {
    fetch("/api/examples")
      .then((response) => response.json())
      .then((payload: { examples: Example[] }) => {
        setExamples(payload.examples);
        setSelectedExampleId(payload.examples[0]?.id || "");
      })
      .catch((error) => {
        setStatus(`示例加载失败: ${error instanceof Error ? error.message : String(error)}`);
      });
  }, []);

  useEffect(() => {
    runningRef.current = running;
  }, [running]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }

    const renderer = new FpvRenderer(canvas);
    rendererRef.current = renderer;
    renderer.drawBackground();

    let frameId = 0;
    let last = performance.now();

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000 || 0);
      last = now;
      const activeModule = moduleRef.current;

      if (activeModule) {
        try {
          if (runningRef.current) {
            activeModule._fpv_tick(dt);
          }
          renderModuleFrame(activeModule);
        } catch (error) {
          setRunning(false);
          setStderr(error instanceof Error ? error.message : String(error));
          setStatus("运行时错误");
        }
      } else {
        renderer.drawBackground();
      }

      frameId = requestAnimationFrame(frame);
    };

    frameId = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(frameId);
      renderer.dispose();
      rendererRef.current = null;
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.code !== "Space" || event.repeat || isTextEntryTarget(event.target)) {
        return;
      }
      event.preventDefault();
      setRunning((value) => !value);
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const fpvApi = useMemo(() => ({
    setCamera: (x: number, y: number) => rendererRef.current?.setCamera(x, y),
    drawBackground: () => rendererRef.current?.drawBackground(),
    drawDrone: (x: number, y: number, angleRad: number) => rendererRef.current?.drawDrone(x, y, angleRad),
    drawVector: (x: number, y: number, vx: number, vy: number) => rendererRef.current?.drawVector(x, y, vx, vy),
    appendHudText: (text: string) => rendererRef.current?.appendHudText(text)
  }), []);

  const renderModuleFrame = useCallback((activeModule: FpvModule) => {
    const renderer = rendererRef.current;
    renderer?.beginDraw();
    activeModule._fpv_draw();
    renderer?.endDraw();
  }, []);

  const runBuild = useCallback(async () => {
    setBuilding(true);
    setStatus("编译中");
    setStderr("");

    try {
      const response = await fetch("/api/build", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code })
      });
      const payload = await response.json() as BuildResult | BuildError;

      if (!response.ok) {
        const errorPayload = payload as BuildError;
        setStatus(errorPayload.error || "编译失败");
        setStderr(errorPayload.stderr || "No compiler output.");
        return;
      }

      const build = payload as BuildResult;
      const imported = await import(/* @vite-ignore */ `${build.jsUrl}?t=${encodeURIComponent(build.buildId)}`);
      const factory = imported.default as ModuleFactory;
      const nextModule = await factory({
        fpvApi,
        locateFile: (fileName: string) => fileName.endsWith(".wasm") ? build.wasmUrl : fileName
      });

      moduleRef.current = nextModule;
      nextModule._fpv_reset();
      renderModuleFrame(nextModule);
      setRunning(true);
      setStatus(`运行中: ${build.buildId.slice(0, 8)}`);
    } catch (error) {
      setStatus("加载失败");
      setStderr(error instanceof Error ? error.message : String(error));
    } finally {
      setBuilding(false);
    }
  }, [code, fpvApi, renderModuleFrame]);

  const resetSimulation = useCallback(() => {
    const activeModule = moduleRef.current;
    if (!activeModule) {
      rendererRef.current?.drawBackground();
      return;
    }
    activeModule._fpv_reset();
    renderModuleFrame(activeModule);
  }, [renderModuleFrame]);

  const loadSelectedExample = useCallback(() => {
    const selected = examples.find((example) => example.id === selectedExampleId);
    if (!selected) {
      return;
    }
    setCode(selected.code);
    setStderr("");
    setStatus(`已加载示例: ${selected.title}`);
  }, [examples, selectedExampleId]);

  return (
    <main className="app-shell">
      <section className="editor-pane">
        <header className="pane-header">
          <div>
            <h1>FPV C++ 实验环境</h1>
            <p>实现 reset / tick / draw，渲染由右侧 Canvas 执行。</p>
          </div>
        </header>
        <div className="editor-frame">
          <Editor
            height="100%"
            language="cpp"
            theme="vs-dark"
            value={code}
            options={{
              minimap: { enabled: false },
              fontSize: 14,
              fontLigatures: false,
              scrollBeyondLastLine: false,
              automaticLayout: true,
              tabSize: 2
            }}
            onChange={(value) => setCode(value || "")}
          />
        </div>
        <footer className="editor-actions">
          <button className="primary-button" type="button" onClick={runBuild} disabled={building}>
            {building ? "编译中" : "运行"}
          </button>
          <select
            className="example-select"
            value={selectedExampleId}
            onChange={(event) => setSelectedExampleId(event.target.value)}
            disabled={examples.length === 0}
          >
            {examples.map((example) => (
              <option key={example.id} value={example.id}>{example.title}</option>
            ))}
          </select>
          <button type="button" onClick={loadSelectedExample} disabled={!selectedExampleId}>
            加载示例
          </button>
          <div className="build-status">{status}</div>
        </footer>
        {stderr ? <pre className="compiler-output">{stderr}</pre> : null}
      </section>

      <section className="sim-pane">
        <div className="sim-toolbar">
          <div>
            <strong>{running ? "播放" : "暂停"}</strong>
            <span>Space 切换</span>
          </div>
          <button type="button" onClick={() => setRunning((value) => !value)}>
            {running ? "暂停" : "播放"}
          </button>
          <button type="button" onClick={resetSimulation}>重置</button>
        </div>
        <canvas ref={canvasRef} className="sim-canvas" />
      </section>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
