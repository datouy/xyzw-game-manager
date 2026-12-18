import { createApp } from 'vue';
import RenewalView from '../views/RenewalView.vue';
import { hydrateCredentials } from '../lib/tokens.js';
import '../entry-mobile.css';

hydrateCredentials().finally(() => createApp(RenewalView).mount('#app'));
