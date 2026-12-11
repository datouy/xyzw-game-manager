import { createApp } from 'vue';
import CleanTokensView from '../views/CleanTokensView.vue';
import { hydrateCredentials } from '../lib/tokens.js';
import '../styles.css';

hydrateCredentials().finally(() => createApp(CleanTokensView).mount('#app'));
