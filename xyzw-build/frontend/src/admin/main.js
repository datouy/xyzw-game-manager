import { createApp, h } from 'vue';
import { RouterView } from 'vue-router';
import { router } from './router.js';
import './styles.css';

const rootTheme = localStorage.getItem('theme') || 'light';
document.documentElement.dataset.theme = rootTheme;

createApp({ render: () => h(RouterView) }).use(router).mount('#app');
