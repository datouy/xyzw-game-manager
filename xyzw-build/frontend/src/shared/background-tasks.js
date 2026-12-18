import { CLIENT_VERSION } from '../../../xyzw-proto.js';
import {
  BATTLE_PASS_CLAIM_LIMIT,
  discoverActivities,
  isActiveBattlePass,
  isBattlePassNoRewardError,
  isBattlePassSoftNoRewardError,
  scanFreeGoods,
  verifyBattlePassClaims,
  verifyFreeClaims,
} from './activity-registry.js';
import { planSaltActions, readSaltSnapshot } from './salt-strategy.js';

export const ROLE_REQUEST = Object.freeze({
  clientVersion: CLIENT_VERSION,
  inviteUid: 0,
  platform: 'hortor',
  platformExt: 'mix',
  scene: '',
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function roleOf(body) {
  return body?.role || body || {};
}

function helperCount(role) {
  return (role?.hangUp?.helpFriend || []).filter(Boolean).length;
}

export async function runHangupTask(session) {
  const before = roleOf(await session.read('role_getroleinfo', ROLE_REQUEST));
  session.assertWriteAllowed(['role_getroleinfo']);
  await session.write('system_claimhangupreward', {});
  // 领取挂机奖励可能清空过期加钟席位，必须按领取后的真实列表计算缺口。
  let current = roleOf(await session.read('role_getroleinfo', ROLE_REQUEST));
  let added = 0;
  for (let index = helperCount(current); index < 4; index += 1) {
    const result = await session.writeNoReply('system_mysharecallback', { isSkipShareCard: true, type: 2 });
    if (result?.role) current = { ...current, ...result.role };
    added += 1;
    await sleep(350);
  }
  await session.write('system_claimhangupreward', {});
  const after = roleOf(await session.read('role_getroleinfo', ROLE_REQUEST));
  return {
    claimed: true,
    message: `挂机奖励已领取，好友加钟 ${helperCount(after)}/4 人${added ? `（本次发送 ${added} 次）` : ''}`,
    role: after,
  };
}

export async function runLegacyTask(session) {
  let state = await session.read('legacy_getinfo', {});
  let current = state?.roleLegacy || state || {};
  if (!current?.scheduleId) return { claimed: false, message: '当前没有开放的功法活动' };
  session.assertWriteAllowed(['legacy_getinfo']);
  if (Number(current.hangUpBeginTime || 0) <= 0) {
    await session.write('legacy_beginhangup', {});
    return { claimed: false, message: '功法探索已启动' };
  }
  try {
    await session.write('legacy_claimhangup', {});
  } catch (error) {
    if (/未开放|未开启/.test(String(error.message || ''))) {
      return { claimed: false, message: '功法活动当前未开放领取，保留当前探索计时' };
    }
    if (/200020|出了点小问题|时间|奖励/.test(String(error.message || ''))) {
      return { claimed: false, message: '功法探索奖励尚未满足领取条件' };
    }
    throw error;
  }
  await sleep(500);
  state = await session.read('legacy_getinfo', {});
  current = state?.roleLegacy || state || {};
  if (Number(current.hangUpBeginTime || 0) <= 0) await session.write('legacy_beginhangup', {});
  return { claimed: true, message: '功法探索奖励已领取并重新开始计时' };
}

export async function runSaltTask(session, settings = {}) {
  const beforeBody = await session.read('bottlehelper_getinfo', {});
  const snapshot = readSaltSnapshot(beforeBody);
  const plan = planSaltActions(snapshot, { mode: settings.saltMode || 'restart' });
  if (!plan.actions.length) return { claimed: false, message: plan.reason || '盐罐无需操作', snapshot };
  session.assertWriteAllowed(['bottlehelper_getinfo']);
  let claimed = false;
  for (const action of plan.actions) {
    if (action === 'claim') {
      await session.write('bottlehelper_claim', {});
      claimed = true;
    } else if (action === 'stop') {
      try { await session.write('bottlehelper_stop', { bottleType: -1 }); }
      catch (error) {
        if (!/未|没有|不存在|not/i.test(String(error.message || ''))) throw error;
      }
    } else if (action === 'start') {
      await session.write('bottlehelper_start', { bottleType: -1 });
    }
    await sleep(700);
  }
  const afterBody = await session.read('bottlehelper_getinfo', {});
  const after = readSaltSnapshot(afterBody);
  return {
    claimed,
    message: `盐罐动作 ${plan.actions.join(' → ')} 已完成，当前剩余 ${Math.ceil(after.remainingSeconds / 60)} 分钟`,
    snapshot: after,
  };
}

function freeTrackPasses(payload) {
  return discoverActivities(payload).battlePasses
    .filter((pass) => !pass.purchased && !pass.purchased2 && !pass.purchased3 && isActiveBattlePass(pass))
    .map((pass) => ({ actId: pass.actId }));
}

export async function runActivityFreeTask(session) {
  const before = await session.read('activity_get', {});
  const scan = scanFreeGoods(before);
  if (!scan.ok) throw new Error(scan.validation?.message || '活动数据结构已变化');
  const passes = freeTrackPasses(before);
  if (!scan.pending.length && !passes.length) {
    return { claimed: false, message: '没有明确可领取的免费活动物品或免费通行证奖励', pending: 0 };
  }
  session.assertWriteAllowed(['activity_get']);
  const claimed = [];
  const failures = [];
  for (const goods of scan.pending) {
    try {
      await session.write('activity_buystoregoods', {
        activityId: goods.activityId,
        goodsIndex: goods.goodsIndex,
        buyNum: 1,
      });
      claimed.push(goods);
    } catch (error) {
      failures.push(`${goods.activityName} 商品 ${goods.goodsIndex + 1}：${error.message}`);
    }
  }
  const passClaims = [];
  const passSkipped = [];
  for (const pass of passes) {
    let claimCount = 0;
    let rewardCount = 0;
    let hardFailed = false;
    let reachedLimit = true;
    for (let index = 0; index < BATTLE_PASS_CLAIM_LIMIT; index += 1) {
      try {
        const response = await session.write('activity_recyclewarorderrewardclaim', { actId: pass.actId });
        claimCount += 1;
        rewardCount += Array.isArray(response?.reward) ? response.reward.length : 0;
        await sleep(120);
      } catch (error) {
        if (error?.safetyStop) throw error;
        reachedLimit = false;
        if (isBattlePassNoRewardError(error) || isBattlePassSoftNoRewardError(error)) break;
        failures.push(`通行证 ${pass.actId}：${error.message}`);
        hardFailed = true;
        break;
      }
    }
    if (reachedLimit) failures.push(`通行证 ${pass.actId}：连续领取达到上限 ${BATTLE_PASS_CLAIM_LIMIT} 次，已停止`);
    if (claimCount > 0) passClaims.push({ actId: pass.actId, rewardCount, claimCount });
    else if (!hardFailed) passSkipped.push(pass.actId);
  }
  const after = await session.read('activity_get', {});
  const goodsVerification = verifyFreeClaims(before, after, claimed);
  const passVerification = verifyBattlePassClaims(before, after, passClaims);
  for (const row of goodsVerification) if (!row.verified) failures.push(`${row.activityName} 商品 ${row.goodsIndex + 1} 领取后状态未更新`);
  for (const row of passVerification) if (!row.verified) failures.push(`通行证 ${row.actId} 领取后状态未更新`);
  if (failures.length) throw new Error(failures.join('；'));
  return {
    claimed: claimed.length + passClaims.length > 0,
    message: `免费活动领取完成：商品 ${claimed.length} 项，通行证 ${passClaims.length} 个${passSkipped.length ? `（${passSkipped.length} 个暂无可领取）` : ''}`,
    pending: scan.pending.length,
  };
}

export const BACKGROUND_TASKS = Object.freeze({
  hangup: runHangupTask,
  legacy: runLegacyTask,
  salt: runSaltTask,
  activityFree: runActivityFreeTask,
});
