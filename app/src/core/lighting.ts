import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';

export type LightingPresetId = 'day' | 'sunset' | 'overcast' | 'night';

export interface LightingPreset {
  id: LightingPresetId;
  label: string;
  background: string;
  fogColor: string;
  sunColor: string;
  sunIntensity: number;
  hemiSky: string;
  hemiGround: string;
  hemiIntensity: number;
  envIntensity: number;
  elevationDeg: number;
  azimuthDeg: number;
}

export const LIGHTING_PRESETS: LightingPreset[] = [
  {
    id: 'day',
    label: '晴朗白天',
    background: '#cde0f5',
    fogColor: '#d7e5f4',
    sunColor: '#fff7e8',
    sunIntensity: 2.0,
    hemiSky: '#c7e0ff',
    hemiGround: '#59636e',
    hemiIntensity: 0.65,
    envIntensity: 0.72,
    elevationDeg: 48,
    azimuthDeg: 145,
  },
  {
    id: 'sunset',
    label: '柔和黄昏',
    background: '#d8c3b4',
    fogColor: '#d8c3b4',
    sunColor: '#ffb77a',
    sunIntensity: 1.65,
    hemiSky: '#f6d2b8',
    hemiGround: '#4a4349',
    hemiIntensity: 0.58,
    envIntensity: 0.42,
    elevationDeg: 18,
    azimuthDeg: 245,
  },
  {
    id: 'overcast',
    label: '阴天散射',
    background: '#cfd6de',
    fogColor: '#cfd6de',
    sunColor: '#edf1f5',
    sunIntensity: 0.95,
    hemiSky: '#e4eaf0',
    hemiGround: '#69727b',
    hemiIntensity: 0.95,
    envIntensity: 0.55,
    elevationDeg: 65,
    azimuthDeg: 180,
  },
  {
    id: 'night',
    label: '夜景模式',
    background: '#161e2b',
    fogColor: '#161e2b',
    sunColor: '#8aa8d8',
    sunIntensity: 0.55,
    hemiSky: '#2c3d59',
    hemiGround: '#11161f',
    hemiIntensity: 0.42,
    envIntensity: 0.16,
    elevationDeg: 40,
    azimuthDeg: 210,
  },
];

