function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function entries(value) {
  if (Array.isArray(value)) return value.map((item, index) => [String(item?.heroId ?? item?.id ?? index), item]);
  return Object.entries(value || {});
}

export function analyzeGrowth(role) {
  const heroes = entries(role?.heroes).map(([id, hero]) => ({
    id: String(hero?.heroId ?? id),
    power: number(hero?.power),
    star: number(hero?.star),
    level: number(hero?.level),
    artifactId: number(hero?.artifactId),
    pearlId: number(hero?.pearlId),
    trumpId: number(hero?.trumpId),
    awakeSkill: hero?.awakeSkill ?? null,
    bookLevel: number(hero?.bookLevel),
    bookStar: number(hero?.bookStar),
    equipment: Object.values(hero?.equipment || {}).filter(Boolean),
    skillCount: Array.isArray(hero?.skill) ? hero.skill.length : 0,
    active: hero?.isActive !== false,
  })).filter((hero) => hero.active);
  const teamIds = Object.values(role?.battleTeam || {}).map((slot) => String(slot?.heroId ?? '')).filter(Boolean);
  const team = teamIds.map((id) => heroes.find((hero) => hero.id === id)).filter(Boolean);
  const mainCarry = [...team].sort((left, right) => right.power - left.power)[0] || [...heroes].sort((left, right) => right.power - left.power)[0] || null;
  const issues = [];
  const suggestions = [];

  const duplicate = (field, label) => {
    const groups = new Map();
    for (const hero of team) {
      const value = hero[field];
      if (!value) continue;
      groups.set(value, [...(groups.get(value) || []), hero.id]);
    }
    for (const [value, ids] of groups) if (ids.length > 1) issues.push({ level: 'warn', code: `duplicate-${field}`, message: `${label} ${value} 被多个上阵武将重复使用`, heroes: ids });
  };
  duplicate('artifactId', '鱼灵');
  duplicate('pearlId', '鱼珠');
  duplicate('trumpId', '武器');

  for (const hero of team) {
    if (hero.equipment.length < 4) issues.push({ level: 'warn', code: 'equipment-missing', message: `武将 ${hero.id} 装备槽未满（${hero.equipment.length}/4）`, heroes: [hero.id] });
    if (!hero.artifactId) issues.push({ level: 'warn', code: 'artifact-missing', message: `武将 ${hero.id} 未装备鱼灵`, heroes: [hero.id] });
    if (!hero.pearlId) issues.push({ level: 'info', code: 'pearl-missing', message: `武将 ${hero.id} 未装备鱼珠`, heroes: [hero.id] });
    if (!hero.awakeSkill) suggestions.push({ level: 'info', code: 'awakening', message: `武将 ${hero.id} 尚未觉醒；是否觉醒需结合材料预算判断`, heroes: [hero.id] });
    if (hero.bookLevel <= 0) suggestions.push({ level: 'info', code: 'book', message: `武将 ${hero.id} 鱼灵书等级为 0`, heroes: [hero.id] });
    const unquenched = hero.equipment.filter((item) => number(item?.quenchTimes) + number(item?.quenchTimes2) <= 0).length;
    if (unquenched > 0) suggestions.push({ level: 'info', code: 'quench', message: `武将 ${hero.id} 有 ${unquenched} 件装备没有淬炼记录`, heroes: [hero.id] });
  }

  const starCandidates = team.filter((hero) => hero.star > 0 && hero.star < 5).sort((left, right) => right.power - left.power);
  if (starCandidates.length) suggestions.push({ level: 'info', code: 'star', message: `可检查升星材料：${starCandidates.slice(0, 3).map((hero) => hero.id).join('、')}`, heroes: starCandidates.map((hero) => hero.id) });

  return {
    totalPower: number(role?.power),
    teamPower: team.reduce((total, hero) => total + hero.power, 0),
    team,
    mainCarry,
    heroCount: heroes.length,
    issues,
    suggestions,
    executable: false,
    executionNote: '当前为只读分析；升星、觉醒、洗练和淬炼不会自动执行。',
  };
}
