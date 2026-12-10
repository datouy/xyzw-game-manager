/**
 * xyzw-inject.js —— 首页整合控制台
 * 把「游戏功能 / Token 管理 / 任务管理」的核心内容搬到一个页面：
 *   身份牌 · 阵容 · 咸将塔 · 盐罐 · 挂机 · 每日任务 · 账号 · 抓号
 */
import { Agent, CLIENT_VERSION, normalizeToken } from '/xyzw-proto.js';
import {
  isTokenRefreshCandidate,
  refreshAccountTokenFromBin,
} from '/frontend/src/lib/tokens.js?v=20261210-1';

const HEROES={101:["司马懿","/team/simayi.png"],102:["郭嘉","/team/guojia.png"],103:["关羽","/team/guanyu.png"],104:["诸葛亮","/team/zhugeliang.png"],105:["周瑜","/team/zhouyu.png"],106:["太史慈","/team/taishici.png"],107:["吕布","/team/lvbu.png"],108:["华佗","/team/huatuo.png"],109:["甄姬","/team/zhenji.png"],110:["黄月英","/team/huangyueying.png"],111:["孙策","/team/sunce.png"],112:["贾诩","/team/jiaxu.png"],113:["曹仁","/team/caoren.png"],114:["姜维","/team/jiangwei.png"],115:["孙坚","/team/sunjian.png"],116:["公孙瓒","/team/gongsunzan.png"],117:["典韦","/team/dianwei.png"],118:["赵云","/team/zhaoyun.png"],119:["大乔","/team/daqiao.png"],120:["张角","/team/zhangjiao.png"],201:["徐晃","/team/xuhuang.png"],202:["荀彧","/team/xunyu.png"],203:["典韦","/team/xiaodianwei.png"],204:["张飞","/team/zhangfei.png"],205:["赵云","/team/xiaozhaoyun.png"],206:["庞统","/team/pangtong.png"],207:["鲁肃","/team/lusu.png"],208:["陆逊","/team/luxun.png"],209:["甘宁","/team/ganning.png"],210:["貂蝉","/team/diaochan.png"],211:["董卓","/team/dongzhuo.png"],212:["张角","/team/xiaozhangjiao.png"],213:["张辽","/team/zhangliao.png"],214:["夏侯惇","/team/xiahoudun.png"],215:["许褚","/team/xuzhu.png"],216:["夏侯渊","/team/xiahouyuan.png"],217:["魏延","/team/weiyan.png"],218:["黄忠","/team/huangzhong.png"],219:["马超","/team/machao.png"],220:["马岱","/team/madai.png"],221:["吕蒙","/team/lvmeng.png"],222:["黄盖","/team/huanggai.png"],223:["蔡文姬","/team/caiwenji.png"],224:["小乔","/team/xiaoqiao.png"],225:["袁绍","/team/yuanshao.png"],226:["华雄","/team/huaxiong.png"],227:["颜良","/team/yanliang.png"],228:["文丑","/team/wenchou.png"],301:["周泰","/team/zhoutai.png"],302:["许攸","/team/xuyou.png"],303:["于禁","/team/yujin.png"],304:["张星彩","/team/zhangxingcai.png"],305:["关银屏","/team/guanyinping.png"],306:["关平","/team/guanping.png"],307:["程普","/team/chengpu.png"],308:["张昭","/team/zhangzhao.png"],309:["陆绩","/team/luji.png"],310:["吕玲绮","/team/lvlingqi.png"],311:["潘凤","/team/panfeng.png"],312:["邢道荣","/team/xingdaorong.png"],313:["祝融夫人","/team/zhurongfuren.png"],314:["孟获","/team/menghuo.png"]};

