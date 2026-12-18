<script setup lang="ts">
import { computed, watch } from 'vue';
import { RouterView, useRoute, useRouter } from 'vue-router';
import AppShell from './components/AppShell.vue';
import { useAuthStore } from './lib/auth-store';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const isPublicRoute = computed(() => Boolean(route.meta.public));

watch(auth.sessionExpiredSeq, () => {
  if (isPublicRoute.value || auth.isAuthenticated.value) {
    return;
  }
  const fullPath = route.fullPath;
  void router.replace({
    path: '/login',
    query: fullPath && fullPath !== '/' ? { redirect: fullPath } : undefined,
  });
});
</script>

<template>
  <RouterView v-if="isPublicRoute" />
  <AppShell v-else>
    <RouterView />
  </AppShell>
</template>
