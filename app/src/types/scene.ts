/**
 * 严格对齐 /workspace/campus-3d/docs/03-data-contracts.md (schema_version: "0.2"，向后兼容 "0.1")
 */

export type LayerCategory = 'buildings' | 'roads' | 'water' | 'green' | 'boundary';

export const LAYER_LABELS: Record<LayerCategory, string> = {
  buildings: '建筑',
  roads: '道路',
  water: '水体',
  green: '绿地',
  boundary: '校区边界',
};

export const ALL_LAYERS: LayerCategory[] = ['buildings', 'roads', 'water', 'green', 'boundary'];

export type Point2D = [number, number];
export type Point3D = [number, number, number];

export interface ActiveScenePointer {
  scene_id: string;
  scene_json?: string;
  glb?: string;
}

export interface CampusCRS {
  input: string;
  local: string;
  up_axis: 'z' | 'y';
  unit: string;
}

export interface CampusOrigin {
  lon: number;
  lat: number;
  alt?: number;
}

export interface CampusBounds {
  min_x: number;
  min_y: number;
  max_x: number;
  max_y: number;
}

export interface CampusDefaults {
  building_height: number;
  level_height: number;
  road_width: Record<string, number>;
  roof: string;
}

export interface BuildingEntrance {
  id?: string;
  name?: string;
  position: Point2D | Point3D;
  main?: boolean;
}

export interface BuildingFeature {
  id: string;
  name?: string | null;
  aliases?: string[];
  polygon: Point2D[];
  holes?: Point2D[][];
  height?: number | null;
  height_source?: string | null;
  confidence?: number | string | null;
  levels?: number | null;
  min_height?: number;
  elevation?: number | null;
  roof?: string;
  entrances?: BuildingEntrance[];
  custom_asset?: string | null;
  lod?: Record<string, unknown> | null;
  tags?: Record<string, unknown>;
}

export interface RoadFeature {
  id: string;
  name?: string | null;
  line: Point2D[];
  type: string;
  width?: number | null;
  tags?: Record<string, unknown>;
}

export interface AreaFeature {
  id: string;
  name?: string | null;
  polygon: Point2D[];
  holes?: Point2D[][];
  kind?: string;
  tags?: Record<string, unknown>;
}

export interface CampusGate {
  id: string;
  name: string;
  aliases?: string[];
  position: Point3D;
}

export interface CampusBoundary {
  name?: string;
  polygon: Point2D[];
  gates?: CampusGate[];
}

export type LandmarkCategory =
  | 'library'
  | 'teaching'
  | 'landmark'
  | 'canteen'
  | 'dorm'
  | 'gym'
  | 'gate'
  | 'lake'
  | 'metro'
  | 'subway'
  | 'transit'
  | 'other';

export const LANDMARK_CATEGORY_LABELS: Record<LandmarkCategory, string> = {
  library: '图书馆',
  teaching: '教学楼',
  landmark: '核心地标',
  canteen: '食堂',
  dorm: '宿舍区',
  gym: '体育场馆',
  gate: '校门',
  lake: '湖泊水体',
  metro: '地铁站',
  subway: '地铁站',
  transit: '轨道交通',
  other: '其他地标',
};

export interface LandmarkFeature {
  id: string;
  name: string;
  aliases?: string[];
  category: LandmarkCategory | string;
  position: Point3D; // ENU Z-up [x, y, z]
  building_id?: string | null;
  priority?: number; // 1 = 核心地标常显, 2 = 次级地标
  description?: string | null;
  entrances?: BuildingEntrance[];
  meta?: { line?: string; color?: string; [key: string]: unknown } | null;
}

export interface RoutingNode {
  id: string;
  pos: Point2D;
}

export interface RoutingEdge {
  id: string;
  from: string;
  to: string;
  length: number;
  road_type?: string;
  name?: string | null;
  bidirectional?: boolean;
  coords?: Point2D[];
}

export interface RoutingLandmarkNode {
  landmark_id: string;
  building_id?: string | null;
  name?: string;
  node_id: string;
  entrance_pos?: Point2D;
  access_line?: Point2D[];
  access_valid?: boolean;
}

export interface RoutingGraph {
  nodes: RoutingNode[];
  edges: RoutingEdge[];
  /** v0.4：地标到路网接入点；兼容数组或按 landmark_id 索引的字典 */
  landmark_nodes?: RoutingLandmarkNode[] | Record<string, RoutingLandmarkNode>;
}

export interface TerrainInfo {
  file: string;
  resolution: number;
  bounds: CampusBounds;
}

export interface CampusSceneData {
  schema_version: string;
  name: string;
  crs: CampusCRS;
  origin: CampusOrigin;
  bounds: CampusBounds;
  defaults: CampusDefaults;
  buildings: BuildingFeature[];
  roads: RoadFeature[];
  water: AreaFeature[];
  green: AreaFeature[];
  campus_boundary?: CampusBoundary | null;
  landmarks?: LandmarkFeature[];
  routing_graph?: RoutingGraph | null;
  terrain?: TerrainInfo | null;
  sources?: string[];
}

export interface FeatureMetadata {
  id: string;
  name: string;
  category: LayerCategory;
  height?: number;
  baseHeight?: number;
  levels?: number | null;
  minHeight?: number;
  roadType?: string;
  roadWidth?: number;
  kind?: string;
  materialPreset?: string;
  colorHex?: string;
  partName?: string;
  partCount?: number;
  tags?: Record<string, unknown>;
}

export interface PerformanceMetrics {
  fps: number;
  drawCalls: number;
  triangles: number;
  loadTimeMs: number;
  objectCount: number;
  entityCount?: number;
  meshCount?: number;
}

export interface ExtensionPanel {
  id: string;
  title: string;
  mount: (container: HTMLElement) => void;
  dispose?: () => void;
}
