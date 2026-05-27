const pixelsPerMeter = 36;

type Point = {
  x: number;
  y: number;
};

export class FpvRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private canvasWidth = 1;
  private canvasHeight = 1;
  private camera: Point = { x: 0, y: 0 };
  private hudText = "";
  private readonly resizeObserver: ResizeObserver;

  constructor(canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas 2D context is unavailable.");
    }
    this.canvas = canvas;
    this.ctx = ctx;
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    this.resize();
  }

  dispose() {
    this.resizeObserver.disconnect();
  }

  setCamera(x: number, y: number) {
    this.camera = { x, y };
  }

  beginDraw() {
    this.hudText = "";
  }

  endDraw() {
    this.drawHud();
  }

  drawBackground() {
    this.resize();
    const ctx = this.ctx;
    const center = this.center();
    ctx.clearRect(0, 0, this.canvasWidth, this.canvasHeight);

    const gradient = ctx.createLinearGradient(0, 0, 0, this.canvasHeight);
    gradient.addColorStop(0, "#111827");
    gradient.addColorStop(0.5, "#0f172a");
    gradient.addColorStop(1, "#111111");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, this.canvasWidth, this.canvasHeight);

    this.drawGrid(center);
    this.drawAxes(center);
  }

  drawDrone(x: number, y: number, angleRad: number) {
    const screen = this.worldToScreen({ x, y });
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(screen.x, screen.y);
    ctx.rotate(angleRad);

    ctx.fillStyle = "#dfe7e8";
    this.fillRoundRect(-34, -7, 68, 14, 4);

    ctx.strokeStyle = "#b9c7c9";
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-25, -7);
    ctx.lineTo(-25, -22);
    ctx.moveTo(25, -7);
    ctx.lineTo(25, -22);
    ctx.stroke();

    ctx.fillStyle = "#51c2b8";
    this.fillRoundRect(-40, -27, 30, 8, 3);
    this.fillRoundRect(10, -27, 30, 8, 3);

    ctx.restore();
  }

  drawVector(x: number, y: number, vx: number, vy: number) {
    const origin = this.worldToScreen({ x, y });
    const vector = { x: vx, y: vy };
    const scale = 18;
    const length = Math.hypot(vector.x, vector.y) * scale;
    if (length < 2) {
      return;
    }

    const end = {
      x: origin.x + vector.x * scale,
      y: origin.y - vector.y * scale
    };
    const angle = Math.atan2(end.y - origin.y, end.x - origin.x);
    const head = Math.min(16, Math.max(7, length * 0.22));
    const ctx = this.ctx;

    ctx.save();
    ctx.strokeStyle = "#6fb8ff";
    ctx.fillStyle = "#6fb8ff";
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(origin.x, origin.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(end.x, end.y);
    ctx.lineTo(end.x - Math.cos(angle - 0.55) * head, end.y - Math.sin(angle - 0.55) * head);
    ctx.lineTo(end.x - Math.cos(angle + 0.55) * head, end.y - Math.sin(angle + 0.55) * head);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  appendHudText(text: string) {
    this.hudText += text;
  }

  private resize() {
    const rect = this.canvas.getBoundingClientRect();
    const scale = window.devicePixelRatio || 1;
    this.canvasWidth = Math.max(1, rect.width);
    this.canvasHeight = Math.max(1, rect.height);
    const width = Math.max(1, Math.floor(rect.width * scale));
    const height = Math.max(1, Math.floor(rect.height * scale));

    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.ctx.setTransform(scale, 0, 0, scale, 0, 0);
  }

  private drawGrid(center: Point) {
    const ctx = this.ctx;
    const originX = center.x - this.camera.x * pixelsPerMeter;
    const originY = center.y + this.camera.y * pixelsPerMeter;
    const startX = this.mod(originX, pixelsPerMeter);
    const startY = this.mod(originY, pixelsPerMeter);

    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.07)";
    ctx.beginPath();
    for (let x = startX; x <= this.canvasWidth; x += pixelsPerMeter) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, this.canvasHeight);
    }
    for (let y = startY; y <= this.canvasHeight; y += pixelsPerMeter) {
      ctx.moveTo(0, y);
      ctx.lineTo(this.canvasWidth, y);
    }
    ctx.stroke();

    ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
    ctx.beginPath();
    ctx.moveTo(originX, 0);
    ctx.lineTo(originX, this.canvasHeight);
    ctx.moveTo(0, originY);
    ctx.lineTo(this.canvasWidth, originY);
    ctx.stroke();
  }

  private drawAxes(center: Point) {
    const origin = this.worldToScreen({ x: 0, y: 0 }, center);
    if (origin.x < -80 || origin.x > this.canvasWidth + 80 || origin.y < -80 || origin.y > this.canvasHeight + 80) {
      return;
    }
    this.ctx.fillStyle = "rgba(255, 255, 255, 0.45)";
    this.ctx.font = "12px system-ui, sans-serif";
    this.ctx.fillText("0 m", origin.x + 8, origin.y - 8);
  }

  private worldToScreen(point: Point, center = this.center()) {
    return {
      x: center.x + (point.x - this.camera.x) * pixelsPerMeter,
      y: center.y - (point.y - this.camera.y) * pixelsPerMeter
    };
  }

  private center() {
    return { x: this.canvasWidth / 2, y: this.canvasHeight / 2 };
  }

  private fillRoundRect(x: number, y: number, width: number, height: number, radius: number) {
    this.ctx.beginPath();
    if (this.ctx.roundRect) {
      this.ctx.roundRect(x, y, width, height, radius);
    } else {
      this.ctx.rect(x, y, width, height);
    }
    this.ctx.fill();
  }

  private mod(value: number, divisor: number) {
    return ((value % divisor) + divisor) % divisor;
  }

  private drawHud() {
    const lines = this.hudText.replace(/\r\n/g, "\n").split("\n").filter((line, index, lines) => {
      return line.length > 0 || index < lines.length - 1;
    });
    if (lines.length === 0) {
      return;
    }

    const ctx = this.ctx;
    const paddingX = 12;
    const paddingY = 10;
    const lineHeight = 18;
    ctx.save();
    ctx.font = "600 13px Consolas, 'Cascadia Mono', monospace";
    const width = Math.min(
      this.canvasWidth - 24,
      Math.max(120, ...lines.map((line) => ctx.measureText(line).width)) + paddingX * 2
    );
    const height = lines.length * lineHeight + paddingY * 2;
    ctx.fillStyle = "rgba(2, 12, 8, 0.58)";
    this.fillRoundRect(14, 14, width, height, 6);
    ctx.fillStyle = "#7cff9b";
    ctx.shadowColor = "rgba(124, 255, 155, 0.45)";
    ctx.shadowBlur = 8;
    lines.forEach((line, index) => {
      ctx.fillText(line, 14 + paddingX, 14 + paddingY + 13 + index * lineHeight);
    });
    ctx.restore();
  }
}
