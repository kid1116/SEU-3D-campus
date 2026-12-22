import * as THREE from 'three';

export type CharacterAnimState = 'idle' | 'walk' | 'run' | 'jump';

export interface CharacterUpdateInput {
  dt: number;
  speed: number;
  isRunning: boolean;
  grounded: boolean;
  verticalVelocity: number;
  jumpHeight: number;
}

interface JointPose {
  pelvisY: number;
  pelvisRotX: number;
  pelvisRotY: number;
  torsoRotX: number;
  torsoRotY: number;
  headRotX: number;
  headRotY: number;
  ponytailRotX: number;
  ponytailRotZ: number;
  lShoulderX: number;
  lShoulderZ: number;
  lElbowX: number;
  rShoulderX: number;
  rShoulderZ: number;
  rElbowX: number;
  lHipX: number;
  lKneeX: number;
  lAnkleX: number;
  rHipX: number;
  rKneeX: number;
  rAnkleX: number;
}

function createFaceTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  // Warm anime skin base
  ctx.fillStyle = '#fde2cb';
  ctx.fillRect(0, 0, 256, 256);

  // Soft cheek blush
  const drawBlush = (cx: number, cy: number): void => {
    const g = ctx.createRadialGradient(cx, cy, 2, cx, cy, 20);
    g.addColorStop(0, 'rgba(244, 134, 130, 0.34)');
    g.addColorStop(1, 'rgba(244, 134, 130, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, 20, 0, Math.PI * 2);
    ctx.fill();
  };
  drawBlush(82, 152);
  drawBlush(174, 152);

  // Stylized expressive eyes (teal-amber campus palette)
  const drawEye = (cx: number, cy: number): void => {
    // Upper lash arch
    ctx.strokeStyle = '#1f2937';
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(cx, cy + 4, 15, Math.PI * 1.12, Math.PI * 1.88);
    ctx.stroke();

    // Sclera
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.ellipse(cx, cy + 4, 13, 12, 0, 0, Math.PI * 2);
    ctx.fill();

    // Iris gradient
    const ig = ctx.createLinearGradient(cx, cy - 8, cx, cy + 16);
    ig.addColorStop(0, '#1e3a5f');
    ig.addColorStop(0.55, '#2b6cb0');
    ig.addColorStop(1, '#63b3ed');
    ctx.fillStyle = ig;
    ctx.beginPath();
    ctx.ellipse(cx, cy + 4, 9.2, 10.5, 0, 0, Math.PI * 2);
    ctx.fill();

    // Pupil
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.ellipse(cx, cy + 4.5, 4.5, 5.2, 0, 0, Math.PI * 2);
    ctx.fill();

    // Specular highlights
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(cx - 3.6, cy + 0.5, 3.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx + 3.4, cy + 8.0, 1.5, 0, Math.PI * 2);
    ctx.fill();
  };
  drawEye(96, 126);
  drawEye(160, 126);

  // Eyebrows
  ctx.strokeStyle = '#2d2432';
  ctx.lineWidth = 3.2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(81, 106);
  ctx.quadraticCurveTo(96, 101, 111, 106);
  ctx.moveTo(145, 106);
  ctx.quadraticCurveTo(160, 101, 175, 106);
  ctx.stroke();

  // Subtle nose & gentle smile
  ctx.fillStyle = 'rgba(180, 120, 95, 0.45)';
  ctx.beginPath();
  ctx.arc(128, 146, 2.2, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = '#b7625b';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.arc(128, 158, 10, Math.PI * 0.18, Math.PI * 0.82);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createShadowDiscTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 6, 64, 64, 58);
  g.addColorStop(0, 'rgba(15, 23, 42, 0.42)');
  g.addColorStop(0.55, 'rgba(15, 23, 42, 0.18)');
  g.addColorStop(1, 'rgba(15, 23, 42, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  return THREE.MathUtils.lerp(current, target, 1 - Math.exp(-lambda * dt));
}

/**
 * 原创东南大学校园探索者 3D 人形角色（身高约 1.72 m，朝向局部 -Z）。
 * 采用完整分层骨骼关节（骨盆 -> 躯干/头/发尾/双臂 -> 双腿/鞋），内置待机、行走、奔跑、跳跃四态平滑动画。
 */
export class CampusCharacter {
  public readonly root = new THREE.Group();
  private readonly bodyGroup = new THREE.Group();
  private readonly shadowMesh: THREE.Mesh;
  private leftSoleMesh: THREE.Mesh | null = null;
  private rightSoleMesh: THREE.Mesh | null = null;
  private readonly soleBox = new THREE.Box3();
  private lastGroundZ = 0;
  private lastJumpOffset = 0;
  private lastGrounded = true;

  private readonly pelvis = new THREE.Group();
  private readonly torso = new THREE.Group();
  private readonly headPivot = new THREE.Group();
  private readonly ponytailPivot = new THREE.Group();

  private readonly leftShoulder = new THREE.Group();
  private readonly leftElbow = new THREE.Group();
  private readonly rightShoulder = new THREE.Group();
  private readonly rightElbow = new THREE.Group();

  private readonly leftHip = new THREE.Group();
  private readonly leftKnee = new THREE.Group();
  private readonly leftAnkle = new THREE.Group();
  private readonly rightHip = new THREE.Group();
  private readonly rightKnee = new THREE.Group();
  private readonly rightAnkle = new THREE.Group();

  private animState: CharacterAnimState = 'idle';
  private animTime = 0;
  private cyclePhase = 0;
  private landingSquash = 0;
  private wasGrounded = true;

  private readonly pose: JointPose = {
    pelvisY: 0.9,
    pelvisRotX: 0,
    pelvisRotY: 0,
    torsoRotX: 0,
    torsoRotY: 0,
    headRotX: 0,
    headRotY: 0,
    ponytailRotX: 0.25,
    ponytailRotZ: 0,
    lShoulderX: 0,
    lShoulderZ: 0.12,
    lElbowX: -0.14,
    rShoulderX: 0,
    rShoulderZ: -0.12,
    rElbowX: -0.14,
    lHipX: 0,
    lKneeX: 0,
    lAnkleX: 0,
    rHipX: 0,
    rKneeX: 0,
    rAnkleX: 0,
  };

  constructor() {
    this.root.name = '__explore_character__';
    this.root.add(this.bodyGroup);

    // 脚底接地阴影（跳跃时自动缩小淡出）
    const shadowMat = new THREE.MeshBasicMaterial({
      map: createShadowDiscTexture(),
      transparent: true,
      depthWrite: false,
    });
    this.shadowMesh = new THREE.Mesh(new THREE.PlaneGeometry(1.05, 1.05), shadowMat);
    this.shadowMesh.rotation.x = -Math.PI / 2;
    this.shadowMesh.position.y = 0.012;
    this.shadowMesh.renderOrder = 2;
    this.root.add(this.shadowMesh);

    this.buildHumanoid();
    this.applyPose();
    this.syncBodyHeightToSole();
  }

  public getAnimState(): CharacterAnimState {
    return this.animState;
  }

  public setVisible(visible: boolean): void {
    this.root.visible = visible;
  }

  public setTransform(posX: number, posY: number, posZ: number, yaw: number, groundZ = 0, grounded = true): void {
    const jumpOffset = Math.max(0, posZ - groundZ);
    this.lastGroundZ = groundZ;
    this.lastJumpOffset = jumpOffset;
    this.lastGrounded = grounded;
    this.root.position.set(posX, groundZ, -posY);
    this.bodyGroup.rotation.y = yaw;
    this.syncBodyHeightToSole();

    // 跳跃高度反馈到地面接触阴影（始终贴合实际 groundZ）
    const shadowScale = THREE.MathUtils.clamp(1 - jumpOffset * 0.28, 0.45, 1);
    this.shadowMesh.scale.set(shadowScale, shadowScale, 1);
    const mat = this.shadowMesh.material as THREE.MeshBasicMaterial;
    mat.opacity = THREE.MathUtils.clamp(1 - jumpOffset * 0.38, 0.28, 1);
  }

  public getFootMinWorldY(): number {
    this.root.updateMatrixWorld(true);
    let minY = Infinity;
    for (const sole of [this.leftSoleMesh, this.rightSoleMesh]) {
      if (!sole) continue;
      this.soleBox.setFromObject(sole);
      if (this.soleBox.min.y < minY) minY = this.soleBox.min.y;
    }
    return Number.isFinite(minY) ? minY : this.root.position.y;
  }

  private syncBodyHeightToSole(): void {
    if (!this.leftSoleMesh && !this.rightSoleMesh) {
      this.bodyGroup.position.y = this.lastJumpOffset + 0.008;
      return;
    }
    this.bodyGroup.position.y = this.lastJumpOffset;
    this.root.updateMatrixWorld(true);
    let minWorldY = Infinity;
    for (const sole of [this.leftSoleMesh, this.rightSoleMesh]) {
      if (!sole) continue;
      this.soleBox.setFromObject(sole);
      if (this.soleBox.min.y < minWorldY) minWorldY = this.soleBox.min.y;
    }
    if (!Number.isFinite(minWorldY)) return;
    const expectedWorldY = this.lastGroundZ + this.lastJumpOffset + 0.002;
    const delta = expectedWorldY - minWorldY;
    if (this.lastGrounded) {
      // 接地时精确对齐最低鞋底至真实地面，消除陷入与悬空
      this.bodyGroup.position.y += delta;
    } else if (delta > 0) {
      // 空中仅防止鞋底低于目标高度
      this.bodyGroup.position.y += delta;
    }
  }

  public update(input: CharacterUpdateInput): void {
    const dt = Math.min(Math.max(input.dt, 0.001), 0.1);
    this.animTime += dt;

    // 落地微缓冲
    if (!this.wasGrounded && input.grounded) {
      this.landingSquash = 1.0;
    }
    this.wasGrounded = input.grounded;
    if (this.landingSquash > 0) {
      this.landingSquash = Math.max(0, this.landingSquash - dt * 5.2);
    }

    // 确定目标动画状态
    let nextState: CharacterAnimState = 'idle';
    if (!input.grounded || input.jumpHeight > 0.06) {
      nextState = 'jump';
    } else if (input.speed > 0.25) {
      nextState = input.isRunning ? 'run' : 'walk';
    }
    this.animState = nextState;

    const target = this.computeTargetPose(nextState, dt, input.verticalVelocity);
    const blendRate = nextState === 'jump' ? 14 : 11;

    (Object.keys(this.pose) as Array<keyof JointPose>).forEach((k) => {
      this.pose[k] = damp(this.pose[k], target[k], blendRate, dt);
    });

    this.applyPose();
  }

  private computeTargetPose(state: CharacterAnimState, dt: number, vy: number): JointPose {
    const squashOffset = Math.sin(this.landingSquash * Math.PI) * 0.08;
    const basePelvisY = 0.90 - squashOffset;

    if (state === 'idle') {
      const breath = Math.sin(this.animTime * 2.1);
      const sway = Math.sin(this.animTime * 1.15);
      return {
        pelvisY: basePelvisY + breath * 0.014,
        pelvisRotX: -squashOffset * 0.6,
        pelvisRotY: sway * 0.03,
        torsoRotX: -0.02 - breath * 0.015,
        torsoRotY: -sway * 0.03,
        headRotX: 0.02 + Math.sin(this.animTime * 0.9) * 0.03,
        headRotY: Math.sin(this.animTime * 0.65) * 0.09,
        ponytailRotX: 0.22 + breath * 0.05,
        ponytailRotZ: Math.sin(this.animTime * 1.6) * 0.07,
        lShoulderX: 0.04 + sway * 0.03,
        lShoulderZ: -0.12 - breath * 0.015,
        lElbowX: 0.16,
        rShoulderX: 0.04 - sway * 0.03,
        rShoulderZ: 0.12 + breath * 0.015,
        rElbowX: 0.16,
        lHipX: 0.03 + squashOffset * 1.4,
        lKneeX: -0.06 - squashOffset * 2.6,
        lAnkleX: 0.03 + squashOffset * 1.2,
        rHipX: -0.03 + squashOffset * 1.4,
        rKneeX: -0.04 - squashOffset * 2.6,
        rAnkleX: 0.03 + squashOffset * 1.2,
      };
    }

    if (state === 'walk') {
      this.cyclePhase += dt * 7.4;
      const s = Math.sin(this.cyclePhase);
      const c = Math.cos(this.cyclePhase);
      const bounce = Math.abs(s) * 0.042;
      const lKnee = -(Math.max(0, -c) * 0.62 + 0.08);
      const rKnee = -(Math.max(0, c) * 0.62 + 0.08);

      return {
        pelvisY: basePelvisY + bounce - 0.015,
        pelvisRotX: -0.04,
        pelvisRotY: s * 0.08,
        torsoRotX: -0.07,
        torsoRotY: -s * 0.1,
        headRotX: 0.04,
        headRotY: s * 0.04,
        ponytailRotX: 0.34 + bounce * 1.4,
        ponytailRotZ: -s * 0.14,
        lShoulderX: -s * 0.52,
        lShoulderZ: -0.14,
        lElbowX: 0.24 + Math.max(0, -s) * 0.28,
        rShoulderX: s * 0.52,
        rShoulderZ: 0.14,
        rElbowX: 0.24 + Math.max(0, s) * 0.28,
        lHipX: s * 0.52,
        lKneeX: lKnee,
        lAnkleX: -lKnee * 0.35,
        rHipX: -s * 0.52,
        rKneeX: rKnee,
        rAnkleX: -rKnee * 0.35,
      };
    }

    if (state === 'run') {
      this.cyclePhase += dt * 12.2;
      const s = Math.sin(this.cyclePhase);
      const c = Math.cos(this.cyclePhase);
      const bounce = Math.abs(s) * 0.078;
      const lKnee = -(Math.max(0, -c) * 1.15 + 0.14);
      const rKnee = -(Math.max(0, c) * 1.15 + 0.14);

      return {
        pelvisY: basePelvisY + bounce - 0.045,
        pelvisRotX: -0.12,
        pelvisRotY: s * 0.14,
        torsoRotX: -0.2,
        torsoRotY: -s * 0.18,
        headRotX: 0.16,
        headRotY: s * 0.06,
        ponytailRotX: 0.78 + bounce * 1.8,
        ponytailRotZ: -s * 0.24,
        lShoulderX: -s * 0.92,
        lShoulderZ: -0.18,
        lElbowX: 0.95 + Math.max(0, -s) * 0.35,
        rShoulderX: s * 0.92,
        rShoulderZ: 0.18,
        rElbowX: 0.95 + Math.max(0, s) * 0.35,
        lHipX: s * 0.9,
        lKneeX: lKnee,
        lAnkleX: -lKnee * 0.3,
        rHipX: -s * 0.9,
        rKneeX: rKnee,
        rAnkleX: -rKnee * 0.3,
      };
    }

    // Jump: 区分起跳上升与滞空下落姿态（双臂前扬展开，前膝高抬，后腿舒展）
    const rising = THREE.MathUtils.clamp(vy / 6.8, -1, 1);
    return {
      pelvisY: 0.94,
      pelvisRotX: rising > 0 ? -0.08 : 0.04,
      pelvisRotY: 0.05,
      torsoRotX: rising > 0 ? -0.12 : -0.05,
      torsoRotY: -0.05,
      headRotX: rising > 0 ? 0.1 : -0.06,
      headRotY: 0,
      ponytailRotX: rising > 0 ? 0.85 : 0.14,
      ponytailRotZ: 0.06,
      lShoulderX: rising > 0 ? 0.78 : 0.35,
      lShoulderZ: -0.52,
      lElbowX: 0.62,
      rShoulderX: rising > 0 ? 0.48 : 0.25,
      rShoulderZ: 0.52,
      rElbowX: 0.52,
      lHipX: rising > 0 ? 0.74 : 0.3,
      lKneeX: rising > 0 ? -1.08 : -0.45,
      lAnkleX: 0.22,
      rHipX: rising > 0 ? -0.34 : -0.14,
      rKneeX: rising > 0 ? -0.52 : -0.28,
      rAnkleX: -0.18,
    };
  }

  private applyPose(): void {
    this.pelvis.position.y = this.pose.pelvisY;
    this.pelvis.rotation.set(this.pose.pelvisRotX, this.pose.pelvisRotY, 0);

    this.torso.rotation.set(this.pose.torsoRotX, this.pose.torsoRotY, 0);
    this.headPivot.rotation.set(this.pose.headRotX, this.pose.headRotY, 0);
    this.ponytailPivot.rotation.set(this.pose.ponytailRotX, 0, this.pose.ponytailRotZ);

    this.leftShoulder.rotation.set(this.pose.lShoulderX, 0, this.pose.lShoulderZ);
    this.leftElbow.rotation.set(this.pose.lElbowX, 0, 0);
    this.rightShoulder.rotation.set(this.pose.rShoulderX, 0, this.pose.rShoulderZ);
    this.rightElbow.rotation.set(this.pose.rElbowX, 0, 0);

    this.leftHip.rotation.set(this.pose.lHipX, 0, 0);
    this.leftKnee.rotation.set(this.pose.lKneeX, 0, 0);
    this.leftAnkle.rotation.set(this.pose.lAnkleX, 0, 0);
    this.rightHip.rotation.set(this.pose.rHipX, 0, 0);
    this.rightKnee.rotation.set(this.pose.rKneeX, 0, 0);
    this.rightAnkle.rotation.set(this.pose.rAnkleX, 0, 0);
  }

  private buildHumanoid(): void {
    // 原创校园探索者配色（藏青外套 + 米白内搭 + 青金饰边 + 棕色双肩包）
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xfde2cb, roughness: 0.65, metalness: 0.02 });
    const hairMat = new THREE.MeshStandardMaterial({ color: 0x26293a, roughness: 0.58, metalness: 0.08 });
    const accentGoldMat = new THREE.MeshStandardMaterial({ color: 0xe2b14b, roughness: 0.32, metalness: 0.55 });
    const jacketMat = new THREE.MeshStandardMaterial({ color: 0x24476e, roughness: 0.62, metalness: 0.06 });
    const jacketTrimMat = new THREE.MeshStandardMaterial({ color: 0x3b8ea5, roughness: 0.5, metalness: 0.1 });
    const shirtMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.72, metalness: 0.02 });
    const shortsMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.75, metalness: 0.04 });
    const packMat = new THREE.MeshStandardMaterial({ color: 0x9c6644, roughness: 0.7, metalness: 0.06 });
    const packStrapMat = new THREE.MeshStandardMaterial({ color: 0x5c3d28, roughness: 0.76, metalness: 0.05 });
    const shoeUpperMat = new THREE.MeshStandardMaterial({ color: 0x1e3a5f, roughness: 0.58, metalness: 0.08 });
    const shoeSoleMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.8, metalness: 0.02 });
    const sockMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.8, metalness: 0.02 });

    const faceMat = new THREE.MeshStandardMaterial({
      map: createFaceTexture(),
      roughness: 0.6,
      metalness: 0.02,
    });

    const addPart = (
      parent: THREE.Object3D,
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      pos: [number, number, number],
      rot?: [number, number, number],
      scale?: [number, number, number]
    ): THREE.Mesh => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(pos[0], pos[1], pos[2]);
      if (rot) m.rotation.set(rot[0], rot[1], rot[2]);
      if (scale) m.scale.set(scale[0], scale[1], scale[2]);
      m.castShadow = true;
      m.receiveShadow = true;
      parent.add(m);
      return m;
    };

    // 1. 骨盆与短裤腰部
    this.pelvis.position.set(0, 0.9, 0);
    this.bodyGroup.add(this.pelvis);

    addPart(this.pelvis, new THREE.CylinderGeometry(0.145, 0.16, 0.16, 14), shortsMat, [0, -0.02, 0], undefined, [1.08, 1, 0.82]);
    // 金色腰带扣与饰带
    addPart(this.pelvis, new THREE.CylinderGeometry(0.15, 0.15, 0.036, 14), packStrapMat, [0, 0.05, 0], undefined, [1.09, 1, 0.84]);
    addPart(this.pelvis, new THREE.BoxGeometry(0.055, 0.044, 0.03), accentGoldMat, [0, 0.05, -0.125]);

    // 2. 躯干 + 校园冲锋衣外套 + 双肩探索包
    this.torso.position.set(0, 0.06, 0);
    this.pelvis.add(this.torso);

    // 内搭米白衬衫核心
    addPart(this.torso, new THREE.CylinderGeometry(0.155, 0.135, 0.44, 14), shirtMat, [0, 0.22, 0], undefined, [1.1, 1, 0.78]);
    // 外套左右前襟 + 后背 + 装饰下摆
    addPart(this.torso, new THREE.BoxGeometry(0.13, 0.46, 0.24), jacketMat, [-0.11, 0.21, 0.01]);
    addPart(this.torso, new THREE.BoxGeometry(0.13, 0.46, 0.24), jacketMat, [0.11, 0.21, 0.01]);
    addPart(this.torso, new THREE.BoxGeometry(0.32, 0.46, 0.12), jacketMat, [0, 0.21, 0.08]);
    // 青色立领与肩章饰条
    addPart(this.torso, new THREE.CylinderGeometry(0.095, 0.115, 0.075, 14), jacketTrimMat, [0, 0.44, 0.005]);
    addPart(this.torso, new THREE.BoxGeometry(0.03, 0.43, 0.025), jacketTrimMat, [-0.052, 0.21, -0.112]);
    addPart(this.torso, new THREE.BoxGeometry(0.03, 0.43, 0.025), jacketTrimMat, [0.052, 0.21, -0.112]);
    // 胸前校徽风格金色胸针 + 领结
    addPart(this.torso, new THREE.OctahedronGeometry(0.028, 0), accentGoldMat, [0, 0.37, -0.12]);
    // 背后风帽折叠
    addPart(this.torso, new THREE.BoxGeometry(0.24, 0.09, 0.1), jacketTrimMat, [0, 0.41, 0.14], [0.28, 0, 0]);

    // 原创复古校园探索双肩包（背视焦点）
    addPart(this.torso, new THREE.BoxGeometry(0.25, 0.31, 0.12), packMat, [0, 0.22, 0.19]);
    addPart(this.torso, new THREE.BoxGeometry(0.26, 0.085, 0.13), packStrapMat, [0, 0.34, 0.195]);
    addPart(this.torso, new THREE.BoxGeometry(0.18, 0.12, 0.045), packStrapMat, [0, 0.14, 0.25]);
    addPart(this.torso, new THREE.BoxGeometry(0.035, 0.045, 0.025), accentGoldMat, [0, 0.295, 0.26]);
    // 双肩背带
    addPart(this.torso, new THREE.BoxGeometry(0.034, 0.38, 0.022), packStrapMat, [-0.11, 0.24, -0.115]);
    addPart(this.torso, new THREE.BoxGeometry(0.034, 0.38, 0.022), packStrapMat, [0.11, 0.24, -0.115]);

    // 3. 头部 + 脸部贴图 + 多层原创发型 + 动态马尾
    this.headPivot.position.set(0, 0.48, 0);
    this.torso.add(this.headPivot);

    // 颈部
    addPart(this.headPivot, new THREE.CylinderGeometry(0.048, 0.056, 0.09, 10), skinMat, [0, 0.03, 0]);
    // 头颅主体（使用贴图，-Z 为正脸，UV 居中对齐）
    const headGeo = new THREE.SphereGeometry(0.145, 22, 18);
    // 旋转球体让纹理中心对齐 -Z 面
    headGeo.rotateY(Math.PI / 2);
    addPart(this.headPivot, headGeo, faceMat, [0, 0.18, 0], undefined, [0.96, 1.04, 0.98]);

    // 顶发与后发包覆
    addPart(this.headPivot, new THREE.SphereGeometry(0.156, 18, 14, 0, Math.PI * 2, 0, Math.PI * 0.62), hairMat, [0, 0.195, 0.012], [-0.16, 0, 0]);
    addPart(this.headPivot, new THREE.SphereGeometry(0.148, 14, 12), hairMat, [0, 0.175, 0.048], undefined, [0.96, 1.0, 0.85]);

    // 原创层次刘海与鬓角
    addPart(this.headPivot, new THREE.ConeGeometry(0.055, 0.13, 6), hairMat, [-0.065, 0.245, -0.118], [0.22, 0, -0.22]);
    addPart(this.headPivot, new THREE.ConeGeometry(0.055, 0.125, 6), hairMat, [0.065, 0.245, -0.118], [0.22, 0, 0.22]);
    addPart(this.headPivot, new THREE.ConeGeometry(0.045, 0.11, 6), hairMat, [0.005, 0.258, -0.125], [0.24, 0, 0.06]);
    addPart(this.headPivot, new THREE.BoxGeometry(0.045, 0.15, 0.065), hairMat, [-0.128, 0.145, -0.02], [0, 0, 0.12]);
    addPart(this.headPivot, new THREE.BoxGeometry(0.045, 0.15, 0.065), hairMat, [0.128, 0.145, -0.02], [0, 0, -0.12]);

    // 脑后高马尾（独立关节，奔跑/跳跃时随动摆动） + 金色发带
    this.ponytailPivot.position.set(0, 0.21, 0.15);
    this.headPivot.add(this.ponytailPivot);
    addPart(this.ponytailPivot, new THREE.TorusGeometry(0.036, 0.012, 8, 14), accentGoldMat, [0, 0, 0], [Math.PI / 2, 0, 0]);
    addPart(this.ponytailPivot, new THREE.ConeGeometry(0.056, 0.3, 8), hairMat, [0, -0.14, 0.04], [Math.PI + 0.16, 0, 0]);
    addPart(this.ponytailPivot, new THREE.BoxGeometry(0.02, 0.12, 0.01), accentGoldMat, [-0.02, -0.07, 0.035], [0.2, 0, 0.18]);
    addPart(this.ponytailPivot, new THREE.BoxGeometry(0.02, 0.11, 0.01), accentGoldMat, [0.02, -0.065, 0.035], [0.2, 0, -0.18]);

    // 4. 左右双臂（肩 -> 上臂 -> 肘 -> 前臂 -> 手）
    const buildArm = (side: -1 | 1, shoulder: THREE.Group, elbow: THREE.Group): void => {
      shoulder.position.set(side * 0.205, 0.39, 0);
      this.torso.add(shoulder);
      // 肩部圆袖
      addPart(shoulder, new THREE.SphereGeometry(0.062, 12, 10), jacketMat, [0, -0.01, 0]);
      // 上臂外套袖
      addPart(shoulder, new THREE.CylinderGeometry(0.052, 0.046, 0.25, 10), jacketMat, [0, -0.135, 0]);
      // 袖口青色饰环
      addPart(shoulder, new THREE.CylinderGeometry(0.049, 0.049, 0.03, 10), jacketTrimMat, [0, -0.255, 0]);

      elbow.position.set(0, -0.26, 0);
      shoulder.add(elbow);
      addPart(elbow, new THREE.CylinderGeometry(0.042, 0.034, 0.22, 10), skinMat, [0, -0.11, 0]);
      // 手掌
      addPart(elbow, new THREE.SphereGeometry(0.038, 10, 8), skinMat, [0, -0.235, 0], undefined, [0.9, 1.1, 0.8]);
    };
    buildArm(-1, this.leftShoulder, this.leftElbow);
    buildArm(1, this.rightShoulder, this.rightElbow);

    // 5. 左右双腿（髋 -> 大腿 -> 膝 -> 小腿 -> 踝 -> 校园运动鞋）
    const buildLeg = (
      side: -1 | 1,
      hip: THREE.Group,
      knee: THREE.Group,
      ankle: THREE.Group
    ): void => {
      hip.position.set(side * 0.095, -0.06, 0);
      this.pelvis.add(hip);
      // 裤腿上段
      addPart(hip, new THREE.CylinderGeometry(0.072, 0.064, 0.21, 12), shortsMat, [0, -0.105, 0]);
      // 大腿下段
      addPart(hip, new THREE.CylinderGeometry(0.06, 0.052, 0.21, 12), skinMat, [0, -0.31, 0]);

      knee.position.set(0, -0.41, 0);
      hip.add(knee);
      // 膝关节
      addPart(knee, new THREE.SphereGeometry(0.05, 10, 8), skinMat, [0, 0, 0]);
      // 小腿
      addPart(knee, new THREE.CylinderGeometry(0.049, 0.041, 0.23, 10), skinMat, [0, -0.115, 0]);
      // 中筒运动袜
      addPart(knee, new THREE.CylinderGeometry(0.044, 0.04, 0.14, 10), sockMat, [0, -0.295, 0]);

      ankle.position.set(0, -0.365, 0);
      knee.add(ankle);
      // 运动鞋面 + 白色厚鞋底 + 金色鞋舌装饰
      addPart(ankle, new THREE.BoxGeometry(0.095, 0.068, 0.215), shoeUpperMat, [0, -0.02, -0.04]);
      const soleMesh = addPart(ankle, new THREE.BoxGeometry(0.102, 0.028, 0.228), shoeSoleMat, [0, -0.058, -0.04]);
      if (side === -1) this.leftSoleMesh = soleMesh;
      else this.rightSoleMesh = soleMesh;
      addPart(ankle, new THREE.BoxGeometry(0.06, 0.024, 0.05), accentGoldMat, [0, 0.015, -0.07]);
    };
    buildLeg(-1, this.leftHip, this.leftKnee, this.leftAnkle);
    buildLeg(1, this.rightHip, this.rightKnee, this.rightAnkle);
  }
}
