import { createApp, h } from 'vue';
import { RouterView } from 'vue-router';
import { router } from './router.js';
import { hydrateCredentials } from '../lib/tokens.js';
import './styles.css';
import './polish.css';

const rootTheme = localStorage.getItem('theme') || 'light';
document.documentElement.dataset.theme = rootTheme;

hydrateCredentials().finally(() => {
  createApp({ render: () => h(RouterView) }).use(router).mount('#app');
});
