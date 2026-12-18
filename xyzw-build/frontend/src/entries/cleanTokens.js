import { createApp } from 'vue';
import CleanTokensView from '../views/CleanTokensView.vue';
import { hydrateCredentials } from '../lib/tokens.js';
import '../entry-mobile.css';

hydrateCredentials().finally(() => createApp(CleanTokensView).mount('#app'));
