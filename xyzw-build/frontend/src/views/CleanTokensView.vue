<script setup>
import { computed, onMounted, ref } from 'vue';
import PageHeader from '../components/PageHeader.vue';
import LogPanel from '../components/LogPanel.vue';
import { nowTime } from '../lib/api.js';
import {
  classifyToken,
  cleanIndexedDb,
  hydrateCredentials,
  readTokens,
  roleIdOf,
  writeTokens,
} from '../lib/tokens.js';

const links = [
  { href: '/admin/dashboard', label: '← 返回控制台' },
  { href: '/bin-login.html', label: 'bin 登录 →' },
  { href: '/capture.html', label: '抓号' },
];

const list = ref([]);
const drafts = ref([]);
const logs = ref([]);
let logId = 0;

const realCount = computed(() => list.value.filter((token) => classifyToken(token.token).real).length);
const junkCount = computed(() => list.value.length - realCount.value);

function log(level, message) {
  logs.value.push({ id: `log-${++logId}`, time: nowTime(), level, message });
}

function syncDrafts() {
  drafts.value = list.value.map((token) => token.name || '');
}

function read() {
  list.value = readTokens();
  syncDrafts();
}

async function write() {
  await writeTokens(list.value);
  read();
}

function tokenBrief(token) {
  const value = String(token || '');
  return value.length > 40 ? `${value.slice(0, 20)}…${value.slice(-8)}` : value || '(空)';
}

async function deleteRow(index) {
  const name = list.value[index]?.name;
  list.value.splice(index, 1);
  syncDrafts();
  try {
    await write();
    log('info', `已删除 ${name}`);
  } catch (error) {
    read();
    log('err', `删除失败：${error.message}`);
  }
}

async function commitName(index) {
  if (!list.value[index]) return;
  list.value[index].name = drafts.value[index].trim() || list.value[index].name;
  drafts.value[index] = list.value[index].name;
  try {
    await write();
    log('info', `改名 → ${list.value[index].name}`);
  } catch (error) {
    read();
    log('err', `改名失败：${error.message}`);
  }
}

async function saveNames() {
  list.value.forEach((token, index) => {
    token.name = drafts.value[index].trim() || token.name;
    drafts.value[index] = token.name;
  });
  try {
    await write();
    log('ok', '名称已保存');
  } catch (error) {
    read();
    log('err', `名称保存失败：${error.message}`);
  }
}

async function cleanJunk(silent = false) {
  const before = list.value.length;
  const keep = list.value.filter((token) => classifyToken(token.token).real);
  const removed = before - keep.length;
  if (!removed) {
    log('info', '没有垃圾 token，无需清理');
    return;
  }
  if (!silent && !window.confirm(`将删除 ${removed} 条垃圾 token，保留 ${keep.length} 条真实账号。继续？`)) {
    return;
  }

  list.value = keep;
  syncDrafts();
  try {
    await write();
    log('ok', `已从安全凭证仓库删除 ${removed} 条，保留 ${keep.length} 条`);
    const keepBins = new Set(keep.flatMap((token) => [token.name, token.binKey]).filter(Boolean));
    await cleanIndexedDb(keepBins, log);
  } catch (error) {
    read();
    log('err', `清理失败：${error.message}`);
    return;
  }
  log('ok', '清理完成，刷新主程序页面即可看到干净列表');
  try {
    fetch(`/_bins/cleaned?removed=${removed}&kept=${keep.length}`, { cache: 'no-store' });
  } catch {
    // Receipt logging is best effort.
  }
}

async function clearAll() {
  if (!window.confirm('确定清空全部账号？这会删除所有 token（不可恢复）')) return;
  list.value = [];
  syncDrafts();
  try {
    await write();
    log('warn', '已清空安全凭证仓库中的账号');
    await cleanIndexedDb(new Set(), log);
  } catch (error) {
    read();
    log('err', `清空失败：${error.message}`);
  }
}

function nameScore(token) {
  if (!token || !token.name) return 0;
  if (/^authuser-/i.test(token.name)) return 1;
  if (/^token_/i.test(token.name)) return 1;
  return 2;
}

