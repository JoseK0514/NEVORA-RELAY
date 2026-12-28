import { useState } from 'react';
import { t } from '../../i18n.ts';
import { ActionButton, Badge, Banner, Icon } from '../../ui/parts.tsx';
import { Bar } from '../../ui/wait.tsx';
import { Empty, Row, Screen, Section, useActions, useLoad, useOwner } from '../kit.tsx';
import { display } from '../quantity.ts';
import { useOpenedFrom } from '../router.tsx';
import type { Part } from '../skeleton.tsx';
import { RecipeEditor } from './RecipeEditor.tsx';
import type { Recipe, RecipeList, RecipeVersions } from './types.ts';
import { time } from '../day/words.ts';
import { componentText, dateTime, ruleText } from './words.ts';

const LIST_SHAPE: Part[] = [{ rows: 6, detail: 2 }];
const RECIPE_SHAPE: Part[] = [
  { title: true, rows: 3, end: true },
  { title: true, rows: 1 },
  { title: true, rows: 1, detail: 2 },
];

/** Recipes say what one portion uses. Publishing never changes tickets already released. */
export function RecipesScreen() {
  const owner = useOwner();
  const load = useLoad<RecipeList>('/recipes');
  const runner = useActions();
  const [creating, setCreating] = useState(false);
  const back = useOpenedFrom((path) => ['/menu', '/inventory', '/setup'].includes(path), owner.canAny(['recipes.manage', 'config.manage', 'pos.manage']) ? { to: '/menu', label: t('Menu') } : { to: '/inventory', label: t('Inventory') });
  return (
    <Screen
      title={t('Recipes')}
      back={back}
      load={load}
      waiting={LIST_SHAPE}
      runner={runner}
      testId="recipes"
      actions={owner.can('recipes.manage') ? <ActionButton title={t('New recipe')} icon="plus" small onClick={() => setCreating(true)} testId="add-recipe" /> : undefined}
    >
      {({ recipes }) => (
        <>
          <Section>
            {recipes.length === 0 ? (
              <Empty title={t('No recipes yet')} icon="book">
                {t('A recipe lists what one portion uses.')}
                {owner.can('recipes.manage') ? <ActionButton title={t('New recipe')} onClick={() => setCreating(true)} testId="add-first-recipe" /> : null}
              </Empty>
            ) : (
              recipes.map((recipe) => (
                <Row
                  key={recipe.id}
                  to={`/recipes/${recipe.id}`}
                  named={recipe.name}
                  testId={`recipe-${recipe.name}`}
                  title={recipe.name}
                  detail={
                    <>
                      <span className="s-line">{componentText(recipe)}</span>
                      {recipe.versionNumber !== null ? <span className="s-line small">{recipe.menuItems.length === 0 ? t('Version %lld · not on the menu yet', recipe.versionNumber) : t('Version %lld', recipe.versionNumber)}</span> : null}
                    </>
                  }
                />
              ))
            )}
          </Section>
          {creating ? <RecipeEditor existing={null} onClose={() => setCreating(false)} done={() => runner.confirm(t('Recipe published'))} /> : null}
        </>
      )}
    </Screen>
  );
}

