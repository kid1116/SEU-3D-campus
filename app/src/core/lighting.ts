import * as THREE from 'three';

export interface LightingState {
  preset: 'day' | 'dusk' | 'night';
  elevation: number; // 太阳高度角 (度)
  azimuth: number;   // 太阳方位角 (度)
  shadowsEnabled: boolean;
}

export class LightingManager {
  private readonly scene: THREE.Scene;
  private readonly ambientLight: THREE.AmbientLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly fillLight: THREE.DirectionalLight;
  private readonly skyDome: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  private state: LightingState = {
    preset: 'day',
    elevation: 52,
    azimuth: 145,
    shadowsEnabled: true,
  };

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    this.ambientLight = new THREE.AmbientLight(0xf0f6ff, 0.25);
    this.scene.add(this.ambientLight);

    this.hemiLight = new THREE.HemisphereLight(0xbfe2ff, 0x6c7566, 0.85);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff9ed, 2.05);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 20;
    this.sunLight.shadow.camera.far = 2600;
    const d = 1100;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0004;
    this.scene.add(this.sunLight);

    // 柔和补光，避免建筑背阴面死黑
    this.fillLight = new THREE.DirectionalLight(0xaad4ff, 0.42);
    this.fillLight.position.set(-450, 260, -350);
    this.scene.add(this.fillLight);

    this.skyDome = this.createSkyDome();
    this.scene.add(this.skyDome);

    this.applyPreset('day');
  }

  private createSkyDome(): THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial> {
    const geometry = new THREE.SphereGeometry(9000, 32, 20);
    const material = new THREE.ShaderMaterial({
      name: '__sky_dome_mat__',
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTopColor: { value: new THREE.Color('#1c6fd6') },
        uMidColor: { value: new THREE.Color('#5da9f6') },
        uHorizonColor: { value: new THREE.Color('#c8e5ff') },
        uGroundColor: { value: new THREE.Color('#dce9f5') },
        uSunDirection: { value: new THREE.Vector3(0.4, 0.78, -0.48).normalize() },
        uSunColor: { value: new THREE.Color('#fff7e0') },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldDirection;
        void main() {
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vWorldDirection = normalize(worldPos.xyz);
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uTopColor;
        uniform vec3 uMidColor;
        uniform vec3 uHorizonColor;
        uniform vec3 uGroundColor;
        uniform vec3 uSunDirection;
        uniform vec3 uSunColor;
        varying vec3 vWorldDirection;

        void main() {
          vec3 dir = normalize(vWorldDirection);
          float h = dir.y;

          vec3 skyColor;
          if (h >= 0.0) {
            float midMix = smoothstep(0.0, 0.28, h);
            float topMix = smoothstep(0.22, 0.85, h);
            skyColor = mix(uHorizonColor, uMidColor, midMix);
            skyColor = mix(skyColor, uTopColor, topMix);

            // 晴空太阳光晕
            float sunDot = max(dot(dir, normalize(uSunDirection)), 0.0);
            float sunHalo = pow(sunDot, 28.0) * 0.22 + pow(sunDot, 240.0) * 0.45;
            skyColor += uSunColor * sunHalo;
          } else {
            float groundMix = smoothstep(0.0, -0.25, h);
            skyColor = mix(uHorizonColor, uGroundColor, groundMix);
          }

          gl_FragColor = vec4(skyColor, 1.0);
        }
      `,
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = '__sky_dome__';
    mesh.renderOrder = -1;
    mesh.frustumCulled = false;
    return mesh;
  }

  public getState(): LightingState {
    return { ...this.state };
  }

  public setSunPosition(elevation: number, azimuth: number): void {
    this.state.elevation = elevation;
    this.state.azimuth = azimuth;

    const phi = THREE.MathUtils.degToRad(90 - elevation);
    const theta = THREE.MathUtils.degToRad(azimuth);
    const radius = 900;
    this.sunLight.position.setFromSphericalCoords(radius, phi, theta);

    const sunDir = this.sunLight.position.clone().normalize();
    this.skyDome.material.uniforms.uSunDirection.value.copy(sunDir);
  }

  public setShadowsEnabled(enabled: boolean): void {
    this.state.shadowsEnabled = enabled;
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


  public applyPreset(preset: 'day' | 'dusk' | 'night'): void {
    this.state.preset = preset;
    if (preset === 'day') {
      this.scene.background = new THREE.Color('#4a98eb');
      this.scene.fog = new THREE.FogExp2('#c4e1fc', 0.00014);
      this.ambientLight.intensity = 0.25;
      this.hemiLight.color.set('#bfe2ff');
      this.hemiLight.groundColor.set('#6c7566');
      this.hemiLight.intensity = 0.85;
      this.sunLight.color.set('#fff9ed');
      this.sunLight.intensity = 2.05;
      this.fillLight.color.set('#aad4ff');
      this.fillLight.intensity = 0.42;
      this.skyDome.material.uniforms.uTopColor.value.set('#1c6fd6');
      this.skyDome.material.uniforms.uMidColor.value.set('#5da9f6');
      this.skyDome.material.uniforms.uHorizonColor.value.set('#c8e5ff');
      this.skyDome.material.uniforms.uGroundColor.value.set('#dce9f5');
      this.skyDome.material.uniforms.uSunColor.value.set('#fff7e0');
      this.setSunPosition(52, 145);
    } else if (preset === 'dusk') {
      this.scene.background = new THREE.Color('#c89c80');
      this.scene.fog = new THREE.FogExp2('#d5a788', 0.0003);
      this.ambientLight.intensity = 0.35;
      this.hemiLight.color.set('#ffd2ad');
      this.hemiLight.groundColor.set('#4c5163');
      this.hemiLight.intensity = 0.65;
      this.sunLight.color.set('#ff9e5e');
      this.sunLight.intensity = 1.6;
      this.fillLight.color.set('#9ab4e8');
      this.fillLight.intensity = 0.35;
      this.skyDome.material.uniforms.uTopColor.value.set('#42598a');
      this.skyDome.material.uniforms.uMidColor.value.set('#c9856b');
      this.skyDome.material.uniforms.uHorizonColor.value.set('#f5c49b');
      this.skyDome.material.uniforms.uGroundColor.value.set('#7a6c68');
      this.skyDome.material.uniforms.uSunColor.value.set('#ffc478');
      this.setSunPosition(18, 250);
    } else {
      this.scene.background = new THREE.Color('#132036');
      this.scene.fog = new THREE.FogExp2('#152238', 0.0004);
      this.ambientLight.intensity = 0.28;
      this.hemiLight.color.set('#5a7db8');
      this.hemiLight.groundColor.set('#1b2333');
      this.hemiLight.intensity = 0.45;
      this.sunLight.color.set('#9fc0ff');
      this.sunLight.intensity = 0.7;
      this.fillLight.color.set('#496899');
      this.fillLight.intensity = 0.35;
      this.skyDome.material.uniforms.uTopColor.value.set('#091326');
      this.skyDome.material.uniforms.uMidColor.value.set('#132440');
      this.skyDome.material.uniforms.uHorizonColor.value.set('#1e3354');
      this.skyDome.material.uniforms.uGroundColor.value.set('#131d2e');
      this.skyDome.material.uniforms.uSunColor.value.set('#9fc0ff');
      this.setSunPosition(40, 210);
    }
  }
}
