import { createRouter, createWebHashHistory, createWebHistory } from 'vue-router';
import { STANDALONE_MOBILE } from '../lib/buildMode.js';
import AppShell from './AppShell.vue';
import DashboardView from './views/DashboardView.vue';
import TasksView from './views/TasksView.vue';
import ProfileView from './views/ProfileView.vue';
import FeaturesView from './views/FeaturesView.vue';

export const router = createRouter({
  history: STANDALONE_MOBILE ? createWebHashHistory() : createWebHistory(),
  routes: [
    {
      path: '/',
      component: AppShell,
      children: [
        { path: '', name: 'root-home', component: DashboardView },
        { path: 'dashboard', name: 'home', component: DashboardView },
        { path: 'home', redirect: '/admin/dashboard' },
        { path: 'admin/dashboard', name: 'dashboard', component: DashboardView },
        { path: 'admin/game-features', redirect: '/admin/dashboard' },
        { path: 'tokens', redirect: '/admin/dashboard#account-manager' },
        { path: 'admin/daily-tasks', name: 'tasks', component: TasksView },
        { path: 'admin/features', name: 'features', component: FeaturesView },
        { path: 'admin/profile', name: 'profile', component: ProfileView },
        { path: 'login', redirect: '/admin/dashboard' },
        { path: 'register', redirect: '/admin/dashboard' },
      ],
    },
    { path: '/:pathMatch(.*)*', redirect: '/admin/dashboard' },
  ],
  scrollBehavior: (to) => (to.hash ? { el: to.hash, behavior: 'smooth' } : { top: 0 }),
});