export function RecipeScreen({ recipeId }: { recipeId: string }) {
  const owner = useOwner();
  const load = useLoad<RecipeList>('/recipes');
  const versions = useLoad<RecipeVersions>(`/recipes/${encodeURIComponent(recipeId)}/versions`);
  const runner = useActions();
  const [editing, setEditing] = useState(false);
  const back = useOpenedFrom((path) => path.startsWith('/inventory/'), { to: '/recipes', label: t('Recipes') });
  const zone = owner.state.place?.location.timezone;
  const recipe = load.data?.recipes.find((r) => r.id === recipeId);
  // A new version is written over the newest one: a recipe from before, or from before the last change here, waits for the server's answer.
  return (
    <Screen
      title={recipe?.name ?? (load.data ? t('Recipe') : null)}
      kind={t('Recipe')}
      back={back}
      load={load}
      waiting={RECIPE_SHAPE}
      also={versions.data}
      runner={runner}
      testId="recipe"
      actions={(recipe || !load.data) && owner.can('recipes.manage') ? <ActionButton title={t('Edit')} disabled={!recipe || load.earlier || load.behind || load.error !== null} icon="pencil" small onClick={() => setEditing(true)} testId="edit-recipe" /> : undefined}
    >
      {() =>
        recipe ? (
          <>
            <Section title={t('One portion uses')} testId="recipe-components">
              {recipe.components.map((c) => (
                <Row key={c.ingredientId} title={c.ingredient} value={display(c.enteredQuantity, c.enteredUnit)} />
              ))}
            </Section>
            {recipe.modifierRules.length > 0 ? (
              <Section title={t('Modifiers')} testId="recipe-rules">
                {recipe.modifierRules.map((rule) => (
                  <Row key={rule.externalModifierId} title={rule.modifierName ?? rule.externalModifierId} value={<span className={rule.effect === 'adjust' ? undefined : 's-soft'}>{ruleText(rule)}</span>} />
                ))}
              </Section>
            ) : null}
            <Section title={t('On the menu as')} testId="recipe-menu">
              {recipe.menuItems.length === 0 ? <p className="s-inset quiet">{t('Not linked to a menu item yet.')}</p> : recipe.menuItems.map((item) => <Row key={item.menuItemId} title={item.name} />)}
            </Section>
            {versions.error ? (
              <Banner
                tone={versions.data ? 'warning' : 'critical'}
                text={versions.data && versions.at !== null && zone ? t('Couldn’t refresh the versions. Last updated at %@.', time(new Date(versions.at).toISOString(), zone)) : `${t('Couldn’t load the versions.')} ${versions.error}`}
                action={t('Try again')}
                onAction={() => void versions.reload()}
                testId="versions-error"
              />
            ) : null}
            {versions.data ? (
              <Section title={t('Versions')} testId="recipe-versions" footer={t('Open tickets keep the version they started with.')}>
                {versions.data.versions.map((version) => (
                  <div key={version.id} className="s-entry" data-testid={`version-${version.versionNumber}`}>
                    <div className="badges">
                      <strong>{t('Version %lld', version.versionNumber)}</strong>
                      {version.current ? <Badge text={t('Current')} tone="good" /> : null}
                    </div>
                    <p>{version.components.map((c) => `${display(c.baseQuantity, c.baseUnit)} ${c.ingredient}`).join(' · ')}</p>
                    <p className="quiet small">{t('Published %@', dateTime(version.publishedAt, zone))}{version.publishedBy ? ` · ${version.publishedBy}` : ''}</p>
                    {version.openTickets > 0 ? <p className="s-pinned small"><Icon name="pushPin" size={16} /> {version.openTickets === 1 ? t('1 open portion still uses this version') : t('%lld open portions still use this version', version.openTickets)}</p> : null}
                  </div>
                ))}
              </Section>
            ) : versions.error ? null : (
              <VersionsComing recipe={recipe} />
            )}
            {editing ? (
              <RecipeEditor existing={recipe} reread={load.reload} onClose={() => setEditing(false)} done={() => runner.confirm(t('New version published. Open tickets keep the version they started with.'))} />
            ) : null}
          </>
        ) : (
          <Section>
            <Empty title={t('Recipe not found')} icon="book" />
          </Section>
        )
      }
    </Screen>
  );
}

/** The versions while they are read. The one in use is known from the recipe itself, and how many there are from its number. */
function VersionsComing({ recipe }: { recipe: Recipe }) {
  const number = recipe.versionNumber ?? 1;
  return (
    <Section title={t('Versions')} footer={t('Open tickets keep the version they started with.')}>
      <div className="s-entry">
        <div className="badges">
          <strong>{t('Version %lld', number)}</strong>
          <Badge text={t('Current')} tone="good" />
        </div>
        <p>{recipe.components.map((c) => `${display(c.baseQuantity, c.baseUnit)} ${c.ingredient}`).join(' · ')}</p>
        <p className="quiet small loading" aria-hidden="true">
          <Bar width="70%" />
        </p>
      </div>
      {Array.from({ length: Math.min(number - 1, 4) }, (_, row) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: drawn once, never reordered
        <div className="s-entry loading" aria-hidden="true" key={row}>
          <strong>
            <Bar width="5em" />
          </strong>
          <p>
            <Bar width="60%" />
          </p>
          <p className="small">
            <Bar width="70%" />
          </p>
        </div>
      ))}
    </Section>
  );
}
