import * as THREE from 'three';
import type { LayerCategory } from '../types/scene';
import { applyPbrSetToMaterial, ensureMetricUVs, type PbrTextureSetId } from './textures';

export interface MaterialPreset {
  id: string;
  label: string;
  color: string;
  roughness: number;
  metalness: number;
  opacity?: number;
  transparent?: boolean;
  pbrSet?: PbrTextureSetId;
  tintStrength?: number;
}

export const MATERIAL_PRESETS: MaterialPreset[] = [
  { id: 'concrete', label: '浅灰混凝土（默认建筑）', color: '#e2e6ec', roughness: 0.88, metalness: 0.02, pbrSet: 'fair_faced_concrete_wall', tintStrength: 0.25 },
  { id: 'warm-brick', label: '暖黄教学楼立面', color: '#e8d2b0', roughness: 0.88, metalness: 0.02, pbrSet: 'light_stone_facade', tintStrength: 0.45 },
  { id: 'red-brick', label: '红砖古典立面', color: '#d99a8e', roughness: 0.9, metalness: 0.02, pbrSet: 'red_brick_facade', tintStrength: 0.2 },
  { id: 'glass', label: '蓝灰玻璃幕墙', color: '#d6e7f5', roughness: 0.95, metalness: 0.38, pbrSet: 'glass_curtain_procedural', tintStrength: 0.15 },
  { id: 'stone', label: '浅色花岗岩', color: '#e6e3dd', roughness: 0.88, metalness: 0.02, pbrSet: 'light_stone_facade', tintStrength: 0.2 },
  { id: 'asphalt', label: '深灰沥青道路', color: '#5f6670', roughness: 0.94, metalness: 0.0, pbrSet: 'asphalt_road', tintStrength: 0.35 },
  { id: 'footway', label: '广场石材铺装', color: '#dcd7cf', roughness: 0.92, metalness: 0.0, pbrSet: 'plaza_stone_paving', tintStrength: 0.2 },
  { id: 'water', label: '九龙湖清澈水体', color: '#3b8ec2', roughness: 0.12, metalness: 0.18, opacity: 0.88, transparent: true },
  { id: 'grass', label: '校园草坪绿地', color: '#cfe0b8', roughness: 0.95, metalness: 0.0, pbrSet: 'campus_lawn_grass', tintStrength: 0.25 },
  { id: 'forest', label: '林荫深绿', color: '#9ab88f', roughness: 0.95, metalness: 0.0, pbrSet: 'campus_lawn_grass', tintStrength: 0.5 },
];

export const DEFAULT_CATEGORY_PRESET: Record<LayerCategory, string> = {
  buildings: 'concrete',
  roads: 'asphalt',
  water: 'water',
  green: 'grass',
  boundary: 'concrete',
};

export function createMaterialFromPreset(presetId: string, customColor?: string): THREE.MeshStandardMaterial {
  const preset = MATERIAL_PRESETS.find((p) => p.id === presetId) ?? MATERIAL_PRESETS[0];
  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(customColor || preset.color),
    roughness: preset.roughness,
    metalness: preset.metalness,
    opacity: preset.opacity ?? 1,
    transparent: preset.transparent ?? false,
    side: THREE.DoubleSide,
  });

  if (preset.pbrSet) {
    applyPbrSetToMaterial(mat, preset.pbrSet, {
      preserveTint: true,
      tintStrength: customColor ? 0.65 : (preset.tintStrength ?? 0.25),
      roughness: preset.roughness,
      metalness: preset.metalness,
    });
  } else if (preset.id === 'water') {
    mat.envMapIntensity = 1.5;
  }

  return mat;
}

export function applyPresetToMesh(mesh: THREE.Mesh, presetId: string, customColor?: string): void {
  const preset = MATERIAL_PRESETS.find((p) => p.id === presetId) ?? MATERIAL_PRESETS[0];
  const colorHex = customColor || preset.color;
  ensureMetricUVs(mesh.geometry);
  const newMat = createMaterialFromPreset(preset.id, colorHex);

  if (Array.isArray(mesh.material)) {
    mesh.material.forEach((m) => m.dispose());
  } else if (mesh.material) {
    mesh.material.dispose();
  }
  mesh.material = newMat;
}