async function dedupe(silent = false) {
  const seen = new Map();
  const keep = [];
  let removed = 0;
  for (const token of list.value) {
    const roleId = roleIdOf(token.token);
    const key = roleId ? `rid:${roleId}` : `name:${token.name || ''}`;
    if (!seen.has(key)) {
      seen.set(key, token);
      keep.push(token);
      continue;
    }
    const previous = seen.get(key);
    if (nameScore(token) > nameScore(previous)) {
      const index = keep.indexOf(previous);
      if (index >= 0) keep[index] = token;
      seen.set(key, token);
    }
    removed += 1;
  }

  if (!removed) {
    log('info', '没有重复账号');
    list.value = keep;
    syncDrafts();
    return 0;
  }
  if (!silent && !window.confirm(`发现 ${removed} 条重复（同一 roleId），合并成 ${keep.length} 条？`)) {
    return 0;
  }

  list.value = keep;
  syncDrafts();
  try {
    await write();
    log('ok', `已合并重复 ${removed} 条，剩余 ${keep.length} 条`);
  } catch (error) {
    read();
    log('err', `合并失败：${error.message}`);
    return 0;
  }
  return removed;
}

function reload() {
  read();
  log('info', `重新读取 ${list.value.length} 条`);
}

onMounted(async () => {
  try { await hydrateCredentials(); } catch (error) { log('err', `读取安全凭证仓库失败：${error.message}`); }
  read();
  log('info', `读取到 ${list.value.length} 条账号`);

  if (new URLSearchParams(location.search).get('auto')) {
    window.setTimeout(async () => {
      await cleanJunk(true);
      await dedupe(true);
      const names = list.value
        .map((token) => `${token.name}|${classifyToken(token.token).real ? 'real' : 'junk'}`)
        .join(',');
      try {
        fetch(`/_bins/state?n=${list.value.length}&names=${encodeURIComponent(names)}`, { cache: 'no-store' });
      } catch {
        // Receipt logging is best effort.
      }
    }, 300);
  }
});
</script>

<template>
  <main class="page">
    <PageHeader
      title="Token 清理"
      subtitle="把抓包时自激产生的垃圾 token 清掉，只保留真实账号"
      :links="links"
    />

    <section class="card">
      <h2 class="card-heading"><span class="dot"></span>概览</h2>
      <div class="stats">
        <div class="stat-card">
          <div class="stat-number">{{ list.length }}</div>
          <div class="stat-label">总数</div>
        </div>
        <div class="stat-card real">
          <div class="stat-number">{{ realCount }}</div>
          <div class="stat-label">真实账号（token 里有 roleToken）</div>
        </div>
        <div class="stat-card junk">
          <div class="stat-number">{{ junkCount }}</div>
          <div class="stat-label">垃圾（错误包 / 空 token）</div>
        </div>
      </div>
      <div class="button-row">
        <button class="primary" @click="cleanJunk(false)">一键清理垃圾（只留真实账号）</button>
        <button @click="saveNames">保存名称修改</button>
        <button @click="reload">重新读取</button>
        <button class="danger small" @click="clearAll">清空全部</button>
      </div>
      <div class="hint mt8">
        判定规则：token 能解析成 JSON 且含 <code>roleToken</code> 才算真实账号；
        <code>{&quot;code&quot;:200020,&quot;error&quot;:&quot;出了点小问题&quot;}</code> 这类错误包一律算垃圾。
      </div>
    </section>

    <section class="card">
      <h2 class="card-heading"><span class="dot"></span>账号列表（可改名）</h2>
      <div class="table-scroll clean-table">
        <table>
          <thead><tr><th>判定</th><th>名称</th><th>Token 摘要</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-if="!list.length"><td colspan="4" class="empty-cell">列表是空的</td></tr>
            <tr v-for="(token, index) in list" :key="`${token.id || token.name}-${index}`">
              <td>
                <span class="pill" :class="classifyToken(token.token).real ? 'ok' : 'err'">
                  {{ classifyToken(token.token).real ? '真实' : '垃圾' }}
                </span>
              </td>
              <td>
                <input
                  v-model="drafts[index]"
                  class="name-input"
                  type="text"
                  :aria-label="`角色名称 ${token.name || ''}`"
                  @change="commitName(index)"
                />
                <div class="account-row-note">
                  {{ classifyToken(token.token).reason }}
                  <template v-if="classifyToken(token.token).roleId">
                    · roleId {{ classifyToken(token.token).roleId }}
                  </template>
                </div>
              </td>
              <td><span class="token-brief" :title="token.token || ''">{{ tokenBrief(token.token) }}</span></td>
              <td><button class="small" @click="deleteRow(index)">删除</button></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <section class="card">
      <h2 class="card-heading"><span class="dot"></span>日志</h2>
      <LogPanel :entries="logs" :show-time="true" placeholder="(等待操作…)" />
    </section>
  </main>
</template>