export class LightingManager {
  private readonly scene: THREE.Scene;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private elevationDeg = 48;
  private azimuthDeg = 145;
  private currentPreset: LightingPresetId = 'day';
  private sky: Sky | null = null;
  private exploreSky = false;
  private readonly defaultFogDensity = 0.00038;

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    this.hemiLight = new THREE.HemisphereLight(0xc7e0ff, 0x59636e, 0.65);
    this.hemiLight.position.set(0, 200, 0);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff7e8, 2.0);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.width = 2048;
    this.sunLight.shadow.mapSize.height = 2048;
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 1600;
    const d = 420;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.normalBias = 0.04;

    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.applyPreset('day');
  }

  public applyPreset(presetId: LightingPresetId): LightingPreset {
    const preset = LIGHTING_PRESETS.find((p) => p.id === presetId) ?? LIGHTING_PRESETS[0];
    this.currentPreset = preset.id;
    this.scene.background = new THREE.Color(preset.background);
    this.scene.fog = new THREE.FogExp2(preset.fogColor, this.defaultFogDensity);
    this.refreshExploreSky();
    this.scene.environmentIntensity = preset.envIntensity;

    this.sunLight.color.set(preset.sunColor);
    this.sunLight.intensity = preset.sunIntensity;

    this.hemiLight.color.set(preset.hemiSky);
    this.hemiLight.groundColor.set(preset.hemiGround);
    this.hemiLight.intensity = preset.hemiIntensity;

    this.setSunAngles(preset.elevationDeg, preset.azimuthDeg);
    return preset;
  }

  public setSunAngles(elevationDeg: number, azimuthDeg: number): void {
    this.elevationDeg = THREE.MathUtils.clamp(elevationDeg, 5, 88);
    this.azimuthDeg = ((azimuthDeg % 360) + 360) % 360;

    const phi = THREE.MathUtils.degToRad(90 - this.elevationDeg);
    const theta = THREE.MathUtils.degToRad(this.azimuthDeg);
    const radius = 500;

    const x = radius * Math.sin(phi) * Math.sin(theta);
    const y = radius * Math.cos(phi);
    const z = radius * Math.sin(phi) * Math.cos(theta);

    this.sunLight.position.set(x, y, z);
    this.sunLight.target.position.set(0, 0, 0);
    this.sunLight.target.updateMatrixWorld();
    this.syncSkySun();
  }

  /** 第一人称探索时显示程序生成的晴朗蓝天；大地图和原始俯瞰仍用原来的背景色。 */
  public setExploreSky(enabled: boolean): void {
    if (this.exploreSky === enabled) return;
    this.exploreSky = enabled;
    this.refreshExploreSky();
  }

  public isExploreSkyVisible(): boolean {
    return Boolean(this.sky?.visible);
  }

  private refreshExploreSky(): void {
    const show = this.exploreSky && this.currentPreset === 'day';
    if (show) {
      if (!this.sky) {
        this.sky = new Sky();
        this.sky.scale.setScalar(9000);
        this.sky.frustumCulled = false;
        const uniforms = this.sky.material.uniforms;
        uniforms.turbidity.value = 1.6;
        uniforms.rayleigh.value = 3.2;
        uniforms.mieCoefficient.value = 0.004;
        uniforms.mieDirectionalG.value = 0.7;
        // Sky 输出偏亮，ACES 色调映射后会洗成灰白。压低亮度并加强蓝色，保留晴朗蓝天。
        this.sky.material.onBeforeCompile = (shader) => {
          shader.fragmentShader = shader.fragmentShader.replace(
            'gl_FragColor = vec4( retColor, 1.0 );',
            'retColor = vec3(retColor.r * 0.08, retColor.g * 0.22, retColor.b * 0.72);\n\tgl_FragColor = vec4( retColor, 1.0 );'
          );
        };
        this.scene.add(this.sky);
      }
      this.sky.visible = true;
      this.syncSkySun();
      if (this.scene.fog instanceof THREE.FogExp2) {
        this.scene.fog.density = 0.00012;
        this.scene.fog.color.set('#b9d7f2');
      }
      return;
    }
    if (this.sky) this.sky.visible = false;
    const preset = LIGHTING_PRESETS.find((p) => p.id === this.currentPreset) ?? LIGHTING_PRESETS[0];
    this.scene.background = new THREE.Color(preset.background);
    if (this.scene.fog instanceof THREE.FogExp2) {
      this.scene.fog.density = this.defaultFogDensity;
      this.scene.fog.color.set(preset.fogColor);
    }
  }

  private syncSkySun(): void {
    if (!this.sky) return;
    const sun = this.sunLight.position.clone().sub(this.sunLight.target.position).normalize();
    this.sky.material.uniforms.sunPosition.value.copy(sun);
  }

  public setShadowsEnabled(enabled: boolean): void {
    this.sunLight.castShadow = enabled;
  }

  public fitShadowBounds(radius: number, center: THREE.Vector3): void {
    const extent = Math.max(radius * 1.35, 160);
    this.sunLight.shadow.camera.left = -extent;
    this.sunLight.shadow.camera.right = extent;
    this.sunLight.shadow.camera.top = extent;
    this.sunLight.shadow.camera.bottom = -extent;
    this.sunLight.shadow.camera.far = Math.max(extent * 4, 1600);
    this.sunLight.shadow.camera.updateProjectionMatrix();
    this.sunLight.target.position.copy(center);
    this.sunLight.target.updateMatrixWorld();
  }

  public getState(): { preset: LightingPresetId; elevationDeg: number; azimuthDeg: number; shadows: boolean } {
    return {
      preset: this.currentPreset,
      elevationDeg: this.elevationDeg,
      azimuthDeg: this.azimuthDeg,
      shadows: this.sunLight.castShadow,
    };
  }
}
