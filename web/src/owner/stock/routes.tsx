import type { OwnerRoute } from '../router.tsx';
import { IngredientDetailsScreen, IngredientScreen } from './Ingredient.tsx';
import { InventoryScreen } from './Inventory.tsx';
import { CategoriesScreen, MenuScreen } from './Menu.tsx';
import { OpeningCountScreen } from './OpeningCount.tsx';
import { RecipeScreen, RecipesScreen } from './Recipes.tsx';
import { BestSellersScreen, ChecklistScreen, TestTicketScreen } from './Setup.tsx';
import { StationsScreen } from './Stations.tsx';
import './stock.css';

/** Inventory, recipes, menu and stations, and the two-part setup. */
export const stockRoutes: OwnerRoute[] = [
  { path: '/inventory', render: () => <InventoryScreen /> },
  { path: '/inventory/:id', render: ({ id = '' }) => <IngredientScreen ingredientId={id} /> },
  { path: '/inventory/:id/details', render: ({ id = '' }) => <IngredientDetailsScreen ingredientId={id} /> },
  { path: '/recipes', render: () => <RecipesScreen /> },
  { path: '/recipes/:id', render: ({ id = '' }) => <RecipeScreen recipeId={id} /> },
  { path: '/setup/checklist', render: () => <ChecklistScreen /> },
  { path: '/setup/stations', render: () => <StationsScreen /> },
  { path: '/setup/categories', render: () => <CategoriesScreen /> },
  { path: '/setup/menu', render: () => <MenuScreen /> },
  { path: '/setup/test-ticket', render: () => <TestTicketScreen /> },
  { path: '/setup/recipes', render: () => <BestSellersScreen /> },
  { path: '/setup/opening-count', render: () => <OpeningCountScreen /> },
];