(function () {
  if (window.__xyzwConsole) return;

  const LS_KEY = 'gameTokens';
  const THRESHOLD = 30 * 60;
  const HOME = ['/', '/admin/dashboard', '/Dashboard', '/Home'];
  const isHomePath = () => {
    const path = (location.pathname.replace(/\/+$/, '') || '/').toLowerCase();
    return HOME.some((item) => item.toLowerCase() === path);
  };

  /* ---------------- 工具 ---------------- */
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const roleIdOf = (t) => { try { return JSON.parse(t).roleId || ''; } catch (_) { return ''; } };
  const fmtT = (s) => {
    if (!s || s <= 0) return '—';
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return h ? `${h}h${String(m).padStart(2, '0')}m` : `${m}m`;
  };
  const fmtN = (n) => {
    n = Number(n || 0);
    if (n >= 1e8) return (n / 1e8).toFixed(1) + '亿';
    if (n >= 1e4) return (n / 1e4).toFixed(1) + '万';
    return String(n);
  };
  const hero = (id) => HEROES[id] || ['#' + id, ''];

  /* ---------------- 样式 ---------------- */
  const style = document.createElement('style');
  style.textContent = `
  :root{
    --xzh-paper:#f5f4f0;--xzh-surface:#fbfaf7;--xzh-raised:#fff;--xzh-ink:#20221f;
    --xzh-sub:#63655f;--xzh-muted:#92938d;--xzh-line:#e5e3dc;--xzh-line-strong:#d6d3ca;
    --xzh-accent:#3f6657;--xzh-accent-soft:#e7eee9;--xzh-accent-ink:#29493c;
    --xzh-ok:#397553;--xzh-warn:#9a6a24;--xzh-error:#a44d43;
  }
  html[data-theme="dark"]{
    --xzh-paper:#191a18;--xzh-surface:#20211f;--xzh-raised:#242522;--xzh-ink:#efeee9;
    --xzh-sub:#b2b2aa;--xzh-muted:#777972;--xzh-line:#33352f;--xzh-line-strong:#44463f;
    --xzh-accent:#96b9a8;--xzh-accent-soft:#293a32;--xzh-accent-ink:#c2d8cc;
    --xzh-ok:#79b892;--xzh-warn:#cfaa65;--xzh-error:#d4857c;
  }
  html,body,#app{background:var(--xzh-paper)!important}
  body{color:var(--xzh-ink)!important}
  body{--primary-color:var(--xzh-accent)!important;--primary-color-hover:var(--xzh-accent-ink)!important;
    --primary-color-light:var(--xzh-accent-soft)!important;--secondary-color:var(--xzh-accent)!important;
    --bg-primary:var(--xzh-raised)!important;--bg-secondary:var(--xzh-paper)!important;
    --bg-tertiary:#efeee9!important;--text-primary:var(--xzh-ink)!important;
    --text-secondary:var(--xzh-sub)!important;--text-tertiary:var(--xzh-muted)!important;
    --border-light:var(--xzh-line)!important;--border-medium:var(--xzh-line-strong)!important}
  .dashboard-nav{background:color-mix(in srgb,var(--xzh-paper) 92%,transparent)!important;
    border-bottom-color:var(--xzh-line)!important;backdrop-filter:blur(16px)}
  .dashboard-nav .brand-text{color:var(--xzh-ink)!important;font-weight:600!important}
  .dashboard-nav .nav-item{color:var(--xzh-sub)!important;border-radius:8px!important}
  .dashboard-nav .nav-item:hover{background:var(--xzh-line)!important;color:var(--xzh-ink)!important}
  .dashboard-nav .nav-item.active{background:var(--xzh-accent-soft)!important;color:var(--xzh-accent-ink)!important}
  .dashboard-nav .user-info:hover{background:var(--xzh-line)!important}
  .dashboard-nav .username{color:var(--xzh-ink)!important;font-weight:500!important}
  html[data-xyzw-ready="1"] .n-config-provider,
  html[data-xyzw-ready="1"] .n-config-provider > #app{display:block!important}
  html[data-xyzw-ready="1"] .n-message-container,
  html[data-xyzw-ready="1"] .n-notification-container,
  html[data-xyzw-ready="1"] .n-toast-container{display:none!important}
  #xzh{max-width:1120px;margin:0 auto;padding:32px 28px 96px;color:var(--xzh-ink);
      font:14px/1.5 -apple-system,BlinkMacSystemFont,'SF Pro Text','PingFang SC','Microsoft YaHei',sans-serif;
      -webkit-font-smoothing:antialiased}
  #xzh section{margin-bottom:24px}
  #xzh h2{margin:0 0 8px;font-size:12px;font-weight:500;color:var(--xzh-muted);display:flex;align-items:center;gap:8px}
  #xzh h2 .sp{flex:1}
  #xzh .btn{font:inherit;font-size:12px;height:28px;border:1px solid var(--xzh-line);background:var(--xzh-raised);
      color:var(--xzh-sub);padding:0 10px;border-radius:7px;cursor:pointer;transition:background .16s ease,border-color .16s ease,color .16s ease}
  #xzh .btn:hover{background:var(--xzh-surface);border-color:var(--xzh-line-strong);color:var(--xzh-ink)}
  #xzh .btn.primary{background:var(--xzh-ink);border-color:var(--xzh-ink);color:var(--xzh-raised)}
  #xzh .btn[disabled]{opacity:.42;cursor:default}

  #xzh .guide{border:1px solid var(--xzh-line);border-radius:14px;background:var(--xzh-raised);overflow:hidden}
  #xzh .guide-head{display:flex;align-items:center;gap:12px;padding:14px 16px}
  #xzh .guide-mark{display:grid;width:34px;height:34px;flex:none;place-items:center;border-radius:10px;
      background:var(--xzh-accent-soft);color:var(--xzh-accent-ink);font-size:14px;font-weight:700}
  #xzh .guide-copy{min-width:0;flex:1}
  #xzh .guide-title{font-size:14px;font-weight:600;color:var(--xzh-ink)}
  #xzh .guide-summary{margin-top:2px;font-size:11px;color:var(--xzh-muted)}
  #xzh .guide-body{display:none;padding:0 16px 16px;border-top:1px solid var(--xzh-line)}
  #xzh .guide.open .guide-body{display:block}
  #xzh .guide-steps{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:14px 0}
  #xzh .guide-step{padding:11px;border:1px solid var(--xzh-line);border-radius:10px;background:var(--xzh-surface)}
  #xzh .guide-step .n{font-size:10px;color:var(--xzh-muted);letter-spacing:.04em}
  #xzh .guide-step .t{margin-top:3px;font-size:12px;font-weight:600}
  #xzh .guide-step .d{margin-top:3px;font-size:11px;line-height:1.55;color:var(--xzh-sub)}
  #xzh .guide-step.ok{border-color:#bfd5c8;background:var(--xzh-accent-soft)}
  #xzh .guide-step.ok .n,#xzh .guide-step.ok .d{color:var(--xzh-accent-ink)}
  #xzh .guide-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
  #xzh .guide-status{margin-top:10px;padding:9px 11px;border-radius:9px;background:var(--xzh-surface);
      border:1px solid var(--xzh-line);font-size:11px;line-height:1.65;color:var(--xzh-sub)}
  #xzh .guide-status strong{color:var(--xzh-ink);font-weight:600}

  #xzh .idcard{display:flex;align-items:center;gap:16px;padding:18px 20px;border:1px solid var(--xzh-line);
      border-radius:14px;background:var(--xzh-raised);box-shadow:0 1px 2px rgba(31,33,30,.035)}
  #xzh .idcard img{width:56px;height:56px;border-radius:12px;background:var(--xzh-surface);object-fit:cover}
  #xzh .idcard .nm{font-size:17px;font-weight:600}
  #xzh .idcard .lv{color:var(--xzh-muted);font-size:12px;margin-left:7px}
  #xzh .idcard .pw{color:var(--xzh-sub);font-size:12px;margin-top:3px}
  #xzh .stats{margin-left:auto;display:flex;gap:26px;text-align:right}
  #xzh .stats div{display:flex;flex-direction:column;gap:3px;min-width:54px}
  #xzh .stats span{font-size:11px;color:var(--xzh-muted)}
  #xzh .stats b{font-size:13px;font-weight:600;font-variant-numeric:tabular-nums}

  #xzh .quick-actions{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px}
  #xzh .action{display:flex;align-items:center;justify-content:center;gap:8px;height:44px;padding:0 14px;
      border:1px solid var(--xzh-line);border-radius:10px;background:var(--xzh-raised);color:var(--xzh-ink);
      font-family:inherit;font-size:13px;font-weight:500;line-height:1;cursor:pointer;
      transition:background .16s ease,border-color .16s ease,transform .16s ease}
  #xzh .action svg{width:16px;height:16px;flex:none;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round;color:var(--xzh-muted)}
  #xzh .action:hover{background:var(--xzh-surface);border-color:var(--xzh-line-strong)}
  #xzh .action:active{transform:translateY(1px)}
  #xzh .action.primary{background:var(--xzh-ink);border-color:var(--xzh-ink);color:var(--xzh-raised)}
  #xzh .action.primary svg{color:var(--xzh-raised)}
  #xzh .action.stop{color:var(--xzh-error);border-color:#d9c2bd;background:var(--xzh-raised)}
  #xzh .action.stop svg{color:var(--xzh-error)}
  #xzh .action[disabled]{opacity:.45;cursor:default;transform:none}
  #xzh .action-state{display:none;align-items:center;gap:7px;margin-top:8px;font-size:11px;color:var(--xzh-sub)}
  #xzh .action-state.visible{display:flex}
  #xzh .action-state::before{content:"";width:6px;height:6px;border-radius:50%;background:var(--xzh-accent)}
  #xzh .action-state.error::before{background:var(--xzh-error)}
  #xzh .action-state.warn::before{background:var(--xzh-warn)}

  #xzh .grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px}
  #xzh .card{border:1px solid var(--xzh-line);border-radius:12px;padding:16px;background:var(--xzh-raised);min-width:0}
  #xzh .card h3{margin:0 0 12px;font-size:12px;font-weight:500;color:var(--xzh-muted);display:flex;align-items:center;gap:8px}
  #xzh .card h3 .sp{flex:1}
  #xzh .kv{display:flex;justify-content:space-between;gap:8px;font-size:12px;padding:3px 0;color:var(--xzh-muted)}
  #xzh .kv b{color:var(--xzh-ink);font-weight:500;font-variant-numeric:tabular-nums}
  #xzh .big{font-size:23px;font-weight:600;letter-spacing:-.02em;color:var(--xzh-ink);font-variant-numeric:tabular-nums}

  #xzh .team{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px}
  #xzh .tm{display:flex;flex-direction:column;align-items:center;gap:5px;min-width:0}
  #xzh .tm img{width:40px;height:40px;border-radius:50%;background:var(--xzh-surface);object-fit:cover}
  #xzh .tm .n{font-size:11px;color:var(--xzh-sub);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
  #xzh .tm .s{font-size:10px;color:var(--xzh-muted)}

  #xzh ul{list-style:none;margin:0;padding:0}
  #xzh li.acc{display:flex;align-items:center;gap:10px;padding:9px 10px;border-radius:8px;cursor:pointer;font-size:13px}
  #xzh li.acc:hover{background:var(--xzh-surface)}
  #xzh li.acc.on{background:var(--xzh-accent-soft);color:var(--xzh-accent-ink);font-weight:500}
  #xzh li.acc .dot{width:6px;height:6px;border-radius:50%;background:var(--xzh-line-strong)}
  #xzh li.acc .dot.on{background:var(--xzh-ok)}
  #xzh li.acc .sp{margin-left:auto;color:var(--xzh-muted);font-weight:400;font-size:11px}

  #xzh pre{margin:0;height:136px;overflow:auto;background:var(--xzh-surface);border:1px solid var(--xzh-line);border-radius:9px;
      padding:10px 12px;font:11px/1.7 ui-monospace,SFMono-Regular,Consolas,monospace;color:var(--xzh-sub);white-space:pre-wrap}
  #xzh pre .ok{color:var(--xzh-ok)}#xzh pre .warn{color:var(--xzh-warn)}#xzh pre .err{color:var(--xzh-error)}
  #xzh .empty{color:var(--xzh-muted);font-size:12px;padding:7px 0}

  .xzh-fab{position:fixed;right:20px;bottom:20px;z-index:2147483000;font:500 12px -apple-system,'PingFang SC',sans-serif;
      color:var(--xzh-raised);background:var(--xzh-ink);border:none;border-radius:8px;padding:9px 14px;cursor:pointer;opacity:.92}
  .xzh-fab:hover{opacity:1}
  @media(max-width:920px){
    #xzh{padding:24px 20px 88px}
    #xzh .grid{grid-template-columns:repeat(3,minmax(0,1fr))}
    #xzh .quick-actions{grid-template-columns:repeat(3,minmax(0,1fr))}
    #xzh .action.primary{grid-column:span 2}
  }
  @media(max-width:600px){
    #xzh{padding:20px 14px 82px}
    #xzh .idcard{align-items:flex-start;padding:16px}
    #xzh .idcard img{width:48px;height:48px}
    #xzh .stats{gap:16px}
    #xzh .grid{grid-template-columns:1fr}
    #xzh .quick-actions{grid-template-columns:repeat(2,minmax(0,1fr))}
    #xzh .action.primary{grid-column:span 2}
    #xzh .team{grid-template-columns:repeat(5,minmax(0,1fr))}
    #xzh .guide-head{align-items:flex-start;flex-wrap:wrap}
    #xzh .guide-head .btn{margin-left:46px}
    #xzh .guide-steps{grid-template-columns:1fr}
  }
  `;
  document.head.appendChild(style);

  /* ---------------- DOM ---------------- */
  const root = document.createElement('div');
  root.id = 'xzh';
  root.innerHTML = `
    <section class="guide" id="xzh-guide" aria-label="新手使用向导">
      <div class="guide-head">
        <span class="guide-mark" id="xzh-guide-mark">1</span>
        <div class="guide-copy">
          <div class="guide-title" id="xzh-guide-title">新手向导</div>
          <div class="guide-summary" id="xzh-guide-summary">检查运行环境并读取游戏角色</div>
        </div>
        <button class="btn" data-act="guide-toggle" id="xzh-guide-toggle">查看步骤</button>
      </div>
      <div class="guide-body" id="xzh-guide-body">
        <div class="guide-steps">
          <div class="guide-step" id="xzh-step-ready">
            <div class="n">第 1 步</div><div class="t">检查环境</div>
            <div class="d" id="xzh-step-ready-desc">确认证书和本地服务正常</div>
          </div>
          <div class="guide-step" id="xzh-step-capture">
            <div class="n">第 2 步</div><div class="t">读取角色</div>
            <div class="d">打开游戏，确认一个角色；需要更多角色时点顶部头像切换</div>
          </div>
          <div class="guide-step" id="xzh-step-save">
            <div class="n">第 3 步</div><div class="t">识别并保存</div>
            <div class="d">停止抓号并关闭游戏后，识别真实角色并写入账号列表</div>
          </div>
        </div>
        <div class="guide-actions">
          <button class="btn" data-act="guide-install" id="xzh-guide-install">安装安全证书</button>
          <button class="btn primary" data-act="guide-start" id="xzh-guide-start">开始读取角色</button>
          <button class="btn" data-act="guide-finish" id="xzh-guide-finish">完成并识别</button>
        </div>
        <div class="guide-status" id="xzh-guide-status">正在检查…</div>
      </div>
    </section>

    <section>
      <div class="idcard" id="xzh-id">
        <img id="xzh-avatar" src="/icons/xiaoyugan.png" alt="">
        <div>
          <div><span class="nm" id="xzh-name">未选择账号</span><span class="lv" id="xzh-lv"></span></div>
          <div class="pw" id="xzh-power">请选择账号</div>
        </div>
        <div class="stats">
          <div><span>金币</span><b id="xzh-gold">—</b></div>
          <div><span>钻石</span><b id="xzh-diamond">—</b></div>
          <div><span>关卡</span><b id="xzh-level">—</b></div>
        </div>
      </div>
    </section>

    <section>
      <div class="quick-actions" role="toolbar" aria-label="游戏快捷操作">
        <button class="action" data-quick="tower" title="自动爬塔">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M7 12h10M9 17h6"/></svg>
          <span>爬塔</span>
        </button>
        <button class="action" data-quick="salt" title="重启盐罐机器人">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3s6 6.2 6 11a6 6 0 0 1-12 0c0-4.8 6-11 6-11Z"/></svg>
          <span>盐罐机器人</span>
        </button>
        <button class="action" data-quick="arena" title="发起竞技场战斗">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 4 15 15M14 4l6 6M4 14l6 6M5 19 19 5"/></svg>
          <span>竞技场</span>
        </button>
        <button class="action" data-quick="hangup" title="领取挂机奖励">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/></svg>
          <span>挂机</span>
        </button>
        <button class="action primary" data-quick="daily" title="补齐每日任务">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>
          <span>一键完成</span>
        </button>
      </div>
      <div class="action-state" id="xzh-action-state" role="status" aria-live="polite"></div>
    </section>

    <section>
      <div class="grid">
        <div class="card team-card">
          <h3>阵容</h3>
          <div class="team" id="xzh-team"><span class="empty">—</span></div>
        </div>
        <div class="card">
          <h3>爬塔</h3>
          <div class="big" id="xzh-tower">—</div>
          <div class="kv"><span>体力</span><b id="xzh-tower-energy">—</b></div>
        </div>
        <div class="card">
          <h3>盐罐机器人 <span class="sp"></span><button class="btn" data-act="renew">续期</button></h3>
          <div class="big" id="xzh-salt">—</div>
          <div class="kv"><span>已领取</span><b id="xzh-salt-obtain">—</b></div>
        </div>
        <div class="card">
          <h3>挂机</h3>
          <div class="big" id="xzh-hang">—</div>
          <div class="kv"><span>加钟位</span><b id="xzh-hang-slots">—</b></div>
        </div>
        <div class="card">
          <h3>每日任务</h3>
          <div class="big" id="xzh-task">—</div>
          <div class="kv"><span>完成 / 周 / 月</span><b id="xzh-task-wm">—</b></div>
        </div>
      </div>
    </section>

    <section>
      <h2>账号 <span class="sp"></span><button class="btn" data-act="refresh">刷新</button></h2>
      <ul id="xzh-accs"><li class="empty">—</li></ul>
    </section>

    <section>
      <h2>抓号 <span class="sp"></span>
        <button class="btn" data-act="cap-toggle" id="xzh-cap-toggle">开始</button>
        <button class="btn" data-act="cap-import" id="xzh-cap-import" disabled>写入</button>
      </h2>
      <ul id="xzh-cap-list"><li class="empty">—</li></ul>
    </section>

    <section>
      <h2>日志</h2>
      <pre id="xzh-log"></pre>
    </section>`;

  const $ = (id) => root.querySelector('#' + id);
  function log(level, msg) {
    const box = $('xzh-log');
    const d = document.createElement('div');
    d.className = level || '';
    d.textContent = `${new Date().toTimeString().slice(0, 8)}  ${msg}`;
    box.appendChild(d);
    while (box.children.length > 200) box.removeChild(box.firstChild);
    box.scrollTop = box.scrollHeight;
  }

  /* ---------------- 账号 ---------------- */
  let accounts = [];
  let activeIndex = 0;
  let role = null;
  let lastAccountsRaw = null;
  let autoLoadStarted = false;
  let captureState = { running: false, certTrusted: false, accounts: [], pendingIdentity: 0 };

  function readAccounts(force = false) {
    const raw = localStorage.getItem(LS_KEY) || '[]';
    if (!force && raw === lastAccountsRaw) return;
    lastAccountsRaw = raw;
    autoLoadStarted = false;
    let list = [];
    try { list = JSON.parse(raw); } catch (_) { list = []; }
    accounts = (Array.isArray(list) ? list : []).filter((t) => t && t.token);
    if (activeIndex >= accounts.length) activeIndex = 0;
    renderAccounts();
    renderGuide();
    if (accounts.length && activeIndex < accounts.length && !autoLoadStarted) {
      autoLoadStarted = true;
      loadRole();
    }
  }

  function roleIdOfAccount(account) {
    try {
      const parsed = JSON.parse(account && account.token || '{}');
      return parsed.roleId || account.id || '';
    } catch (_) {
      return account && account.id || '';
    }
  }

  function renderGuide(next = captureState) {
    if (next && typeof next === 'object') captureState = next;
    const guide = $('xzh-guide');
    if (!guide) return;
    const certReady = Boolean(captureState.certTrusted);
    const accountCount = accounts.length;
    const pending = Number(captureState.pendingIdentity) || 0;
    const running = Boolean(captureState.running);
    const capturedCount = (captureState.accounts || []).length;
    const ready = certReady && accountCount > 0;
    $('xzh-guide-mark').textContent = ready ? '✓' : running ? '2' : '1';
    $('xzh-guide-title').textContent = ready ? '环境已就绪' : running ? '正在读取角色' : '第一次使用？从这里开始';
    $('xzh-guide-summary').textContent = ready
      ? `${accountCount} 个角色 · 安全证书已安装 · ${running ? '正在抓号' : '网络代理已关闭'}`
      : '按 3 步完成证书检查、角色读取和保存';
    $('xzh-step-ready').classList.toggle('ok', certReady);
    $('xzh-step-ready-desc').textContent = certReady ? '安全证书已安装，本地服务正常' : '需要先安装一次安全证书';
    $('xzh-step-capture').classList.toggle('ok', capturedCount > 0);
    $('xzh-step-save').classList.toggle('ok', accountCount > 0 && pending === 0);
    $('xzh-guide-install').disabled = certReady;
    $('xzh-guide-start').disabled = running;
    $('xzh-guide-finish').disabled = !running && pending === 0;
    $('xzh-guide-status').innerHTML = running
      ? `<strong>已收到 ${capturedCount} 个角色。</strong>在游戏里点顶部头像切换角色；全部切换完成后停止并关闭游戏，再点“完成并识别”。`
      : pending
        ? `<strong>有 ${pending} 个角色等待识别。</strong>请先关闭小游戏，再点“完成并识别”。`
        : certReady
          ? `<strong>准备完成。</strong>点“开始读取角色”，然后打开游戏确认角色；多个角色请依次切换。抓号超过 5 分钟会自动停止并恢复网络。`
          : `<strong>先安装安全证书。</strong>安装只影响当前 Windows 用户；点击后 Windows 可能弹出确认。`;
    const wasReady = guide.dataset.readyState === '1';
    if (!guide.dataset.initialized) {
      guide.dataset.initialized = '1';
      if (!ready) guide.classList.add('open');
    }
    if (ready && !wasReady) guide.classList.remove('open');
    guide.dataset.readyState = ready ? '1' : '0';
  }

  function renderAccounts() {
    const ul = $('xzh-accs');
    if (!accounts.length) { ul.innerHTML = '<li class="empty">没有账号</li>'; return; }
    ul.innerHTML = accounts.map((a, i) => `
      <li class="acc ${i === activeIndex ? 'on' : ''}" data-acc="${i}">
        <span class="dot" data-dot="${i}"></span>
        <span>${esc(a.name || '未命名')}</span>
        <span class="sp">${esc(a.server || roleIdOf(a.token))}</span>
      </li>`).join('');
    ul.querySelectorAll('[data-acc]').forEach((li) => {
      li.onclick = () => { activeIndex = Number(li.dataset.acc); renderAccounts(); loadRole(); };
    });
  }

  function paintSaltDot(r) {
    const bh = r.bottleHelpers || {};
    const pots = Object.values(bh.bottleHelper || {});
    const running = pots.length > 0 && pots.every((p) => p.helperState === 1);
    const dot = root.querySelector(`[data-dot="${activeIndex}"]`);
    if (dot) dot.className = 'dot' + (running ? ' on' : '');
  }

  /* ---------------- 渲染 ---------------- */
  function paint(r) {
    if (!r || typeof r !== 'object') r = {};
    // 服务器回的 role 有时只是「增量」（只带变化的部分），直接覆盖会把没返回的字段刷成 —
    const merged = { ...(role || {}), ...r };
    for (const k of Object.keys(r)) {
      const nv = r[k], ov = role && role[k];
      if (nv && ov && typeof nv === 'object' && typeof ov === 'object' && !Array.isArray(nv) && !Array.isArray(ov)) {
        merged[k] = { ...ov, ...nv };
      }
    }
    role = merged;
    r = merged;
    $('xzh-name').textContent = r.name || '—';
    $('xzh-lv').textContent = r.level ? 'Lv.' + r.level : '';
    $('xzh-power').textContent = '战力 ' + fmtN(r.power);
    $('xzh-gold').textContent = fmtN(r.gold);
    $('xzh-diamond').textContent = fmtN(r.diamond);
    $('xzh-level').textContent = r.levelId || '—';

    const team = Object.values(r.battleTeam || {}).map((s) => s.heroId).filter(Boolean);
    const heroes = r.heroes || {};
    $('xzh-team').innerHTML = team.length ? team.map((id) => {
      const [name, avatar] = hero(id);
      const h = heroes[id] || {};
      return `<div class="tm" title="${esc(name)}">
        <img src="${esc(avatar)}" alt="">
        <div class="n">${esc(name)}</div>
        <div class="s">${h.star ? h.star + '星' : ''}</div>
      </div>`;
    }).join('') : '<span class="empty">—</span>';

    const tw = r.tower || {};
    $('xzh-tower').textContent = tw.id ? tw.id + ' 层' : '—';
    $('xzh-tower-energy').textContent = tw.energy != null ? tw.energy : '—';

    const bh = r.bottleHelpers || {};
    const pots = Object.values(bh.bottleHelper || {});
    const running = pots.length > 0 && pots.every((p) => p.helperState === 1);
    const remain = (bh.helperStopTime || 0) - Math.floor(Date.now() / 1000);
    $('xzh-salt').textContent = running ? fmtT(remain) : '已停止';
    $('xzh-salt-obtain').textContent = pots.map((p) => p.obtainCnt ?? 0).join(' / ') || '—';
    paintSaltDot(r);

    const hu = r.hangUp || {};
    const slots = (hu.helpFriend || []).map((f) => Number(f.helpTime || 0));
    $('xzh-hang').textContent = fmtT(Number(hu.hangUpTime || 0));
    $('xzh-hang-slots').textContent = slots.length ? `${slots.filter((s) => s > 0).length} / ${slots.length}` : '—';

    const dt = r.dailyTask || {};
    const done = Object.values(dt.complete || {}).filter((v) => v === -1).length;
    const total = Object.keys(dt.complete || {}).length;
    $('xzh-task').textContent = dt.dailyPoint != null ? `${dt.dailyPoint} 分` : '—';
    $('xzh-task-wm').textContent = `${done}/${total} · ${dt.weekPoint ?? '—'} / ${dt.monthPoint ?? '—'}`;
  }

  /* ---------------- 协议 ---------------- */
  async function withRole(acc, fn) {
    let agent = new Agent(normalizeToken(acc.token), { onLog: () => {} });
    try {
      let r;
      try {
        await agent.connect(20000);
        r = await agent.send('role_getroleinfo', {
          clientVersion: CLIENT_VERSION, inviteUid: 0, platform: 'hortor', platformExt: 'mix', scene: '',
        }, 20000);
        if (r.code !== 0) throw new Error(`code=${r.code} ${r.error || ''}`);
      } catch (error) {
        if (!isTokenRefreshCandidate(error)) throw error;
        agent.close();
        log('info', `${acc.name || '账号'}｜Token 已失效，正在使用本地 bin 自动续签…`);
        await refreshAccountTokenFromBin(acc);
        log('ok', `${acc.name || '账号'}｜Token 已自动续签`);
        agent = new Agent(normalizeToken(acc.token), { onLog: () => {} });
        await agent.connect(20000);
        r = await agent.send('role_getroleinfo', {
          clientVersion: CLIENT_VERSION, inviteUid: 0, platform: 'hortor', platformExt: 'mix', scene: '',
        }, 20000);
        if (r.code !== 0) throw new Error(`code=${r.code} ${r.error || ''}`);
      }
      return await fn(agent, r.body.role || {});
    } finally { agent.close(); }
  }

  async function loadRole() {
    const acc = accounts[activeIndex];
    if (!acc) return;
    try {
      await withRole(acc, async (_a, r) => { paint(r); });
      log('ok', `${acc.name} 已加载`);
    } catch (e) { log('err', `${acc.name} 加载失败 ${e.message}`); }
  }

  async function renew() {
    const acc = accounts[activeIndex];
    if (!acc) { log('warn', '没有账号'); return; }
    try {
      await withRole(acc, async (agent, r) => {
        const bh = r.bottleHelpers || {};
        const pots = Object.values(bh.bottleHelper || {});
        const running = pots.length > 0 && pots.every((p) => p.helperState === 1);
        const remain = (bh.helperStopTime || 0) - Math.floor(Date.now() / 1000);
        if (running && remain > THRESHOLD) { paint(r); log('info', `剩余 ${fmtT(remain)}，无需续期`); return; }
        const before = bh.helperStopTime || 0;
        const res = await agent.send('bottlehelper_start', { bottleType: -1 }, 15000);
        if (res.code !== 0) throw new Error(`code=${res.code}`);
        const next = res.body.role || r;
        paint(next);
        const after = (next.bottleHelpers || {}).helperStopTime || 0;
        log('ok', `续期 ${fmtT(after - Math.floor(Date.now() / 1000))}${after > before ? ' +' + fmtT(after - before) : ''}`);
      });
    } catch (e) { log('err', '续期失败 ' + e.message); }
  }

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const actionLabels = {
    tower: '爬塔',
    salt: '盐罐机器人',
    arena: '竞技场',
    hangup: '挂机',
    daily: '每日任务',
  };
  let busyAction = '';
  let towerStopRequested = false;

  function setActionState(text, tone = '') {
    const el = $('xzh-action-state');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'action-state' + (text ? ' visible' : '') + (tone ? ' ' + tone : '');
  }

  async function sendCommand(agent, cmd, body = {}, timeout = 15000) {
    const res = await agent.send(cmd, body, timeout);
    const code = res && res.code != null ? Number(res.code) : 0;
    if (!res || res.error || code !== 0) {
      throw new Error((res && (res.error || ('code=' + code))) || '请求失败');
    }
    return res.body || {};
  }

  async function sendCommandRetry(agent, cmd, body = {}, timeout = 15000, retries = 3) {
    for (let attempt = 0; attempt < retries; attempt++) {
      try {
        return await sendCommand(agent, cmd, body, timeout);
      } catch (e) {
        if (!/操作太快|稍后再试|too fast|rate.?limit/i.test(String(e.message || '')) || attempt >= retries - 1) throw e;
        await sleep(1800 + attempt * 600);
      }
    }
  }

  /**
   * 服务器对这几条命令不返回 <cmd>resp，只回一条 syncresp（增量 role）。
   * 用 await send(...) 等它们必然空转到超时 —— 日志里那句
   * 「请求超时：system_mysharecallback (10000ms)」就是这么来的，不是失败。
   */
  const NO_REPLY_CMDS = new Set(['system_mysharecallback', 'system_buygold']);

  async function sendAction(agent, cmd, body = {}, timeout = 10000) {
    if (NO_REPLY_CMDS.has(cmd)) {
      const r = await agent.sendNoReply(cmd, body, 3000);
      return { noReply: true, synced: !!r.synced, role: r.role, error: r.error };
    }
    return { noReply: false, body: await sendCommand(agent, cmd, body, timeout) };
  }

  const slotsOf = (r) => (((r || {}).hangUp || {}).helpFriend || []).map((f) => Number(f.helpTime || 0));

  async function refreshRole(agent) {
    const body = await sendCommand(agent, 'role_getroleinfo', {
      clientVersion: CLIENT_VERSION, inviteUid: 0, platform: 'hortor', platformExt: 'mix', scene: '',
    }, 20000);
    const next = body.role || {};
    paint(next);
    return next;
  }

  function pickArenaTargetId(targets) {
    const candidate = targets?.rankList?.[0] || targets?.roleList?.[0] || targets?.targets?.[0]
      || targets?.targetList?.[0] || targets?.list?.[0];
    return candidate?.roleId || candidate?.id || candidate?.targetId
      || targets?.roleId || targets?.id || targets?.targetId;
  }

  async function getBattleVersion(agent) {
    try {
      const body = await sendCommand(agent, 'fight_startlevel', {}, 15000);
      return body?.battleData?.version || body?.version || null;
    } catch (e) {
      log('warn', '战斗版本获取失败，继续尝试 ' + e.message);
      return null;
    }
  }

  function battleBody(battleVersion, extra = {}) {
    return battleVersion ? { battleVersion, ...extra } : extra;
  }

  async function runTower(agent, initialRole) {
    let role = initialRole;
    let energy = Number(role?.tower?.energy || 0);
    if (energy <= 0) {
      log('warn', '爬塔体力不足');
      return 'empty';
    }
    const battleVersion = await getBattleVersion(agent);
    let remaining = energy;
    let climbed = 0;
    let stopped = false;
    for (let i = 0; i < Math.min(energy, 50) && remaining > 0; i++) {
      if (towerStopRequested) {
        stopped = true;
        break;
      }
      setActionState('爬塔 ' + (climbed + 1) + ' 次');
      const towerId = Number(role?.tower?.id || 0);
      const rewardId = Math.floor(Math.max(0, towerId - 1) / 10) + 1;
      if (towerId > 0 && towerId % 10 === 0 && !role?.tower?.reward?.[rewardId]) {
        setActionState('领取咸将塔奖励 ' + rewardId);
        await sendNoReply(agent, 'tower_claimreward', { rewardId }, 1800);
        await sleep(350);
        role = await refreshRole(agent);
        energy = Number(role?.tower?.energy || 0);
        if (!role?.tower?.reward?.[rewardId]) throw new Error('咸将塔奖励领取失败');
        if (energy <= 0) break;
        await sleep(1200);
      }
      const fight = await sendCommandRetry(agent, 'fight_starttower', battleBody(battleVersion), 15000);
      climbed++;
      if (fight?.role) {
        role = { ...role, ...fight.role, tower: { ...(role?.tower || {}), ...(fight.role.tower || {}) } };
        remaining = Number(role?.tower?.energy || 0);
      } else {
        remaining = Math.max(0, remaining - 1);
      }
      await sleep(1600);
      if (towerStopRequested) {
        stopped = true;
        break;
      }
    }
    if (stopped) {
      log('warn', '爬塔已停止，已完成 ' + climbed + ' 次');
      return 'stopped';
    }
    log('ok', '爬塔完成 ' + climbed + ' 次');
    if (remaining > 0) log('warn', '爬塔停止，剩余体力 ' + remaining);
    return 'completed';
  }

  function evotowerFromBody(body) {
    return body?.evoTower || body?.evotower || body?.tower || (body?.energy != null ? body : null);
  }

  function evotowerNeedsReward(info) {
    const towerId = Number(info?.towerId || 0);
    if (towerId <= 0) return false;
    const claimedRewardCount = Number(info?.rewardTowerId ?? info?.claimedRewardTowerId ?? 0);
    return Number.isFinite(claimedRewardCount) && Math.floor(towerId / 10) > claimedRewardCount;
  }

  async function claimEvotowerRewardIfNeeded(agent, info) {
    if (!evotowerNeedsReward(info)) return info;
    await sendCommandRetry(agent, 'evotower_claimreward', {}, 12000);
    await sleep(800);
    return evotowerFromBody(await sendCommand(agent, 'evotower_getinfo', {}, 12000));
  }

  async function runEvotower(agent) {
    let info;
    try {
      info = evotowerFromBody(await sendCommand(agent, 'evotower_getinfo', {}, 12000));
    } catch (e) {
      log('warn', '怪异咸将塔状态读取失败，已跳过：' + e.message);
      return 'closed';
    }
    if (!info) {
      log('info', '怪异咸将塔本周未开放，已跳过');
      return 'closed';
    }

    let energy = Math.max(0, Number(info.energy || 0));
    if (evotowerNeedsReward(info)) {
      try {
        info = await claimEvotowerRewardIfNeeded(agent, info);
        energy = Math.max(0, Number(info?.energy || 0));
      } catch (e) {
        log('warn', '怪异咸将塔宝箱领取失败：' + e.message);
      }
    }
    if (!energy) {
      log('info', '怪异咸将塔当前没有可用体力');
      return 'empty';
    }

    let climbed = 0;
    while (energy > 0 && climbed < 50 && !towerStopRequested) {
      setActionState('怪异咸将塔 ' + (climbed + 1) + ' 次');
      const before = energy;
      try {
        await sendCommandRetry(agent, 'evotower_readyfight', {}, 12000);
        await sendCommandRetry(agent, 'evotower_fight', {
          battleNum: 1,
          winNum: 1,
          isSkip: false,
          isAuto: false,
        }, 20000);
        climbed += 1;
      } catch (e) {
        await sleep(650);
        const next = evotowerFromBody(await sendCommand(agent, 'evotower_getinfo', {}, 12000).catch(() => ({})));
        if (next && Number(next.energy || 0) < before) {
          energy = Number(next.energy || 0);
          climbed += 1;
          continue;
        }
        log('warn', '怪异咸将塔停止：' + e.message);
        break;
      }
      await sleep(1000);
      let next = evotowerFromBody(await sendCommand(agent, 'evotower_getinfo', {}, 12000).catch(() => ({})));
      if (next && evotowerNeedsReward(next)) {
        try {
          next = await claimEvotowerRewardIfNeeded(agent, next);
        } catch (e) {
          log('warn', '怪异咸将塔宝箱领取失败：' + e.message);
        }
      }
      energy = next ? Math.max(0, Number(next.energy || 0)) : Math.max(0, before - 1);
    }
    log('ok', `怪异咸将塔完成 ${climbed} 次，剩余体力 ${energy}`);
    return 'completed';
  }

  async function runAllTowers(agent, initialRole) {
    const outcome = await runTower(agent, initialRole);
    if (outcome !== 'completed' || towerStopRequested) return outcome;
    await runEvotower(agent);
    return 'completed';
  }

  async function runSalt(agent) {
    try {
      agent.sendNoWait('bottlehelper_stop', {});
      await sleep(600);
    } catch (e) {
      log('warn', '盐罐停止请求未响应，继续启动');
    }
    setActionState('启动盐罐机器人');
    await sendCommand(agent, 'bottlehelper_start', { bottleType: -1 }, 15000);
    await sleep(500);
    await refreshRole(agent);
    log('ok', '盐罐机器人已启动');
  }

  async function runArena(agent, count = 1) {
    const battleVersion = await getBattleVersion(agent);
    let winsStarted = 0;
    for (let i = 0; i < count; i++) {
      setActionState('竞技场 ' + (i + 1) + '/' + count);
      await sendCommand(agent, 'arena_startarea', battleBody(battleVersion), 10000);
      const targets = await sendCommand(agent, 'arena_getareatarget', {}, 10000);
      const targetId = pickArenaTargetId(targets);
      if (!targetId) {
        log('warn', '竞技场暂无可挑战目标');
        break;
      }
      await sendCommand(agent, 'fight_startareaarena', battleBody(battleVersion, { targetId }), 15000);
      winsStarted++;
      if (i < count - 1) await sleep(800);
    }
    await refreshRole(agent);
    log('ok', '竞技场完成 ' + winsStarted + ' 场');
  }

  async function runHangUp(agent) {
    const before = slotsOf(await refreshRole(agent));
    setActionState('挂机加钟');
    for (let i = 1; i <= 4; i++) {
      try {
        const r = await sendAction(agent, 'system_mysharecallback', { isSkipShareCard: true, type: 2 });
        if (!r.synced) log('info', `  加钟 ${i}/4 已发送（无回执命令，不回包属正常）`);
      } catch (e) {
        log('warn', `  加钟 ${i}/4 失败 ` + e.message);
      }
      await sleep(320);
    }
    setActionState('领取挂机奖励');
    await sendCommand(agent, 'system_claimhangupreward', {}, 10000);
    await sleep(300);
    const role = await refreshRole(agent);
    const after = slotsOf(role);
    const grew = after.reduce((a, b) => a + b, 0) - before.reduce((a, b) => a + b, 0);
    if (!after.length && !before.length) log('info', '挂机奖励已领取 · 加钟位状态未返回，以游戏内挂机页为准');
    else log(grew > 0 ? 'ok' : 'warn',
      `挂机奖励已领取 · 加钟位 ${after.filter((s) => s > 0).length}/${after.length}`
      + `（${before.join('/') || '—'} → ${after.join('/') || '—'}，${grew >= 0 ? '+' : ''}${grew}s）`);
  }

  async function runDaily(agent, initialRole) {
    const complete = initialRole?.dailyTask?.complete || {};
    const isDone = id => complete[id] === -1 || complete[String(id)] === -1;
    const step = async (label, fn) => {
      setActionState(label);
      log('info', label);
      try {
        const r = await fn();
        if (r && r.noReply) {
          log('ok', label + (r.synced ? ' 已发送，服务器已回状态' : ' 已发送（该命令无回执，不回包属正常）'));
        } else {
          log('ok', label + ' 完成');
        }
        return r;
      } catch (e) {
        log('warn', label + ' 失败 ' + e.message);
      }
    };

    if (!isDone(2)) await step('分享游戏', () =>
      sendAction(agent, 'system_mysharecallback', { isSkipShareCard: true, type: 2 }));
    if (!isDone(3)) await step('赠送好友金币', () =>
      sendCommand(agent, 'friend_batch', {}, 10000));
    if (!isDone(4)) await step('免费招募', () =>
      sendCommand(agent, 'hero_recruit', { recruitType: 3, recruitNumber: 1 }, 10000));
    if (!isDone(6)) {
      for (let i = 1; i <= 3; i++) {
        await step('免费点金 ' + i + '/3', () =>
          sendAction(agent, 'system_buygold', { buyNum: 1 }));
        await sleep(200);
      }
    }
    if (!isDone(5)) {
      await step('领取挂机奖励', () =>
        sendCommand(agent, 'system_claimhangupreward', {}, 10000));
      const slotBefore = slotsOf(initialRole);
      let slotAfter = [];
      for (let i = 1; i <= 4; i++) {
        const r = await step('挂机加钟 ' + i + '/4', () =>
          sendAction(agent, 'system_mysharecallback', { isSkipShareCard: true, type: 2 }));
        if (r && r.role && slotsOf(r.role).length) slotAfter = slotsOf(r.role);
        await sleep(320);
      }
      if (!slotAfter.length) slotAfter = slotsOf(await refreshRole(agent));
      const grew = slotAfter.reduce((a, b) => a + b, 0) - slotBefore.reduce((a, b) => a + b, 0);
      if (!slotAfter.length) log('info', '加钟位状态未返回，以游戏内挂机页为准');
      else log(grew > 0 ? 'ok' : 'warn',
        `加钟位 ${slotBefore.join('/') || '—'} → ${slotAfter.join('/') || '—'}（${grew >= 0 ? '+' : ''}${grew}s）`);
    }
    if (!isDone(7)) await step('开启宝箱', () =>
      sendCommand(agent, 'item_openbox', { itemId: 2001, number: 10 }, 10000));

    setActionState('重启盐罐机器人');
    try {
      agent.sendNoWait('bottlehelper_stop', {});
      await sleep(350);
      await sendCommand(agent, 'bottlehelper_start', { bottleType: -1 }, 12000);
    } catch (e) {
      log('warn', '盐罐机器人重启失败 ' + e.message);
    }
    if (!isDone(14)) await step('领取盐罐奖励', () =>
      sendCommand(agent, 'bottlehelper_claim', {}, 10000));
    if (!isDone(13)) await step('竞技场战斗', () => runArena(agent, 3));
    if (!isDone(12)) await step('黑市购买', () =>
      sendCommand(agent, 'store_purchase', { goodsId: 1 }, 10000));

    setActionState('俱乐部签到与免费 BOSS');
    try {
      const dayStart = Math.floor(new Date().setHours(0, 0, 0, 0) / 1000);
      const legion = await sendCommand(agent, 'legion_getinfo', {}, 12000);
      const info = legion.info || {};
      if (!info.id) {
        log('info', '俱乐部：当前角色未加入俱乐部，已跳过');
      } else {
        let current = await refreshRole(agent);
        const signedAt = Number(current?.statisticsTime?.['legion:sign:in'] || 0);
        if (signedAt >= dayStart) {
          log('info', '俱乐部签到：今天已完成');
        } else {
          try {
            await sendCommand(agent, 'legion_signin', {}, 12000);
            log('ok', '俱乐部签到完成');
          } catch (e) {
            current = await refreshRole(agent).catch(() => current);
            if (Number(current?.statisticsTime?.['legion:sign:in'] || 0) >= dayStart) log('ok', '俱乐部签到完成');
            else log('warn', '俱乐部签到失败 ' + e.message);
          }
        }

        current = await refreshRole(agent).catch(() => current);
        const lastBossAt = Number(current?.statisticsTime?.['legion:boss'] || 0);
        const used = lastBossAt >= dayStart ? Math.max(0, Number(current?.statistics?.['legion:boss'] || 0)) : 0;
        const remaining = Math.max(0, 2 - Math.min(2, used));
        if (!info.currentBoss?.bossId) {
          log('info', '俱乐部 BOSS：当前没有可挑战 BOSS');
        } else if (!remaining) {
          log('info', '俱乐部 BOSS：今天的 2 次免费挑战已完成');
        } else {
          let attacks = 0;
          for (let i = 0; i < remaining; i++) {
            await step(`俱乐部免费 BOSS ${attacks + 1}/${remaining}`, () =>
              sendCommand(agent, 'fight_startlegionboss', {}, 15000));
            attacks += 1;
            await sleep(450);
          }
          current = await refreshRole(agent).catch(() => current);
          const latestUsed = Number(current?.statistics?.['legion:boss'] || 0);
          log('ok', `俱乐部 BOSS 免费挑战完成，今日进度 ${Math.min(2, latestUsed)}/2`);
        }
      }
    } catch (e) {
      log('warn', '俱乐部日常失败 ' + e.message);
    }

    setActionState('功法探索领取');
    try {
      const legacy = (await sendCommand(agent, 'legacy_getinfo', {}, 15000)).roleLegacy || null;
      if (!legacy?.scheduleId) {
        log('info', '功法：当前活动未开放，已跳过');
      } else if (Number(legacy.hangUpBeginTime || 0) <= 0) {
        await sendCommandRetry(agent, 'legacy_beginhangup', {}, 12000);
        log('ok', '功法探索已启动');
      } else {
        try {
          await sendCommandRetry(agent, 'legacy_claimhangup', {}, 12000);
          await sleep(500);
          const latest = (await sendCommand(agent, 'legacy_getinfo', {}, 15000)).roleLegacy || {};
          if (Number(latest.hangUpBeginTime || 0) <= 0) await sendCommandRetry(agent, 'legacy_beginhangup', {}, 12000);
          log('ok', '功法探索奖励已领取并重新开始计时');
        } catch (e) {
          if (/200020|出了点小问题|时间|奖励/.test(String(e.message || ''))) log('info', '功法探索奖励尚未满足领取条件');
          else log('warn', '功法探索领取失败 ' + e.message);
        }
      }
    } catch (e) {
      log('warn', '功法探索读取失败 ' + e.message);
    }

    for (let taskId = 1; taskId <= 10; taskId++) {
      setActionState('领取任务奖励 ' + taskId + '/10');
      try {
        await sendCommand(agent, 'task_claimdailypoint', { taskId }, 6000);
      } catch (e) {
        log('warn', '任务奖励 ' + taskId + ' 未领取 ' + e.message);
      }
    }
    try {
      await sendCommand(agent, 'task_claimdailyreward', {}, 8000);
      await sendCommand(agent, 'task_claimweekreward', {}, 8000);
    } catch (e) {
      log('warn', '任务总奖励未领取 ' + e.message);
    }

    const next = await refreshRole(agent);
    const point = next?.dailyTask?.dailyPoint;
    log('ok', '每日任务执行完成' + (point != null ? '，当前 ' + point + ' 分' : ''));
  }

  async function runQuickAction(kind) {
    if (busyAction) {
      if (busyAction === 'tower' && kind === 'tower') {
        towerStopRequested = true;
        const towerButton = root.querySelector('[data-quick="tower"]');
        if (towerButton) {
          towerButton.disabled = true;
          towerButton.querySelector('span').textContent = '停止中';
        }
        setActionState('正在停止爬塔', 'warn');
        log('info', '已请求停止，当前回合结束后不再继续');
        return;
      }
      log('warn', '已有任务正在执行');
      return;
    }
    const acc = accounts[activeIndex];
    if (!acc) {
      log('warn', '没有账号');
      setActionState('请先选择账号', 'warn');
      return;
    }

    const label = actionLabels[kind] || '操作';
    towerStopRequested = false;
    busyAction = kind;
    root.querySelectorAll('[data-quick]').forEach(btn => { btn.disabled = true; });
    if (kind === 'tower') {
      const towerButton = root.querySelector('[data-quick="tower"]');
      if (towerButton) {
        towerButton.disabled = false;
        towerButton.classList.add('stop');
        towerButton.querySelector('span').textContent = '停止爬塔';
        towerButton.setAttribute('aria-label', '停止爬塔');
      }
    }
    setActionState(label + '执行中');
    log('info', '开始' + label);
    try {
      let outcome = 'completed';
      await withRole(acc, async (agent, role) => {
        switch (kind) {
          case 'tower': outcome = await runAllTowers(agent, role); break;
          case 'salt': await runSalt(agent); break;
          case 'arena': await runArena(agent, 3); break;
          case 'hangup': await runHangUp(agent); break;
          case 'daily': await runDaily(agent, role); break;
          default: throw new Error('未知操作');
        }
      });
      if (outcome === 'stopped') {
        setActionState('爬塔已停止', 'warn');
        setTimeout(() => { if (!busyAction) setActionState(''); }, 2400);
      } else if (outcome === 'empty') {
        setActionState('爬塔体力不足', 'warn');
        setTimeout(() => { if (!busyAction) setActionState(''); }, 2400);
      } else {
        log('ok', label + '完成');
        setActionState(label + '完成');
        setTimeout(() => { if (!busyAction) setActionState(''); }, 1800);
      }
    } catch (e) {
      log('err', label + '失败 ' + e.message);
      setActionState(label + '失败：' + e.message, 'error');
    } finally {
      towerStopRequested = false;
      busyAction = '';
      root.querySelectorAll('[data-quick]').forEach(btn => { btn.disabled = false; });
      const towerButton = root.querySelector('[data-quick="tower"]');
      if (towerButton) {
        towerButton.classList.remove('stop');
        towerButton.querySelector('span').textContent = '爬塔';
        towerButton.setAttribute('aria-label', '爬塔');
      }
    }
  }

  /* ---------------- 抓号 ---------------- */
  const api = async (p, m = 'GET') => (await fetch(p, { method: m, cache: 'no-store' })).json();
  let captured = [];
  let captureStartedAt = 0;

  const capturedInSession = (a) => {
    if (!captureStartedAt) return false;
    const at = Date.parse(a && a.at || '');
    return Number.isFinite(at) && at >= captureStartedAt;
  };

  async function pollCapture() {
    try {
      const st = await api('/api/capture/status');
      captureState = st;
      $('xzh-cap-toggle').textContent = st.running ? '停止' : '开始';
      captured = st.accounts || [];
      captureStartedAt = Date.parse(st.startedAt || '') || 0;
      const capturable = captured.filter(capturedInSession);
      $('xzh-cap-import').disabled = !capturable.length;
      const ul = $('xzh-cap-list');
      ul.innerHTML = captured.length
        ? captured.map((a) => {
          const historical = !capturedInSession(a);
          const at = String(a.at || '').replace('T', ' ').slice(0, 19);
          return `<li class="acc"><span class="dot ${historical ? '' : 'on'}"></span><span>${esc(a.name)}${historical ? '（历史）' : ''}</span><span class="sp">${esc(a.roleId || '')} ${esc(at)}</span></li>`;
        }).join('')
        : '<li class="empty">—</li>';
      renderGuide(st);
    } catch (_) { /* 服务未启动时静默 */ }
  }

  async function installCertificate() {
    if (captureState.certTrusted) return true;
    if (!confirm('安装安全证书后，本机会信任这个本地抓号工具签发的证书。只影响当前 Windows 用户，是否继续？')) return false;
    log('info', '正在安装安全证书…');
    const result = await api('/api/system/install-certificate', 'POST');
    if (result && result.ok !== false) {
      log('ok', '安全证书已安装');
      await pollCapture();
      return true;
    }
    log('warn', result && result.error || '安全证书安装失败');
    return false;
  }

  async function startCaptureForUser() {
    if (!captureState.certTrusted) {
      const ready = await installCertificate();
      if (!ready) return;
    }
    const result = await api('/api/capture/start', 'POST');
    if (result && result.ok === false) {
      log('warn', result.error || '抓号模式开启失败');
    } else {
      log('info', '抓号已开始，请打开游戏并确认一个角色');
    }
    await pollCapture();
  }

  async function finishCaptureAndIdentify() {
    if (captureState.running) {
      await api('/api/capture/stop', 'POST');
      log('info', '抓号已停止，系统代理已恢复');
    }
    if (!confirm('识别角色时会连接游戏服务器。请确认小游戏已经完全关闭，避免出现“账号重复登录”。继续吗？')) return;
    log('info', '正在识别真实角色…');
    const result = await api('/api/capture/identify', 'POST');
    if (result && result.ok !== false) {
      log('ok', `角色识别完成，共 ${result.accounts ? result.accounts.length : 0} 个角色`);
    } else {
      log('warn', result && result.error || '角色识别失败');
    }
    await pollCapture();
  }

  async function importCaptured() {
    const importable = captured.filter(capturedInSession);
    if (!importable.length) { log('warn', '本次抓号还没有新账号'); return; }
    let list = [];
    try { list = JSON.parse(localStorage.getItem(LS_KEY) || '[]'); } catch (_) { list = []; }
    if (!Array.isArray(list)) list = [];
    for (const a of importable) {
      const now = new Date().toISOString();
      const i = list.findIndex((t) => t && (String(t.id) === String(a.roleId) || t.name === a.name));
      const item = {
        id: i >= 0 ? list[i].id : 'token_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
        name: a.name, token: a.token, wsUrl: null, server: a.server || '',
        level: 1, profession: '', createdAt: i >= 0 ? (list[i].createdAt || now) : now,
        updatedAt: now, lastUsed: now, isActive: true, sourceUrl: null, importMethod: 'capture',
      };
      if (i >= 0) list[i] = { ...list[i], ...item }; else list.push(item);
    }
    localStorage.setItem(LS_KEY, JSON.stringify(list));
    readAccounts();
    log('ok', `写入 ${importable.length} 个账号`);
  }

  /* ---------------- 事件 ---------------- */
  root.addEventListener('click', async (e) => {
    const quickButton = e.target.closest('[data-quick]');
    if (quickButton) {
      await runQuickAction(quickButton.dataset.quick);
      return;
    }
    const b = e.target.closest('[data-act]');
    if (!b) return;
    switch (b.dataset.act) {
      case 'guide-toggle': $('xzh-guide').classList.toggle('open'); break;
      case 'guide-install': await installCertificate(); break;
      case 'guide-start': await startCaptureForUser(); break;
      case 'guide-finish': await finishCaptureAndIdentify(); break;
      case 'refresh': await loadRole(); break;
      case 'renew': b.disabled = true; await renew(); b.disabled = false; break;
      case 'cap-toggle': {
        const on = $('xzh-cap-toggle').textContent === '停止';
        if (!on && !captureState.certTrusted) {
          await startCaptureForUser();
          break;
        }
        const result = await api(on ? '/api/capture/stop' : '/api/capture/start', 'POST');
        if (result && result.ok === false) {
          log('warn', result.error || '抓号切换失败');
          pollCapture();
          break;
        }
        log('info', on ? '抓号已停止' : '抓号已开始');
        pollCapture();
        break;
      }
      case 'cap-import': await importCaptured(); break;
    }
  });

  /* ---------------- 挂载 ---------------- */
  const fab = document.createElement('button');
  fab.className = 'xzh-fab';
  fab.textContent = '控制台';
  fab.onclick = () => {
    if (!HOME.includes(location.pathname)) { location.href = '/admin/dashboard'; return; }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  document.body.appendChild(fab);

  let hidden = [];
  let hiddenParent = null;
  function mount() {
    const main = document.querySelector('.main') || document.querySelector('main') || document.querySelector('#app');
    if (!main) return;
    let ancestor = main.parentElement;
    while (ancestor && ancestor !== document.body) {
      if (ancestor.style.display === 'none') ancestor.style.display = '';
      ancestor = ancestor.parentElement;
    }
    if (hiddenParent && hiddenParent !== main) {
      hidden.forEach((child) => { child.style.display = ''; });
      hidden = [];
    }
    hiddenParent = main;
    if (root.parentElement !== main) main.appendChild(root);
    [...main.children].forEach((c) => {
      if (c.id === 'xzh') return;
      if (c.style.display !== 'none') { c.style.display = 'none'; if (!hidden.includes(c)) hidden.push(c); }
    });
    if (!main.querySelector('#xzh')) {
      main.appendChild(root);
      if (!root.dataset.ready) {
        root.dataset.ready = '1';
        readAccounts(true);
        loadRole();
        log('info', '就绪');
      }
    }
    document.documentElement.dataset.xyzwReady = '1';
    document.documentElement.dataset.xyzwBootTimeout = '';
  }
  function unmount() {
    if (root.parentNode) root.parentNode.removeChild(root);
    hidden.forEach((c) => { c.style.display = ''; });
    hidden = [];
    hiddenParent = null;
    document.documentElement.dataset.xyzwReady = '';
  }

  if (isHomePath()) {
    mount();
    pollCapture();
  } else {
    unmount();
  }
  setInterval(() => {
    if (isHomePath()) { mount(); readAccounts(); pollCapture(); } else unmount();
  }, 1000);

  window.xyzwConsole = {
    refresh: loadRole,
    renew,
    quick: runQuickAction,
    importCaptured,
    select: (i) => { activeIndex = i; renderAccounts(); loadRole(); },
    status: () => ({
      active: accounts[activeIndex] ? accounts[activeIndex].name : null,
      accounts: accounts.map((a) => ({ name: a.name, server: a.server, roleId: roleIdOf(a.token) })),
      role: role ? { name: role.name, level: role.level, power: role.power } : null,
      captured: captured.map((a) => ({ name: a.name, roleId: a.roleId })),
    }),
  };
})();
