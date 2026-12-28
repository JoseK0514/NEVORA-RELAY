// What the server sends for stock, recipes, the menu and setup. The same shapes as
// ios/Relay/Core/Models.swift; quantities stay the decimal strings the server wrote.

export type StockStatus = 'ok' | 'low' | 'negative' | (string & {});

export interface InventoryIngredient {
  id: string;
  name: string;
  baseUnit: string;
  onHand: string;
  reserved: string;
  available: string;
  lowStockThreshold: string | null;
  status: StockStatus;
  quarantined: boolean;
  openCountId: string | null;
  lastMovementAt: string | null;
  estimated: boolean;
}

export interface MissingCoverage {
  menuItemId: string;
  name: string;
  missingRecipe: boolean;
  unrouted: boolean;
}

export interface InventoryList {
  ingredients: InventoryIngredient[];
  missingCoverage: MissingCoverage[];
}

export interface Conversion {
  id: string;
  fromUnit: string;
  basePerUnit: string;
}

export interface Movement {
  id: string;
  kind: string;
  quantity: string;
  onHandAfter: string;
  sequence: number;
  occurredAt: string;
  reason: string | null;
  enteredQuantity: string | null;
  enteredUnit: string | null;
  actor: string | null;
  device: string | null;
  orderId: string | null;
  orderReference: string | null;
  attemptNumber: number | null;
  portionNo: number | null;
  itemName: string | null;
  correctsMovementId: string | null;
  correctedByMovementId: string | null;
}

export interface StockCount {
  id: string;
  status: string;
  /** Where the stock history stood when the count was opened. */
  cutoffSequence: number;
  expectedAtCutoff: string;
  observedQuantity: string | null;
  timing: string | null;
  adjustment: string | null;
  statusReason: string | null;
  openedBy: string | null;
  finalizedBy: string | null;
  finalizedAt: string | null;
}

export interface IngredientInfo {
  id: string;
  name: string;
  baseUnit: string;
  lowStockThreshold: string | null;
  onHand: string;
  reserved: string;
  available: string;
  status: StockStatus;
  quarantined: boolean;
  estimated: boolean;
  usedToday?: string;
  wastedToday?: string;
}

export interface IngredientDetail {
  ingredient: IngredientInfo;
  conversions: Conversion[];
  reservations: { id: string; quantity: string; orderId: string; orderReference: string; itemName: string | null; portionNo: number }[];
  movements: Movement[];
  nextBeforeSequence: number | null;
  counts: StockCount[];
  usedByRecipes: { id: string; name: string }[];
}

export interface RecipeComponent {
  ingredientId: string;
  ingredient: string;
  baseUnit: string;
  baseQuantity: string;
  enteredQuantity: string;
  enteredUnit: string;
}

export interface ModifierRule {
  externalModifierId: string;
  effect: string;
  ingredientId: string | null;
  ingredient: string | null;
  baseUnit: string | null;
  deltaBaseQuantity: string | null;
  modifierName: string | null;
}

export interface Recipe {
  id: string;
  name: string;
  currentVersionId: string | null;
  versionNumber: number | null;
  components: RecipeComponent[];
  modifierRules: ModifierRule[];
  menuItems: { menuItemId: string; name: string }[];
}

export interface RecipeList {
  recipes: Recipe[];
}

export interface RecipeVersions {
  versions: {
    id: string;
    versionNumber: number;
    current: boolean;
    publishedAt: string;
    publishedBy: string | null;
    components: { ingredient: string; baseUnit: string; baseQuantity: string }[];
    openTickets: number;
  }[];
}

export interface Station {
  id: string;
  label: string;
}

export interface MenuItem {
  id: string;
  name: string;
  variationName: string | null;
  quantityKind: string;
  recipeId: string | null;
  recipeName: string | null;
  stationIds: string[];
  ready: boolean;
  category: string | null;
}

export interface MenuCategory {
  /** Null for the items the POS files under no category. */
  name: string | null;
  items: number;
  routed: number;
  /** The stations every item in the category shares; null when its items differ. */
  stationIds: string[] | null;
}

export interface MenuModifier {
  id: string;
  externalModifierId: string;
  name: string;
  groupName: string | null;
}

export interface MenuCatalog {
  items: MenuItem[];
  modifiers: MenuModifier[];
  stations: Station[];
  categories: MenuCategory[];
}

export interface SetupStep {
  key: string;
  title: string;
  done: boolean;
  detail: string;
}

export interface SetupProgress {
  parts: { key: string; title: string; steps: SetupStep[]; done: boolean }[];
  steps: SetupStep[];
  kitchenLive: boolean;
  complete: boolean;
  nextStep: string | null;
  completedCount: number;
  coverage: { tracked: number; total: number };
}

export interface SimState {
  catalog: { items: { id: string; title: string; soldBy: string }[] };
}
