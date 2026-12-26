import { useState } from 'react';
import { t } from '../../i18n.ts';
import { ActionButton, Badge, Banner, Icon } from '../../ui/parts.tsx';
import { Empty, Row, Screen, Section, useActions, useLoad, useOwner } from '../kit.tsx';
import { display } from '../quantity.ts';
import { useOpenedFrom } from '../router.tsx';
import type { Part } from '../skeleton.tsx';
import { SkeletonRows } from '../skeleton.tsx';
import { RecipeEditor } from './RecipeEditor.tsx';
import type { RecipeList, RecipeVersions } from './types.ts';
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
  const back = useOpenedFrom((path) => path === '/setup/recipes' || path === '/setup', owner.can('inventory.view') ? { to: '/inventory', label: t('Inventory') } : { to: '/setup', label: t('Setup') });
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
                {t('A recipe lists the ingredients one portion uses, so selling it reserves and uses the right stock.')}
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
      actions={(recipe || !load.data) && owner.can('recipes.manage') ? <ActionButton title={t('Edit')} disabled={!recipe} icon="pencil" small onClick={() => setEditing(true)} testId="edit-recipe" /> : undefined}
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
              <Section title={t('Versions')} testId="recipe-versions" footer={t('A ticket keeps the version it was released with. A new version applies to tickets released after it is published.')}>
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
              <Section title={t('Versions')}>
                <SkeletonRows rows={1} detail={2} />
              </Section>
            )}
            {editing ? (
              <RecipeEditor existing={recipe} onClose={() => setEditing(false)} done={() => runner.confirm(t('New version published. Open tickets keep the version they were released with.'))} />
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
