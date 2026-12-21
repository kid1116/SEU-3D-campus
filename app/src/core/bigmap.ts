import type { CampusSceneData, Point2D } from '../types/scene';

export interface MapPose {
  x: number;
  y: number;
  yaw: number;
}

export class BigMapOverlay {
  private readonly root: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private sceneData: CampusSceneData | null = null;
  private visible = false;

  constructor(container: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'bigmap-overlay';
    this.root.hidden = true;
    this.root.innerHTML = `
      <div class="bigmap-card">
        <div class="bigmap-header">
          <span>校园大地图</span>
          <span class="bigmap-hint">按 M 或 Esc 返回探索 · 北向上</span>
        </div>
        <canvas class="bigmap-canvas"></canvas>
        <div class="bigmap-legend">
          <span><i class="lg-building"></i>建筑</span>
          <span><i class="lg-green"></i>绿地</span>
          <span><i class="lg-water"></i>水体</span>
          <span><i class="lg-road"></i>道路</span>
          <span><i class="lg-player"></i>当前位置</span>
        </div>
      </div>
    `;
    container.appendChild(this.root);
    this.canvas = this.root.querySelector('canvas') as HTMLCanvasElement;
  }

  public setSceneData(data: CampusSceneData | null): void {
    this.sceneData = data;
    if (this.visible) this.draw(this.lastPose);
  }

  private lastPose: MapPose = { x: 0, y: 0, yaw: 0 };

  public setVisible(visible: boolean, pose?: MapPose): void {
    this.visible = visible;
    this.root.hidden = !visible;
    if (pose) this.lastPose = pose;
    if (visible) this.draw(this.lastPose);
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public draw(pose: MapPose): void {
    this.lastPose = pose;
    const data = this.sceneData;
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(320, Math.floor(rect.width || 900));
    const height = Math.max(240, Math.floor(rect.height || 640));
    this.canvas.width = Math.floor(width * dpr);
    this.canvas.height = Math.floor(height * dpr);
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#e7eef5';
    ctx.fillRect(0, 0, width, height);
    if (!data) return;

    const bounds = data.bounds ?? { min_x: -1100, min_y: -900, max_x: 1100, max_y: 1100 };
    const pad = 28;
    const spanX = Math.max(1, bounds.max_x - bounds.min_x);
    const spanY = Math.max(1, bounds.max_y - bounds.min_y);
    const scale = Math.min((width - pad * 2) / spanX, (height - pad * 2) / spanY);
    const ox = (width - spanX * scale) / 2;
    const oy = (height - spanY * scale) / 2;
    const project = (x: number, y: number): [number, number] => [
      ox + (x - bounds.min_x) * scale,
      oy + (bounds.max_y - y) * scale,
    ];

    const fillPoly = (polygon: Point2D[], fill: string, stroke?: string): void => {
      if (!polygon || polygon.length < 3) return;
      ctx.beginPath();
      const [sx, sy] = project(polygon[0][0], polygon[0][1]);
      ctx.moveTo(sx, sy);
      for (let i = 1; i < polygon.length; i += 1) {
        const [px, py] = project(polygon[i][0], polygon[i][1]);
        ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 0.8;
        ctx.stroke();
      }
    };

    const boundary = data.campus_boundary?.polygon;
    if (boundary) fillPoly(boundary, '#f4f7fb', '#94a3b8');

    for (const green of data.green ?? []) fillPoly(green.polygon, '#b7d7a8');
    for (const water of data.water ?? []) fillPoly(water.polygon, '#7eb6d9');

    ctx.strokeStyle = '#c5ced8';
    ctx.lineWidth = 1.4;
    ctx.lineCap = 'round';
    for (const road of data.roads ?? []) {
      const coords = road.line ?? [];
      if (coords.length < 2) continue;
      ctx.beginPath();
      const [sx, sy] = project(coords[0][0], coords[0][1]);
      ctx.moveTo(sx, sy);
      for (let i = 1; i < coords.length; i += 1) {
        const [px, py] = project(coords[i][0], coords[i][1]);
        ctx.lineTo(px, py);
      }
      ctx.stroke();
    }

    for (const building of data.buildings ?? []) {
      fillPoly(building.polygon, '#d5dbe3', '#8b97a6');
    }

    ctx.font = '12px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    for (const lm of data.landmarks ?? []) {
      const [x, y] = lm.position;
      const [px, py] = project(x, y);
      ctx.fillStyle = '#b45309';
      ctx.beginPath();
      ctx.arc(px, py, 3.2, 0, Math.PI * 2);
      ctx.fill();
      if ((lm.priority ?? 9) <= 2) {
        ctx.fillStyle = '#334155';
        ctx.fillText(lm.name, px, py - 7);
      }
    }

    for (const gate of data.campus_boundary?.gates ?? []) {
      const [px, py] = project(gate.position[0], gate.position[1]);
      ctx.fillStyle = '#1d4ed8';
      ctx.fillRect(px - 3, py - 3, 6, 6);
      ctx.fillStyle = '#1e3a8a';
      ctx.fillText(gate.name.replace('九龙湖校区', ''), px, py + 14);
    }

    const [px, py] = project(pose.x, pose.y);
    const dirX = -Math.sin(pose.yaw);
    const dirY = Math.cos(pose.yaw);
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(Math.atan2(-dirY, dirX));
    ctx.fillStyle = '#dc2626';
    ctx.beginPath();
    ctx.moveTo(12, 0);
    ctx.lineTo(-7, 6);
    ctx.lineTo(-4, 0);
    ctx.lineTo(-7, -6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(px, py, 6, 0, Math.PI * 2);
    ctx.stroke();
  }
}
