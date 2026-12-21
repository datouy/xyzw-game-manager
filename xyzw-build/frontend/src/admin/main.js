import { createApp, h } from 'vue';
import { RouterView } from 'vue-router';
import { router } from './router.js';
import { hydrateCredentials } from '../lib/tokens.js';
import { readStorage } from '../shared/safe-storage.js';
import './app.css';

const rootTheme = readStorage('theme', 'light') === 'dark' ? 'dark' : 'light';
document.documentElement.dataset.theme = rootTheme;

hydrateCredentials()
  .catch((error) => console.warn('本机凭证初始化失败，将以安全模式启动控制台', error))
  .finally(() => {
    createApp({ render: () => h(RouterView) }).use(router).mount('#app');
  });
