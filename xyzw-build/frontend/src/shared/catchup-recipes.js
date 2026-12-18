export const CATCHUP_RECIPES_KEY = 'xyzwCatchupRecipesV1';
export const CATCHUP_ACCOUNT_SELECTION_KEY = 'xyzwCatchupSelectedAccountsV1';

export const CATCHUP_SALT_MODES = Object.freeze({
  restart: '只续时，不领罐',
  restart_and_claim: '续时并领可用罐子',
  claim_only: '只领可用罐子',
});

export const CATCHUP_PRESETS = Object.freeze([
  {
    key: 'full',
    label: '全套收菜',
    description: '挂机、盐罐、功法一次完成',
    recipe: { hangup: true, salt: true, saltMode: 'restart', legacy: true },
  },
  {
    key: 'hangup',
    label: '只挂机',
    description: '领奖励并补足加钟位',
    recipe: { hangup: true, salt: false, saltMode: 'restart', legacy: false },
  },
  {
    key: 'salt',
    label: '只续盐罐',
    description: '重置盐罐计时',
    recipe: { hangup: false, salt: true, saltMode: 'restart', legacy: false },
  },
  {
    key: 'legacy',
    label: '只领功法',
    description: '领取奖励并重新探索',
    recipe: { hangup: false, salt: false, saltMode: 'restart', legacy: true },
  },
]);

function cleanText(value, maxLength) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

export function normalizeCatchupRecipe(value = {}) {
  return {
    id: cleanText(value.id, 80),
    name: cleanText(value.name, 32) || '自定义收菜',
    hangup: value.hangup !== false,
    salt: value.salt !== false,
    saltMode: Object.hasOwn(CATCHUP_SALT_MODES, value.saltMode) ? value.saltMode : 'restart',
    legacy: value.legacy !== false,
  };
}

export function catchupRecipeConfig(recipe) {
  const normalized = normalizeCatchupRecipe(recipe);
  return {
    hangup: normalized.hangup,
    salt: normalized.salt,
    saltMode: normalized.saltMode,
    legacy: normalized.legacy,
  };
}

export function catchupRecipeSignature(recipe) {
  return JSON.stringify(catchupRecipeConfig(recipe));
}

export function matchCatchupPreset(recipe) {
  const signature = catchupRecipeSignature(recipe);
  return CATCHUP_PRESETS.find((preset) => catchupRecipeSignature(preset.recipe) === signature) || null;
}

export function catchupStepDefinitions(recipe) {
  const normalized = normalizeCatchupRecipe(recipe);
  const steps = [];
  if (normalized.hangup) {
    steps.push({
      id: 'hangup',
      label: '挂机加钟与领奖',
      detail: '领取挂机奖励，回读后补足最多 4 位好友加钟并再次领取',
    });
  }
  if (normalized.salt) {
    steps.push({
      id: 'salt',
      mode: normalized.saltMode,
      label: `盐罐 · ${CATCHUP_SALT_MODES[normalized.saltMode]}`,
      detail: normalized.saltMode === 'claim_only'
        ? '只领取当前已经到期的盐罐奖励'
        : normalized.saltMode === 'restart_and_claim'
          ? '重启盐罐并领取可用奖励'
          : '重启盐罐并把计时重置为 8 小时，本次不领取罐子',
    });
  }
  if (normalized.legacy) {
    steps.push({
      id: 'legacy',
      label: '功法探索',
      detail: '活动开放时领取奖励，并重新开始探索计时',
    });
  }
  return steps;
}

export function loadCatchupRecipes(storage = globalThis.localStorage) {
  if (!storage) return [];
  try {
    const parsed = JSON.parse(storage.getItem(CATCHUP_RECIPES_KEY) || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, 30).map(normalizeCatchupRecipe).filter((recipe) => recipe.id);
  } catch (_) {
    return [];
  }
}

export function saveCatchupRecipes(recipes, storage = globalThis.localStorage) {
  const normalized = (Array.isArray(recipes) ? recipes : [])
    .slice(0, 30)
    .map(normalizeCatchupRecipe)
    .filter((recipe) => recipe.id);
  if (storage) {
    try { storage.setItem(CATCHUP_RECIPES_KEY, JSON.stringify(normalized)); } catch (_) {}
  }
  return normalized;
}
