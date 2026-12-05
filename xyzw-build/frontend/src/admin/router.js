import { createRouter, createWebHistory } from 'vue-router';
import AppShell from './AppShell.vue';
import DashboardView from './views/DashboardView.vue';
import FeaturesView from './views/FeaturesView.vue';
import TokensView from './views/TokensView.vue';
import TasksView from './views/TasksView.vue';
import MessagesView from './views/MessagesView.vue';
import ProfileView from './views/ProfileView.vue';

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/',
      component: AppShell,
      children: [
        { path: '', name: 'root-home', component: DashboardView },
        { path: 'dashboard', name: 'home', component: DashboardView },
        { path: 'home', redirect: '/admin/dashboard' },
        { path: 'admin/dashboard', name: 'dashboard', component: DashboardView },
        { path: 'admin/game-features', name: 'features', component: FeaturesView },
        { path: 'tokens', name: 'tokens', component: TokensView },
        { path: 'admin/daily-tasks', name: 'tasks', component: TasksView },
        { path: 'admin/message-test', name: 'messages', component: MessagesView },
        { path: 'admin/websocket-test', redirect: '/admin/message-test' },
        { path: 'admin/websocket-tester', redirect: '/admin/message-test' },
        { path: 'message-tester', redirect: '/admin/message-test' },
        { path: 'admin/profile', name: 'profile', component: ProfileView },
        { path: 'login', redirect: '/admin/dashboard' },
        { path: 'register', redirect: '/admin/dashboard' },
      ],
    },
    { path: '/:pathMatch(.*)*', redirect: '/admin/dashboard' },
  ],
  scrollBehavior: () => ({ top: 0 }),
});
