import * as THREE from 'three';
import type { LayerCategory } from '../types/scene';

export interface MaterialPreset {
  id: string;
  label: string;
  color: string;
  roughness: number;
  metalness: number;
  opacity?: number;
  transparent?: boolean;
}

export const MATERIAL_PRESETS: MaterialPreset[] = [
  { id: 'concrete', label: '浅灰混凝土（默认建筑）', color: '#d6dce5', roughness: 0.78, metalness: 0.05 },
  { id: 'warm-brick', label: '暖黄教学楼立面', color: '#e3cba8', roughness: 0.82, metalness: 0.04 },
  { id: 'red-brick', label: '红砖古典立面', color: '#b56357', roughness: 0.85, metalness: 0.05 },
  { id: 'glass', label: '蓝灰玻璃幕墙', color: '#7da6c7', roughness: 0.18, metalness: 0.55 },
  { id: 'stone', label: '浅色花岗岩', color: '#c8c4bc', roughness: 0.65, metalness: 0.1 },
  { id: 'asphalt', label: '深灰沥青道路', color: '#4c5460', roughness: 0.92, metalness: 0.02 },
  { id: 'footway', label: '浅灰人行步道', color: '#8d96a2', roughness: 0.88, metalness: 0.02 },
  { id: 'water', label: '九龙湖清澈水体', color: '#3b8ec2', roughness: 0.16, metalness: 0.25, opacity: 0.88, transparent: true },
  { id: 'grass', label: '校园草坪绿地', color: '#6ca965', roughness: 0.9, metalness: 0.0 },
  { id: 'forest', label: '林荫深绿', color: '#4c8052', roughness: 0.92, metalness: 0.0 },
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
  return new THREE.MeshStandardMaterial({
    color: new THREE.Color(customColor || preset.color),
    roughness: preset.roughness,
    metalness: preset.metalness,
    opacity: preset.opacity ?? 1,
    transparent: preset.transparent ?? false,
    side: THREE.DoubleSide,
  });
}

export function applyPresetToMesh(mesh: THREE.Mesh, presetId: string, customColor?: string): void {
  const preset = MATERIAL_PRESETS.find((p) => p.id === presetId) ?? MATERIAL_PRESETS[0];
  const colorHex = customColor || preset.color;
  const newMat = createMaterialFromPreset(preset.id, colorHex);

  if (Array.isArray(mesh.material)) {
    mesh.material.forEach((m) => m.dispose());
  } else if (mesh.material) {
    mesh.material.dispose();
  }
  mesh.material = newMat;
}
