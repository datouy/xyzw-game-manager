<script setup>
const features = [
  { to: '/admin/dashboard', icon: '⌂', title: '角色控制台', desc: '查看当前角色、阵容、爬塔、盐罐、挂机和每日任务状态。' },
  { to: '/tokens', icon: '◉', title: 'Token 管理', desc: '添加、验证、选择或删除游戏角色登录凭证。' },
  { to: '/admin/daily-tasks', icon: '✓', title: '任务管理', desc: '勾选日常任务、自定义完成量，再批量执行盐罐、挂机或竞技场。' },
  { to: '/admin/message-test', icon: '◌', title: '消息测试', desc: '连接角色、发送游戏命令并查看服务器返回结果。' },
  { to: '/capture.html', icon: '⌁', title: '抓取新角色', desc: '通过抓号向导获取当前角色，支持连续切换多个角色。' },
  { to: '/bin-login.html', icon: '◇', title: 'bin 导入', desc: '保留原有 bin 文件转 Token 能力，并自动验证连接。' },
  { to: '/clean-tokens.html', icon: '⌫', title: 'Token 清理', desc: '识别失效 Token、错误包和重复角色，便于安全整理账号。' },
  { to: '/xyzw-batch.html', icon: '↻', title: '批量续期', desc: '只检查盐罐剩余时间并启动机器人，不领取罐子。' },
  { to: '/admin/profile', icon: '⚙', title: '系统设置', desc: '切换主题、检查证书、查看本机数据并导出账号备份。' },
];
</script>

<template>
  <div class="page-stack">
    <div class="page-heading">
      <div>
        <div class="page-kicker">Features</div>
        <h1 class="page-title">游戏功能</h1>
        <p class="page-desc">所有功能和工具集中在这里。常用操作优先，维护工具放在后面。</p>
      </div>
    </div>
    <section class="feature-grid">
      <RouterLink v-for="item in features" :key="item.to" class="feature-card" :to="item.to">
        <span class="feature-icon" aria-hidden="true">{{ item.icon }}</span>
        <span class="feature-title">{{ item.title }}</span>
        <span class="feature-desc">{{ item.desc }}</span>
        <span class="feature-arrow">打开 →</span>
      </RouterLink>
    </section>
  </div>
</template>
